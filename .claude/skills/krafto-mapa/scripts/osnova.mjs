// Osnova velkých souborů Krafta podle nadpisů „// ---------- Název ----------“, vždy z aktuálního kódu.
//   node .claude/skills/krafto-mapa/scripts/osnova.mjs                 oddíly a rozsahy řádků
//   node .claude/skills/krafto-mapa/scripts/osnova.mjs faktur          oddíly, funkce a API cesty, které slovo obsahují
import { readFileSync } from 'node:fs';

const ROOT = new URL('../../../../', import.meta.url);
const FILES = ['src/worker.js', 'public/app.js', 'src/ai.js', 'src/plans.js', 'src/pdf.js'];
const fold = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const q = fold(process.argv.slice(2).join(' ').trim());

const NAME = [
  /^route\('(\w+)', '([^']+)'/,
  /^(?:export )?(?:async )?function\*? (\w+)/,
  /^(?:export )?const (\w+) = (?:async )?(?:\([^)]*\)|\w+) =>/,
  /^(?:export )?const (\w+) = [[{]/,
];

let found = 0;
for (const file of FILES) {
  const lines = readFileSync(new URL(file, ROOT), 'utf8').trimEnd().split('\n');
  const secs = [{ title: 'Začátek souboru', from: 1, names: [] }];
  lines.forEach((l, i) => {
    const h = /^\/\/ -{5,} (.+?) -{5,}/.exec(l);
    if (h) { secs.at(-1).to = i; secs.push({ title: h[1], from: i + 1, names: [] }); return; }
    for (const re of NAME) {
      const m = re.exec(l);
      if (m) { secs.at(-1).names.push([i + 1, m[2] ? `${m[1]} ${m[2]}` : m[1]]); break; }
    }
  });
  secs.at(-1).to = lines.length;

  const out = [];
  for (const s of secs) {
    if (!q) { out.push(`  ${s.from}–${s.to}  ${s.title}`); continue; }
    const whole = fold(s.title).includes(q);
    const names = whole ? s.names : s.names.filter(([, n]) => fold(n).includes(q));
    if (!whole && !names.length) continue;
    out.push(`  ${s.from}–${s.to}  ${s.title}`, ...names.map(([n, t]) => `      ${n}  ${t}`));
  }
  if (out.length) { found += out.length; console.log(`${file} (${lines.length} řádků)\n${out.join('\n')}`); }
}
if (q && !found) console.log(`„${process.argv.slice(2).join(' ')}“ není v názvech oddílů, funkcí ani cest. Zkuste kratší kmen slova nebo grep v src/ a public/.`);
