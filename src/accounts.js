// Správa účtů v adminu: seznam s hledáním a filtry, detail, komu se ozvat, prodloužení zkušební verze.
// Admin vidí jen údaje o účtu a počty záznamů, nikdy obsah nabídek a ceníků.
import { HttpError, today, now, num } from './util.js';
import { PLANS, PAID, effectivePlan, trialOver, addDays, getUsage } from './plans.js';
import { isAdminEmail } from './auth.js';

const PAGE = 50;
const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// Skupina účtu pro filtr. Každý účet patří právě do jedné.
function groupOf(t, plan) {
  if (t.status === 'blocked') return 'blocked';
  if (t.status === 'pending') return 'pending';
  if (plan.plan === 'tester') return 'tester';
  if (PAID.includes(plan.plan)) return 'paying';
  return trialOver(t.trial_until) ? 'ended' : 'trial';
}
export const GROUPS = ['paying', 'trial', 'ended', 'tester', 'pending', 'blocked'];

// Základ všech účtů jedním dotazem; počty nabídek a položek se dopočítají jen pro zobrazenou stránku.
async function allAccounts(env) {
  const day = today();
  const { results } = await env.DB.prepare(
    `SELECT t.id, t.name, t.status, t.ai_limit, t.ai_extra, t.quote_extra, t.plan, t.plan_until, t.plan_segments, t.trial_until, t.contacted_at, t.created,
            u.email, u.name AS person, u.email_verified, COALESCE(u.last_login, t.created) AS last_login,
            COALESCE(a.calls, 0) AS ai_month, COALESCE(a.calls_today, 0) AS ai_today, COALESCE(a.cost, 0) AS ai_cost_month_uusd
       FROM tenants t
       LEFT JOIN (SELECT tenant_id, MIN(rowid) AS r FROM memberships GROUP BY tenant_id) f ON f.tenant_id = t.id
       LEFT JOIN memberships m ON m.rowid = f.r
       LEFT JOIN users u ON u.id = m.user_id
       LEFT JOIN (SELECT tenant_id, SUM(calls) AS calls, SUM(CASE WHEN day = ?1 THEN calls ELSE 0 END) AS calls_today, SUM(cost_uusd) AS cost
                    FROM ai_usage WHERE day >= ?2 GROUP BY tenant_id) a ON a.tenant_id = t.id
      ORDER BY t.created DESC`
  ).bind(day, day.slice(0, 8) + '01').all();
  return results.map(({ plan_segments, ...t }) => {
    const ep = effectivePlan({ ...t, plan_segments });
    return { ...t, group: groupOf(t, ep), effective: ep.plan, expired: ep.expired, ends: PAID.includes(ep.stored) ? (ep.next.at(-1) || { to: ep.until }).to : ep.plan === 'free' ? t.trial_until : null };
  });
}

async function withCounts(env, rows) {
  if (!rows.length) return rows;
  const { results } = await env.DB.prepare(
    `SELECT j.value AS id,
            (SELECT COUNT(*) FROM quotes q WHERE q.tenant_id = j.value) AS quotes,
            (SELECT COUNT(*) FROM price_items i WHERE i.tenant_id = j.value) AS items
       FROM json_each(?1) j`
  ).bind(JSON.stringify(rows.map((r) => r.id))).all();
  const by = new Map(results.map((r) => [r.id, r]));
  return rows.map((r) => ({ ...r, quotes: (by.get(r.id) || {}).quotes || 0, items: (by.get(r.id) || {}).items || 0 }));
}

// Dnešní útrata AI proti dennímu stropu celé platformy (viz useAi v plans.js).
export async function aiToday(env) {
  const r = await env.DB.prepare('SELECT COALESCE(SUM(cost_uusd), 0) AS u, COALESCE(SUM(calls), 0) AS n FROM ai_usage WHERE day = ?1').bind(today()).first();
  return { usd: r.u / 1e6, calls: r.n, budget: Number(env.AI_GLOBAL_DAILY_USD) || 10 };
}

const SORT = {
  new: (a, b) => b.created - a.created,
  login: (a, b) => b.last_login - a.last_login,
  ai: (a, b) => b.ai_cost_month_uusd - a.ai_cost_month_uusd,
  ends: (a, b) => (a.ends || '9999').localeCompare(b.ends || '9999'),
  name: (a, b) => a.name.localeCompare(b.name, 'cs'),
};

export async function listAccounts(env, params) {
  const [all, ai] = await Promise.all([allAccounts(env), aiToday(env)]);
  const words = fold(params.get('q')).split(/\s+/).filter(Boolean).slice(0, 6);
  const found = words.length ? all.filter((t) => { const s = fold(`${t.name} ${t.email} ${t.person}`); return words.every((w) => s.includes(w)); }) : all;
  const counts = { all: found.length };
  for (const g of GROUPS) counts[g] = 0;
  for (const t of found) counts[t.group]++;
  const group = GROUPS.includes(params.get('group')) ? params.get('group') : '';
  const list = (group ? found.filter((t) => t.group === group) : found).sort(SORT[params.get('sort')] || SORT.new);
  const pages = Math.max(1, Math.ceil(list.length / PAGE));
  const page = Math.min(pages, Math.max(1, Math.round(num(params.get('page'))) || 1));
  return {
    tenants: await withCounts(env, list.slice((page - 1) * PAGE, page * PAGE)),
    total: list.length, page, pages, counts, aiToday: ai,
    aiMonthUusd: all.reduce((s, t) => s + t.ai_cost_month_uusd, 0),
  };
}

export async function accountDetail(env, id) {
  const t = (await allAccounts(env)).find((x) => x.id === id);
  if (!t) throw new HttpError(404, 'Účet nenalezen.');
  const [[full], files, usage, contact, paid] = await Promise.all([
    withCounts(env, [t]),
    env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM (SELECT size FROM files WHERE tenant_id = ?1 UNION ALL SELECT file_size FROM expenses WHERE tenant_id = ?1 AND file_key IS NOT NULL)').bind(id).first(),
    getUsage(env, id),
    env.DB.prepare('SELECT phone FROM companies WHERE tenant_id = ?1 AND phone <> \'\' ORDER BY is_default DESC, created LIMIT 1').bind(id).first(),
    env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount_czk), 0) AS czk FROM subscriptions WHERE tenant_id = ?1 AND status = 'paid'").bind(id).first(),
  ]);
  const p = PLANS[t.effective];
  return {
    tenant: { ...full, is_admin: isAdminEmail(env, t.email), files: files.n, file_bytes: files.b, phone: contact ? contact.phone : '', paid_count: paid.n, paid_czk: paid.czk,
      quotes_used: usage.quotesCreated, quotes_max: p.quotes == null ? null : p.quotes + t.quote_extra,
      ai_used: p.aiTotal != null ? usage.aiTotal : usage.aiMonth, ai_max: t.ai_limit != null ? t.ai_limit : p.aiTotal ?? p.aiMonth, ai_period: p.aiTotal != null ? 'total' : 'month' },
    dailyAiLimit: Number(env.AI_DAILY_LIMIT) || 40,
  };
}

// Prodloužení zkušební verze (dny a nabídky) a AI dotazy navíc. Dny a nabídky mají smysl jen bez placeného tarifu.
export async function grant(env, id, b) {
  const n = (v, max) => Math.min(max, Math.max(0, Math.round(num(v))));
  const days = n(b.days, 90), quotes = n(b.quotes, 100), ai = n(b.ai, 1000);
  if (!days && !quotes && !ai) throw new HttpError(400, 'Vyplňte, co chcete přidat.');
  const t = await env.DB.prepare('SELECT plan, plan_until, plan_segments, trial_until, quote_extra FROM tenants WHERE id = ?1').bind(id).first();
  if (!t) throw new HttpError(404, 'Účet nenalezen.');
  const free = effectivePlan(t).plan === 'free';
  if ((days || quotes) && !free) throw new HttpError(400, 'Účet má placený nebo testovací tarif. Přidat mu jdou jen AI dotazy.');
  const from = t.trial_until && t.trial_until > today() ? t.trial_until : today();
  let extra = t.quote_extra;
  if (quotes) {
    // Kdo už má nabídek víc, než dovoluje zkušební verze (dřív platil), dostane přidané nabídky opravdu navíc.
    const { quotesCreated } = await getUsage(env, id);
    extra = Math.max(extra, quotesCreated - PLANS.free.quotes) + quotes;
  }
  await env.DB.prepare('UPDATE tenants SET trial_until = ?2, quote_extra = ?3, ai_extra = ai_extra + ?4 WHERE id = ?1')
    .bind(id, days ? addDays(from, days) : t.trial_until, extra, ai).run();
  return { ok: true, trial_until: days ? addDays(from, days) : t.trial_until };
}

// Komu se ozvat: končí předplatné, končí zkušební verze, zaregistroval se a nic nevytvořil, testeři.
// Koho správce označí jako vyřízeného, ten se na 14 dní schová.
export async function outreach(env) {
  const day = today(), t0 = now();
  const all = (await allAccounts(env)).filter((t) => ['paying', 'trial', 'ended', 'tester'].includes(t.group) && !isAdminEmail(env, t.email)
    && !(t.contacted_at && t.contacted_at > t0 - 14 * 86400000));
  const pick = [];
  for (const t of all) {
    if (t.group === 'tester') pick.push({ ...t, why: 'tester' });
    else if (PAID.includes(t.plan) && t.plan_until) {
      if (t.ends <= addDays(day, 14) && t.ends >= addDays(day, -30)) pick.push({ ...t, why: 'plan' });
    } else if (t.effective === 'free' && t.trial_until && t.trial_until <= addDays(day, 3)) {
      if (t.trial_until >= addDays(day, -14)) pick.push({ ...t, why: 'trial' });
    } else if (t.group === 'trial' && t.created < t0 - 2 * 86400000) pick.push({ ...t, why: 'idle' });
  }
  const rows = (await withCounts(env, pick)).filter((t) => t.why !== 'idle' || !t.quotes);
  const { results: phones } = rows.length ? await env.DB.prepare(
    "SELECT tenant_id, MAX(phone) AS phone FROM companies WHERE phone <> '' AND tenant_id IN (SELECT value FROM json_each(?1)) GROUP BY tenant_id"
  ).bind(JSON.stringify(rows.map((r) => r.id))).all() : { results: [] };
  const tel = new Map(phones.map((p) => [p.tenant_id, p.phone]));
  const order = ['plan', 'trial', 'idle', 'tester'];
  return rows
    .map((t) => ({ id: t.id, name: t.name, person: t.person, email: t.email, phone: tel.get(t.id) || '', why: t.why, ends: t.ends, created: t.created, last_login: t.last_login, quotes: t.quotes, items: t.items, ai_month: t.ai_month }))
    .sort((a, b) => order.indexOf(a.why) - order.indexOf(b.why) || (a.ends || '').localeCompare(b.ends || ''));
}
