// PDF cenové nabídky. Vzniká na serveru, aby náhled, stažení i příloha e-mailu vypadaly stejně.
// Písmo Archivo (SIL OFL, src/fonts/OFL.txt) je vložené kvůli české diakritice.
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import regularTtf from './fonts/Archivo-Regular.ttf';
import boldTtf from './fonts/Archivo-Bold.ttf';

const A4 = [595.28, 841.89];
const M = 48;                      // okraje
const INK = rgb(0.11, 0.133, 0.149);
const MUTED = rgb(0.357, 0.396, 0.42);
const LINE = rgb(0.827, 0.847, 0.831);
const SIGNAL = rgb(1, 0.357, 0.078);

const moneyInt = new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK', maximumFractionDigits: 0 });
const moneyDec = new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 2 });
// Úzké mezery z Intl nahradíme běžnou nedělitelnou, ta je v písmu určitě.
const clean = (s) => String(s ?? '').replace(/[\u202F\u2009]/g, '\u00A0').replace(/\r/g, '');
export const kc = (n) => { const v = Math.round((Number(n) || 0) * 100) / 100; return clean((Number.isInteger(v) ? moneyInt : moneyDec).format(v)); };

export function dateCz(v) {
  if (!v) return '';
  const d = typeof v === 'number' ? new Date(v) : new Date(`${v}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Prague', day: 'numeric', month: 'numeric', year: 'numeric' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}. ${p.month}. ${p.year}`;
}

// Zalomí text do řádků podle šířky; zachová ruční konce řádků.
function wrap(text, font, size, width) {
  const out = [];
  for (const para of clean(text).split('\n')) {
    const words = para.split(/ +/);
    let line = '';
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(next, size) <= width) { line = next; continue; }
      if (line) out.push(line);
      // Slovo delší než řádek rozdělíme po znacích.
      let rest = w;
      while (font.widthOfTextAtSize(rest, size) > width && rest.length > 1) {
        let cut = rest.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut--;
        out.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      line = rest;
    }
    out.push(line);
  }
  return out;
}

/**
 * @param {object} q nabídka (řádek z tabulky quotes + lines)
 * @param {object|null} c firma dodavatele
 * @returns {Promise<Uint8Array>}
 */
export async function quotePdf(q, c) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const reg = await doc.embedFont(regularTtf, { subset: true });
  const bold = await doc.embedFont(boldTtf, { subset: true });
  doc.setTitle(`Cenová nabídka ${q.number}`);
  doc.setCreator('Krafto');
  doc.setProducer('Krafto');
  if (c && c.name) doc.setAuthor(c.name);

  const W = A4[0] - 2 * M;
  const pages = [];
  let page, y;
  const newPage = () => { page = doc.addPage(A4); pages.push(page); y = A4[1] - M; };
  const text = (t, x, yy, { font = reg, size = 9.5, color = INK, align = 'left', maxW } = {}) => {
    const s = clean(t);
    const w = font.widthOfTextAtSize(s, size);
    const xx = align === 'right' ? x - w : x;
    page.drawText(s, { x: xx, y: yy, size, font, color, maxWidth: maxW });
  };
  const hr = (yy, color = LINE, thickness = 0.75, x1 = M, x2 = A4[0] - M) =>
    page.drawLine({ start: { x: x1, y: yy }, end: { x: x2, y: yy }, thickness, color });
  const FOOT = M + 18;              // pod touto výškou je patička
  const ensure = (h, onBreak) => { if (y - h < FOOT + 6) { newPage(); if (onBreak) onBreak(); } };

  // ---------- Hlavička ----------
  newPage();
  text('Cenová nabídka', M, y - 20, { font: bold, size: 22 });
  const right = A4[0] - M;
  text(`č. ${q.number}`, right, y - 6, { size: 9.5, align: 'right' });
  text(`Vystaveno ${dateCz(Date.now())}`, right, y - 19, { size: 9.5, align: 'right', color: MUTED });
  if (q.valid_until) text(`Platí do ${dateCz(q.valid_until)}`, right, y - 32, { size: 9.5, align: 'right', color: MUTED });
  y -= 38;
  if (q.title) {
    for (const l of wrap(q.title, reg, 10.5, W - 160)) { text(l, M, y, { size: 10.5 }); y -= 14; }
  }
  y -= 6;
  page.drawRectangle({ x: M, y, width: W, height: 2.5, color: SIGNAL });
  y -= 26;

  // ---------- Dodavatel a odběratel ----------
  const colW = W / 2 - 12;
  const party = (x, label, name, rows) => {
    let yy = y;
    text(label, x, yy, { size: 8, color: MUTED });
    yy -= 14;
    for (const l of wrap(name || '–', bold, 10.5, colW)) { text(l, x, yy, { font: bold, size: 10.5 }); yy -= 14; }
    for (const r of rows.filter(Boolean)) {
      for (const l of wrap(r, reg, 9.5, colW)) { text(l, x, yy, { size: 9.5 }); yy -= 13; }
    }
    return yy;
  };
  c = c || {};
  const y1 = party(M, 'Dodavatel', c.name, [
    c.street, [c.zip, c.city].filter(Boolean).join(' '), c.ico && `IČO ${c.ico}`, c.dic && `DIČ ${c.dic}`,
    c.name ? (c.vat_payer ? 'Plátce DPH' : 'Neplátce DPH') : '', c.phone, c.email,
  ]);
  const y2 = party(M + W / 2 + 12, 'Odběratel', q.customer_name, [
    q.customer_address, q.customer_ico && `IČO ${q.customer_ico}`, q.customer_phone, q.customer_email,
  ]);
  y = Math.min(y1, y2) - 18;

  // ---------- Položky ----------
  const vatPayer = !!q.vat_payer;
  const cols = { qtyR: M + W - 210, priceR: M + W - 95, totalR: M + W };
  const nameW = cols.qtyR - 70 - M;
  const tableHead = () => {
    text('Položka', M, y, { size: 8, color: MUTED });
    text('Množství', cols.qtyR, y, { size: 8, color: MUTED, align: 'right' });
    text(vatPayer ? 'Cena/jedn. bez DPH' : 'Cena/jedn.', cols.priceR, y, { size: 8, color: MUTED, align: 'right' });
    text('Celkem', cols.totalR, y, { size: 8, color: MUTED, align: 'right' });
    y -= 6;
    hr(y, INK, 1);
    y -= 15;
  };
  ensure(40);
  tableHead();
  for (const l of q.lines || []) {
    const nameLines = wrap(l.name, reg, 9.5, nameW);
    const h = nameLines.length * 13 + 9;
    ensure(h, tableHead);
    nameLines.forEach((nl, i) => text(nl, M, y - i * 13));
    const qty = Number(l.qty) || 0, price = Number(l.unit_price) || 0;
    text(`${clean(nf.format(qty))} ${l.unit || ''}`.trim(), cols.qtyR, y, { align: 'right' });
    text(kc(price), cols.priceR, y, { align: 'right' });
    text(kc(qty * price), cols.totalR, y, { align: 'right' });
    y -= (nameLines.length - 1) * 13 + 8;
    hr(y);
    y -= 15;
  }

  // ---------- Součet ----------
  const sumRows = vatPayer
    ? [['Základ', kc(q.subtotal)], [`DPH ${clean(nf.format(q.vat_rate))} %`, kc(q.vat)]]
    : [];
  ensure(sumRows.length * 16 + 40);
  y -= 4;
  const sx = M + W - 200;
  for (const [k, v] of sumRows) {
    text(k, sx, y, { color: MUTED });
    text(v, cols.totalR, y, { align: 'right' });
    y -= 16;
  }
  hr(y + 8, INK, 1.5, sx, M + W);
  y -= 10;
  text(vatPayer ? 'Celkem s DPH' : 'Celkem', sx, y, { font: bold, size: 12 });
  text(kc(q.total), cols.totalR, y, { font: bold, size: 14, align: 'right' });
  y -= 30;

  // ---------- Poznámka a platba ----------
  if (q.note) {
    for (const l of wrap(q.note, reg, 9.5, W)) { ensure(14); text(l, M, y); y -= 13; }
    y -= 8;
  }
  const acc = c.bank_account || c.iban;
  if (acc) { ensure(14); text(`Platba na účet ${acc}.`, M, y); y -= 14; }

  // ---------- Patička na každé straně ----------
  pages.forEach((p, i) => {
    page = p;
    hr(M + 8, LINE, 0.5);
    text('Nabídka vytvořena v aplikaci Krafto.', M, M - 4, { size: 7.5, color: MUTED });
    if (pages.length > 1) text(`Strana ${i + 1} z ${pages.length}`, A4[0] - M, M - 4, { size: 7.5, color: MUTED, align: 'right' });
  });

  return doc.save();
}

// Rozdělí PDF ceníku na kousky po `size` stranách (AI čte delší dokumenty po částech).
// from/to jsou čísla stran od 1; bez nich se bere celý dokument.
export async function splitPdf(bytes, { from, to, size = 10 } = {}) {
  let src;
  try {
    src = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  } catch {
    return { error: 'invalid' };
  }
  const total = src.getPageCount();
  const a = Math.max(1, Math.min(total, from || 1));
  const b = Math.max(a, Math.min(total, to || total));
  if (src.isEncrypted) return { total, from: a, to: b, encrypted: true, chunks: [] };
  const chunks = [];
  for (let start = a; start <= b; start += size) {
    const end = Math.min(b, start + size - 1);
    const doc = await PDFDocument.create();
    const idx = Array.from({ length: end - start + 1 }, (_, i) => start - 1 + i);
    const copied = await doc.copyPages(src, idx);
    copied.forEach((p) => doc.addPage(p));
    chunks.push({ from: start, to: end, bytes: await doc.save() });
  }
  return { total, from: a, to: b, chunks };
}
