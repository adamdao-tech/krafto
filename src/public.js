// Veřejná stránka nabídky pro zákazníka (krafto.cz/n/<token>): náhled nabídky, PDF a tlačítko „Přijímám“.
// Stránka nemá skripty, přijetí je obyčejný formulář. Zákazník vidí jen tuhle jednu nabídku.
import qrcode from 'qrcode-generator';
import { ibanOf, vsOf, depositOf, spayd, discountOf } from './docs.js';
import { kc, dateCz } from './pdf.js';
import { escHtml as esc } from './mail.js';

const nf = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 2 });
const multi = (s) => esc(s).replace(/\n/g, '<br>');

function qrSvg(text) {
  if (!text) return '';
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 3, margin: 0, scalable: true, alt: 'QR platba' });
}

// Stejný vzhled jako náhled v aplikaci (public/app.js docHtml) a PDF (src/pdf.js).
export function quoteDocHtml(q, c) {
  c = c || {};
  const vatPayer = !!q.vat_payer;
  const total = Number(q.total) || 0;
  const iban = ibanOf(c);
  const vs = vsOf(q.number);
  const dep = depositOf(q.payment_terms, total);
  const party = (lbl, name, rows) => `<div class="party"><div class="lbl">${lbl}</div><b>${esc(name) || '–'}</b>${rows.filter(Boolean).map((r) => `<div>${esc(r)}</div>`).join('')}</div>`;
  const meta = [['Datum', dateCz(q.updated)], q.valid_until && ['Platnost nabídky do', dateCz(q.valid_until)], q.title && ['Zakázka', q.title]].filter(Boolean);
  const qr = iban && dep ? qrSvg(spayd(iban, dep.amount, vs, `ZALOHA NABIDKA ${q.number}`)) : '';
  const qrBox = !qr ? '<div></div>' : `<div class="qr-dep"><div class="qr">${qr}<div>QR platba zálohy</div></div><div class="qr-info">
      <div class="lbl">Záloha ${nf.format(dep.pct)} % k úhradě</div>
      <div>Částka: <b>${esc(kc(dep.amount))}</b></div>
      ${c.bank_account ? `<div>Číslo účtu: <b>${esc(c.bank_account)}</b></div>` : ''}
      <div>IBAN: <b>${esc(iban)}</b></div>
      <div>Variabilní symbol: <b>${esc(vs)}</b></div></div></div>`;
  return `<div class="doc">
    <div class="doc-head"><h1>Cenová nabídka</h1><div class="docno">č. ${esc(q.number)}</div></div>
    <div class="parties">
      ${party('Dodavatel', c.name, [c.street, [c.zip, c.city].filter(Boolean).join(' '), c.ico && `IČO: ${c.ico}`, c.dic && `DIČ: ${c.dic}`, vatPayer ? 'Plátce DPH' : 'Neplátce DPH', c.phone && `Tel.: ${c.phone}`, c.email])}
      ${party('Odběratel', q.customer_name, [q.customer_address, q.customer_ico && `IČO: ${q.customer_ico}`, q.customer_phone && `Tel.: ${q.customer_phone}`, q.customer_email])}
    </div>
    <div class="meta">${meta.map(([k, v]) => `<div>${k}: <b>${esc(v)}</b></div>`).join('')}</div>
    <table class="doc-lines"><thead><tr><th>Popis</th><th class="r">Množství</th><th class="r">${vatPayer ? 'Cena/j. bez DPH' : 'Cena/j.'}</th><th class="r">Celkem</th></tr></thead>
      <tbody>${q.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="r">${nf.format(Number(l.qty) || 0)} ${esc(l.unit)}</td><td class="r">${esc(kc(l.unit_price))}</td><td class="r">${esc(kc((Number(l.qty) || 0) * (Number(l.unit_price) || 0)))}</td></tr>`).join('')}</tbody></table>
    <div class="doc-bottom">
      ${qrBox}
      <div class="doc-totals">
        ${Number(q.discount) > 0 ? `<div>Součet položek: <b>${esc(kc(q.subtotal))}</b></div>${discountOf(q.lines, q.discount_kinds, q.discount_pct).rows.map((r) => `<div>${esc(r.label.replace(/[\d.]+ %$/, `${nf.format(r.pct)} %`))}: <b>−${esc(kc(r.amount))}</b></div>`).join('')}` : ''}
        ${vatPayer ? `<div>Základ daně: <b>${esc(kc((Number(q.subtotal) || 0) - (Number(q.discount) || 0)))}</b></div><div>DPH ${nf.format(q.vat_rate)} %: <b>${esc(kc(q.vat))}</b></div>` : ''}
        <div class="big">Cena celkem: <b>${esc(kc(total))}</b></div>
        ${dep ? `<div>Záloha ${nf.format(dep.pct)} %: <b>${esc(kc(dep.amount))}</b></div><div class="muted">Doplatek: <b>${esc(kc(total - dep.amount))}</b></div>` : ''}
      </div>
    </div>
    ${q.payment_terms ? `<div class="doc-pay"><div class="lbl">Platební podmínky</div>${multi(q.payment_terms)}</div>` : ''}
    ${q.extra_work ? `<div class="doc-pay"><div class="lbl">Vícepráce</div>${multi(q.extra_work)}</div>` : ''}
    ${q.note ? `<p class="doc-note">${multi(q.note)}</p>` : ''}
  </div>`;
}

// Stav nabídky pro zákazníka: jde přijmout, nebo proč ne.
export function acceptState(q, todayIso) {
  if (q.accepted_at) return { can: false, why: 'accepted' };
  if (q.invoice_no || q.status === 'fakturovana') return { can: false, why: 'invoiced' };
  if (q.status === 'prijata') return { can: false, why: 'accepted' };
  if (q.status === 'zamitnuta') return { can: false, why: 'rejected' };
  if (q.valid_until && q.valid_until < todayIso) return { can: false, why: 'expired' };
  return { can: true };
}

export function quotePage({ q, c, token, state, justAccepted, error }) {
  const who = (c && c.name) || 'dodavatel';
  const Who = (c && c.name) || 'Dodavatel';
  const contact = [c && c.phone && `tel. ${esc(c.phone)}`, c && c.email && `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>`].filter(Boolean).join(', ');
  let box;
  if (justAccepted || state.why === 'accepted') {
    box = `<div class="pub-box ok"><h2>Nabídka je přijatá</h2><p>${q.accepted_at ? `Přijato ${esc(dateCz(q.accepted_at))}${q.accepted_by ? `, ${esc(q.accepted_by)}` : ''}. ` : ''}${esc(Who)} se vám ozve s dalším postupem.${contact ? ` Kontakt: ${contact}.` : ''}</p></div>`;
  } else if (state.can) {
    box = `<form class="pub-box" method="post" action="/n/${esc(token)}/prijmout">
      <h2>Souhlasíte s nabídkou?</h2>
      <p>Kliknutím na tlačítko dáte ${esc(who)} vědět, že nabídku přijímáte. Dodavatel dostane upozornění a ozve se vám.</p>
      ${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
      <label>Vaše jméno<input name="name" autocomplete="name" maxlength="120" required value="${esc(q.customer_name || '')}"></label>
      <div class="pub-actions"><button class="primary" type="submit">Přijímám nabídku</button>
      <a class="btn" href="/n/${esc(token)}/pdf">Stáhnout PDF</a></div>
      <p class="muted small">Abychom doložili, že jste nabídku přijali, uložíme vaše jméno, čas a IP adresu. Údaje zpracovává ${esc(who)} pomocí aplikace Krafto. <a href="/soukromi#zakaznici" target="_blank" rel="noopener">Více o vašich údajích</a></p>
      ${contact ? `<p class="muted small">Máte dotaz nebo chcete něco změnit? Napište nebo zavolejte: ${contact}.</p>` : ''}
    </form>`;
  } else {
    const why = { invoiced: 'K nabídce už je vystavená faktura.', rejected: 'Nabídka byla zamítnuta.', expired: `Platnost nabídky skončila ${esc(dateCz(q.valid_until))}.` }[state.why] || '';
    box = `<div class="pub-box"><h2>Nabídku už nejde přijmout online</h2><p>${why}${contact ? ` Pro novou nabídku kontaktujte dodavatele: ${contact}.` : ''}</p>
      <div class="pub-actions"><a class="btn" href="/n/${esc(token)}/pdf">Stáhnout PDF</a></div></div>`;
  }
  return `<!doctype html><html lang="cs"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Cenová nabídka ${esc(q.number)}${c && c.name ? ` – ${esc(c.name)}` : ''}</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/style.css">
</head><body class="pub">
<main>
  ${box}
  <div class="paper">${quoteDocHtml(q, c)}</div>
  <p class="muted small pub-foot">Nabídka vytvořená v <a href="https://krafto.cz">Krafto</a>, aplikaci pro cenové nabídky řemeslníků.</p>
</main></body></html>`;
}

export function notFoundPage() {
  return `<!doctype html><html lang="cs"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Nabídka nenalezena</title><link rel="stylesheet" href="/style.css"></head>
<body class="pub"><main><div class="pub-box"><h2>Nabídka nenalezena</h2><p>Odkaz je neplatný, nebo ho dodavatel zrušil. Požádejte ho o nový.</p></div></main></body></html>`;
}

// Hlavičky pro veřejné stránky (Worker je posílá sám, _headers platí jen pro statické soubory).
export const PUBLIC_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex, nofollow',
  // same-origin: odkaz s tokenem neodejde cizím webům, a přitom prohlížeč u formuláře pošle skutečný Origin
  // (při no-referrer posílá Origin: null a přijetí nabídky by neprošlo).
  'referrer-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
  'strict-transport-security': 'max-age=31536000',
  'content-security-policy': "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
