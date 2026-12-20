// Krafto – API pro nabídky řemeslníků. Statické soubory (public/) obsluhuje ASSETS.
//
// IZOLACE ÚČTŮ: každý endpoint (kromě registrace/přihlášení) běží s ověřenou session
// a každý SQL dotaz nad daty filtruje `tenant_id = ?` z této session. ID z URL nebo těla
// požadavku se nikdy nepoužije bez této podmínky. Soubory v R2 mají klíč t/<tenant_id>/…
// a vydávají se jen přes záznam v tabulce files se stejným tenant_id.

import { HttpError, json, uid, now, readJson, str, num, round2, bufToBase64 } from './util.js';
import {
  hashPassword, safeEqual, createSession, destroySession, clearCookie, requireSession,
  checkLoginThrottle, recordFailedLogin, isAdminEmail,
} from './auth.js';
import { extractPricelist, proposeLines, transcribe, fileBlock } from './ai.js';
import { PLANS, planKey, getUsage, aiLimitFor, withAi, checkQuoteAllowed, checkCompanyAllowed } from './plans.js';

// ---------- Nastavení účtu ----------

const DEFAULT_SETTINGS = {
  trade: '',            // obor, např. „ploty a brány“ – pomáhá AI
  markupWork: 30,       // výchozí přirážka na práci v %
  markupMaterial: 30,   // výchozí přirážka na materiál v %
  vatRate: 21,
  quoteValidDays: 30,
  quoteNote: 'Případné vícepráce nad rámec této nabídky budou po dohodě doúčtovány zvlášť.',
  nextQuoteNo: 1,
};

async function getSettings(env, tenantId) {
  const row = await env.DB.prepare('SELECT name, settings, status, ai_limit, plan FROM tenants WHERE id = ?1').bind(tenantId).first();
  if (!row) throw new HttpError(401, 'Účet neexistuje.');
  let s = {};
  try { s = JSON.parse(row.settings || '{}'); } catch { /* poškozené nastavení → výchozí */ }
  return { name: row.name, status: row.status, aiLimit: row.ai_limit, plan: planKey(row.plan), settings: { ...DEFAULT_SETTINGS, ...s } };
}

function finalPrice(item, settings) {
  const mk = item.markup != null ? item.markup : item.kind === 'material' ? settings.markupMaterial : settings.markupWork;
  return round2(num(item.price) * (1 + num(mk) / 100));
}

// ---------- Router ----------

const routes = [];
// auth: vyžaduje přihlášení; allowInactive: i neschválený/zablokovaný účet; admin: jen správce platformy.
function route(method, pattern, handler, { auth = true, allowInactive = false, admin = false } = {}) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, auth, allowInactive, admin });
}

// ---------- Účet: registrace, přihlášení ----------

const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

route('POST', '/api/auth/register', async ({ env, request, secure }) => {
  const b = await readJson(request);
  const email = str(b.email, 200).toLowerCase();
  const password = String(b.password || '');
  const name = str(b.name, 120);
  const companyName = str(b.companyName, 200) || name || email;
  if (!emailOk(email)) throw new HttpError(400, 'Zadejte platný e-mail.');
  if (password.length < 10) throw new HttpError(400, 'Heslo musí mít aspoň 10 znaků.');
  if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?1').bind(email).first()) {
    throw new HttpError(409, 'Účet s tímto e-mailem už existuje. Přihlaste se.');
  }
  const { hash, salt } = await hashPassword(password);
  const userId = uid(), tenantId = uid(), t = now();
  // REGISTRATION_MODE = 'approval' → nové účty čekají na schválení adminem.
  const status = env.REGISTRATION_MODE === 'approval' && !isAdminEmail(env, email) ? 'pending' : 'active';
  await env.DB.batch([
    env.DB.prepare('INSERT INTO users (id, email, name, pass_hash, pass_salt, created, last_login) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)')
      .bind(userId, email, name, hash, salt, t),
    env.DB.prepare('INSERT INTO tenants (id, name, settings, status, created) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(tenantId, companyName, JSON.stringify({ trade: str(b.trade, 120) }), status, t),
    env.DB.prepare('INSERT INTO memberships (user_id, tenant_id, role, created) VALUES (?1, ?2, ?3, ?4)')
      .bind(userId, tenantId, 'owner', t),
  ]);
  const cookie = await createSession(env, userId, tenantId, secure);
  return json({ ok: true }, 201, { 'set-cookie': cookie });
}, { auth: false });

route('POST', '/api/auth/login', async ({ env, request, secure }) => {
  const b = await readJson(request);
  const email = str(b.email, 200).toLowerCase();
  const password = String(b.password || '');
  await checkLoginThrottle(env, email);
  const user = await env.DB.prepare('SELECT id, pass_hash, pass_salt FROM users WHERE email = ?1').bind(email).first();
  // I pro neexistující účet spočítáme hash, aby se z doby odpovědi nedalo poznat, které e-maily existují.
  const { hash } = await hashPassword(password, user ? user.pass_salt : 'AAAAAAAAAAAAAAAAAAAAAA==');
  if (!user || !safeEqual(hash, user.pass_hash)) {
    await recordFailedLogin(env, email);
    throw new HttpError(401, 'Špatný e-mail nebo heslo.');
  }
  const m = await env.DB.prepare('SELECT tenant_id FROM memberships WHERE user_id = ?1 ORDER BY created LIMIT 1').bind(user.id).first();
  if (!m) throw new HttpError(403, 'Účet nemá přiřazenou firmu.');
  await env.DB.prepare('UPDATE users SET last_login = ?1 WHERE id = ?2').bind(now(), user.id).run();
  const cookie = await createSession(env, user.id, m.tenant_id, secure);
  return json({ ok: true }, 200, { 'set-cookie': cookie });
}, { auth: false });

route('POST', '/api/auth/logout', async ({ env, request, secure }) => {
  await destroySession(env, request);
  return json({ ok: true }, 200, { 'set-cookie': clearCookie(secure) });
}, { auth: false });

route('GET', '/api/me', async ({ env, session }) => {
  const { name, settings, status, plan, aiLimit } = await getSettings(env, session.tenantId);
  const p = PLANS[plan];
  const usage = await getUsage(env, session.tenantId);
  const ai = aiLimitFor(plan, aiLimit);
  return json({
    user: { email: session.email, name: session.name, role: session.role, isAdmin: session.isAdmin },
    tenant: { name, settings, status },
    plan: { id: plan, name: p.name, quotes: p.quotes, companies: p.companies, aiLimit: ai.limit, aiPeriod: ai.period, usage },
  });
}, { allowInactive: true });

route('PUT', '/api/settings', async ({ env, request, session }) => {
  const b = await readJson(request);
  const { settings } = await getSettings(env, session.tenantId);
  const next = {
    ...settings,
    trade: str(b.trade ?? settings.trade, 120),
    markupWork: Math.max(0, num(b.markupWork ?? settings.markupWork)),
    markupMaterial: Math.max(0, num(b.markupMaterial ?? settings.markupMaterial)),
    vatRate: Math.max(0, num(b.vatRate ?? settings.vatRate)),
    quoteValidDays: Math.max(1, Math.round(num(b.quoteValidDays ?? settings.quoteValidDays))),
    quoteNote: str(b.quoteNote ?? settings.quoteNote, 2000),
  };
  const name = str(b.tenantName, 200);
  await env.DB.prepare('UPDATE tenants SET settings = ?1, name = COALESCE(NULLIF(?2, \'\'), name) WHERE id = ?3')
    .bind(JSON.stringify(next), name, session.tenantId).run();
  return json({ settings: next });
});

// ---------- Firmy (fakturační subjekty) ----------

const COMPANY_FIELDS = ['name', 'ico', 'dic', 'street', 'city', 'zip', 'bank_account', 'iban', 'email', 'phone'];

function companyFromBody(b) {
  const c = {};
  for (const f of COMPANY_FIELDS) c[f] = str(b[f], f === 'name' ? 200 : 120);
  c.ico = c.ico.replace(/\s/g, '');
  c.vat_payer = b.vat_payer ? 1 : 0;
  c.is_default = b.is_default ? 1 : 0;
  if (!c.name) throw new HttpError(400, 'Vyplňte název firmy.');
  if (c.ico && !icoValid(c.ico)) throw new HttpError(400, 'IČO není platné. Zkontrolujte, že má 8 číslic.');
  return c;
}

route('GET', '/api/companies', async ({ env, session }) => {
  const { results } = await env.DB.prepare('SELECT * FROM companies WHERE tenant_id = ?1 ORDER BY is_default DESC, name')
    .bind(session.tenantId).all();
  return json({ companies: results });
});

route('POST', '/api/companies', async ({ env, request, session }) => {
  const c = companyFromBody(await readJson(request));
  const id = uid(), t = now();
  const ten = await getSettings(env, session.tenantId);
  await checkCompanyAllowed(env, { id: session.tenantId, plan: ten.plan });
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM companies WHERE tenant_id = ?1').bind(session.tenantId).first();
  if (count.n === 0) c.is_default = 1;
  const stmts = [];
  if (c.is_default) stmts.push(env.DB.prepare('UPDATE companies SET is_default = 0 WHERE tenant_id = ?1').bind(session.tenantId));
  stmts.push(env.DB.prepare(
    `INSERT INTO companies (id, tenant_id, ${COMPANY_FIELDS.join(', ')}, vat_payer, is_default, created, updated)
     VALUES (?1, ?2, ${COMPANY_FIELDS.map((_, i) => `?${i + 3}`).join(', ')}, ?13, ?14, ?15, ?15)`
  ).bind(id, session.tenantId, ...COMPANY_FIELDS.map((f) => c[f]), c.vat_payer, c.is_default, t));
  await env.DB.batch(stmts);
  return json({ id }, 201);
});

route('PUT', '/api/companies/:id', async ({ env, request, session, params }) => {
  const c = companyFromBody(await readJson(request));
  const stmts = [];
  if (c.is_default) stmts.push(env.DB.prepare('UPDATE companies SET is_default = 0 WHERE tenant_id = ?1').bind(session.tenantId));
  stmts.push(env.DB.prepare(
    `UPDATE companies SET ${COMPANY_FIELDS.map((f, i) => `${f} = ?${i + 3}`).join(', ')}, vat_payer = ?13, is_default = ?14, updated = ?15
      WHERE id = ?1 AND tenant_id = ?2`
  ).bind(params.id, session.tenantId, ...COMPANY_FIELDS.map((f) => c[f]), c.vat_payer, c.is_default, now()));
  const res = await env.DB.batch(stmts);
  if (!res[res.length - 1].meta.changes) throw new HttpError(404, 'Firma nenalezena.');
  return json({ ok: true });
});

route('DELETE', '/api/companies/:id', async ({ env, session, params }) => {
  const res = await env.DB.prepare('DELETE FROM companies WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).run();
  if (!res.meta.changes) throw new HttpError(404, 'Firma nenalezena.');
  return json({ ok: true });
});

// ARES: údaje o firmě podle IČO (veřejný registr ministerstva financí).
function icoValid(ico) {
  if (!/^\d{8}$/.test(ico)) return false;
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += Number(ico[i]) * (8 - i);
  return (11 - (sum % 11)) % 10 === Number(ico[7]);
}

route('GET', '/api/ares/:ico', async ({ params }) => {
  const ico = params.ico.replace(/\D/g, '');
  if (!icoValid(ico)) throw new HttpError(400, 'Neplatné IČO.');
  const res = await fetch(`https://ares.gov.cz/ekonomicke-subjekty-v-be/rest/ekonomicke-subjekty/${ico}`, {
    headers: { accept: 'application/json' },
  });
  if (res.status === 404) throw new HttpError(404, 'Firma s tímto IČO v ARES není.');
  if (!res.ok) throw new HttpError(502, 'ARES teď neodpovídá. Vyplňte údaje ručně.');
  const d = await res.json();
  const s = d.sidlo || {};
  const cislo = [s.cisloDomovni, s.cisloOrientacni].filter(Boolean).join('/');
  const street = [s.nazevUlice || s.nazevCastiObce || '', cislo].filter(Boolean).join(' ');
  return json({
    name: d.obchodniJmeno || '',
    ico,
    dic: d.dic || '',
    street,
    city: s.nazevObce || '',
    zip: s.psc ? String(s.psc) : '',
  });
});

// ---------- Ceník ----------

const KINDS = ['prace', 'material'];

function itemFromBody(b) {
  const name = str(b.name, 300);
  if (!name) throw new HttpError(400, 'Položka musí mít název.');
  return {
    category: str(b.category, 120),
    name,
    unit: str(b.unit, 20) || 'ks',
    price: Math.max(0, round2(num(b.price))),
    kind: KINDS.includes(b.kind) ? b.kind : 'prace',
    markup: b.markup === null || b.markup === '' || b.markup === undefined ? null : Math.max(0, num(b.markup)),
  };
}

route('GET', '/api/items', async ({ env, session }) => {
  const { settings } = await getSettings(env, session.tenantId);
  const { results } = await env.DB.prepare(
    'SELECT id, category, name, unit, price, kind, markup FROM price_items WHERE tenant_id = ?1 ORDER BY category, name'
  ).bind(session.tenantId).all();
  return json({ items: results.map((i) => ({ ...i, final_price: finalPrice(i, settings) })) });
});

route('POST', '/api/items', async ({ env, request, session }) => {
  const i = itemFromBody(await readJson(request));
  const id = uid(), t = now();
  await env.DB.prepare(
    'INSERT INTO price_items (id, tenant_id, category, name, unit, price, kind, markup, created, updated) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)'
  ).bind(id, session.tenantId, i.category, i.name, i.unit, i.price, i.kind, i.markup, t).run();
  return json({ id }, 201);
});

route('POST', '/api/items/bulk', async ({ env, request, session }) => {
  const b = await readJson(request);
  const list = Array.isArray(b.items) ? b.items : [];
  if (!list.length) throw new HttpError(400, 'Žádné položky k uložení.');
  if (list.length > 2000) throw new HttpError(400, 'Najednou jde uložit max. 2000 položek.');
  const existing = await env.DB.prepare('SELECT COUNT(*) AS n FROM price_items WHERE tenant_id = ?1').bind(session.tenantId).first();
  if (existing.n + list.length > 10000) throw new HttpError(400, 'Ceník může mít max. 10 000 položek.');
  const t = now();
  const stmts = list.map((raw) => {
    const i = itemFromBody(raw);
    return env.DB.prepare(
      'INSERT INTO price_items (id, tenant_id, category, name, unit, price, kind, markup, created, updated) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)'
    ).bind(uid(), session.tenantId, i.category, i.name, i.unit, i.price, i.kind, i.markup, t);
  });
  for (let k = 0; k < stmts.length; k += 100) await env.DB.batch(stmts.slice(k, k + 100));
  return json({ added: stmts.length }, 201);
});

route('PUT', '/api/items/:id', async ({ env, request, session, params }) => {
  const i = itemFromBody(await readJson(request));
  const res = await env.DB.prepare(
    'UPDATE price_items SET category = ?3, name = ?4, unit = ?5, price = ?6, kind = ?7, markup = ?8, updated = ?9 WHERE id = ?1 AND tenant_id = ?2'
  ).bind(params.id, session.tenantId, i.category, i.name, i.unit, i.price, i.kind, i.markup, now()).run();
  if (!res.meta.changes) throw new HttpError(404, 'Položka nenalezena.');
  return json({ ok: true });
});

route('DELETE', '/api/items/:id', async ({ env, session, params }) => {
  const res = await env.DB.prepare('DELETE FROM price_items WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).run();
  if (!res.meta.changes) throw new HttpError(404, 'Položka nenalezena.');
  return json({ ok: true });
});

// ---------- Nabídky ----------

const STATUSES = ['koncept', 'odeslana', 'prijata', 'zamitnuta'];
const QUOTE_TEXT = {
  title: 200, customer_name: 200, customer_address: 400, customer_email: 200, customer_phone: 60,
  customer_ico: 20, valid_until: 10, note: 4000,
};

async function loadQuote(env, tenantId, id) {
  const q = await env.DB.prepare('SELECT * FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(id, tenantId).first();
  if (!q) throw new HttpError(404, 'Nabídka nenalezena.');
  const [lines, files] = await Promise.all([
    env.DB.prepare('SELECT id, item_id, kind, name, unit, qty, unit_price FROM quote_lines WHERE tenant_id = ?1 AND quote_id = ?2 ORDER BY position')
      .bind(tenantId, id).all(),
    env.DB.prepare('SELECT id, name, mime, size, created FROM files WHERE tenant_id = ?1 AND quote_id = ?2 ORDER BY created')
      .bind(tenantId, id).all(),
  ]);
  return { ...q, lines: lines.results, files: files.results };
}

route('GET', '/api/quotes', async ({ env, session }) => {
  const { results } = await env.DB.prepare(
    `SELECT id, number, status, title, customer_name, total, vat_payer, created, updated
       FROM quotes WHERE tenant_id = ?1 ORDER BY created DESC LIMIT 500`
  ).bind(session.tenantId).all();
  return json({ quotes: results });
});

route('POST', '/api/quotes', async ({ env, session }) => {
  const { settings, plan } = await getSettings(env, session.tenantId);
  await checkQuoteAllowed(env, { id: session.tenantId, plan });
  // Číslo nabídky: atomické zvýšení počítadla v nastavení účtu.
  const counter = await env.DB.prepare(
    `UPDATE tenants SET settings = json_set(settings, '$.nextQuoteNo', COALESCE(json_extract(settings, '$.nextQuoteNo'), 1) + 1)
      WHERE id = ?1 RETURNING json_extract(settings, '$.nextQuoteNo') - 1 AS no`
  ).bind(session.tenantId).first();
  const year = new Date().getFullYear();
  const number = `N${year}${String(counter.no).padStart(4, '0')}`;
  const company = await env.DB.prepare('SELECT id, vat_payer FROM companies WHERE tenant_id = ?1 ORDER BY is_default DESC, created LIMIT 1')
    .bind(session.tenantId).first();
  const valid = new Date(Date.now() + settings.quoteValidDays * 86400000).toISOString().slice(0, 10);
  const id = uid(), t = now();
  await env.DB.prepare(
    `INSERT INTO quotes (id, tenant_id, number, company_id, status, valid_until, note, vat_payer, vat_rate, created, updated)
     VALUES (?1, ?2, ?3, ?4, 'koncept', ?5, ?6, ?7, ?8, ?9, ?9)`
  ).bind(id, session.tenantId, number, company ? company.id : null, valid, settings.quoteNote, company ? company.vat_payer : 0, settings.vatRate, t).run();
  return json({ id, number }, 201);
});

route('GET', '/api/quotes/:id', async ({ env, session, params }) => {
  return json({ quote: await loadQuote(env, session.tenantId, params.id) });
});

route('PUT', '/api/quotes/:id', async ({ env, request, session, params }) => {
  const b = await readJson(request);
  const tenantId = session.tenantId;
  const q = await env.DB.prepare('SELECT id, vat_rate FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(params.id, tenantId).first();
  if (!q) throw new HttpError(404, 'Nabídka nenalezena.');

  // Firma musí patřit stejnému účtu.
  let company = null;
  if (b.company_id) {
    company = await env.DB.prepare('SELECT id, vat_payer FROM companies WHERE id = ?1 AND tenant_id = ?2').bind(b.company_id, tenantId).first();
    if (!company) throw new HttpError(400, 'Vybraná firma neexistuje.');
  }

  const rawLines = Array.isArray(b.lines) ? b.lines.slice(0, 500) : [];
  // Odkazy na ceník ověříme proti ceníku tohoto účtu; cizí ID se zahodí.
  const ids = [...new Set(rawLines.map((l) => l.item_id).filter(Boolean).map(String))];
  const own = new Set();
  for (let k = 0; k < ids.length; k += 90) {
    const chunk = ids.slice(k, k + 90);
    const { results } = await env.DB.prepare(
      `SELECT id FROM price_items WHERE tenant_id = ?1 AND id IN (${chunk.map((_, i) => `?${i + 2}`).join(',')})`
    ).bind(tenantId, ...chunk).all();
    results.forEach((r) => own.add(r.id));
  }
  const lines = rawLines.map((l, i) => ({
    id: uid(),
    position: i,
    item_id: l.item_id && own.has(String(l.item_id)) ? String(l.item_id) : null,
    kind: KINDS.includes(l.kind) ? l.kind : 'prace',
    name: str(l.name, 300) || 'Položka',
    unit: str(l.unit, 20) || 'ks',
    qty: round2(num(l.qty)),
    unit_price: round2(num(l.unit_price)),
  }));

  const vatPayer = company ? company.vat_payer : 0;
  const vatRate = num(q.vat_rate);
  const subtotal = round2(lines.reduce((s, l) => s + l.qty * l.unit_price, 0));
  const vat = vatPayer ? round2(subtotal * vatRate / 100) : 0;
  const total = round2(subtotal + vat);

  const text = {};
  for (const [k, max] of Object.entries(QUOTE_TEXT)) text[k] = str(b[k], max);
  const status = STATUSES.includes(b.status) ? b.status : 'koncept';

  const stmts = [
    env.DB.prepare(
      `UPDATE quotes SET company_id = ?3, status = ?4, title = ?5, customer_name = ?6, customer_address = ?7, customer_email = ?8,
              customer_phone = ?9, customer_ico = ?10, valid_until = ?11, note = ?12, vat_payer = ?13,
              subtotal = ?14, vat = ?15, total = ?16, updated = ?17
        WHERE id = ?1 AND tenant_id = ?2`
    ).bind(params.id, tenantId, company ? company.id : null, status, text.title, text.customer_name, text.customer_address,
      text.customer_email, text.customer_phone, text.customer_ico, text.valid_until, text.note, vatPayer,
      subtotal, vat, total, now()),
    env.DB.prepare('DELETE FROM quote_lines WHERE tenant_id = ?1 AND quote_id = ?2').bind(tenantId, params.id),
    ...lines.map((l) => env.DB.prepare(
      'INSERT INTO quote_lines (id, tenant_id, quote_id, position, item_id, kind, name, unit, qty, unit_price) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)'
    ).bind(l.id, tenantId, params.id, l.position, l.item_id, l.kind, l.name, l.unit, l.qty, l.unit_price)),
  ];
  await env.DB.batch(stmts);
  return json({ subtotal, vat, total, vat_payer: vatPayer });
});

route('DELETE', '/api/quotes/:id', async ({ env, session, params }) => {
  const { results: files } = await env.DB.prepare('SELECT r2_key FROM files WHERE tenant_id = ?1 AND quote_id = ?2')
    .bind(session.tenantId, params.id).all();
  const res = await env.DB.prepare('DELETE FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).run();
  if (!res.meta.changes) throw new HttpError(404, 'Nabídka nenalezena.');
  if (env.FILES && files.length) await env.FILES.delete(files.map((f) => f.r2_key));
  return json({ ok: true });
});

// ---------- Fotky k nabídce (R2) ----------

const MAX_PHOTO = 10 * 1024 * 1024;
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

route('POST', '/api/quotes/:id/files', async ({ env, request, session, params }) => {
  if (!env.FILES) throw new HttpError(503, 'Úložiště souborů (R2) není nastavené.');
  const q = await env.DB.prepare('SELECT id FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).first();
  if (!q) throw new HttpError(404, 'Nabídka nenalezena.');
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM files WHERE tenant_id = ?1 AND quote_id = ?2').bind(session.tenantId, params.id).first();
  if (count.n >= 30) throw new HttpError(400, 'K nabídce jde nahrát max. 30 fotek.');
  const form = await request.formData();
  const file = form.get('file');
  if (!file || typeof file === 'string') throw new HttpError(400, 'Chybí soubor.');
  if (!PHOTO_TYPES.includes(file.type)) throw new HttpError(400, 'Nahrát jde jen fotku (JPG, PNG, WebP).');
  if (file.size > MAX_PHOTO) throw new HttpError(400, 'Fotka je větší než 10 MB.');
  const id = uid();
  const key = `t/${session.tenantId}/q/${params.id}/${id}`;
  await env.FILES.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
  await env.DB.prepare('INSERT INTO files (id, tenant_id, quote_id, r2_key, name, mime, size, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
    .bind(id, session.tenantId, params.id, key, str(file.name, 200), file.type, file.size, now()).run();
  return json({ id }, 201);
});

route('GET', '/api/files/:id', async ({ env, session, params }) => {
  const f = await env.DB.prepare('SELECT r2_key, mime FROM files WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).first();
  if (!f || !env.FILES) throw new HttpError(404, 'Soubor nenalezen.');
  const obj = await env.FILES.get(f.r2_key);
  if (!obj) throw new HttpError(404, 'Soubor nenalezen.');
  return new Response(obj.body, { headers: { 'content-type': f.mime, 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' } });
});

route('DELETE', '/api/files/:id', async ({ env, session, params }) => {
  const f = await env.DB.prepare('SELECT r2_key FROM files WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).first();
  if (!f) throw new HttpError(404, 'Soubor nenalezen.');
  if (env.FILES) await env.FILES.delete(f.r2_key);
  await env.DB.prepare('DELETE FROM files WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).run();
  return json({ ok: true });
});

// ---------- AI ----------

const MAX_DOC = 15 * 1024 * 1024;

route('POST', '/api/ai/import-pricelist', async ({ env, request, session }) => {
  const form = await request.formData();
  const file = form.get('file');
  const text = str(form.get('text'), 200000);
  const settings = await getSettings(env, session.tenantId);
  settings.vatRate = settings.settings.vatRate;
  const blocks = [];
  let fileText = '';
  if (file && typeof file !== 'string') {
    if (file.size > MAX_DOC) throw new HttpError(400, 'Soubor je větší než 15 MB.');
    const buf = await file.arrayBuffer();
    const block = fileBlock(file.type, bufToBase64(buf));
    if (block) blocks.push(block);
    else if (/^text\/|csv|json/.test(file.type) || /\.(csv|txt|tsv)$/i.test(file.name)) fileText = new TextDecoder().decode(buf).slice(0, 200000);
    else throw new HttpError(400, 'Tento typ souboru neumím přečíst. Nahrajte PDF, fotku nebo CSV (z Excelu: Uložit jako → CSV).');
  }
  if (!blocks.length && !fileText && !text) throw new HttpError(400, 'Nahrajte ceník nebo vložte text.');
  const out = await withAi(env, { id: session.tenantId, plan: settings.plan, aiLimit: settings.aiLimit },
    () => extractPricelist(env, { blocks, text: [fileText, text].filter(Boolean).join('\n\n'), vatRate: settings.vatRate, tenantId: session.tenantId }));
  const items = out.items.slice(0, 2000).map((i) => ({
    category: str(i.category, 120), name: str(i.name, 300), unit: str(i.unit, 20) || 'ks',
    price: Math.max(0, round2(num(i.price))), kind: KINDS.includes(i.kind) ? i.kind : 'prace',
  })).filter((i) => i.name);
  return json({ items, warnings: out.warnings.slice(0, 20).map((w) => str(w, 300)) });
});

route('POST', '/api/ai/intake', async ({ env, request, session }) => {
  const b = await readJson(request);
  const text = str(b.text, 6000);
  const imgs = Array.isArray(b.images) ? b.images.slice(0, 6) : [];
  const images = [];
  for (const dataUrl of imgs) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
    if (!m) throw new HttpError(400, 'Fotka má neplatný formát.');
    if (m[2].length > 7_000_000) throw new HttpError(400, 'Fotka je příliš velká.');
    images.push({ type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
  }
  if (!text && !images.length) throw new HttpError(400, 'Popište zakázku nebo přidejte fotku.');
  const { settings, aiLimit, plan } = await getSettings(env, session.tenantId);
  const { results: catalog } = await env.DB.prepare(
    'SELECT id, category, name, unit, price, kind, markup FROM price_items WHERE tenant_id = ?1 ORDER BY category, name LIMIT 800'
  ).bind(session.tenantId).all();
  const out = await withAi(env, { id: session.tenantId, plan, aiLimit },
    () => proposeLines(env, { text, images, catalog, trade: settings.trade, tenantId: session.tenantId }));
  const byId = new Map(catalog.map((i) => [i.id, i]));
  const lines = out.lines.slice(0, 100).map((l) => {
    const item = l.item_id ? byId.get(String(l.item_id)) : null;
    return {
      item_id: item ? item.id : null,
      kind: item ? item.kind : 'prace',
      name: item ? item.name : str(l.name, 300),
      unit: item ? item.unit : str(l.unit, 20) || 'ks',
      qty: Math.max(0, round2(num(l.qty))),
      unit_price: item ? finalPrice(item, settings) : 0,
      reason: str(l.reason, 300),
    };
  });
  return json({ summary: str(out.summary, 500), lines, questions: out.questions.slice(0, 10).map((q) => str(q, 300)) });
});

route('POST', '/api/ai/transcribe', async ({ env, request, session }) => {
  const form = await request.formData();
  const audio = form.get('audio');
  if (!audio || typeof audio === 'string') throw new HttpError(400, 'Chybí nahrávka.');
  if (audio.size > 10 * 1024 * 1024) throw new HttpError(400, 'Nahrávka je moc dlouhá.');
  const t = await getSettings(env, session.tenantId);
  const buf = await audio.arrayBuffer();
  const text = await withAi(env, { id: session.tenantId, plan: t.plan, aiLimit: t.aiLimit }, () => transcribe(env, bufToBase64(buf)));
  return json({ text });
});

// ---------- Správa platformy (jen ADMIN_EMAILS) ----------
// Admin vidí přehled účtů a počty záznamů, ne obsah nabídek a ceníků jednotlivých řemeslníků.

route('GET', '/api/admin/tenants', async ({ env }) => {
  const day = new Date().toISOString().slice(0, 10);
  const { results } = await env.DB.prepare(
    `SELECT t.id, t.name, t.status, t.ai_limit, t.plan, t.created,
            (SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = t.id ORDER BY m.created LIMIT 1) AS email,
            (SELECT COUNT(*) FROM quotes q WHERE q.tenant_id = t.id) AS quotes,
            (SELECT COUNT(*) FROM price_items i WHERE i.tenant_id = t.id) AS items,
            (SELECT COALESCE(SUM(f.size), 0) FROM files f WHERE f.tenant_id = t.id) AS file_bytes,
            (SELECT COALESCE(calls, 0) FROM ai_usage a WHERE a.tenant_id = t.id AND a.day = ?1) AS ai_today,
            (SELECT COALESCE(SUM(calls), 0) FROM ai_usage a WHERE a.tenant_id = t.id) AS ai_total,
            (SELECT COALESCE(SUM(cost_uusd), 0) FROM ai_usage a WHERE a.tenant_id = t.id AND a.day >= ?2) AS ai_cost_month_uusd,
            (SELECT COALESCE(SUM(calls), 0) FROM ai_usage a WHERE a.tenant_id = t.id AND a.day >= ?2) AS ai_month,
            (SELECT MAX(COALESCE(u.last_login, (SELECT MAX(s.created) FROM sessions s WHERE s.user_id = u.id)))
               FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = t.id) AS last_login
       FROM tenants t ORDER BY t.created DESC LIMIT 1000`
  ).bind(day, day.slice(0, 8) + '01').all();
  return json({
    tenants: results,
    plans: Object.fromEntries(Object.entries(PLANS).map(([k, p]) => [k, { name: p.name, ai: p.aiTotal ?? p.aiMonth, aiPeriod: p.aiTotal != null ? 'total' : 'month' }])),
    dailyAiLimit: Number(env.AI_DAILY_LIMIT) || 40,
    registrationMode: env.REGISTRATION_MODE || 'open',
  });
}, { admin: true });

route('PUT', '/api/admin/tenants/:id', async ({ env, request, params }) => {
  const b = await readJson(request);
  const status = ['active', 'pending', 'blocked'].includes(b.status) ? b.status : null;
  const aiLimit = b.ai_limit === null || b.ai_limit === '' || b.ai_limit === undefined ? null : Math.max(0, Math.round(num(b.ai_limit)));
  const plan = PLANS[b.plan] ? b.plan : null;
  const res = await env.DB.prepare('UPDATE tenants SET status = COALESCE(?2, status), ai_limit = ?3, plan = COALESCE(?4, plan) WHERE id = ?1')
    .bind(params.id, status, aiLimit, plan).run();
  if (!res.meta.changes) throw new HttpError(404, 'Účet nenalezen.');
  // Zablokovaný účet se hned odhlásí ze všech zařízení.
  if (status === 'blocked') await env.DB.prepare('DELETE FROM sessions WHERE tenant_id = ?1').bind(params.id).run();
  return json({ ok: true });
}, { admin: true });

// ---------- Vstupní bod ----------

async function handleApi(request, env, url) {
  const secure = url.protocol === 'https:';
  if (!env.DB) throw new HttpError(500, 'Chybí databáze D1 (binding DB).');

  // Ochrana proti CSRF: změny přijímáme jen ze stejné domény.
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const origin = request.headers.get('origin');
    if (origin && new URL(origin).host !== url.host) throw new HttpError(403, 'Požadavek z cizí stránky byl odmítnut.');
  }

  for (const r of routes) {
    if (r.method !== request.method) continue;
    const m = r.re.exec(url.pathname);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
    const session = r.auth ? await requireSession(env, request, { allowInactive: r.allowInactive }) : null;
    if (r.admin && !session.isAdmin) throw new HttpError(404, 'Nenalezeno.');
    return r.handler({ request, env, url, params, session, secure });
  }
  throw new HttpError(404, 'Nenalezeno.');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Jediná oficiální adresa je krafto.cz (cookie přihlášení platí jen pro ni).
    if (url.hostname === 'www.krafto.cz') {
      url.hostname = 'krafto.cz';
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url);
      } catch (e) {
        if (e instanceof HttpError) return json({ error: e.message }, e.status);
        console.error(e);
        return json({ error: 'Na serveru nastala chyba. Zkuste to znovu.' }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
};
