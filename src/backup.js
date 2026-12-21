// Zálohy databáze do R2: každou noc se přepíše denní záloha, týdenní se obnoví, když je starší než 7 dní.
// V R2 tak leží vždy jedna záloha nejvýš den stará a jedna nejvýš týden stará. Navíc má D1 vlastní
// obnovu k libovolnému okamžiku za posledních 30 dní (Time Travel), tyhle zálohy jsou pojistka mimo D1.
//
// Záloha je SQL (schéma + data), gzip. Obnova do nové databáze:
//   gunzip denni.sql.gz && npx wrangler d1 execute <nová-db> --remote --file denni.sql
// Klíče sys/backup/* se přes API nikdy nevydávají (soubory zákazníků se čtou jen podle r2_key z tabulky files).
import { sendMail, mailReady, escHtml } from './mail.js';

export const BACKUP_KEYS = { daily: 'sys/backup/denni.sql.gz', weekly: 'sys/backup/tydenni.sql.gz' };
const SKIP_DATA = new Set(['login_attempts']); // krátkodobé počítadlo pokusů, nemá smysl ho obnovovat
const FIRST = ['users', 'tenants']; // tabulky, na které ostatní odkazují, jdou první

const q = (name) => `"${String(name).replace(/"/g, '""')}"`;
function sqlValue(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
    const b = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    return `X'${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}'`;
  }
  if (Array.isArray(v)) return sqlValue(new Uint8Array(v));
  return `'${String(v).replace(/'/g, "''")}'`;
}

export async function dumpDb(env) {
  const { results: tables } = await env.DB.prepare(
    "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND sql IS NOT NULL"
  ).all();
  tables.sort((a, b) => (FIRST.includes(b.name) - FIRST.includes(a.name)) || FIRST.indexOf(a.name) - FIRST.indexOf(b.name) || a.name.localeCompare(b.name));
  const { results: indexes } = await env.DB.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%'"
  ).all();
  const out = [`-- Záloha Krafto ${new Date().toISOString()}`, 'PRAGMA defer_foreign_keys = true;'];
  let rows = 0;
  for (const t of tables) {
    out.push(`${t.sql};`);
    if (SKIP_DATA.has(t.name)) continue;
    for (let offset = 0; ; offset += 500) {
      const { results } = await env.DB.prepare(`SELECT * FROM ${q(t.name)} LIMIT 500 OFFSET ?1`).bind(offset).all();
      if (!results.length) break;
      const cols = Object.keys(results[0]).map(q).join(', ');
      for (const r of results) out.push(`INSERT INTO ${q(t.name)} (${cols}) VALUES (${Object.values(r).map(sqlValue).join(', ')});`);
      rows += results.length;
      if (results.length < 500) break;
    }
  }
  for (const i of indexes) out.push(`${i.sql};`);
  return { sql: out.join('\n') + '\n', tables: tables.length, rows };
}

async function gzip(text) {
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
}

// Velikost databáze vrací D1 v metadatech každého dotazu.
export async function dbSize(env) {
  const r = await env.DB.prepare('SELECT 1').run();
  return (r.meta && (r.meta.size_after ?? r.meta.db_size)) || null;
}

export async function runBackup(env, force = false) {
  const t0 = Date.now();
  const { sql, tables, rows } = await dumpDb(env);
  const body = await gzip(sql);
  const meta = { created: new Date().toISOString(), tables: String(tables), rows: String(rows), sqlBytes: String(new TextEncoder().encode(sql).length), dbBytes: String((await dbSize(env)) || '') };
  await env.FILES.put(BACKUP_KEYS.daily, body, { httpMetadata: { contentType: 'application/gzip' }, customMetadata: meta });
  const weekly = await env.FILES.head(BACKUP_KEYS.weekly);
  let weeklyDone = false;
  // 6 dní a 20 hodin: noční běh se může o pár minut posunout, týdenní záloha se má obnovit každý 7. den.
  if (force || !weekly || Date.now() - weekly.uploaded.getTime() > 6 * 86400000 + 20 * 3600000) {
    await env.FILES.put(BACKUP_KEYS.weekly, body, { httpMetadata: { contentType: 'application/gzip' }, customMetadata: meta });
    weeklyDone = true;
  }
  return { ...meta, gzBytes: body.byteLength, weekly: weeklyDone, ms: Date.now() - t0 };
}

export async function backupList(env) {
  const out = [];
  for (const [kind, key] of Object.entries(BACKUP_KEYS)) {
    const o = await env.FILES.head(key);
    out.push(o ? { kind, key, size: o.size, uploaded: o.uploaded.getTime(), meta: o.customMetadata || {} } : { kind, key, size: null });
  }
  return out;
}

// Noční běh z cronu. Když záloha selže, správce dostane e-mail.
export async function scheduledBackup(env) {
  try {
    return await runBackup(env);
  } catch (e) {
    console.error('backup', e);
    if (mailReady(env)) {
      const to = String(env.ALERT_EMAIL || 'kontakt@krafto.cz').trim();
      await sendMail(env, { to: [to], fromName: 'Krafto', subject: 'Krafto: noční záloha databáze selhala',
        html: `<p>Noční záloha databáze do R2 selhala: ${escHtml(e && e.message)}</p><p>Zálohu můžete spustit ručně v adminu v části Stav služby.</p>`,
        text: `Noční záloha databáze do R2 selhala: ${e && e.message}` }).catch(() => {});
    }
    throw e;
  }
}
