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

// Záloha: první „NN %“ v textu platebních podmínek (např. „70 % předem…“).
export function depositOf(terms, total) {
  const m = /(\d+(?:[.,]\d+)?)\s*%/.exec(String(terms || ''));
  const pct = m ? Number(m[1].replace(',', '.')) : 0;
  if (!(pct > 0 && pct < 100) || !(total > 0)) return null;
  return { pct, amount: Math.round((total * pct) / 100) };
}

// Text pro QR platbu (formát SPAYD, který čtou české bankovní aplikace).
export function spayd(iban, amount, vs, msg) {
  if (!iban || !(amount > 0)) return '';
  const clean = String(msg || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^0-9A-Za-z -]/g, '').slice(0, 60);
  return `SPD*1.0*ACC:${iban}*AM:${Number(amount).toFixed(2)}*CC:CZK${vs ? `*X-VS:${vs}` : ''}${clean ? `*MSG:${clean}` : ''}`;
}
