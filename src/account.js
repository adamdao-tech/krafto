// Export všech dat účtu (ZIP) a smazání účtu. tenantId sem předává jen volající ze session (řemeslník)
// nebo z adminové cesty, nikdy z těla požadavku.
import { HttpError, now, dayCz } from './util.js';
import { zipStream } from './zip.js';
import { csv } from './csv.js';

const enc = new TextEncoder();

// Tabulky s daty účtu. Nová tabulka s tenant_id patří i sem (hlídá to tests/account_test.py).
// Pořadí je pořadí mazání: nejdřív to, co na ostatní odkazuje.
export const TENANT_TABLES = ['quote_versions', 'payments', 'expenses', 'quote_lines', 'kit_items', 'kits', 'files', 'ticket_messages', 'tickets', 'quotes', 'price_items', 'ai_usage_members', 'invites', 'member_companies', 'companies', 'email_log', 'subscriptions'];

// ---------- Export ----------

const safe = (s, max = 60) => String(s || '').replace(/[^\p{L}\p{N}._ -]+/gu, '-').replace(/^[.\s]+/, '').slice(0, max) || 'soubor';
const day = (ms) => (ms ? dayCz(ms) : '');

async function* exportFiles(env, tenantId) {
  const rows = {};
  for (const t of [...TENANT_TABLES, 'platform_invoices', 'ai_usage']) {
    const { results } = await env.DB.prepare(`SELECT * FROM ${t} WHERE tenant_id = ?1`).bind(tenantId).all();
    rows[t] = results.map(({ tenant_id, token_hash, ...r }) => r);
  }
  const tenant = await env.DB.prepare('SELECT name, settings, plan, plan_until, trial_until, created FROM tenants WHERE id = ?1').bind(tenantId).first();
  const { results: users } = await env.DB.prepare(
    'SELECT u.email, u.name, u.created, u.last_login FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = ?1').bind(tenantId).all();
  const files = rows.files;
  const no = new Map(rows.quotes.map((q) => [q.id, q.number]));
  yield { name: 'Čtěte.txt', data: enc.encode('Export dat z aplikace Krafto (krafto.cz).\r\n\r\ncenik.csv a nabidky.csv otevřete v Excelu.\r\ndata.json obsahuje všechna data účtu pro převod do jiného programu.\r\nVe složce fotky jsou fotky podle čísla nabídky, ve složce uctenky účtenky k výdajům.\r\n') };
  yield { name: 'cenik.csv', data: csv(['Druh', 'Kategorie', 'Název', 'Jednotka', 'Cena bez DPH', 'Vlastní přirážka %'], rows.price_items.map((i) => [i.kind, i.category, i.name, i.unit, i.price, i.markup])) };
  yield { name: 'nabidky.csv', data: csv(['Číslo', 'Stav', 'Předmět', 'Zákazník', 'E-mail', 'Telefon', 'Adresa', 'Bez DPH', 'DPH', 'Celkem', 'Faktura', 'Vytvořeno'],
    rows.quotes.map((q) => [q.number, q.status, q.title, q.customer_name, q.customer_email, q.customer_phone, q.customer_address, q.subtotal, q.vat, q.total, q.invoice_no, day(q.created)])) };
  yield { name: 'data.json', data: enc.encode(JSON.stringify({
    exportovano: new Date().toISOString(), ucet: tenant, uzivatele: users, ...rows, files: files.map(({ r2_key, ...f }) => f), expenses: rows.expenses.map(({ file_key, ...e }) => e),
  }, null, 1)) };
  let n = 0;
  for (const f of files) {
    const obj = env.FILES ? await env.FILES.get(f.r2_key) : null;
    if (!obj) continue;
    yield { name: `fotky/${safe(f.quote_id ? no.get(f.quote_id) : 'podpora')}/${++n}-${safe(f.name)}`, data: new Uint8Array(await obj.arrayBuffer()) };
  }
  for (const e of rows.expenses) {
    const obj = e.file_key && env.FILES ? await env.FILES.get(e.file_key) : null;
    if (obj) yield { name: `uctenky/${e.spent_on}-${++n}-${safe(e.file_name)}`, data: new Uint8Array(await obj.arrayBuffer()) };
  }
}

export const exportZip = (env, tenantId) => zipStream(exportFiles(env, tenantId));

// ---------- Smazání ----------

// Zaplacené platby bez faktury se smazat nesmí, chyběly by v účetnictví.
export async function unpaidInvoices(env, tenantId) {
  const { results } = await env.DB.prepare(
    `SELECT s.id FROM subscriptions s WHERE s.tenant_id = ?1 AND s.status = 'paid' AND s.amount_czk > 0
        AND NOT EXISTS (SELECT 1 FROM platform_invoices i WHERE i.subscription_id = s.id)`).bind(tenantId).all();
  return results.map((r) => r.id);
}

const PURGE = 'purge:'; // sys_settings: účet je smazaný, zbývá uklidit jeho soubory v R2

// Smaže účet. Zůstanou jen vystavené faktury za předplatné (zákonná povinnost) a součty spotřeby AI bez vazby na účet.
export async function deleteAccount(env, tenantId) {
  if (!/^[\w-]{8,60}$/.test(String(tenantId || ''))) throw new HttpError(404, 'Účet nenalezen.');
  const { results: members } = await env.DB.prepare('SELECT user_id FROM memberships WHERE tenant_id = ?1').bind(tenantId).all();
  const db = (sql, ...a) => env.DB.prepare(sql).bind(...a);
  const users = JSON.stringify(members.map((m) => m.user_id));
  const res = await env.DB.batch([
    // Spotřeba AI dál platí pro denní strop a grafy, jen už nepatří nikomu.
    db(`INSERT INTO ai_usage (tenant_id, day, calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_uusd)
        SELECT 'smazane-ucty', day, calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_uusd FROM ai_usage WHERE tenant_id = ?1
        ON CONFLICT(tenant_id, day) DO UPDATE SET calls = calls + excluded.calls, input_tokens = input_tokens + excluded.input_tokens,
          output_tokens = output_tokens + excluded.output_tokens, cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
          cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens, cost_uusd = cost_uusd + excluded.cost_uusd`, tenantId),
    db('DELETE FROM ai_usage WHERE tenant_id = ?1', tenantId),
    ...TENANT_TABLES.map((t) => db(`DELETE FROM ${t} WHERE tenant_id = ?1`, tenantId)),
    db('DELETE FROM sessions WHERE tenant_id = ?1', tenantId),
    db('DELETE FROM memberships WHERE tenant_id = ?1', tenantId),
    db('DELETE FROM auth_tokens WHERE user_id IN (SELECT value FROM json_each(?1)) AND user_id NOT IN (SELECT user_id FROM memberships)', users),
    db('DELETE FROM sessions WHERE user_id IN (SELECT value FROM json_each(?1)) AND user_id NOT IN (SELECT user_id FROM memberships)', users),
    db('DELETE FROM users WHERE id IN (SELECT value FROM json_each(?1)) AND id NOT IN (SELECT user_id FROM memberships)', users),
    db("INSERT INTO sys_settings (key, value, updated) VALUES (?1, '', ?2) ON CONFLICT(key) DO UPDATE SET updated = ?2", PURGE + tenantId, now()),
    db('DELETE FROM tenants WHERE id = ?1', tenantId),
  ]);
  if (!res[res.length - 1].meta.changes) {
    await db('DELETE FROM sys_settings WHERE key = ?1', PURGE + tenantId).run();
    throw new HttpError(404, 'Účet nenalezen.');
  }
}

// Smaže soubory účtu z R2. Když to spadne uprostřed, dokončí to noční běh (purgePending).
export async function purgeFiles(env, tenantId) {
  if (env.FILES) {
    const prefix = `t/${tenantId}/`;
    for (;;) {
      const { objects } = await env.FILES.list({ prefix, limit: 1000 });
      if (!objects.length) break;
      await env.FILES.delete(objects.map((o) => o.key));
    }
  }
  await env.DB.prepare('DELETE FROM sys_settings WHERE key = ?1').bind(PURGE + tenantId).run();
}

export async function purgePending(env) {
  const { results } = await env.DB.prepare("SELECT key FROM sys_settings WHERE key LIKE 'purge:%' LIMIT 20").all();
  for (const r of results) {
    const id = r.key.slice(PURGE.length);
    // Pojistka: soubory živého účtu se nikdy nemažou.
    if (await env.DB.prepare('SELECT 1 FROM tenants WHERE id = ?1').bind(id).first()) continue;
    await purgeFiles(env, id);
  }
}
