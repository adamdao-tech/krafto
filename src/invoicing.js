// Fakturace Krafta: faktury za předplatné a AI balíčky, které platí řemeslníci provozovateli.
// Faktura vzniká až po zaplacení (je to zároveň doklad o úhradě), číslo je K + rok + pořadí v roce.
// Bez IČO dodavatele se nevystavuje nic: zaplacené objednávky počkají a vystaví se hromadně v adminu.
import { HttpError, uid, now, str } from './util.js';
import { PLANS, PACKS, isPack } from './plans.js';

const SUPPLIER_KEY = 'invoice_supplier';
const EMPTY = { name: '', ico: '', street: '', zip: '', city: '', account: '', email: '', note: 'Nejsem plátce DPH.' };

export async function getSupplier(env) {
  const row = await env.DB.prepare('SELECT value FROM sys_settings WHERE key = ?1').bind(SUPPLIER_KEY).first();
  let v = {};
  try { v = row ? JSON.parse(row.value) : {}; } catch { v = {}; }
  const s = { ...EMPTY, ...v };
  if (!s.account) s.account = str(env.PAY_ACCOUNT, 40);
  return s;
}

export const supplierReady = (s) => !!(s.name && /^\d{8}$/.test(s.ico) && s.street && s.city);

export async function saveSupplier(env, b) {
  const s = {
    name: str(b.name, 120), ico: str(b.ico, 20).replace(/\s/g, ''), street: str(b.street, 160), zip: str(b.zip, 12),
    city: str(b.city, 80), account: str(b.account, 40), email: str(b.email, 120), note: str(b.note, 300),
  };
  if (s.ico && !/^\d{8}$/.test(s.ico)) throw new HttpError(400, 'IČO má 8 číslic.');
  await env.DB.prepare('INSERT INTO sys_settings (key, value, updated) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = ?2, updated = ?3')
    .bind(SUPPLIER_KEY, JSON.stringify(s), now()).run();
  return s;
}

// Datum v pražském čase (YYYY-MM-DD) z časové značky v ms.
export function pragueDate(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Prague', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

// 2027-03-21 → 21. 3. 2027
const dateCz = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${Number(m[3])}. ${Number(m[2])}. ${m[1]}` : '';
};

const monthsCz = (m) => (m === 1 ? '1 měsíc' : m < 5 ? `${m} měsíce` : `${m} měsíců`);

export function itemText(sub) {
  if (isPack(sub.plan)) return `Krafto: ${PACKS[sub.plan].name}`;
  const name = PLANS[sub.plan] ? PLANS[sub.plan].name : sub.plan;
  const period = sub.period_from && sub.period_to ? ` (${dateCz(sub.period_from)} až ${dateCz(sub.period_to)})` : '';
  return `Předplatné Krafto ${name} na ${monthsCz(sub.months)}${period}`;
}

async function customerOf(env, tenantId) {
  const [t, c, u] = await Promise.all([
    env.DB.prepare('SELECT name FROM tenants WHERE id = ?1').bind(tenantId).first(),
    env.DB.prepare('SELECT name, ico, dic, street, zip, city FROM companies WHERE tenant_id = ?1 ORDER BY is_default DESC, created LIMIT 1').bind(tenantId).first(),
    env.DB.prepare('SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = ?1 ORDER BY m.created LIMIT 1').bind(tenantId).first(),
  ]);
  return {
    name: (c && c.name) || (t && t.name) || '', ico: (c && c.ico) || '', dic: (c && c.dic) || '',
    street: (c && c.street) || '', zip: (c && c.zip) || '', city: (c && c.city) || '', email: (u && u.email) || '',
  };
}

async function nextNumber(env, year) {
  const r = await env.DB.prepare("SELECT MAX(CAST(substr(number, 6) AS INTEGER)) AS m FROM platform_invoices WHERE number LIKE ?1")
    .bind(`K${year}%`).first();
  return `K${year}${String((Number(r && r.m) || 0) + 1).padStart(4, '0')}`;
}

// Vystaví fakturu k zaplacené objednávce. Vrací null, když chybí údaje dodavatele nebo faktura už existuje.
export async function issueInvoice(env, subId, supplier) {
  const s = supplier || await getSupplier(env);
  if (!supplierReady(s)) return null;
  const sub = await env.DB.prepare("SELECT * FROM subscriptions WHERE id = ?1 AND status = 'paid'").bind(subId).first();
  if (!sub || !sub.paid_at) return null;
  if (await env.DB.prepare('SELECT 1 FROM platform_invoices WHERE subscription_id = ?1').bind(subId).first()) return null;
  const issued = pragueDate(now());
  const inv = {
    id: uid(), subscription_id: sub.id, tenant_id: sub.tenant_id, issued, paid: pragueDate(sub.paid_at),
    amount_czk: sub.amount_czk, item: itemText(sub), period_from: sub.period_from, period_to: sub.period_to, vs: sub.vs,
    supplier: s, customer: await customerOf(env, sub.tenant_id),
  };
  for (let attempt = 0; ; attempt++) {
    inv.number = await nextNumber(env, issued.slice(0, 4));
    try {
      const res = await env.DB.prepare(
        `INSERT INTO platform_invoices (id, number, subscription_id, tenant_id, issued, paid, amount_czk, item, period_from, period_to, vs, supplier, customer, created)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14) ON CONFLICT(subscription_id) DO NOTHING`
      ).bind(inv.id, inv.number, inv.subscription_id, inv.tenant_id, inv.issued, inv.paid, inv.amount_czk, inv.item, inv.period_from,
        inv.period_to, inv.vs, JSON.stringify(inv.supplier), JSON.stringify(inv.customer), now()).run();
      return res.meta.changes ? inv : null;
    } catch (e) {
      // Souběh dvou vystavení: číslo už někdo vzal, zkusíme další.
      if (attempt >= 3) throw e;
    }
  }
}

// Zaplacené objednávky, ke kterým ještě není faktura (nejstarší první).
export async function unbilled(env) {
  const { results } = await env.DB.prepare(
    `SELECT s.id FROM subscriptions s LEFT JOIN platform_invoices i ON i.subscription_id = s.id
      WHERE s.status = 'paid' AND i.id IS NULL ORDER BY s.paid_at`
  ).all();
  return results.map((r) => r.id);
}

export function parseInvoice(row) {
  const j = (v) => { try { return JSON.parse(v); } catch { return {}; } };
  return { ...row, supplier: j(row.supplier), customer: j(row.customer) };
}

// Export pro účetní: středník a BOM, aby ho český Excel otevřel správně.
export function invoicesCsv(rows) {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // ochrana proti vzorcům v Excelu
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['Číslo faktury', 'Datum vystavení', 'Datum úhrady', 'Odběratel', 'IČO odběratele', 'DIČ odběratele', 'Adresa odběratele',
    'E-mail', 'Položka', 'Období od', 'Období do', 'Variabilní symbol', 'Částka Kč'];
  const lines = rows.map((r) => {
    const c = r.customer || {};
    return [r.number, dateCz(r.issued), dateCz(r.paid), c.name, c.ico, c.dic, [c.street, [c.zip, c.city].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      c.email, r.item, dateCz(r.period_from), dateCz(r.period_to), r.vs, r.amount_czk];
  });
  return `\uFEFF${[head, ...lines].map((l) => l.map(cell).join(';')).join('\r\n')}\r\n`;
}
