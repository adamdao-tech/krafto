// Výdaje s účtenkou. Stejný kód slouží řemeslníkovi (tabulka expenses, vždy s tenant_id ze session)
// i provozovateli Krafta v adminu (tabulka platform_expenses, jen adminové cesty).
import { HttpError, uid, now, num, round2, str } from './util.js';
import { pragueDate } from './invoicing.js';
import { dateCz } from './pdf.js';
import { csv } from './csv.js';

export const CATEGORIES = {
  tenant: { material: 'Materiál', naradi: 'Nářadí a vybavení', auto: 'Auto a palivo', sluzby: 'Subdodávky a služby', ostatni: 'Ostatní' },
  platform: { ai: 'AI', hosting: 'Hosting a domény', reklama: 'Reklama', sluzby: 'Služby', ostatni: 'Ostatní' },
};
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
const MAX_FILE = 10 * 1024 * 1024;
const MAX_DOCS = 500; // účtenek v jednom balíčku pro účetní

export const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;

// Rozsah: tenantId = účet řemeslníka, null = provozovatel platformy. companies: firmy, ke kterým má člen týmu přístup (null = všechny).
export const tenantScope = (tenantId, companies = null) => {
  if (!tenantId) throw new HttpError(401, 'Nejste přihlášeni.'); // pojistka: účet nikdy nesmí spadnout do dat platformy
  return { kind: 'tenant', table: 'expenses', tenantId, companies, prefix: `t/${tenantId}/v/` };
};
export const platformScope = { kind: 'platform', table: 'platform_expenses', tenantId: null, prefix: 'sys/vydaje/' };

// Podmínka na účet je v každém dotazu; u platformy se do ní nic nedosazuje.
// Člen omezený na vybrané firmy má v ?1 účet i jejich seznam (výdaj bez firmy nevidí), číslování ostatních parametrů se tím nemění.
const where = (s) => {
  if (s.kind !== 'tenant') return { sql: "?1 = 'platform'", args: ['platform'] };
  if (!s.companies) return { sql: 'tenant_id = ?1', args: [s.tenantId] };
  return { sql: "tenant_id = json_extract(?1, '$.t') AND company_id IN (SELECT value FROM json_each(?1, '$.c'))", args: [JSON.stringify({ t: s.tenantId, c: s.companies })] };
};

export async function storageUsed(env, tenantId) {
  const r = await env.DB.prepare(
    'SELECT (SELECT COALESCE(SUM(size), 0) FROM files WHERE tenant_id = ?1) + (SELECT COALESCE(SUM(file_size), 0) FROM expenses WHERE tenant_id = ?1) AS b').bind(tenantId).first();
  return r.b;
}

const out = ({ file_key, tenant_id, ...x }) => ({ ...x, has_file: !!file_key });

export async function listExpenses(env, s) {
  const w = where(s), day = pragueDate(now()), year = day.slice(0, 4);
  const [{ results }, sums] = await Promise.all([
    env.DB.prepare(`SELECT * FROM ${s.table} WHERE ${w.sql} ORDER BY spent_on DESC, created DESC LIMIT 1000`).bind(...w.args).all(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(CASE WHEN substr(spent_on, 1, 7) = ?2 THEN amount END), 0) AS month, COALESCE(SUM(CASE WHEN substr(spent_on, 1, 4) = ?3 THEN amount END), 0) AS year,
              COUNT(*) AS n, MIN(spent_on) AS first FROM ${s.table} WHERE ${w.sql}`).bind(...w.args, day.slice(0, 7), year).first(),
  ]);
  return { expenses: results.map(out), totals: { month: round2(sums.month), year: round2(sums.year) }, count: sums.n, firstYear: Number((sums.first || day).slice(0, 4)), categories: CATEGORIES[s.kind] };
}

const get = async (env, s, id) => {
  const w = where(s);
  const e = await env.DB.prepare(`SELECT * FROM ${s.table} WHERE ${w.sql} AND id = ?2`).bind(...w.args, id).first();
  if (!e) throw new HttpError(404, 'Výdaj nenalezen.');
  return e;
};

// Nový výdaj, nebo úprava stávajícího (id). Formulář je multipart kvůli účtence.
export async function saveExpense(env, s, request, id = null) {
  const old = id ? await get(env, s, id) : null;
  const f = await request.formData().catch(() => { throw new HttpError(400, 'Neplatná data formuláře.'); });
  const spent = str(f.get('spent_on'), 10);
  if (!isDay(spent)) throw new HttpError(400, 'Zadejte datum výdaje.');
  if (spent > pragueDate(now())) throw new HttpError(400, 'Datum výdaje nemůže být v budoucnu.');
  const amount = round2(num(f.get('amount')));
  if (!(amount > 0) || amount > 1e8) throw new HttpError(400, 'Zadejte částku větší než 0.');
  const vatRaw = str(f.get('vat'), 20);
  const vat = vatRaw === '' ? null : round2(num(vatRaw));
  if (vat != null && (vat < 0 || vat >= amount)) throw new HttpError(400, 'DPH musí být menší než celková částka.');
  const supplier = str(f.get('supplier'), 200), note = str(f.get('note'), 500), docNo = str(f.get('doc_no'), 60);
  if (!supplier && !note) throw new HttpError(400, 'Vyplňte dodavatele nebo popis.');
  const category = Object.hasOwn(CATEGORIES[s.kind], f.get('category')) ? f.get('category') : 'ostatni';
  let company = null;
  if (s.kind === 'tenant' && f.get('company_id')) {
    const c = await env.DB.prepare('SELECT id FROM companies WHERE id = ?1 AND tenant_id = ?2').bind(str(f.get('company_id'), 60), s.tenantId).first();
    if (!c || (s.companies && !s.companies.includes(c.id))) throw new HttpError(400, 'Vybraná firma neexistuje.');
    company = c.id;
  }
  if (s.companies && !company && s.companies.length === 1) [company] = s.companies; // s jedinou firmou formulář výběr neukazuje
  if (s.companies && !company) throw new HttpError(400, 'Vyberte, za kterou firmu výdaj je.');
  const rowId = old ? old.id : uid();
  let doc = old ? { key: old.file_key, name: old.file_name, mime: old.file_mime, size: old.file_size } : { key: null, name: null, mime: null, size: 0 };
  const file = f.get('file');
  if (file && typeof file !== 'string' && file.size) {
    if (!env.FILES) throw new HttpError(503, 'Úložiště souborů (R2) není nastavené.');
    if (!Object.hasOwn(TYPES, file.type)) throw new HttpError(400, 'Účtenka může být fotka (JPG, PNG, WebP) nebo PDF.');
    if (file.size > MAX_FILE) throw new HttpError(400, 'Účtenka je větší než 10 MB.');
    if (s.kind === 'tenant') {
      const capMb = Number(env.STORAGE_LIMIT_MB) || 2048;
      if (await storageUsed(env, s.tenantId) > capMb * 1048576) throw new HttpError(400, `Úložiště je plné (${capMb} MB). Smažte staré fotky, nebo napište na kontakt@krafto.cz.`);
    }
    doc = { key: `${s.prefix}${uid()}`, name: str(file.name, 200) || 'uctenka', mime: file.type, size: file.size };
    await env.FILES.put(doc.key, file.stream(), { httpMetadata: { contentType: file.type } });
  }
  const cols = { spent_on: spent, supplier, note, category, doc_no: docNo, amount, vat, file_key: doc.key, file_name: doc.name, file_mime: doc.mime, file_size: doc.size, ...(s.kind === 'tenant' ? { company_id: company } : {}) };
  const keys = Object.keys(cols), vals = Object.values(cols), w = where(s);
  if (old) {
    await env.DB.prepare(`UPDATE ${s.table} SET ${keys.map((k, i) => `${k} = ?${i + 3}`).join(', ')} WHERE ${w.sql} AND id = ?2`).bind(...w.args, rowId, ...vals).run();
    if (old.file_key && old.file_key !== doc.key) await env.FILES.delete(old.file_key);
  } else {
    const all = { id: rowId, ...(s.kind === 'tenant' ? { tenant_id: s.tenantId } : {}), ...cols, created: now() };
    await env.DB.prepare(`INSERT INTO ${s.table} (${Object.keys(all).join(', ')}) VALUES (${Object.keys(all).map((_, i) => `?${i + 1}`).join(', ')})`).bind(...Object.values(all)).run();
  }
  return { id: rowId };
}

export async function deleteExpense(env, s, id) {
  const e = await get(env, s, id), w = where(s);
  await env.DB.prepare(`DELETE FROM ${s.table} WHERE ${w.sql} AND id = ?2`).bind(...w.args, id).run();
  if (e.file_key && env.FILES) await env.FILES.delete(e.file_key);
}

export async function expenseFile(env, s, id) {
  const e = await get(env, s, id);
  const obj = e.file_key && env.FILES ? await env.FILES.get(e.file_key) : null;
  if (!obj) throw new HttpError(404, 'Účtenka nenalezena.');
  return new Response(obj.body, { headers: { 'content-type': e.file_mime, 'content-disposition': 'inline', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
}

// ---------- Do balíčku pro účetní ----------

export async function expensesIn(env, s, from, to, company = '') {
  const w = where(s);
  const { results } = await env.DB.prepare(`SELECT * FROM ${s.table} WHERE ${w.sql} AND spent_on >= ?2 AND spent_on <= ?3 ORDER BY spent_on, created`).bind(...w.args, from, to).all();
  // Při výběru jedné firmy jdou do podkladů i výdaje bez určené firmy, ať se neztratí.
  const list = company ? results.filter((e) => !e.company_id || e.company_id === company) : results;
  const docs = list.filter((e) => e.file_key).length;
  if (docs > MAX_DOCS) throw new HttpError(400, `V období je ${docs} účtenek, najednou jich jde stáhnout ${MAX_DOCS}. Vyberte kratší období.`);
  return list;
}

export async function* expenseFiles(env, s, list, companies = new Map()) {
  if (!list.length) return;
  const cats = CATEGORIES[s.kind], total = round2(list.reduce((a, e) => a + e.amount, 0));
  const name = (e, i) => `${String(i + 1).padStart(3, '0')}-${e.spent_on}.${TYPES[e.file_mime] || 'bin'}`;
  const firms = s.kind === 'tenant';
  yield { name: 'vydaje.csv', data: csv(['Pořadí', 'Datum', 'Dodavatel', 'Popis', 'Druh', 'Číslo dokladu', 'Celkem Kč', 'Z toho DPH Kč', 'Účtenka', ...(firms ? ['Firma'] : [])],
    [...list.map((e, i) => [i + 1, dateCz(e.spent_on), e.supplier, e.note, cats[e.category] || 'Ostatní', e.doc_no, e.amount, e.vat, e.file_key ? `uctenky/${name(e, i)}` : 'chybí', ...(firms ? [companies.get(e.company_id) || 'neurčeno'] : [])]),
      ['Celkem', '', '', '', '', '', total, '', '', ...(firms ? [''] : [])]]) };
  for (const [i, e] of list.entries()) {
    const obj = e.file_key && env.FILES ? await env.FILES.get(e.file_key) : null;
    if (obj) yield { name: `uctenky/${name(e, i)}`, data: new Uint8Array(await obj.arrayBuffer()) };
  }
}
