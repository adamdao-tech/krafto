// Faktury řemeslníka, přijaté platby a balíček pro účetní. Součty počítá jen tenhle soubor.
// Vše se čte a zapisuje jen pro tenantId ze session.
import { HttpError, uid, now, num, round2, str } from './util.js';
import { pragueDate, parseInvoice, invoicesCsv } from './invoicing.js';
import { docPdf, platformInvoicePdf, dateCz } from './pdf.js';
import { csv } from './csv.js';
import { zipStream } from './zip.js';
import { isDay, tenantScope, platformScope, expensesIn, expenseFiles } from './expenses.js';

export const METHODS = { prevod: 'Převodem', hotove: 'Hotově', karta: 'Kartou na místě', qr: 'QR kódem na místě' };
const onSite = (m) => m !== 'prevod';
const MAX_PDF = 150; // tolik PDF faktur se spolehlivě vejde do jednoho stažení

// Zbývá méně než koruna = zaplaceno (hotovost se zaokrouhluje na celé koruny).
export const invoiceState = (total, paid, due, day) => (total - paid < 1 ? 'paid' : due && due < day ? 'late' : 'open');

const PAID = '(SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.tenant_id = q.tenant_id AND p.quote_id = q.id)';

export async function listPayments(env, tenantId, quoteId) {
  const { results } = await env.DB.prepare('SELECT id, paid_on, amount, method FROM payments WHERE tenant_id = ?1 AND quote_id = ?2 ORDER BY paid_on, created')
    .bind(tenantId, quoteId).all();
  return results;
}

export async function addPayment(env, tenantId, quoteId, b) {
  const q = await env.DB.prepare(`SELECT q.id, q.invoice_no, q.total, ${PAID} AS paid FROM quotes q WHERE q.id = ?1 AND q.tenant_id = ?2`).bind(quoteId, tenantId).first();
  if (!q) throw new HttpError(404, 'Nabídka nenalezena.');
  if (!q.invoice_no) throw new HttpError(400, 'Nejdřív vystavte fakturu, pak k ní zapíšete platbu.');
  const method = Object.hasOwn(METHODS, b.method) ? b.method : null;
  if (!method) throw new HttpError(400, 'Vyberte, jak zákazník zaplatil.');
  if (!isDay(b.paid_on)) throw new HttpError(400, 'Zadejte datum platby.');
  if (b.paid_on > pragueDate(now())) throw new HttpError(400, 'Datum platby nemůže být v budoucnu.');
  const amount = round2(num(b.amount));
  const left = round2(q.total - q.paid);
  if (left < 1) throw new HttpError(409, 'Faktura už je zaplacená.');
  if (!(amount > 0)) throw new HttpError(400, 'Zadejte částku větší než 0.');
  // Podmínka je i v zápisu, aby dvojí kliknutí nezapsalo platbu dvakrát.
  const res = await env.DB.prepare(
    `INSERT INTO payments (id, tenant_id, quote_id, paid_on, amount, method, created)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 FROM quotes q WHERE q.id = ?3 AND q.tenant_id = ?2 AND q.invoice_no IS NOT NULL AND ${PAID} + ?5 < q.total + 1`
  ).bind(uid(), tenantId, quoteId, b.paid_on, amount, method, now()).run();
  if (!res.meta.changes) throw new HttpError(400, `Na faktuře zbývá zaplatit jen ${String(left).replace('.', ',')} Kč.`);
  return listPayments(env, tenantId, quoteId);
}

export async function deletePayment(env, tenantId, id) {
  const p = await env.DB.prepare('DELETE FROM payments WHERE id = ?1 AND tenant_id = ?2 RETURNING quote_id').bind(id, tenantId).first();
  if (!p) throw new HttpError(404, 'Platba nenalezena.');
  return listPayments(env, tenantId, p.quote_id);
}

// Záloha pro doklad: platby nejpozději ze dne vystavení (viz dueOf v docs.js).
export async function prepaidOf(env, tenantId, q) {
  if (!q.invoice_no) return 0;
  const r = await env.DB.prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE tenant_id = ?1 AND quote_id = ?2 AND paid_on <= ?3')
    .bind(tenantId, q.id, q.invoice_issued).first();
  return round2(r.n);
}

// Záloha zadaná rovnou při vystavení faktury. Vrací data platby, nebo null, když žádná nebyla.
export function readDeposit(d, total, issued) {
  if (!d || typeof d !== 'object' || String(d.amount ?? '').trim() === '') return null;
  const amount = round2(num(d.amount));
  if (!(amount > 0)) throw new HttpError(400, 'Zadejte zálohu větší než 0, nebo pole nechte prázdné.');
  if (amount >= total + 1) throw new HttpError(400, 'Záloha je vyšší než celková cena.');
  if (!Object.hasOwn(METHODS, d.method)) throw new HttpError(400, 'Vyberte, jak zákazník zálohu zaplatil.');
  if (!isDay(d.paid_on)) throw new HttpError(400, 'Zadejte datum, kdy zákazník zálohu zaplatil.');
  if (d.paid_on > pragueDate(now())) throw new HttpError(400, 'Datum platby nemůže být v budoucnu.');
  if (d.paid_on > issued) throw new HttpError(400, 'Záloha musí být zaplacená nejpozději v den vystavení faktury.');
  return { amount, method: d.method, paid_on: d.paid_on };
}

// allowed: firmy, ke kterým má člen týmu přístup (null = všechny).
const invoices = (env, tenantId, allowed) => env.DB.prepare(
  `SELECT q.id, q.number, q.title, q.customer_name, q.customer_ico, q.customer_address, q.company_id, q.vat_payer, q.vat_rate, q.subtotal, q.discount, q.vat, q.total,
          q.invoice_no, q.invoice_issued, q.invoice_duzp, q.invoice_due, ${PAID} AS paid, c.name AS company, c.ico AS company_ico
     FROM quotes q LEFT JOIN companies c ON c.id = q.company_id AND c.tenant_id = q.tenant_id
    WHERE q.tenant_id = ?1 AND q.invoice_no IS NOT NULL AND (?2 IS NULL OR q.company_id IN (SELECT value FROM json_each(?2))) ORDER BY q.invoice_issued DESC, q.invoice_no DESC`
).bind(tenantId, allowed && JSON.stringify(allowed)).all().then((r) => {
  const day = pragueDate(now());
  return r.results.map((q) => ({ ...q, paid: round2(q.paid), left: Math.max(0, round2(q.total - q.paid)), state: invoiceState(q.total, q.paid, q.invoice_due, day) }));
});

export async function invoiceOverview(env, tenantId, company = '', allowed = null) {
  const year = pragueDate(now()).slice(0, 4), month = pragueDate(now()).slice(0, 7);
  const [list, got] = await Promise.all([
    invoices(env, tenantId, allowed).then((all) => (company ? all.filter((x) => x.company_id === company) : all)),
    env.DB.prepare(
      `SELECT COALESCE(SUM(CASE WHEN substr(paid_on, 1, 7) = ?2 THEN amount ELSE 0 END), 0) AS month, COALESCE(SUM(amount), 0) AS year
         FROM payments WHERE tenant_id = ?1 AND paid_on >= ?3 AND paid_on <= ?4
          AND (?5 = '' OR quote_id IN (SELECT id FROM quotes WHERE tenant_id = ?1 AND company_id = ?5))
          AND (?6 IS NULL OR quote_id IN (SELECT id FROM quotes WHERE tenant_id = ?1 AND company_id IN (SELECT value FROM json_each(?6))))`)
      .bind(tenantId, month, `${year}-01-01`, `${year}-12-31`, company, allowed && JSON.stringify(allowed)).first(),
  ]);
  const sum = (f) => round2(list.filter(f).reduce((s, x) => s + x.left, 0));
  const unpaid = (x) => x.state !== 'paid';
  return {
    invoices: list.map(({ id, title, customer_name, company_id, invoice_no, invoice_issued, invoice_due, total, paid, left, state }) => ({ id, title, customer_name, company_id, invoice_no, invoice_issued, invoice_due, total, paid, left, state })),
    totals: { month: round2(got.month), year: round2(got.year), open: sum(unpaid), late: sum((x) => x.state === 'late') },
    firstYear: Number((list.reduce((m, x) => (x.invoice_issued < m ? x.invoice_issued : m), `${year}-01-01`)).slice(0, 4)),
  };
}

// ---------- Balíček pro účetní ----------

const companyFields = ['name', 'ico', 'dic', 'street', 'city', 'zip', 'bank_account', 'iban', 'email', 'phone', 'vat_payer'];

async function* accountantFiles(env, tenantId, inv, pays, pdfs, spent, from, to, company, allowed) {
  const by = new Map(inv.map((x) => [x.id, x]));
  const total = round2(pays.reduce((s, p) => s + p.amount, 0));
  const { results: firms } = await env.DB.prepare('SELECT id, name FROM companies WHERE tenant_id = ?1').bind(tenantId).all();
  // Kolega s jednou firmou nic nevybírá a o dalších firmách v účtu se z podkladů nedozví.
  const mine = allowed ? firms.filter((c) => allowed.includes(c.id)) : firms;
  const firm = company ? mine.find((c) => c.id === company) : allowed && mine.length === 1 && mine[0];
  // Výdaj bez určené firmy jde do podkladů každé firmy, aby se neztratil. Účetní to musí vědět, jinak ho započítá víckrát.
  const loose = company ? spent.filter((e) => !e.company_id).length : 0;
  yield { name: 'Čtěte.txt', data: new TextEncoder().encode([
    `Podklady pro účetní za období ${dateCz(from)} až ${dateCz(to)}, z aplikace Krafto (krafto.cz).`,
    ...(firm ? [`Firma: ${firm.name}`] : mine.length > 1 ? ['Více firem dohromady. Ke které firmě doklad patří, je v každé tabulce v posledních sloupcích.'] : []), '',
    `prijate-platby.csv: peníze přijaté v období, podle data platby (${pays.length} plateb).`,
    'vystavene-faktury.csv: faktury vystavené v období a kolik z nich je dosud zaplaceno.',
    'faktury: PDF faktur vystavených nebo zaplacených v období.', '',
    'Platby „při osobním setkání“ mohou podléhat evidenci tržeb (EET 2.0). Krafto je do EET neposílá.',
    spent.length ? `vydaje.csv a složka uctenky: výdaje zapsané v období (${spent.length}) a jejich účtenky.` : 'Výdaje v tomhle období v Kraftu zapsané nejsou.',
    ...(loose ? ['', `POZOR, výdaje bez určené firmy: ${loose}. Ve vydaje.csv mají ve sloupci Firma „neurčeno“.`, 'Krafto je přidává do podkladů každé firmy, aby se neztratily. Ověřte, ke které firmě patří, a započítejte je jen jednou.'] : []), ''].join('\r\n')) };
  yield { name: 'prijate-platby.csv', data: csv(['Datum platby', 'Číslo faktury', 'Odběratel', 'IČO odběratele', 'Způsob platby', 'Při osobním setkání', 'Částka Kč', 'Dodavatel', 'IČO dodavatele'],
    [...pays.map((p) => { const q = by.get(p.quote_id) || {}; return [dateCz(p.paid_on), q.invoice_no, q.customer_name, q.customer_ico, METHODS[p.method], onSite(p.method) ? 'ano' : 'ne', p.amount, q.company, q.company_ico]; }),
      ['Celkem', '', '', '', '', '', total, '', '']]) };
  yield { name: 'vystavene-faktury.csv', data: csv(['Číslo faktury', 'Vystaveno', 'DUZP', 'Splatnost', 'Odběratel', 'IČO odběratele', 'Adresa odběratele', 'Předmět', 'Základ Kč', 'Sazba DPH %', 'DPH Kč', 'Celkem Kč', 'Zaplaceno Kč', 'Zbývá Kč', 'Dodavatel', 'IČO dodavatele'],
    inv.filter((q) => q.invoice_issued >= from && q.invoice_issued <= to).reverse().map((q) => [q.invoice_no, dateCz(q.invoice_issued), dateCz(q.invoice_duzp), dateCz(q.invoice_due), q.customer_name, q.customer_ico, q.customer_address, q.title,
      round2(q.subtotal - q.discount), q.vat_payer ? q.vat_rate : '', q.vat, q.total, q.paid, q.left, q.company, q.company_ico])) };
  yield* expenseFiles(env, tenantScope(tenantId), spent, new Map(firms.map((c) => [c.id, c.name])));
  const companies = new Map();
  for (const x of pdfs) {
    if (x.company_id && !companies.has(x.company_id)) {
      companies.set(x.company_id, await env.DB.prepare(`SELECT ${companyFields.join(', ')} FROM companies WHERE id = ?1 AND tenant_id = ?2`).bind(x.company_id, tenantId).first());
    }
    const [q, lines] = await env.DB.batch([
      env.DB.prepare('SELECT * FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(x.id, tenantId),
      env.DB.prepare('SELECT kind, name, unit, qty, unit_price FROM quote_lines WHERE tenant_id = ?1 AND quote_id = ?2 ORDER BY position').bind(tenantId, x.id),
    ]);
    if (!q.results[0]) continue;
    const pdf = await docPdf('invoice', { ...q.results[0], lines: lines.results, prepaid: await prepaidOf(env, tenantId, q.results[0]) }, companies.get(x.company_id) || null);
    yield { name: `faktury/Faktura-${String(x.invoice_no).replace(/[^\w-]/g, '')}.pdf`, data: new Uint8Array(pdf) };
  }
}

export async function accountantZip(env, tenantId, params, allowed = null) {
  const from = params.get('from'), to = params.get('to');
  if (!isDay(from) || !isDay(to) || from > to) throw new HttpError(400, 'Vyberte platné období.');
  const company = str(params.get('company'), 60);
  const [all, spent, { results: rawPays }] = await Promise.all([
    invoices(env, tenantId, allowed),
    expensesIn(env, tenantScope(tenantId, allowed), from, to, company),
    env.DB.prepare('SELECT quote_id, paid_on, amount, method FROM payments WHERE tenant_id = ?1 AND paid_on >= ?2 AND paid_on <= ?3 ORDER BY paid_on, created').bind(tenantId, from, to).all(),
  ]);
  const inv = company ? all.filter((x) => x.company_id === company) : all;
  const ids = new Set(inv.map((x) => x.id));
  const pays = rawPays.filter((p) => ids.has(p.quote_id));
  const paidIds = new Set(pays.map((p) => p.quote_id));
  const pdfs = inv.filter((x) => (x.invoice_issued >= from && x.invoice_issued <= to) || paidIds.has(x.id)).reverse();
  if (!pdfs.length && !spent.length) throw new HttpError(404, 'V tomhle období není žádná faktura, platba ani výdaj.');
  if (pdfs.length > MAX_PDF) throw new HttpError(400, `V období je ${pdfs.length} faktur, najednou jich jde stáhnout ${MAX_PDF}. Vyberte kratší období.`);
  return zipStream(accountantFiles(env, tenantId, inv, pays, pdfs, spent, from, to, company, allowed));
}

// Totéž pro provozovatele Krafta: faktury za předplatné a výdaje platformy.
async function* platformFiles(env, invs, spent, from, to) {
  yield { name: 'Čtěte.txt', data: new TextEncoder().encode([
    `Podklady pro účetní za období ${dateCz(from)} až ${dateCz(to)}, provozovatel aplikace Krafto.`, '',
    `faktury.csv a složka faktury: vystavené a zaplacené faktury (${invs.length}).`,
    `vydaje.csv a složka uctenky: výdaje zapsané v období (${spent.length}).`, ''].join('\r\n')) };
  yield { name: 'faktury.csv', data: new TextEncoder().encode(invoicesCsv(invs)) };
  yield* expenseFiles(env, platformScope, spent);
  for (const x of invs) yield { name: `faktury/Krafto-faktura-${x.number}.pdf`, data: new Uint8Array(await platformInvoicePdf(x)) };
}

export async function platformZip(env, params) {
  const from = params.get('from'), to = params.get('to');
  if (!isDay(from) || !isDay(to) || from > to) throw new HttpError(400, 'Vyberte platné období.');
  const [{ results }, spent] = await Promise.all([
    env.DB.prepare('SELECT * FROM platform_invoices WHERE paid >= ?1 AND paid <= ?2 ORDER BY number').bind(from, to).all(),
    expensesIn(env, platformScope, from, to),
  ]);
  if (!results.length && !spent.length) throw new HttpError(404, 'V tomhle období není žádná faktura ani výdaj.');
  if (results.length > MAX_PDF) throw new HttpError(400, `V období je ${results.length} faktur, najednou jich jde stáhnout ${MAX_PDF}. Vyberte kratší období.`);
  return zipStream(platformFiles(env, results.map(parseInvoice), spent, from, to));
}
