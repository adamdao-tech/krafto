// Oprávnění členů účtu. Jediné místo, kde je napsané, co která cesta API potřebuje.
//
// Pravidlo je „oprávnění“ nebo „oprávnění záznam“. Router (handleApi ve worker.js) ověří oprávnění role a pak i to,
// že záznam z adresy patří k firmě, ke které má člen přístup. Přihlášená cesta bez pravidla aplikaci nespustí.
// Majitel má všechna oprávnění a všechny firmy; tenant_id v dotazech hlídá každá cesta sama jako dřív.
import { HttpError } from './util.js';

export const OWNER = 'owner';

// self: vlastní přihlášení · quotes: nabídky, fotky, odesílání · prices: ceník a sady · costs: nákupní ceny a přirážky
// Jen majitel: pricesDelete (smazat celý ceník), company (údaje firem), settings, billing, team, account (export a smazání)
export const ROLES = {
  kolega: { name: 'Kolega', perms: ['self', 'quotes', 'prices', 'costs', 'ai', 'invoices', 'expenses', 'support'] },
};

export const RULES = {
  'POST /api/auth/device-link': 'self',
  'POST /api/auth/resend-verify': 'self',
  'GET /api/2fa': 'self',
  'POST /api/2fa/setup': 'self',
  'POST /api/2fa/enable': 'self',
  'POST /api/2fa/disable': 'self',
  'GET /api/me': 'self',

  'PUT /api/settings': 'settings',
  'GET /api/setup': 'settings',
  'GET /api/companies': 'self',
  'POST /api/companies': 'company',
  'PUT /api/companies/:id': 'company',
  'DELETE /api/companies/:id': 'company',
  'GET /api/ares/:ico': 'company',

  'GET /api/trades/:key': 'self',
  'GET /api/guide': 'self',
  'GET /api/guide/img/:name': 'self',
  'GET /api/items': 'prices',
  'POST /api/items': 'prices',
  'POST /api/items/bulk': 'prices',
  'PUT /api/items/:id': 'prices',
  'DELETE /api/items/:id': 'prices',
  'DELETE /api/items/source/:id': 'pricesDelete',
  'GET /api/kits': 'prices',
  'POST /api/kits': 'prices',
  'POST /api/kits/preview': 'prices',
  'PUT /api/kits/:id': 'prices',
  'DELETE /api/kits/:id': 'prices',
  'POST /api/kits/:id/expand': 'quotes',

  'GET /api/quotes': 'quotes',
  'POST /api/quotes': 'quotes',
  'GET /api/quotes/:id': 'quotes quote',
  'PUT /api/quotes/:id': 'quotes quote',
  'DELETE /api/quotes/:id': 'quotes quote',
  'POST /api/quotes/:id/files': 'quotes quote',
  'GET /api/files/:id': 'self file',
  'DELETE /api/files/:id': 'quotes file',
  'GET /api/quotes/:id/pdf': 'quotes quote',
  'POST /api/quotes/:id/send': 'quotes quote',
  'POST /api/quotes/:id/sent-own': 'quotes quote',
  'POST /api/quotes/:id/share': 'quotes quote',
  'DELETE /api/quotes/:id/share': 'quotes quote',
  'GET /api/quotes/:id/versions/:v/pdf': 'quotes quote',
  'POST /api/quotes/:id/versions/:v/restore': 'quotes quote',
  'GET /api/quotes/:id/emails': 'quotes quote',

  'POST /api/ai/import-pricelist': 'ai',
  'POST /api/ai/intake': 'ai',
  'POST /api/ai/transcribe': 'ai',

  'POST /api/quotes/:id/invoice': 'invoices quote',
  'POST /api/quotes/:id/payments': 'invoices quote',
  'DELETE /api/payments/:id': 'invoices payment',
  'GET /api/invoices': 'invoices',
  'GET /api/invoices/export': 'invoices',
  'GET /api/expenses': 'expenses',
  'POST /api/expenses': 'expenses',
  'PUT /api/expenses/:id': 'expenses expense',
  'DELETE /api/expenses/:id': 'expenses expense',
  'GET /api/expenses/:id/file': 'expenses expense',

  'GET /api/team': 'team',
  'POST /api/team/invites': 'team',
  'POST /api/team/invites/:id/resend': 'team',
  'DELETE /api/team/invites/:id': 'team',
  'PUT /api/team/members/:id': 'team',
  'DELETE /api/team/members/:id': 'team',

  'GET /api/account/export': 'account',
  'POST /api/account/delete': 'account',
  'GET /api/billing': 'billing',
  'POST /api/billing/order': 'billing',
  'DELETE /api/billing/order/:id': 'billing',
  'GET /api/billing/invoices/:id/pdf': 'billing',

  'GET /api/tickets': 'support',
  'POST /api/tickets': 'support',
  'GET /api/tickets/:id': 'support ticket',
  'POST /api/tickets/:id/resolve': 'support ticket',
  'POST /api/tickets/:id/messages': 'support ticket',
};

// Pravidlo pro cestu; volá se při startu. Zapomenuté pravidlo se tak nedostane ani na dev.
export function ruleFor(method, pattern) {
  const rule = RULES[`${method} ${pattern}`];
  if (!rule) throw new Error(`Cesta ${method} ${pattern} nemá v src/access.js určené oprávnění.`);
  const [perm, record] = rule.split(' ');
  return { perm, record };
}

export const isOwner = (session) => session.role === OWNER;
// Neznámá role nesmí nic.
export const can = (session, perm) => isOwner(session) || (ROLES[session.role]?.perms || []).includes(perm);

// Firmy, ke kterým má člen přístup: null = všechny, jinak seznam ID (i prázdný).
export const allowedCompanies = (session) => session.companies;
// Tentýž seznam jako hodnota do SQL: (?N IS NULL OR company_id IN (SELECT value FROM json_each(?N))).
export const companiesJson = (session) => (session.companies === null ? null : JSON.stringify(session.companies));
export const companyOk = (session, companyId) => session.companies === null || (!!companyId && session.companies.includes(companyId));

const MISSING = { quote: 'Nabídka nenalezena.', file: 'Soubor nenalezen.', payment: 'Platba nenalezena.', expense: 'Výdaj nenalezen.', ticket: 'Tiket nenalezen.' };

// Záznam z adresy musí patřit k firmě člena, požadavek na podporu jeho autorovi. Cizí záznam vypadá jako neexistující,
// aby se z odpovědi nedalo poznat, že v účtu je.
async function recordOk(env, session, record, id) {
  const one = (sql) => env.DB.prepare(sql).bind(id, session.tenantId).first();
  if (record === 'ticket') { const t = await one('SELECT user_id FROM tickets WHERE id = ?1 AND tenant_id = ?2'); return !!t && t.user_id === session.userId; }
  if (record === 'quote') { const q = await one('SELECT company_id FROM quotes WHERE id = ?1 AND tenant_id = ?2'); return !!q && companyOk(session, q.company_id); }
  if (record === 'expense') { const e = await one('SELECT company_id FROM expenses WHERE id = ?1 AND tenant_id = ?2'); return !!e && companyOk(session, e.company_id); }
  if (record === 'payment') {
    const p = await one('SELECT q.company_id FROM payments p JOIN quotes q ON q.id = p.quote_id AND q.tenant_id = p.tenant_id WHERE p.id = ?1 AND p.tenant_id = ?2');
    return !!p && companyOk(session, p.company_id);
  }
  if (record === 'file') {
    const f = await one(`SELECT f.quote_id, f.ticket_id, q.company_id, t.user_id FROM files f
      LEFT JOIN quotes q ON q.id = f.quote_id AND q.tenant_id = f.tenant_id LEFT JOIN tickets t ON t.id = f.ticket_id AND t.tenant_id = f.tenant_id
      WHERE f.id = ?1 AND f.tenant_id = ?2`);
    if (!f) return false;
    return f.ticket_id ? f.user_id === session.userId : !!f.quote_id && companyOk(session, f.company_id);
  }
  return false;
}

export async function authorize(env, session, { perm, record }, params) {
  if (isOwner(session)) return;
  if (!can(session, perm)) throw new HttpError(403, 'Tohle může jen majitel účtu.', 'forbidden');
  if (record && !(await recordOk(env, session, record, params.id))) throw new HttpError(404, MISSING[record]);
}
