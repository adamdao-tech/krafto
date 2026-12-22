// Hledání v ceníku řemeslníka. Velký ceník se AI neposílá celý: levný model nejdřív sepíše, co je na zakázku potřeba,
// tady se ke každé věci prohledá celý ceník a hlavní model dostane jen odpovídající položky.
import { num } from './util.js';

export const foldCz = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
// Jednotky bm a m, m² a m2 nebo hod a h jsou pro porovnání stejné.
const unitKey = (u) => foldCz(u).replace(/[\s.]/g, '').replace('²', '2').replace('³', '3').replace(/^bm$/, 'm').replace(/^hod$/, 'h');

// „Panel 2500×1530 RAL7016“ → panel, 2500, 1530, ral, 7016 (rozměry a kódy se rozdělí, 2,5 zůstane jedno číslo).
export function tokens(t) {
  return foldCz(t).replace(/(\d),(\d)/g, '$1.$2').replace(/(\d)\s*[x×*]\s*(?=\d)/g, '$1 ')
    .replace(/([a-z])(?=\d)/g, '$1 ').replace(/(\d)(?=[a-z])/g, '$1 ')
    .split(/[^a-z0-9.]+/).map((w) => w.replace(/^\.+|\.+$/g, '')).filter((w) => w && (/\d/.test(w) || w.length >= 2));
}
const isNum = (w) => /^\d/.test(w);
// Slovo bez koncovky: sloupky/sloupek → sloup, desky/deska → desk.
const stem = (w) => (w.length >= 7 ? w.slice(0, -2) : w.length >= 4 ? w.slice(0, -1) : w);

// Shoda čísla: přesně 1, stejný rozměr v cm a mm 1, blízký rozměr (150 cm a 1530 mm) 0,6.
function numHit(q, t) {
  if (q === t) return 1;
  const a = Number(q), b = Number(t);
  if (!(a > 0 && b > 0) || Math.max(a, b) < 100) return 0;
  const r = Math.min(...[a / b, (a * 10) / b, a / (b * 10)].map((x) => Math.abs(x - 1)));
  return r < 0.001 ? 1 : r <= 0.04 ? 0.6 : 0;
}

export function buildIndex(items) {
  const df = new Map();
  const docs = items.map((it) => {
    const name = [...new Set(tokens(it.name))], cat = [...new Set(tokens(it.category))].filter((w) => !name.includes(w));
    for (const w of new Set([...name, ...cat].map((x) => (isNum(x) ? x : stem(x))))) df.set(w, (df.get(w) || 0) + 1);
    return { it, name, cat };
  });
  return { docs, idf: (w) => Math.log(1 + items.length / (1 + (df.get(isNum(w) ? w : stem(w)) || 0))) };
}

const best = (list, w, s) => {
  let m = 0;
  for (const t of list) { const h = isNum(w) ? (isNum(t) ? numHit(w, t) : 0) : t.startsWith(s) ? 1 : 0; if (h > m) m = h; if (m === 1) break; }
  return m;
};

// Položky seřazené podle toho, jakou část hledané fráze pokrývají (vzácnější slova váží víc). Aspoň jedno slovo musí sedět, čísla nestačí.
export function search(index, phrases, limit) {
  const qs = phrases.map((p) => [...new Set(tokens(p))].map((w) => ({ w, s: stem(w), v: Math.max(0.3, index.idf(w)) }))).filter((q) => q.some((x) => !isNum(x.w)));
  const out = [];
  index.docs.forEach((d, i) => {
    let top = 0;
    for (const q of qs) {
      let hit = 0, all = 0, word = false;
      q.forEach((x) => {
        const n = best(d.name, x.w, x.s), h = n || 0.5 * best(d.cat, x.w, x.s);
        hit += h * x.v; all += x.v;
        if (h && !isNum(x.w)) word = true;
      });
      if (word && hit / all > top) top = hit / all;
    }
    if (top >= 0.3) out.push({ i, sc: top + 0.5 / (4 + d.name.length) });
  });
  return out.sort((a, b) => b.sc - a.sc || a.i - b.i).slice(0, limit).map((x) => x.i);
}

// needs = [{ what, search: [fráze…] }]. Výsledky se berou střídavě (první nejlepší pro každou potřebu), aby se nic nevytlačilo.
export function pickCatalog(all, text, needs, max) {
  if (all.length <= max) return all;
  const index = buildIndex(all), chosen = new Set();
  const lists = needs.map((n) => search(index, [n.what, ...n.search], 14));
  lists.push(search(index, String(text || '').split(/[,.;\n]+/).filter((x) => x.trim()), 20));
  const take = (cap) => { for (let r = 0; r < 20; r++) for (const l of lists) if (chosen.size < cap && l[r] != null) chosen.add(l[r]); };
  // Práce, beton a doprava rozhodují o ceně a bývá jich málo: když se vejdou do třetiny výběru, jdou tam všechny.
  const small = all.map((it, i) => (it.kind !== 'material' ? i : -1)).filter((i) => i >= 0);
  if (small.length <= max / 3) small.forEach((i) => chosen.add(i));
  take(max);
  return [...chosen].sort((a, b) => a - b).map((i) => all[i]);
}

// Přehled celého ceníku pro první krok: kategorie s počtem a pár ukázkami, ať model ví, jak řemeslník položky pojmenovává.
export function overview(all) {
  const m = new Map();
  for (const i of all) { const k = i.category || 'Bez kategorie'; if (!m.has(k)) m.set(k, []); m.get(k).push(i.name); }
  return [...m].slice(0, 150).map(([k, n]) => `${k.slice(0, 80)} (${n.length}): ${[0, 0.4, 0.8].map((f) => n[Math.floor(f * n.length)]).filter((x, i, a) => a.indexOf(x) === i).map((x) => x.slice(0, 80)).join(' | ')}`).join('\n');
}

// Položka, kterou AI nenašla: přiřadí se jen tehdy, když je to zjevně totéž. Sedět musí jednotka i hlavní (první) slovo,
// jinak by se z příchytek panelu staly panely. Lepší nechat cenu 0 Kč s upozorněním než dát špatnou.
export function matchByName(all, name, unit) {
  const words = [...new Set(tokens(name))].filter((w) => isNum(w) || w.length >= 3);
  const head = words.find((w) => !isNum(w));
  if (!head || words.length < 2) return null;
  let top = null, topSc = 0;
  for (const it of all) {
    if (!(num(it.price) > 0) || unitKey(it.unit) !== unitKey(unit)) continue;
    const t = [...new Set(tokens(it.name))].filter((w) => isNum(w) || w.length >= 3);
    if (!best(t, head, stem(head))) continue;
    const hits = words.filter((w) => best(t, w, stem(w)) === 1).length;
    const covered = t.length >= 2 && t.every((w) => best(words, w, stem(w)) === 1); // celý název z ceníku je v názvu od AI
    // Jiný rozměr nebo barva (číslo v ceníku, které AI neuvedla jinak) znamená jinou položku.
    if (t.some(isNum) && words.some(isNum) && !words.filter(isNum).every((w) => best(t, w, w) === 1)) continue;
    const sc = hits / words.length;
    if (hits >= 2 && (sc > 0.6 || covered) && sc > topSc) { top = it; topSc = sc; }
  }
  return top;
}
