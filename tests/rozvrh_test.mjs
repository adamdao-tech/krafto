// Výpočet změny tarifu uprostřed období (src/schedule.js). Spouští ho tests/tarif_test.py, jde i samostatně: node tests/rozvrh_test.mjs
import { schedule, changeOptions, remaining, planAt, daysBetween, plusDays } from '../src/schedule.js';
import { PRICES } from '../src/plans.js';
const D = '2027-03-10';
const ok = (c, t) => console.log(`${c ? 'OK  ' : 'FAIL'} ${t}`);
const row = (segments, i = 0) => ({ plan: segments[i].plan, plan_until: segments[i].to, plan_segments: JSON.stringify(segments) });
const show = (s) => s.map((x) => `${x.plan} ${x.from}..${x.to}`).join(' | ');
const buy = (plan, months) => ({ plan, months, amount: PRICES[plan][months] });

// Roční Start koupený 10. 1. 2027 za 2 390 Kč, 10. 3. přichází Profi na měsíc.
const start = { plan: 'start', from: '2027-01-10', to: '2028-01-10', czk: 2390 };
const rest = remaining(row([start]), [], D);
ok(rest[0].days === 306 && Math.abs(rest[0].czk - 2390 * 306 / 365) < 0.01, `zbytek Startu ${rest[0].days} dní za ${rest[0].czk.toFixed(2)} Kč`);
let r = schedule(rest, buy('profi', 1), 'keep', D);
ok(show(r.segments) === `profi 2027-03-10..2027-04-10 | start 2027-04-10..${plusDays('2027-04-10', 306)}`, `pozastavení: ${show(r.segments)}`);
r = schedule(rest, buy('profi', 1), 'convert', D);
const extra = Math.ceil(2390 * 306 / 365 * 31 / 449);
ok(r.creditDays === extra && r.segments.length === 1 && r.segments[0].to === plusDays('2027-04-10', extra), `přepočet: ${extra} dní Profi navíc, do ${r.segments[0].to}`);
ok(r.to === '2027-04-10', 'na faktuře je jen koupené období');

// Přechod na nižší tarif: nejdřív doběhne Tým, nebo se hned přepočítá na delší Start.
const tym = remaining(row([{ plan: 'tym', from: '2027-03-10', to: '2027-04-10', czk: 849 }]), [], D);
r = schedule(tym, buy('start', 1), 'keep', D);
ok(show(r.segments) === 'tym 2027-03-10..2027-04-10 | start 2027-04-10..2027-05-10' && r.from === '2027-04-10', `nižší tarif naváže: ${show(r.segments)}`);
r = schedule(tym, buy('start', 1), 'convert', D);
ok(r.creditDays === Math.ceil(849 * 31 / 249), `Tým za 849 Kč = ${r.creditDays} dní Startu`);

// Stejný tarif se jen prodlouží a nic se nenabízí.
r = schedule(rest, buy('start', 1), 'convert', D);
ok(show(r.segments) === 'start 2027-03-10..2028-02-10' && changeOptions(rest, buy('start', 1), D) === null, 'stejný tarif se prodlouží o kalendářní měsíc');
ok(changeOptions([], buy('profi', 1), D) === null, 'bez zbytku se nic nenabízí');

// Tři tarify za sebou: vždy od nejlepšího, prodloužení se spojí.
let segs = schedule(schedule(rest, buy('profi', 1), 'keep', D).segments.map((s) => ({ plan: s.plan, days: daysBetween(s.from, s.to), czk: s.czk })), buy('tym', 1), 'keep', D).segments;
ok(show(segs).startsWith('tym 2027-03-10..2027-04-10 | profi 2027-04-10..') && segs[2].plan === 'start', `tři tarify: ${show(segs)}`);
const again = schedule(remaining(row(segs), [], D), buy('profi', 3), 'keep', D).segments;
ok(again.map((s) => s.plan).join() === 'tym,profi,start', 'dokoupené Profi se připojí k Profi');

// Den po dni: co platí a kdy.
const two = [{ plan: 'profi', from: D, to: '2027-04-10', czk: 449 }, { plan: 'start', from: '2027-04-10', to: '2027-05-10', czk: 200 }];
ok(planAt(row(two), '2027-04-10').plan === 'profi' && planAt(row(two), '2027-04-11').plan === 'start' && planAt(row(two), '2027-04-11').next.length === 0, 'přechod proběhne den po konci Profi');
ok(planAt(row(two), '2027-05-11').until < '2027-05-11', 'po konci všeho tarif skončí');
ok(planAt({ ...row(two), plan: 'tester', plan_until: null }, '2027-04-11').plan === 'tester', 'tarif nastavený správcem má přednost před starým rozvrhem');

// Neznámá hodnota: přepočet se nenabídne, pozastavení ano.
const manual = remaining({ plan: 'start', plan_until: '2027-06-10' }, [], D);
ok(manual[0].czk === null && changeOptions(manual, buy('profi', 1), D).convert === null && changeOptions(manual, buy('profi', 1), D).keep.length === 2, 'tarif bez známé platby jde jen pozastavit');
const legacy = remaining({ plan: 'start', plan_until: '2027-06-10' }, [{ plan: 'start', amount_czk: 709, period_from: '2027-01-10', period_to: '2027-04-10' }, { plan: 'start', amount_czk: 498, period_from: '2027-04-10', period_to: '2027-06-10' }], D);
ok(Math.abs(legacy[0].czk - (709 * 31 / 90 + 498)) < 0.01, `starší účet: hodnota z jeho plateb ${legacy[0].czk.toFixed(2)} Kč`);

// Nikdo neztratí ani nevydělá: tisíce náhodných změn za sebou. Hodnota po nákupu = hodnota zbytku + zaplaceno
// a přepočtem se získá vždy méně než jeden den nového tarifu.
let seed = 7; const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
let bad = 0, maxGain = 0, n = 0;
for (let k = 0; k < 400; k++) {
  let list = null, day = D;
  for (let i = 0; i < 8; i++) {
    const before = list ? remaining(row(list, list.findIndex((s) => s.to >= day)), [], day) : [];
    const o = buy(['start', 'profi', 'tym'][rnd(3)], [1, 3, 6, 12][rnd(4)]), mode = rnd(2) ? 'convert' : 'keep';
    const res = schedule(before, o, mode, day) || schedule(before, o, 'keep', day);
    const val = (l) => l.reduce((s, x) => s + x.czk, 0), days = (l) => l.reduce((s, x) => s + (x.days ?? daysBetween(x.from, x.to)), 0);
    n++;
    if (Math.abs(val(res.segments) - val(before) - o.amount) > 0.05) bad++;
    if (res.creditDays === undefined && days(res.segments) - days(before) !== daysBetween(res.from, res.to)) bad++;
    if (res.creditDays !== undefined) { const gain = res.creditDays - res.credit * daysBetween(res.from, res.to) / o.amount; maxGain = Math.max(maxGain, gain); if (gain < -0.001 || gain >= 1) bad++; }
    if (res.segments.some((s, j) => daysBetween(s.from, s.to) <= 0 || (j && s.from !== res.segments[j - 1].to))) bad++;
    list = res.segments; day = plusDays(day, rnd(60));
    if (list.at(-1).to <= day) break;
  }
}
ok(bad === 0, `${n} náhodných změn: peníze i dny sedí, zaokrouhlení dá nejvýš ${maxGain.toFixed(2)} dne`);
