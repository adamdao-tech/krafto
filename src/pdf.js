// PDF cenové nabídky. Vzniká na serveru, aby náhled, stažení i příloha e-mailu vypadaly stejně.
// Písmo Archivo (SIL OFL, src/fonts/OFL.txt) je vložené kvůli české diakritice.
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import regularTtf from './fonts/Archivo-Regular.ttf';
import boldTtf from './fonts/Archivo-Bold.ttf';
import qrcode from 'qrcode-generator';
import { ibanOf, vsOf, depositOf, dueOf, spayd, discountOf } from './docs.js';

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
  return `${Number(p.day)}. ${Number(p.month)}. ${p.year}`; // en-GB doplňuje nuly, česky se píše 1. 2. 2027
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

const PANEL = rgb(0.953, 0.957, 0.945);

/**
 * PDF dokumentu: cenová nabídka (s QR platbou zálohy) nebo faktura (s QR platbou částky, která zbývá po odečtení zálohy).
 * @param {'quote'|'invoice'} kind
 * @param {object} q nabídka (řádek quotes + lines; payment_terms/extra_work už doplněné z Nastavení)
 * @param {object|null} c firma dodavatele
 */
export async function docPdf(kind, q, c) {
  const isInv = kind === 'invoice';
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const reg = await doc.embedFont(regularTtf, { subset: true });
  const bold = await doc.embedFont(boldTtf, { subset: true });
  const number = isInv ? q.invoice_no : q.number;
  const vatPayer = !!q.vat_payer;
  const title = isInv ? (vatPayer ? 'Faktura – daňový doklad' : 'Faktura') : 'Cenová nabídka';
  doc.setTitle(`${title} ${number}`);
  doc.setCreator('Krafto');
  doc.setProducer('Krafto');
  c = c || {};
  if (c.name) doc.setAuthor(c.name);

  const W = A4[0] - 2 * M;
  const right = A4[0] - M;
  const pages = [];
  let page, y;
  const newPage = () => { page = doc.addPage(A4); pages.push(page); y = A4[1] - M; };
  const text = (t, x, yy, { font = reg, size = 9.5, color = INK, align = 'left' } = {}) => {
    const s2 = clean(t);
    const xx = align === 'right' ? x - font.widthOfTextAtSize(s2, size) : x;
    page.drawText(s2, { x: xx, y: yy, size, font, color });
  };
  const hr = (yy, color = LINE, thickness = 0.75, x1 = M, x2 = right) =>
    page.drawLine({ start: { x: x1, y: yy }, end: { x: x2, y: yy }, thickness, color });
  const FOOT = M + 18;
  const ensure = (h, onBreak) => { if (y - h < FOOT + 6) { newPage(); if (onBreak) onBreak(); } };
  const label = (t, x, yy) => text(t, x, yy, { size: 7.5, color: MUTED });

  // ---------- Hlavička ----------
  newPage();
  text(title, M, y - 20, { font: bold, size: 21 });
  text(`č. ${number}`, right, y - 18, { font: bold, size: 11, align: 'right' });
  y -= 32;
  page.drawRectangle({ x: M, y, width: W, height: 2.5, color: SIGNAL });
  y -= 24;

  // ---------- Dodavatel a odběratel ----------
  const colW = W / 2 - 12;
  const party = (x, lbl, name, rows) => {
    let yy = y;
    label(lbl, x, yy);
    yy -= 14;
    for (const l of wrap(name || '–', bold, 10.5, colW)) { text(l, x, yy, { font: bold, size: 10.5 }); yy -= 14; }
    for (const r of rows.filter(Boolean)) for (const l of wrap(r, reg, 9.5, colW)) { text(l, x, yy); yy -= 13; }
    return yy;
  };
  const y1 = party(M, 'Dodavatel', c.name, [
    c.street, [c.zip, c.city].filter(Boolean).join(' '), c.ico && `IČO: ${c.ico}`, c.dic && `DIČ: ${c.dic}`,
    vatPayer ? 'Plátce DPH' : 'Neplátce DPH', c.phone && `Tel.: ${c.phone}`, c.email,
  ]);
  const y2 = party(M + W / 2 + 12, 'Odběratel', q.customer_name, [
    q.customer_address, q.customer_ico && `IČO: ${q.customer_ico}`, q.customer_phone && `Tel.: ${q.customer_phone}`, q.customer_email,
  ]);
  y = Math.min(y1, y2) - 12;

  // ---------- Údaje dokumentu (šedý pruh) ----------
  const iban = ibanOf(c);
  const vs = vsOf(number);
  const meta = isInv
    ? [['Datum vystavení', dateCz(q.invoice_issued)], ['DUZP', dateCz(q.invoice_duzp)], ['Datum splatnosti', dateCz(q.invoice_due)],
      ['Způsob úhrady', 'Bankovní převod'], c.bank_account && ['Číslo účtu', c.bank_account], iban && ['IBAN', iban], ['Variabilní symbol', vs]]
    : [['Datum', dateCz(q.updated || Date.now())], q.valid_until && ['Platnost nabídky do', dateCz(q.valid_until)],
      q.title && ['Zakázka', q.title]];
  const metaRows = meta.filter(Boolean);
  const half = Math.ceil(metaRows.length / 2);
  const metaH = half * 14 + 12;
  page.drawRectangle({ x: M, y: y - metaH + 4, width: W, height: metaH, color: PANEL });
  metaRows.forEach(([k, v], i) => {
    const x = i < half ? M + 10 : M + W / 2 + 10;
    const yy = y - 8 - (i % half) * 14;
    text(`${k}:`, x, yy, { color: MUTED });
    const kx = x + reg.widthOfTextAtSize(`${k}: `, 9.5);
    for (const [n, l] of wrap(v, bold, 9.5, W / 2 - 20 - (kx - x)).entries()) if (n === 0) text(l, kx, yy, { font: bold });
  });
  y -= metaH + 14;

  // ---------- Položky ----------
  const cols = { qtyR: M + W - 205, priceR: M + W - 90, totalR: right };
  const nameW = cols.qtyR - 70 - M;
  const tableHead = () => {
    label('Popis', M, y);
    label('Množství', cols.qtyR - reg.widthOfTextAtSize('Množství', 7.5), y);
    const ph = vatPayer ? 'Cena/j. bez DPH' : 'Cena/j.';
    label(ph, cols.priceR - reg.widthOfTextAtSize(ph, 7.5), y);
    label('Celkem', cols.totalR - reg.widthOfTextAtSize('Celkem', 7.5), y);
    y -= 6;
    hr(y, INK, 1);
    y -= 15;
  };
  ensure(40);
  tableHead();
  for (const l of q.lines || []) {
    const nameLines = wrap(l.name, reg, 9.5, nameW);
    ensure(nameLines.length * 13 + 9, tableHead);
    nameLines.forEach((nl, i) => text(nl, M, y - i * 13));
    const qty = Number(l.qty) || 0, price = Number(l.unit_price) || 0;
    text(`${clean(nf.format(qty))} ${l.unit || ''}`.trim(), cols.qtyR, y, { align: 'right' });
    text(kc(price), cols.priceR, y, { align: 'right' });
    text(kc(qty * price), cols.totalR, y, { align: 'right' });
    y -= (nameLines.length - 1) * 13 + 8;
    hr(y);
    y -= 15;
  }

  // ---------- QR platba a součty ----------
  const depName = (d) => (d.pct == null ? 'Záloha' : `Záloha ${clean(nf.format(d.pct))} %`);
  const dep = isInv ? null : depositOf(q, q.total);
  const due = dueOf(q.total, isInv ? q.prepaid : 0);
  const payAmount = isInv ? due.left : dep ? dep.amount : 0;
  const qrText = iban ? spayd(iban, payAmount, vs, isInv ? `FAKTURA ${number}` : `ZALOHA NABIDKA ${number}`) : '';
  const blockH = qrText ? 128 : 70;
  ensure(blockH + 10);
  y -= 4;
  const top = y;
  if (qrText) {
    const qr = qrcode(0, 'M');
    qr.addData(qrText);
    qr.make();
    const n = qr.getModuleCount();
    const size = 100, cell = size / n;
    for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) {
      if (qr.isDark(r, k)) page.drawRectangle({ x: M + k * cell, y: top - (r + 1) * cell, width: cell + 0.05, height: cell + 0.05, color: rgb(0, 0, 0) });
    }
    const cap = isInv ? 'QR platba' : 'QR platba zálohy';
    text(cap, M + size / 2 - reg.widthOfTextAtSize(cap, 7.5) / 2, top - size - 11, { size: 7.5, color: MUTED });
    if (!isInv && dep) {
      const ix = M + size + 16;
      let yy = top - 22;
      label(`${depName(dep)} k úhradě`, ix, yy); yy -= 15;
      const info = [['Částka', kc(dep.amount)], c.bank_account && ['Číslo účtu', c.bank_account], ['IBAN', iban], ['Variabilní symbol', vs]].filter(Boolean);
      for (const [k, v] of info) {
        text(`${k}: `, ix, yy);
        text(v, ix + reg.widthOfTextAtSize(`${k}: `, 9.5), yy, { font: bold });
        yy -= 14;
      }
    }
  }
  // Součty vpravo
  let ty = top - 14;
  const disc = Number(q.discount) || 0;
  const sumRows = [
    ...(disc > 0 ? [['Součet položek', kc(q.subtotal)], ...discountOf(q.lines, q.discount_kinds, q.discount_pct).rows.map((r) => [clean(r.label.replace(/[\d.]+ %$/, `${nf.format(r.pct)} %`)), `−${kc(r.amount)}`])] : []),
    ...(vatPayer ? [['Základ daně', kc((Number(q.subtotal) || 0) - disc)], [`DPH ${clean(nf.format(q.vat_rate))} %`, kc(q.vat)]] : []),
    ...(due.paid > 0 ? [['Celkem', kc(q.total)], ['Už zaplaceno', `−${kc(due.paid)}`]] : []),
    ...(due.over > 0 ? [['Přeplatek', kc(due.over)]] : []),
  ];
  if (sumRows.length) {
    for (const [k, v] of sumRows) {
      text(`${k}: `, right - bold.widthOfTextAtSize(v, 9.5) - reg.widthOfTextAtSize(`${k}: `, 9.5), ty, { color: MUTED });
      text(v, right, ty, { font: bold, align: 'right' });
      ty -= 15;
    }
  }
  const bigLabel = isInv ? 'K úhradě: ' : 'Cena celkem: ';
  const bigVal = kc(due.left);
  text(bigVal, right, ty - 4, { font: bold, size: 16, align: 'right' });
  text(bigLabel, right - bold.widthOfTextAtSize(bigVal, 16) - reg.widthOfTextAtSize(bigLabel, 13), ty - 4, { size: 13 });
  ty -= 24;
  if (dep) {
    for (const [k, v, col] of [[`${depName(dep)}: `, kc(dep.amount), INK], ['Doplatek: ', kc(dep.rest), MUTED]]) {
      text(v, right, ty, { font: bold, align: 'right', color: col });
      text(k, right - bold.widthOfTextAtSize(v, 9.5) - reg.widthOfTextAtSize(k, 9.5), ty, { color: col });
      ty -= 14;
    }
  }
  y = Math.min(top - blockH, ty) - 10;

  // ---------- Platební podmínky, vícepráce, poznámka ----------
  const box = (lbl, body) => {
    const lines = wrap(body, reg, 9.5, W - 28);
    const h = 22 + lines.length * 13;
    ensure(h + 8);
    page.drawRectangle({ x: M, y: y - h, width: W, height: h, color: PANEL, borderColor: LINE, borderWidth: 0.75 });
    page.drawRectangle({ x: M, y: y - h, width: 3, height: h, color: INK });
    label(lbl, M + 14, y - 13);
    lines.forEach((l, i) => text(l, M + 14, y - 27 - i * 13));
    y -= h + 8;
  };
  if (!isInv && q.payment_terms) box('Platební podmínky', q.payment_terms);
  if (!isInv && q.extra_work) box('Vícepráce', q.extra_work);
  if (q.note) {
    y -= 4;
    for (const l of wrap(q.note, reg, 9.5, W)) { ensure(14); text(l, M, y); y -= 13; }
  }

  // ---------- Patička na každé straně ----------
  pages.forEach((p, i) => {
    page = p;
    hr(M + 8, LINE, 0.5);
    text(`${title} ${number}, vytvořeno v aplikaci Krafto.`, M, M - 4, { size: 7.5, color: MUTED });
    if (pages.length > 1) text(`Strana ${i + 1} z ${pages.length}`, right, M - 4, { size: 7.5, color: MUTED, align: 'right' });
  });
  return doc.save();
}

// Zpětná kompatibilita: dřívější volání quotePdf(q, c).
export const quotePdf = (q, c) => docPdf('quote', q, c);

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

/**
 * Faktura Krafta za předplatné nebo AI balíček (dodavatel = provozovatel Krafta). Vystavuje se po zaplacení,
 * takže je zároveň dokladem o úhradě. Jedna položka, bez DPH (provozovatel je neplátce).
 * @param {object} inv řádek platform_invoices s rozbaleným supplier a customer
 */
export async function platformInvoicePdf(inv) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const reg = await doc.embedFont(regularTtf, { subset: true });
  const bold = await doc.embedFont(boldTtf, { subset: true });
  const s = inv.supplier || {}, c = inv.customer || {};
  doc.setTitle(`Faktura ${inv.number}`);
  doc.setCreator('Krafto');
  doc.setProducer('Krafto');
  if (s.name) doc.setAuthor(s.name);
  const W = A4[0] - 2 * M, right = A4[0] - M;
  const page = doc.addPage(A4);
  let y = A4[1] - M;
  const text = (t, x, yy, { font = reg, size = 9.5, color = INK, align = 'left' } = {}) => {
    const s2 = clean(t);
    page.drawText(s2, { x: align === 'right' ? x - font.widthOfTextAtSize(s2, size) : x, y: yy, size, font, color });
  };
  const label = (t, x, yy) => text(t, x, yy, { size: 7.5, color: MUTED });

  text('Faktura', M, y - 20, { font: bold, size: 21 });
  text(`č. ${inv.number}`, right, y - 18, { font: bold, size: 11, align: 'right' });
  y -= 32;
  page.drawRectangle({ x: M, y, width: W, height: 2.5, color: SIGNAL });
  y -= 24;

  const colW = W / 2 - 12;
  const party = (x, lbl, name, rows) => {
    let yy = y;
    label(lbl, x, yy);
    yy -= 14;
    for (const l of wrap(name || '–', bold, 10.5, colW)) { text(l, x, yy, { font: bold, size: 10.5 }); yy -= 14; }
    for (const r of rows.filter(Boolean)) for (const l of wrap(r, reg, 9.5, colW)) { text(l, x, yy); yy -= 13; }
    return yy;
  };
  const y1 = party(M, 'Dodavatel', s.name, [s.street, [s.zip, s.city].filter(Boolean).join(' '), s.ico && `IČO: ${s.ico}`, s.email]);
  const y2 = party(M + W / 2 + 12, 'Odběratel', c.name, [c.street, [c.zip, c.city].filter(Boolean).join(' '),
    c.ico && `IČO: ${c.ico}`, c.dic && `DIČ: ${c.dic}`, c.email]);
  y = Math.min(y1, y2) - 14;

  // Údaje o platbě v pruhu
  const facts = [['Datum vystavení', dateCz(inv.issued)], ['Datum úhrady', dateCz(inv.paid)], ['Variabilní symbol', inv.vs],
    s.account ? ['Uhrazeno převodem na účet', s.account] : ['Způsob úhrady', 'převodem']];
  const fh = 40;
  page.drawRectangle({ x: M, y: y - fh, width: W, height: fh, color: PANEL, borderColor: LINE, borderWidth: 0.75 });
  facts.forEach(([k, v], i) => {
    const x = M + 12 + i * (W / 4);
    label(k, x, y - 14);
    text(wrap(v || '–', bold, 9.5, W / 4 - 16)[0], x, y - 28, { font: bold });
  });
  y -= fh + 26;

  // Položka
  label('Položka', M, y);
  text('Cena', right, y, { size: 7.5, color: MUTED, align: 'right' });
  y -= 6;
  page.drawLine({ start: { x: M, y }, end: { x: right, y }, thickness: 0.75, color: LINE });
  y -= 16;
  const itemLines = wrap(inv.item, reg, 10, W - 120);
  itemLines.forEach((l, i) => text(l, M, y - i * 13, { size: 10 }));
  text(kc(inv.amount_czk), right, y, { font: bold, size: 10, align: 'right' });
  y -= itemLines.length * 13 + 4;
  page.drawLine({ start: { x: M, y }, end: { x: right, y }, thickness: 0.75, color: LINE });
  y -= 26;
  const big = kc(inv.amount_czk);
  text(big, right, y, { font: bold, size: 16, align: 'right' });
  text('Celkem: ', right - bold.widthOfTextAtSize(big, 16) - reg.widthOfTextAtSize('Celkem: ', 13), y, { size: 13 });
  y -= 18;
  const paid = 'Uhrazeno, neplaťte.';
  text(paid, right, y, { font: bold, color: SIGNAL, align: 'right' });
  y -= 30;
  for (const l of wrap(s.note || 'Nejsem plátce DPH.', reg, 9.5, W)) { text(l, M, y, { color: MUTED }); y -= 13; }

  page.drawLine({ start: { x: M, y: M + 8 }, end: { x: right, y: M + 8 }, thickness: 0.5, color: LINE });
  text(`Faktura ${inv.number}, Krafto (krafto.cz).`, M, M - 4, { size: 7.5, color: MUTED });
  return doc.save();
}
