// Verze nabídky pro zákazníka. Odkaz ukazuje poslední zveřejněnou verzi, úpravy konceptu ji nemění.
// Snímek obsahuje jen to, co zákazník na nabídce vidí: žádné nákupní ceny ani přirážky z ceníku.
import { HttpError, uid, now, round2, num } from './util.js';
import { depositSet, depositOf } from './docs.js';

const QUOTE = ['number', 'title', 'customer_name', 'customer_address', 'customer_email', 'customer_phone', 'customer_ico', 'valid_until', 'note',
  'payment_terms', 'extra_work', 'vat_payer', 'vat_rate', 'subtotal', 'discount_pct', 'discount_kinds', 'discount', 'vat', 'total', 'company_id'];
const COMPANY = ['name', 'street', 'city', 'zip', 'ico', 'dic', 'phone', 'email', 'bank_account', 'iban'];
const LINE = ['kind', 'name', 'unit', 'qty', 'unit_price'];
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, (o && o[k]) ?? null]));

export function snapshotOf(q, c) {
  const set = depositSet(q);
  return JSON.stringify({ q: { ...pick(q, QUOTE), deposit_type: set.type, deposit_value: set.value }, lines: q.lines.map((l) => pick(l, LINE)), c: c ? pick(c, COMPANY) : null });
}

// Verze jako nabídka pro PDF a stránku zákazníka. Datum na dokladu je den zveřejnění.
export function fromVersion(v) {
  const s = JSON.parse(v.snapshot);
  return { q: { ...s.q, lines: s.lines, updated: v.created, version: v.version }, c: s.c };
}

export const latestVersion = (env, tenantId, quoteId) =>
  env.DB.prepare('SELECT * FROM quote_versions WHERE tenant_id = ?1 AND quote_id = ?2 ORDER BY version DESC LIMIT 1').bind(tenantId, quoteId).first();

export async function getVersion(env, tenantId, quoteId, version) {
  const v = await env.DB.prepare('SELECT * FROM quote_versions WHERE tenant_id = ?1 AND quote_id = ?2 AND version = ?3').bind(tenantId, quoteId, Number(version) || 0).first();
  if (!v) throw new HttpError(404, 'Verze nabídky nenalezena.');
  return v;
}

// Datum na dokladu: den, kdy zákazník tuhle podobu dostal. Koncept, který se od poslední verze liší, má datum poslední změny.
export async function docState(env, tenantId, q, c) {
  const v = await latestVersion(env, tenantId, q.id);
  return v && v.snapshot === snapshotOf(q, c) ? { version: v.version, q: { ...q, updated: v.created } } : { version: null, q };
}

export async function listVersions(env, tenantId, quoteId) {
  const { results } = await env.DB.prepare('SELECT version, total, created, accepted_at, accepted_by FROM quote_versions WHERE tenant_id = ?1 AND quote_id = ?2 ORDER BY version DESC')
    .bind(tenantId, quoteId).all();
  return results;
}

// Doklad s vyšší zálohou, než je cena, se k zákazníkovi nedostane.
export function assertSendable(q) {
  if (!q.lines.length) throw new HttpError(400, 'Nabídka nemá žádné položky.');
  const dep = depositOf(q, q.total);
  if (dep && dep.over) throw new HttpError(400, 'Záloha je vyšší než celková cena. Upravte ji v Konceptu.');
}

const insert = (env, tenantId, quoteId, q, c, t, acc = {}) => env.DB.prepare(
  `INSERT INTO quote_versions (id, tenant_id, quote_id, version, total, snapshot, created, accepted_at, accepted_by, accepted_ip)
   SELECT ?1, ?2, ?3, COALESCE((SELECT MAX(version) FROM quote_versions WHERE tenant_id = ?2 AND quote_id = ?3), 0) + 1, ?4, ?5, ?6, ?7, ?8, ?9`
).bind(uid(), tenantId, quoteId, round2(num(q.total)), snapshotOf(q, c), t, acc.accepted_at ?? null, acc.accepted_by ?? null, acc.accepted_ip ?? null);

// Nabídky sdílené dřív, než verze vznikly: první verze je přesně to, co má zákazník na odkazu teď.
export async function ensureVersion(env, tenantId, quoteId, { q, c }) {
  const have = await latestVersion(env, tenantId, quoteId);
  if (have) return have;
  try { await insert(env, tenantId, quoteId, q, c, q.accepted_at || q.sent_at || q.updated || now(), q).run(); } catch (e) { if (!/UNIQUE/i.test(String(e && e.message))) throw e; }
  return latestVersion(env, tenantId, quoteId);
}

// Zveřejní současný stav jako novou verzi. Beze změny nic nevzniká. Dřívější přijetí zůstane u své verze
// v historii a nabídka znovu čeká na zákazníka.
export async function publishVersion(env, tenantId, quoteId, { q, c }) {
  assertSendable(q);
  const last = await latestVersion(env, tenantId, quoteId);
  if (last && last.snapshot === snapshotOf(q, c)) return last;
  if (last && q.invoice_no) throw new HttpError(409, `K nabídce je vystavená faktura ${q.invoice_no}, novou verzi už zveřejnit nejde.`);
  await env.DB.batch([
    insert(env, tenantId, quoteId, q, c, now()),
    env.DB.prepare(`UPDATE quotes SET status = CASE WHEN status = 'prijata' AND accepted_at IS NOT NULL THEN 'odeslana' ELSE status END,
        accepted_at = NULL, accepted_by = NULL, accepted_ip = NULL WHERE id = ?1 AND tenant_id = ?2 AND invoice_no IS NULL`).bind(quoteId, tenantId),
  ]);
  return latestVersion(env, tenantId, quoteId);
}

// Přijetí: platí jen pro poslední verzi, a to tu, kterou měl zákazník na obrazovce. Podmínka je přímo v zápisu,
// aby mezi zobrazením a kliknutím nešla podstrčit jiná cena. Vrací true, když se přijetí zapsalo.
export async function acceptVersion(env, tenantId, quoteId, version, { name, ip }) {
  const t = now();
  const [r] = await env.DB.batch([
    env.DB.prepare(`UPDATE quotes SET status = 'prijata', accepted_at = ?3, accepted_by = ?4, accepted_ip = ?5, updated = ?3
       WHERE id = ?1 AND tenant_id = ?2 AND accepted_at IS NULL AND invoice_no IS NULL AND status IN ('koncept', 'odeslana')
         AND ?6 = (SELECT MAX(version) FROM quote_versions WHERE tenant_id = ?2 AND quote_id = ?1)`).bind(quoteId, tenantId, t, name, ip, version),
    env.DB.prepare(`UPDATE quote_versions SET accepted_at = ?3, accepted_by = ?4, accepted_ip = ?5
       WHERE quote_id = ?1 AND tenant_id = ?2 AND version = ?6 AND accepted_at IS NULL
         AND EXISTS (SELECT 1 FROM quotes WHERE id = ?1 AND tenant_id = ?2 AND accepted_at = ?3 AND accepted_by = ?4)`).bind(quoteId, tenantId, t, name, ip, version),
  ]);
  return r.meta.changes > 0;
}

// Vrátí koncept do podoby dané verze (třeba když ho řemeslník po přijetí rozpracoval).
export async function restoreVersion(env, tenantId, quoteId, version, user) {
  const v = await getVersion(env, tenantId, quoteId, version);
  const s = JSON.parse(v.snapshot);
  const comp = s.q.company_id ? await env.DB.prepare('SELECT id FROM companies WHERE id = ?1 AND tenant_id = ?2').bind(s.q.company_id, tenantId).first() : null;
  if (s.q.company_id && !comp) throw new HttpError(409, 'Firma z této verze už v účtu není, proto ji nejde vrátit.');
  const cols = [...QUOTE.filter((k) => k !== 'number'), 'deposit_type', 'deposit_value'];
  const open = 'EXISTS (SELECT 1 FROM quotes WHERE id = ?1 AND tenant_id = ?2 AND invoice_no IS NULL)';
  const res = await env.DB.batch([
    env.DB.prepare(`UPDATE quotes SET ${cols.map((k, i) => `${k} = ?${i + 4}`).join(', ')}, updated = ?3, rev = rev + 1, editor = NULL,
        edited_at = ?3, edited_by = ?${cols.length + 4}, edited_name = ?${cols.length + 5} WHERE id = ?1 AND tenant_id = ?2 AND invoice_no IS NULL`)
      .bind(quoteId, tenantId, now(), ...cols.map((k) => s.q[k]), user.id, user.name),
    env.DB.prepare(`DELETE FROM quote_lines WHERE quote_id = ?1 AND tenant_id = ?2 AND ${open}`).bind(quoteId, tenantId),
    ...s.lines.map((l, i) => env.DB.prepare(
      `INSERT INTO quote_lines (id, tenant_id, quote_id, position, item_id, kind, name, unit, qty, unit_price) SELECT ?3, ?2, ?1, ?4, NULL, ?5, ?6, ?7, ?8, ?9 WHERE ${open}`
    ).bind(quoteId, tenantId, uid(), i, l.kind, l.name, l.unit, l.qty, l.unit_price)),
  ]);
  if (!res[0].meta.changes) throw new HttpError(409, 'K nabídce je vystavená faktura, vrátit starší verzi už nejde.');
}
