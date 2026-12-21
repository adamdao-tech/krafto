// Tarify Krafto. Placený tarif platí do tenants.plan_until, pak se účet vrátí do zkušební verze.
// quotes: max. vytvořených nabídek celkem (null = neomezeně), aiTotal: AI dotazů celkem (zkušební verze),
// aiMonth: AI dotazů za kalendářní měsíc, companies: max. fakturačních firem.
import { HttpError, today } from './util.js';

export const PLANS = {
  free:   { name: 'Zkušební', quotes: 1, aiTotal: 5, aiMonth: null, companies: 1 },
  start:  { name: 'Start', price: 249, quotes: null, aiTotal: null, aiMonth: 30, companies: 1 },
  profi:  { name: 'Profi', price: 449, quotes: null, aiTotal: null, aiMonth: 150, companies: 3 },
  tym:    { name: 'Tým', price: 849, quotes: null, aiTotal: null, aiMonth: 500, companies: 10 },
  tester: { name: 'Tester (zdarma)', quotes: null, aiTotal: null, aiMonth: 300, companies: 10 },
};

export const planKey = (p) => (PLANS[p] ? p : 'free');

// Ceny předplatného v Kč za celé období (měsíce → částka). Musí odpovídat public/landing.js.
export const PRICES = {
  start: { 1: 249, 3: 709, 6: 1349, 12: 2390 },
  profi: { 1: 449, 3: 1279, 6: 2419, 12: 4290 },
  tym: { 1: 849, 3: 2419, 6: 4579, 12: 8149 },
};
export const PAID = Object.keys(PRICES);

// Skutečný tarif účtu: zaplacený tarif po datu plan_until propadne do zkušební verze.
export function effectivePlan(plan, until) {
  const key = planKey(plan);
  const expired = PAID.includes(key) && !!until && until < today();
  return { plan: expired ? 'free' : key, stored: key, until: until || null, expired };
}

// Odeslání nabídek e-mailem: zkušební verze celkem, ostatní za den.
export const MAIL_LIMITS = { freeTotal: 3, perDay: 40 };

const UPGRADE = 'Pro pokračování si vyberte tarif, napište nám na kontakt@krafto.cz.';

export async function getUsage(env, tenantId) {
  const day = today();
  const r = await env.DB.prepare(
    `SELECT
       (SELECT COALESCE(json_extract(settings, '$.nextQuoteNo'), 1) - 1 FROM tenants WHERE id = ?1) AS quotes_created,
       (SELECT COUNT(*) FROM companies WHERE tenant_id = ?1) AS companies,
       (SELECT COALESCE(SUM(calls), 0) FROM ai_usage WHERE tenant_id = ?1 AND day >= ?2) AS ai_month,
       (SELECT COALESCE(SUM(calls), 0) FROM ai_usage WHERE tenant_id = ?1) AS ai_total,
       (SELECT COALESCE(SUM(calls), 0) FROM ai_usage WHERE tenant_id = ?1 AND day = ?3) AS ai_today`
  ).bind(tenantId, day.slice(0, 8) + '01', day).first();
  return {
    quotesCreated: r.quotes_created || 0, companies: r.companies || 0,
    aiMonth: r.ai_month || 0, aiTotal: r.ai_total || 0, aiToday: r.ai_today || 0,
  };
}

// Limit AI pro účet: zkušební verze celkem, ostatní tarify za měsíc. aiLimit z adminu limit přepíše.
export function aiLimitFor(plan, aiLimit) {
  const p = PLANS[planKey(plan)];
  const base = p.aiTotal != null ? p.aiTotal : p.aiMonth;
  return { limit: aiLimit != null ? Number(aiLimit) : base, period: p.aiTotal != null ? 'total' : 'month' };
}

// Ověří limity a započítá n dotazů na AI (dlouhý ceník = víc dotazů). Volat těsně před dotazem na AI.
export async function useAi(env, tenant, n = 1) {
  // Globální denní rozpočet na AI pro celou platformu (ochrana kreditu Claude API před zneužitím).
  const budget = Number(env.AI_GLOBAL_DAILY_USD) || 10;
  const spent = await env.DB.prepare('SELECT COALESCE(SUM(cost_uusd), 0) AS u FROM ai_usage WHERE day = ?1').bind(today()).first();
  if (spent.u >= budget * 1e6) throw new HttpError(503, 'AI je dnes přetížená. Nabídku zatím sestavte ručně z ceníku, zítra AI zase poběží.');
  const u = await getUsage(env, tenant.id);
  const daily = Number(env.AI_DAILY_LIMIT) || 40;
  if (u.aiToday + n > daily) {
    throw new HttpError(429, u.aiToday >= daily
      ? `Dnešní bezpečnostní limit AI (${daily} dotazů) je vyčerpaný. Zítra se obnoví.`
      : `Na tohle je potřeba ${n} dotazů na AI, dnes zbývá ${daily - u.aiToday}. Vyberte menší rozsah stran, nebo to zkuste zítra.`);
  }
  const { limit, period } = aiLimitFor(tenant.plan, tenant.aiLimit);
  const used = period === 'total' ? u.aiTotal : u.aiMonth;
  if (used + n > limit) {
    if (used < limit) {
      throw new HttpError(402, `Na tohle je potřeba ${n} dotazů na AI, zbývá vám ${limit - used}. Vyberte menší rozsah stran.`);
    }
    throw new HttpError(402, period === 'total'
      ? `Zkušební verze obsahuje ${limit} AI dotazů a ty jsou vyčerpané. ${UPGRADE}`
      : `Tento měsíc jste využili všech ${limit} AI dotazů z tarifu. Další měsíc se obnoví, nebo přejděte na vyšší tarif.`);
  }
  await env.DB.prepare(
    `INSERT INTO ai_usage (tenant_id, day, calls) VALUES (?1, ?2, ?3)
     ON CONFLICT(tenant_id, day) DO UPDATE SET calls = calls + ?3`
  ).bind(tenant.id, today(), n).run();
}

// Vrátí dotazy, které kvůli chybě AI neproběhly.
export async function refundAi(env, tenantId, n = 1) {
  if (n <= 0) return;
  await env.DB.prepare('UPDATE ai_usage SET calls = MAX(calls - ?3, 0) WHERE tenant_id = ?1 AND day = ?2')
    .bind(tenantId, today(), n).run();
}

// Spustí dotaz na AI se započtením do limitu. Když AI selže, dotaz se uživateli vrátí,
// aby kvůli výpadku nepřišel o zkušební dotazy.
export async function withAi(env, tenant, fn) {
  await useAi(env, tenant);
  try {
    return await fn();
  } catch (e) {
    await refundAi(env, tenant.id, 1);
    throw e;
  }
}

export async function checkQuoteAllowed(env, tenant) {
  const p = PLANS[planKey(tenant.plan)];
  if (p.quotes == null) return;
  const u = await getUsage(env, tenant.id);
  if (u.quotesCreated >= p.quotes) {
    throw new HttpError(402, `Zkušební verze obsahuje ${p.quotes === 1 ? 'jednu nabídku' : `${p.quotes} nabídky`}. Tu můžete dál upravovat a tisknout. ${UPGRADE}`);
  }
}

export async function checkCompanyAllowed(env, tenant) {
  const p = PLANS[planKey(tenant.plan)];
  const u = await getUsage(env, tenant.id);
  if (u.companies >= p.companies) {
    throw new HttpError(402, `Tarif ${p.name} umožňuje ${p.companies === 1 ? 'jednu firmu' : `${p.companies} firem`}. Pro další firmy přejděte na vyšší tarif.`);
  }
}
