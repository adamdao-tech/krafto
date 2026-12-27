// Zálohy databáze do R2: každou noc se přepíše denní záloha, týdenní se obnoví, když je starší než 7 dní.
// V R2 tak leží vždy jedna záloha nejvýš den stará a jedna nejvýš týden stará. Navíc má D1 vlastní
// obnovu k libovolnému okamžiku za posledních 30 dní (Time Travel), tyhle zálohy jsou pojistka mimo D1.
//
// Záloha je SQL, gzip: nejdřív všechny tabulky, pak data (odkazované tabulky první), nakonec indexy.
// D1 hlídá cizí klíče, v jiném pořadí by obnova skončila chybou. Obnova do nové databáze:
//   gunzip denni.sql.gz && npx wrangler d1 execute <nová-db> --remote --file denni.sql
// Klíče sys/backup/* se přes API nikdy nevydávají (soubory zákazníků se čtou jen podle r2_key z tabulky files).
import { sendMail, mailReady, escHtml } from './mail.js';

export const BACKUP_KEYS = { daily: 'sys/backup/denni.sql.gz', weekly: 'sys/backup/tydenni.sql.gz' };
const TMP_KEY = 'sys/backup/rozpracovana.sql.gz';
const SKIP_DATA = new Set(['login_attempts']); // krátkodobé počítadlo pokusů, nemá smysl ho obnovovat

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

// Seřadí tabulky tak, aby data odkazované tabulky byla v záloze dřív než data, která na ni odkazují.
export function parentsFirst(tables) {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const out = new Set();
  const add = (t, path) => {
    if (!t || out.has(t) || path.includes(t)) return;
    for (const m of t.sql.matchAll(/REFERENCES\s+["'`[]?(\w+)/gi)) add(byName.get(m[1]), [...path, t]);
    out.add(t);
  };
  for (const t of [...tables].sort((a, b) => a.name.localeCompare(b.name))) add(t, []);
  return [...out];
}

// SQL záloha po kouscích, aby v paměti (Worker má 128 MB) nikdy neležela celá databáze.
const PAGE_BYTES = 2 * 1024 * 1024; // kolik SQL zhruba vyjde z jedné stránky dat
const PAGE_ROWS = 5000;
async function* dumpSql(env, stat) {
  const { results } = await env.DB.prepare(
    "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND sql IS NOT NULL"
  ).all();
  const tables = parentsFirst(results);
  const { results: indexes } = await env.DB.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%'"
  ).all();
  stat.tables = tables.length;
  yield `-- Záloha Krafto ${new Date().toISOString()}\nPRAGMA defer_foreign_keys = true;\n`;
  for (const t of tables) yield `${t.sql};\n`;
  for (const t of tables) {
    if (SKIP_DATA.has(t.name)) continue;
    // Stránkuje se podle rowid: OFFSET by u velkých tabulek četl všechny předchozí řádky znovu.
    let last = null, limit = 200;
    for (;;) {
      const { results } = await env.DB.prepare(`SELECT rowid AS _rid, * FROM ${q(t.name)} ${last === null ? '' : 'WHERE rowid > ?2 '}ORDER BY rowid LIMIT ?1`)
        .bind(...(last === null ? [limit] : [limit, last])).all();
      if (!results.length) break;
      last = results[results.length - 1]._rid;
      const names = Object.keys(results[0]).filter((c) => c !== '_rid');
      const head = `INSERT INTO ${q(t.name)} (${names.map(q).join(', ')}) VALUES (`;
      const text = results.map((r) => `${head}${names.map((c) => sqlValue(r[c])).join(', ')});\n`).join('');
      stat.rows += results.length;
      yield text;
      if (results.length < limit) break;
      limit = Math.max(20, Math.min(PAGE_ROWS, Math.floor(PAGE_BYTES / (text.length / results.length))));
    }
  }
  for (const i of indexes) yield `${i.sql};\n`;
}

const PART = 8 * 1024 * 1024; // R2 chce všechny části kromě poslední stejně velké a aspoň 5 MB

// Zabalí SQL a průběžně ho posílá do R2 po částech. Rozepsaná záloha nikdy nepřepíše tu poslední dobrou.
async function uploadDump(env, key, stat) {
  const up = await env.FILES.createMultipartUpload(key, { httpMetadata: { contentType: 'application/gzip' } });
  try {
    const gz = new CompressionStream('gzip');
    const writer = gz.writable.getWriter();
    const enc = new TextEncoder();
    const feed = (async () => {
      try {
        for await (const text of dumpSql(env, stat)) {
          const bytes = enc.encode(text);
          stat.sqlBytes += bytes.length;
          await writer.write(bytes);
        }
        await writer.close();
      } catch (e) {
        await writer.abort(e).catch(() => {});
        throw e;
      }
    })();
    feed.catch(() => {}); // chyba se vyhodí níž u await feed
    const parts = [];
    let buf = new Uint8Array(PART), used = 0;
    const flush = async () => { parts.push(await up.uploadPart(parts.length + 1, buf.slice(0, used))); used = 0; };
    const reader = gz.readable.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        stat.gzBytes += value.length;
        for (let i = 0; i < value.length;) {
          const n = Math.min(PART - used, value.length - i);
          buf.set(value.subarray(i, i + n), used);
          used += n; i += n;
          if (used === PART) await flush();
        }
      }
    } catch (e) { await feed; throw e; }
    await feed;
    if (used || !parts.length) await flush();
    await up.complete(parts);
  } catch (e) {
    await up.abort().catch(() => {});
    throw e;
  }
}

// Zkopíruje objekt v R2 proudem, tedy bez načtení do paměti.
async function copyObject(env, from, to, customMetadata) {
  const o = await env.FILES.get(from);
  if (!o) throw new Error(`Záloha ${from} v úložišti chybí.`);
  await env.FILES.put(to, o.body, { httpMetadata: { contentType: 'application/gzip' }, customMetadata });
}

// Velikost databáze vrací D1 v metadatech každého dotazu.
export async function dbSize(env) {
  const r = await env.DB.prepare('SELECT 1').run();
  return (r.meta && (r.meta.size_after ?? r.meta.db_size)) || null;
}

export async function runBackup(env, force = false) {
  const t0 = Date.now();
  const stat = { tables: 0, rows: 0, sqlBytes: 0, gzBytes: 0 };
  // Nejdřív vedle, teprve hotová a celá záloha nahradí tu předchozí.
  await uploadDump(env, TMP_KEY, stat);
  const meta = { created: new Date().toISOString(), tables: String(stat.tables), rows: String(stat.rows), sqlBytes: String(stat.sqlBytes), dbBytes: String((await dbSize(env)) || '') };
  await copyObject(env, TMP_KEY, BACKUP_KEYS.daily, meta);
  const weekly = await env.FILES.head(BACKUP_KEYS.weekly);
  let weeklyDone = false;
  // 6 dní a 20 hodin: noční běh se může o pár minut posunout, týdenní záloha se má obnovit každý 7. den.
  if (force || !weekly || Date.now() - weekly.uploaded.getTime() > 6 * 86400000 + 20 * 3600000) {
    await copyObject(env, TMP_KEY, BACKUP_KEYS.weekly, meta);
    weeklyDone = true;
  }
  await env.FILES.delete(TMP_KEY);
  return { ...meta, gzBytes: stat.gzBytes, weekly: weeklyDone, ms: Date.now() - t0 };
}

export async function backupList(env) {
  const out = [];
  for (const [kind, key] of Object.entries(BACKUP_KEYS)) {
    const o = await env.FILES.head(key);
    out.push(o ? { kind, key, size: o.size, uploaded: o.uploaded.getTime(), meta: o.customMetadata || {} } : { kind, key, size: null });
  }
  return out;
}

async function backupMail(env, text) {
  if (!mailReady(env)) return;
  const to = String(env.ALERT_EMAIL || 'kontakt@krafto.cz').trim();
  const more = 'Zálohu můžete spustit ručně v adminu v části Stav služby.';
  await sendMail(env, { to: [to], fromName: 'Krafto', subject: 'Krafto: noční záloha databáze selhala',
    html: `<p>${escHtml(text)}</p><p>${more}</p>`, text: `${text}\n${more}` }).catch(() => {});
}

// Noční běh z cronu. Když záloha selže, správce dostane e-mail.
export async function scheduledBackup(env) {
  try {
    return await runBackup(env);
  } catch (e) {
    console.error('backup', e);
    await backupMail(env, `Noční záloha databáze do R2 selhala: ${e && e.message}`);
    throw e;
  }
}

// Ranní kontrola. Když Cloudflare zálohu v noci ukončí (paměť, čas), chyba se nezachytí a e-mail výš neodejde.
export async function checkBackupAge(env) {
  const o = await env.FILES.head(BACKUP_KEYS.daily);
  const hours = o ? Math.round((Date.now() - o.uploaded.getTime()) / 3600000) : null;
  if (o && hours <= 26) return true;
  await backupMail(env, o ? `Poslední záloha databáze je stará ${hours} hodin.` : 'Záloha databáze v úložišti chybí.');
  return false;
}
