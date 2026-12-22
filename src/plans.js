// Tarify Krafto. Placený tarif platí do tenants.plan_until, pak se účet vrátí do zkušební verze.
// quotes: max. vytvořených nabídek celkem (null = neomezeně), aiTotal: AI dotazů celkem (zkušební verze),
// aiMonth: AI dotazů za kalendářní měsíc, companies: max. fakturačních firem.
// Zkušební verze platí TRIAL_DAYS dní od registrace (tenants.trial_until), pak nejde založit nabídku ani použít AI.
import { HttpError, today, now } from './util.js';
import { sendMail, mailReady, escHtml } from './mail.js';

export const PLANS = {
  free:   { name: 'Zkušební', quotes: 3, aiTotal: 15, aiMonth: null, companies: 1, ai: 'presnejsi' },
  start:  { name: 'Start', price: 249, quotes: null, aiTotal: null, aiMonth: 50, companies: 1, ai: 'bezna' },
  profi:  { name: 'Profi', price: 449, quotes: null, aiTotal: null, aiMonth: 150, companies: 3, ai: 'presnejsi' },
  tym:    { name: 'Tým', price: 849, quotes: null, aiTotal: null, aiMonth: 250, companies: 10, ai: 'presnejsi' },
  tester: { name: 'Tester (zdarma)', quotes: null, aiTotal: null, aiMonth: 300, companies: 10, ai: 'presnejsi' },
};

// Dvě úrovně AI pro návrh položek nabídky. Rozhoduje jen tarif, zákazník nic nepřepíná.
// Přesnější AI má i zkušební verze, ať první dojem odpovídá tomu, co aplikace umí. Import ceníků je pro všechny stejný.
export const AI_NAMES = { bezna: 'Běžná AI', presnejsi: 'Přesnější AI' };
export const aiModelFor = (env, plan) => (PLANS[planKey(plan)].ai === 'bezna'
  ? { model: env.CLAUDE_MODEL_BASIC || env.CLAUDE_MODEL, effort: env.CLAUDE_EFFORT_BASIC }
  : { model: env.CLAUDE_MODEL, effort: env.CLAUDE_EFFORT });

export const planKey = (p) => (PLANS[p] ? p : 'free');

export const TRIAL_DAYS = 14;
export function addDays(isoDate, days) {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
const dateCz = (iso) => { const [y, m, d] = String(iso).split('-'); return `${Number(d)}. ${Number(m)}. ${y}`; };
export const trialOver = (trialUntil) => !trialUntil || trialUntil < today();

// Ceny předplatného v Kč za celé období (měsíce → částka). Jediné místo, kde ceny jsou: úvodní stránka
// je načítá z GET /api/plans (publicPlans níže), aplikace z /api/billing. Čísla v public/index.html jsou jen
// výchozí text pro případ, že API neodpoví; po změně je ale dobré je upravit taky.
export const PRICES = {
  start: { 1: 249, 3: 709, 6: 1349, 12: 2390 },
  profi: { 1: 449, 3: 1279, 6: 2419, 12: 4290 },
  tym: { 1: 849, 3: 2419, 6: 4579, 12: 8149 },
};
export const PAID = Object.keys(PRICES);

// Dokoupení AI dotazů navíc k tarifu (jen Profi a Tým). Dotazy nepropadají a čerpají se až po vyčerpání
// měsíčního limitu tarifu. Cena vychází z průměrné ceny dotazu (cca 0,71 Kč, viz Excel s cenami AI)
// s rezervou na náročné dotazy s fotkami: i kdyby šly všechny dotazy s fotkami (cca 1 Kč), balíček se nedostane do ztráty.
export const PACKS = {
  ai100: { name: 'AI balíček 100 dotazů', calls: 100, price: 149 },
  ai300: { name: 'AI balíček 300 dotazů', calls: 300, price: 399 },
};
export const PACK_PLANS = ['profi', 'tym'];

// Veřejné údaje o tarifech pro úvodní stránku (GET /api/plans). Jen placené tarify z PAID, nikdy tester,
// a nic z databáze.
export function publicPlans() {
  return {
    trial: { days: TRIAL_DAYS, quotes: PLANS.free.quotes, ai: PLANS.free.aiTotal },
    plans: PAID.map((id) => ({
      id, name: PLANS[id].name, ai: AI_NAMES[PLANS[id].ai], aiMonth: PLANS[id].aiMonth, companies: PLANS[id].companies,
      packs: PACK_PLANS.includes(id), prices: { ...PRICES[id] },
    })),
    packs: Object.entries(PACKS).map(([id, k]) => ({ id, calls: k.calls, price: k.price })),
  };
}
export const isPack = (k) => Object.prototype.hasOwnProperty.call(PACKS, k);
export const productName = (k) => (isPack(k) ? PACKS[k].name : PLANS[k] ? PLANS[k].name : k);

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

// Jednou za den pošle správci upozornění (kind: ai50 = útrata přešla polovinu denního rozpočtu, ai100 = vyčerpán).
async function budgetAlert(env, kind, spentUsd, budget) {
  try {
    if (!mailReady(env)) return;
    const res = await env.DB.prepare('INSERT OR IGNORE INTO sys_flags (key, created) VALUES (?1, ?2)').bind(`${kind}:${today()}`, now()).run();
    if (!res.meta.changes) return;
    const to = String(env.ALERT_EMAIL || 'kontakt@krafto.cz').trim();
    const what = kind === 'ai100'
      ? `Denní rozpočet AI (${budget} USD) je vyčerpaný. Do půlnoci UTC AI zákazníkům nepoběží.`
      : `Útrata za AI dnes přešla polovinu denního rozpočtu: ${spentUsd.toFixed(2)} z ${budget} USD.`;
    const html = `<p>${escHtml(what)}</p><p>Kdo AI používá nejvíc, najdete v adminu v části Účty. Rozpočet mění proměnná AI_GLOBAL_DAILY_USD ve wrangler.jsonc.</p>`;
    await sendMail(env, { to: [to], fromName: 'Krafto', subject: kind === 'ai100' ? 'Krafto: denní rozpočet AI vyčerpán' : 'Krafto: útrata AI přešla 50 % denního stropu', html, text: `${what}\nKdo AI používá nejvíc, najdete v adminu v části Účty.` });
  } catch (e) {
    console.error('budget alert', e);
  }
}

// Ověří limity a započítá n dotazů na AI (dlouhý ceník = víc dotazů). Volat těsně před dotazem na AI.
// Po vyčerpání měsíčního limitu tarifu se čerpají dokoupené dotazy (tenants.ai_extra).
export async function useAi(env, tenant, n = 1) {
  // Globální denní rozpočet na AI pro celou platformu (ochrana kreditu Claude API před zneužitím).
  const budget = Number(env.AI_GLOBAL_DAILY_USD) || 10;
  const spent = await env.DB.prepare('SELECT COALESCE(SUM(cost_uusd), 0) AS u FROM ai_usage WHERE day = ?1').bind(today()).first();
  if (spent.u >= budget * 1e6) {
    await budgetAlert(env, 'ai100', spent.u / 1e6, budget);
    throw new HttpError(503, 'AI je dnes přetížená. Nabídku zatím sestavte ručně z ceníku, zítra AI zase poběží.');
  }
  if (spent.u >= budget * 0.5e6) await budgetAlert(env, 'ai50', spent.u / 1e6, budget);
  await checkTrial(env, tenant);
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
    // Část dotazů nad limit tarifu se zkusí vzít z dokoupených (atomicky, jen když jich je dost).
    const over = Math.min(n, used + n - limit);
    let covered = false;
    if (period === 'month') {
      const r = await env.DB.prepare('UPDATE tenants SET ai_extra = ai_extra - ?2 WHERE id = ?1 AND ai_extra >= ?2').bind(tenant.id, over).run();
      covered = r.meta.changes > 0;
    }
    if (!covered) {
      const ex = period === 'month' ? await env.DB.prepare('SELECT ai_extra FROM tenants WHERE id = ?1').bind(tenant.id).first() : null;
      const extra = ex ? ex.ai_extra || 0 : 0;
      const left = Math.max(0, limit - used) + extra;
      const canBuy = PACK_PLANS.includes(planKey(tenant.plan));
      if (left > 0) {
        throw new HttpError(402, `Na tohle je potřeba ${n} dotazů na AI, zbývá vám ${left}. Vyberte menší rozsah stran${canBuy ? ', nebo si v Předplatném dokupte dotazy' : ''}.`);
      }
      throw new HttpError(402, period === 'total'
        ? `Zkušební verze obsahuje ${limit} AI dotazů a ty jsou vyčerpané. ${UPGRADE}`
        : canBuy
          ? `Tento měsíc jste využili všech ${limit} AI dotazů z tarifu. Další dotazy si můžete dokoupit v Předplatném, nebo počkejte na další měsíc.`
          : `Tento měsíc jste využili všech ${limit} AI dotazů z tarifu. Další měsíc se obnoví, nebo přejděte na vyšší tarif.`);
    }
  }
  await env.DB.prepare(
    `INSERT INTO ai_usage (tenant_id, day, calls) VALUES (?1, ?2, ?3)
     ON CONFLICT(tenant_id, day) DO UPDATE SET calls = calls + ?3`
  ).bind(tenant.id, today(), n).run();
}

// Vrátí dotazy, které kvůli chybě AI neproběhly. Pokud šly nad limit tarifu, vrátí je mezi dokoupené.
export async function refundAi(env, tenantId, n = 1) {
  if (n <= 0) return;
  const t = await env.DB.prepare('SELECT plan, plan_until, ai_limit FROM tenants WHERE id = ?1').bind(tenantId).first();
  const stmts = [env.DB.prepare('UPDATE ai_usage SET calls = MAX(calls - ?3, 0) WHERE tenant_id = ?1 AND day = ?2').bind(tenantId, today(), n)];
  if (t) {
    const { limit, period } = aiLimitFor(effectivePlan(t.plan, t.plan_until).plan, t.ai_limit);
    if (period === 'month') {
      const u = await getUsage(env, tenantId);
      const back = Math.min(n, Math.max(0, u.aiMonth - limit));
      if (back > 0) stmts.push(env.DB.prepare('UPDATE tenants SET ai_extra = ai_extra + ?2 WHERE id = ?1').bind(tenantId, back));
    }
  }
  await env.DB.batch(stmts);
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

// Zkušební doba: po trial_until ve zkušební verzi nejde založit nabídku ani použít AI.
async function checkTrial(env, tenant) {
  if (planKey(tenant.plan) !== 'free') return;
  const r = await env.DB.prepare('SELECT trial_until FROM tenants WHERE id = ?1').bind(tenant.id).first();
  const until = r && r.trial_until;
  if (trialOver(until)) {
    throw new HttpError(402, `Zkušební verze ${until ? `skončila ${dateCz(until)}` : 'skončila'}. Hotové nabídky můžete dál upravovat, tisknout a posílat. ${UPGRADE}`);
  }
}

export async function checkQuoteAllowed(env, tenant) {
  const p = PLANS[planKey(tenant.plan)];
  if (p.quotes == null) return;
  await checkTrial(env, tenant);
  const u = await getUsage(env, tenant.id);
  if (u.quotesCreated >= p.quotes) {
    throw new HttpError(402, `Zkušební verze obsahuje ${p.quotes === 1 ? 'jednu nabídku' : `${p.quotes} nabídky`}. Ty můžete dál upravovat a tisknout. ${UPGRADE}`);
  }
}

export async function checkCompanyAllowed(env, tenant) {
  const p = PLANS[planKey(tenant.plan)];
  const u = await getUsage(env, tenant.id);
  if (u.companies >= p.companies) {
    throw new HttpError(402, `Tarif ${p.name} umožňuje ${p.companies === 1 ? 'jednu firmu' : `${p.companies} firem`}. Pro další firmy přejděte na vyšší tarif.`);
  }
}
