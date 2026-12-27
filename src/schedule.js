// Rozvrh zaplaceného času účtu a změna tarifu uprostřed období. Jen výpočet s dny a korunami, bez databáze.
// Úsek: { plan, from, to, czk }. Dny se počítají jako rozdíl to − from, czk je zaplacená hodnota úseku.
import { today } from './util.js';

const DAY = 86400000;
const at = (iso) => Date.parse(`${iso}T12:00:00Z`);
const RANK = { start: 1, profi: 2, tym: 3 };
const czk2 = (n) => (n == null ? null : Math.round(n * 100) / 100);

export const daysBetween = (a, b) => Math.round((at(b) - at(a)) / DAY);
export const plusDays = (iso, n) => new Date(at(iso) + n * DAY).toISOString().slice(0, 10);
export function addMonths(iso, months) {
  const d = new Date(at(iso));
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + months);
  if (d.getUTCDate() < day) d.setUTCDate(0); // 31. 1. + 1 měsíc = 28./29. 2.
  return d.toISOString().slice(0, 10);
}

// Uložený rozvrh. Platí, jen když v něm je úsek odpovídající plan a plan_until; když je mezitím změnil správce, zahodí se.
export function readSegments(row) {
  let list;
  try { list = JSON.parse(row.plan_segments || 'null'); } catch { return null; }
  if (!Array.isArray(list) || !list.some((s) => s.plan === row.plan && s.to === row.plan_until)) return null;
  return list;
}

// Co platí v daný den: úsek, který ještě neskončil, a co přijde po něm.
export function planAt(row, day = today()) {
  const list = readSegments(row);
  const i = list ? list.findIndex((s) => s.to >= day) : -1;
  if (i < 0) return { plan: row.plan, until: row.plan_until || null, next: [] };
  return { plan: list[i].plan, until: list[i].to, next: list.slice(i + 1).map(({ plan, from, to }) => ({ plan, from, to })) };
}

// Zbývající zaplacený čas od daného dne s poměrnou hodnotou. U účtů bez rozvrhu se hodnota dopočítá z jejich plateb.
export function remaining(row, paid, day = today()) {
  const cut = (s) => {
    const from = s.from > day ? s.from : day, days = daysBetween(from, s.to), all = daysBetween(s.from, s.to);
    return { plan: s.plan, days, czk: s.czk == null || all <= 0 ? null : s.czk * days / all };
  };
  const list = readSegments(row);
  if (list) return list.filter((s) => s.to > day).map(cut);
  if (!RANK[row.plan] || !row.plan_until || row.plan_until <= day) return [];
  const days = daysBetween(day, row.plan_until);
  const parts = (paid || []).filter((p) => p.plan === row.plan && p.period_from && p.period_to > day && p.period_to <= row.plan_until)
    .map((p) => cut({ plan: p.plan, from: p.period_from, to: p.period_to, czk: p.amount_czk }));
  const known = parts.reduce((n, p) => n + p.days, 0) === days;
  return [{ plan: row.plan, days, czk: known ? parts.reduce((n, p) => n + p.czk, 0) : null }];
}

// Nový rozvrh po zaplacení. order = { plan, months, amount }.
// keep: lepší tarif jede první, levnější se pozastaví a doběhne potom. Stejný tarif se prodlouží.
// convert: hodnota zbytku se vydělí denní cenou nového tarifu a zaokrouhlí na celý den nahoru.
// Vrací null, když přepočet nejde (neznámá nebo nulová hodnota zbytku, nákup za 0 Kč).
export function schedule(rest, order, mode, day = today()) {
  const other = rest.filter((s) => s.plan !== order.plan), same = rest.filter((s) => s.plan === order.plan);
  if (mode === 'convert' && other.length) {
    const credit = other.some((s) => s.czk == null) ? 0 : other.reduce((n, s) => n + s.czk, 0);
    if (!(credit > 0) || !(order.amount > 0)) return null;
    const to = addMonths(day, order.months), bought = daysBetween(day, to);
    const extra = Math.ceil(credit * bought / order.amount - 1e-9), kept = same.reduce((n, s) => n + s.days, 0);
    const value = same.some((s) => s.czk == null) ? null : order.amount + credit + same.reduce((n, s) => n + s.czk, 0);
    return { segments: [{ plan: order.plan, from: day, to: plusDays(to, extra + kept), czk: czk2(value) }], from: day, to, credit: czk2(credit), creditDays: extra };
  }
  const list = [...rest, { ...order, fresh: true }].map((s, i) => ({ ...s, i })).sort((a, b) => RANK[b.plan] - RANK[a.plan] || a.i - b.i);
  const segments = [];
  let cursor = day, from = day, to = day;
  for (const s of list) {
    const end = s.fresh ? addMonths(cursor, s.months) : plusDays(cursor, s.days);
    if (s.fresh) { from = cursor; to = end; }
    const czk = s.fresh ? s.amount : s.czk, last = segments.at(-1);
    if (last && last.plan === s.plan) { last.to = end; last.czk = last.czk == null || czk == null ? null : czk2(last.czk + czk); }
    else segments.push({ plan: s.plan, from: cursor, to: end, czk: czk2(czk) });
    cursor = end;
  }
  return { segments, from, to };
}

// Obě možnosti pro obrazovku Předplatné. null = není co řešit (žádný zbytek jiného tarifu).
export function changeOptions(rest, order, day = today()) {
  const other = rest.filter((s) => s.plan !== order.plan);
  if (!other.length) return null;
  const c = schedule(rest, order, 'convert', day);
  return {
    rest: other.map((s) => ({ plan: s.plan, days: s.days, czk: czk2(s.czk) })),
    keep: schedule(rest, order, 'keep', day).segments.map(({ plan, from, to }) => ({ plan, from, to })),
    convert: c && { until: c.segments[0].to, credit: c.credit, creditDays: c.creditDays },
  };
}
