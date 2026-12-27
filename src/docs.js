// Společná pravidla pro dokumenty (nabídka, faktura): záloha, variabilní symbol, QR platba.
// Stejnou logiku má i náhled v public/app.js, změny dělej na obou místech.

// Číslo účtu „prefix-číslo/banka“ → IBAN.
export function czIban(account) {
  const m = /^\s*(?:(\d{1,6})-)?(\d{2,10})\s*\/\s*(\d{4})\s*$/.exec(String(account || ''));
  if (!m) return null;
  const bban = m[3] + (m[1] || '').padStart(6, '0') + m[2].padStart(10, '0');
  const digits = bban + '123500'; // C=12, Z=35, 00
  let r = 0;
  for (const ch of digits) r = (r * 10 + Number(ch)) % 97;
  return `CZ${String(98 - r).padStart(2, '0')}${bban}`;
}

export const ibanOf = (c) => (c && String(c.iban || '').replace(/\s/g, '').toUpperCase()) || (c && czIban(c.bank_account)) || '';

export const vsOf = (number) => String(number || '').replace(/\D/g, '').slice(0, 10);

// ---------- Záloha ----------
// Záloha je samostatné nastavení nabídky (deposit_type, deposit_value). Text platebních podmínek na výpočet nemá vliv.
// Jen nabídky z doby před tímto nastavením (deposit_type NULL) ji dál čtou z textu, aby se hotové doklady samy nezměnily.
export const DEPOSIT_TYPES = ['none', 'percentage', 'fixed'];
export function legacyDeposit(terms) {
  const m = /(\d+(?:[.,]\d+)?)\s*%/.exec(String(terms || ''));
  const pct = m ? Number(m[1].replace(',', '.')) : 0;
  return pct > 0 && pct < 100 ? { type: 'percentage', value: pct } : { type: 'none', value: 0 };
}
export const depositSet = (q) => (DEPOSIT_TYPES.includes(q.deposit_type) ? { type: q.deposit_type, value: Number(q.deposit_value) || 0 } : legacyDeposit(q.payment_terms));

// Záloha a doplatek vždy dají přesně konečnou cenu. Procentuální záloha se zaokrouhluje na celé koruny,
// pevná se nemění; když je vyšší než cena, vrací se over a doklad nejde poslat. Stejný výpočet má public/app.js.
export function depositOf(q, totalRaw) {
  const total = cents(totalRaw), set = depositSet(q);
  if (set.type === 'none' || !(set.value > 0) || !(total > 0)) return null;
  const pct = set.type === 'percentage' ? Math.min(100, set.value) : null;
  const amount = pct == null ? cents(set.value) : Math.min(total, Math.round((total * pct) / 10000) * 100);
  if (!(amount > 0)) return null;
  return { type: set.type, pct, amount: amount / 100, rest: Math.max(0, total - amount) / 100, over: amount > total };
}
const cents = (n) => Math.round((Number(n) || 0) * 100);

// Kolik zbývá na faktuře po odečtení toho, co zákazník zaplatil nejpozději v den vystavení (záloha).
// Pozdější platby už vystavený doklad nemění. Méně než koruna = zaplaceno.
export function dueOf(total, prepaid) {
  const paid = Math.max(0, Math.round((Number(prepaid) || 0) * 100) / 100);
  const left = Math.round(((Number(total) || 0) - paid) * 100) / 100;
  // Přeplatek (over) hlásíme až od koruny, hotovost se zaokrouhluje.
  return { paid, left: left < 1 && paid > 0 ? 0 : left, over: left <= -1 ? -left : 0 };
}

// Text pro QR platbu (formát SPAYD, který čtou české bankovní aplikace).
export function spayd(iban, amount, vs, msg) {
  if (!iban || !(amount > 0)) return '';
  const clean = String(msg || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^0-9A-Za-z -]/g, '').slice(0, 60);
  return `SPD*1.0*ACC:${iban}*AM:${Number(amount).toFixed(2)}*CC:CZK${vs ? `*X-VS:${vs}` : ''}${clean ? `*MSG:${clean}` : ''}`;
}

// Slevy nabídky. Nejdřív sleva podle druhu (např. 10 % na materiál), potom sleva na celou nabídku
// ze zbytku. Stejný výpočet je v public/app.js (discountOf) kvůli živému náhledu v editoru.
export const DISCOUNT_KINDS = { prace: 'práci', material: 'materiál', doprava: 'dopravu', beton: 'beton' };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pctOf = (v) => Math.min(100, Math.max(0, r2(v)));

export function parseDiscountKinds(v) {
  let o = v;
  if (typeof v === 'string') { try { o = JSON.parse(v); } catch { o = null; } }
  const out = {};
  if (o && typeof o === 'object') for (const k of Object.keys(DISCOUNT_KINDS)) { const p = pctOf(o[k]); if (p > 0) out[k] = p; }
  return out;
}

export function discountOf(lines, kindsRaw, pctRaw) {
  const kinds = parseDiscountKinds(kindsRaw);
  const sums = {};
  let subtotal = 0;
  for (const l of lines || []) {
    const v = (Number(l.qty) || 0) * (Number(l.unit_price) || 0);
    subtotal += v;
    const k = l.kind in DISCOUNT_KINDS ? l.kind : 'prace';
    sums[k] = (sums[k] || 0) + v;
  }
  subtotal = r2(subtotal);
  const rows = [];
  let disc = 0;
  for (const k of Object.keys(DISCOUNT_KINDS)) {
    if (!kinds[k] || !sums[k]) continue;
    const amount = r2(sums[k] * kinds[k] / 100);
    if (amount > 0) { rows.push({ label: `Sleva na ${DISCOUNT_KINDS[k]} ${kinds[k]} %`, kind: k, pct: kinds[k], amount }); disc += amount; }
  }
  const pct = pctOf(pctRaw);
  const overall = r2((subtotal - disc) * pct / 100);
  if (overall > 0) { rows.push({ label: `Sleva ${pct} %`, kind: null, pct, amount: overall }); disc += overall; }
  disc = r2(disc);
  return { subtotal, kinds, pct, rows, discount: disc, base: r2(subtotal - disc) };
}
