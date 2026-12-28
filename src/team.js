// Tým: pozvánky a členové účtu. tenantId je vždy ze session majitele, u přijetí pozvánky z ní samotné.
import { HttpError, uid, now, str, today } from './util.js';
import { hashPassword, isAdminEmail, newSecretToken, hashToken, hitLimit } from './auth.js';
import { OWNER, ROLES } from './access.js';
import { effectivePlan, teamSeats, aiLimitFor } from './plans.js';
import { emailOk } from './mail.js';

const INVITE_TTL = 48 * 3600000;
const DEFAULT_ROLE = 'kolega';
const PENDING = 'used_at IS NULL AND revoked_at IS NULL';

async function seatsOf(env, tenantId) {
  const t = await env.DB.prepare('SELECT plan, plan_until, plan_segments FROM tenants WHERE id = ?1').bind(tenantId).first();
  return t ? teamSeats(env, effectivePlan(t).plan) : 1;
}
const needTeam = (max) => { if (max < 2) throw new HttpError(402, 'Kolegy můžete zvát v tarifu Tým.'); };
const full = (max) => new HttpError(409, `Tým je plný: v tarifu je ${max} lidí včetně vás a počítají se i čekající pozvánky.`);

// Ke kterým firmám bude mít člen přístup. Firmy musí patřit tomuto účtu.
async function readAccess(env, tenantId, b) {
  // Bez firmy by „všechny“ znamenalo přístup ke každé, kterou majitel teprve přidá, aniž by o tom věděl.
  if (!await env.DB.prepare('SELECT 1 FROM companies WHERE tenant_id = ?1 LIMIT 1').bind(tenantId).first()) {
    throw new HttpError(400, 'Nejdřív přidejte firmu. Kolega dostane přístup ke konkrétním firmám.');
  }
  if (b.all_companies === true) return { all: 1, companies: [] };
  const ids = [...new Set((Array.isArray(b.companies) ? b.companies : []).map((x) => str(x, 60)).filter(Boolean))].slice(0, 50);
  if (!ids.length) throw new HttpError(400, 'Vyberte aspoň jednu firmu.');
  const { results } = await env.DB.prepare('SELECT id FROM companies WHERE tenant_id = ?1 AND id IN (SELECT value FROM json_each(?2))').bind(tenantId, JSON.stringify(ids)).all();
  if (results.length !== ids.length) throw new HttpError(400, 'Vybraná firma neexistuje.');
  return { all: 0, companies: ids };
}

// Kdo kolik použil AI tento a minulý měsíc. Kdo už v týmu není, v rozpisu zůstává, jinak by nesedl součet.
async function aiByMember(env, tenantId) {
  const month = `${today().slice(0, 8)}01`, prev = new Date(`${month}T12:00:00Z`);
  prev.setUTCMonth(prev.getUTCMonth() - 1);
  const { results } = await env.DB.prepare(
    `SELECT a.user_id AS id, COALESCE((SELECT NULLIF(u.name, '') FROM users u WHERE u.id = a.user_id), MAX(a.name)) AS name,
            SUM(CASE WHEN a.day >= ?2 THEN a.calls ELSE 0 END) AS month, SUM(CASE WHEN a.day < ?2 THEN a.calls ELSE 0 END) AS last,
            NOT EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = ?1 AND m.user_id = a.user_id) AS gone
       FROM ai_usage_members a WHERE a.tenant_id = ?1 AND a.day >= ?3 GROUP BY a.user_id ORDER BY month DESC, last DESC`
  ).bind(tenantId, month, prev.toISOString().slice(0, 10)).all();
  return results.map((x) => ({ ...x, gone: !!x.gone }));
}

export async function teamOverview(env, session) {
  const t = now();
  const tenant = await env.DB.prepare('SELECT plan, plan_until, plan_segments, ai_limit FROM tenants WHERE id = ?1').bind(session.tenantId).first();
  const [ai, max, { results: members }, { results: invites }] = await Promise.all([
    aiByMember(env, session.tenantId),
    seatsOf(env, session.tenantId),
    env.DB.prepare(
      `SELECT u.id, u.email, u.name, u.last_login, m.role, m.created, m.all_companies,
              (SELECT json_group_array(mc.company_id) FROM member_companies mc WHERE mc.tenant_id = m.tenant_id AND mc.user_id = m.user_id) AS companies
         FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = ?1 ORDER BY m.role = '${OWNER}' DESC, m.created`).bind(session.tenantId).all(),
    env.DB.prepare(`SELECT id, email, role, all_companies, companies, created, expires FROM invites WHERE tenant_id = ?1 AND ${PENDING} ORDER BY created DESC`).bind(session.tenantId).all(),
  ]);
  const access = (x) => ({ ...x, all_companies: x.role === OWNER || !!x.all_companies, companies: JSON.parse(x.companies) });
  const waiting = invites.filter((i) => i.expires > t);
  return {
    seats: { max, used: members.length + waiting.length },
    ai: { ...aiLimitFor(effectivePlan(tenant).plan, tenant.ai_limit), used: ai.reduce((n, x) => n + x.month, 0), people: ai },
    members: members.map((m) => ({ ...access(m), roleName: m.role === OWNER ? 'Majitel' : (ROLES[m.role] || { name: m.role }).name, me: m.id === session.userId })),
    invites: invites.map((i) => ({ ...access(i), expired: i.expires <= t })),
  };
}

// Založí pozvánku a vrátí odkazový token pro e-mail. Starší čekající pozvánku na stejnou adresu nahradí.
export async function createInvite(env, session, b) {
  const email = str(b.email, 200).toLowerCase();
  if (!emailOk(email)) throw new HttpError(400, 'Zadejte platný e-mail.');
  // Majitel musí vědět, že kolega uvidí nákupní ceny. Hlídá to i server, ne jen zaškrtávátko v aplikaci.
  if (b.costs_ok !== true) throw new HttpError(400, 'Potvrďte prosím, že kolega uvidí nákupní ceny a přirážky.');
  const max = await seatsOf(env, session.tenantId);
  needTeam(max);
  const a = await readAccess(env, session.tenantId, b);
  await hitLimit(env, `invite:${session.tenantId}`, 20, 86400000, 'Dnes jste poslali už 20 pozvánek. Zkuste to zítra.');
  // Pozvánka na adresu správce platformy by přes nový účet otevřela administraci.
  if (isAdminEmail(env, email) || await env.DB.prepare('SELECT 1 FROM users WHERE email = ?1').bind(email).first()) {
    throw new HttpError(409, 'Tenhle e-mail už v Kraftu účet má, a proto ho zatím do týmu pozvat nejde. Použijte jinou adresu.');
  }
  const id = uid(), token = newSecretToken(), t = now();
  const res = await env.DB.batch([
    env.DB.prepare(`UPDATE invites SET revoked_at = ?3 WHERE tenant_id = ?1 AND email = ?2 AND ${PENDING}`).bind(session.tenantId, email, t),
    env.DB.prepare('DELETE FROM invites WHERE tenant_id = ?1 AND expires < ?2').bind(session.tenantId, t - 30 * 86400000),
    env.DB.prepare(
      `INSERT INTO invites (id, tenant_id, email, token_hash, role, all_companies, companies, invited_by, created, expires)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
        WHERE (SELECT COUNT(*) FROM memberships WHERE tenant_id = ?2) + (SELECT COUNT(*) FROM invites WHERE tenant_id = ?2 AND ${PENDING} AND expires > ?9) < ?11`
    ).bind(id, session.tenantId, email, await hashToken(token), DEFAULT_ROLE, a.all, JSON.stringify(a.companies), session.userId, t, t + INVITE_TTL, max),
  ]);
  if (!res[2].meta.changes) throw full(max);
  return { id, email, token, expires: t + INVITE_TTL };
}

// Nový odkaz ke stejné pozvánce, platí dalších 48 hodin. Dřívější odkaz tím končí.
export async function renewInvite(env, session, id) {
  const max = await seatsOf(env, session.tenantId);
  needTeam(max);
  await hitLimit(env, `invite:${session.tenantId}`, 20, 86400000, 'Dnes jste poslali už 20 pozvánek. Zkuste to zítra.');
  const token = newSecretToken(), t = now();
  const row = await env.DB.prepare(
    `UPDATE invites SET token_hash = ?3, expires = ?4 WHERE id = ?1 AND tenant_id = ?2 AND ${PENDING}
        AND (SELECT COUNT(*) FROM memberships WHERE tenant_id = ?2) + (SELECT COUNT(*) FROM invites i WHERE i.tenant_id = ?2 AND i.id <> ?1 AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires > ?5) < ?6
      RETURNING email`).bind(id, session.tenantId, await hashToken(token), t + INVITE_TTL, t, max).first();
  if (row) return { id, email: row.email, token, expires: t + INVITE_TTL };
  if (await env.DB.prepare(`SELECT 1 FROM invites WHERE id = ?1 AND tenant_id = ?2 AND ${PENDING}`).bind(id, session.tenantId).first()) throw full(max);
  throw new HttpError(404, 'Pozvánka už neplatí.');
}

export async function revokeInvite(env, tenantId, id) {
  const res = await env.DB.prepare(`UPDATE invites SET revoked_at = ?3 WHERE id = ?1 AND tenant_id = ?2 AND ${PENDING}`).bind(id, tenantId, now()).run();
  if (!res.meta.changes) throw new HttpError(404, 'Pozvánka už neplatí.');
}

// Když e-mail neodejde, pozvánka nesmí zabírat místo v týmu.
export const dropInvite = (env, tenantId, id) => env.DB.prepare('DELETE FROM invites WHERE id = ?1 AND tenant_id = ?2 AND used_at IS NULL').bind(id, tenantId).run();

// ---------- Pozvaný člověk (bez přihlášení, klíčem je odkaz z e-mailu) ----------

async function loadInvite(env, token) {
  const t = String(token || '');
  const row = t.length >= 20 && t.length <= 100 ? await env.DB.prepare(
    `SELECT i.*, t.name AS account, t.status, t.plan, t.plan_until, t.plan_segments, u.name AS inviter, u.email AS inviter_email
       FROM invites i JOIN tenants t ON t.id = i.tenant_id LEFT JOIN users u ON u.id = i.invited_by WHERE i.token_hash = ?1`).bind(await hashToken(t)).first() : null;
  if (!row || row.revoked_at) throw new HttpError(400, 'Tahle pozvánka neplatí. Možná vám kolega poslal novější, nebo ji odvolal.', 'unknown');
  if (row.used_at) throw new HttpError(400, 'Pozvánka už byla použitá. Přihlaste se svým e-mailem a heslem.', 'used');
  if (row.expires <= now()) throw new HttpError(400, 'Platnost pozvánky skončila, platí 48 hodin. Řekněte si o novou.', 'expired');
  const max = teamSeats(env, effectivePlan(row).plan);
  if (max < 2 || row.status !== 'active') throw new HttpError(403, 'Účet, do kterého vás pozvali, teď nemá tarif Tým. Domluvte se s tím, kdo vás pozval.', 'team_off');
  return { ...row, max };
}

export async function inspectInvite(env, token) {
  const i = await loadInvite(env, token);
  return { email: i.email, account: i.account, inviter: i.inviter || i.inviter_email || '', expires: i.expires };
}

// Založí člena. Všechno jede v jedné transakci a pozvánku si vezme jen první požadavek, takže dvojí kliknutí,
// odvolání ve stejné chvíli ani plný tým nenechají v databázi půlku účtu.
export async function acceptInvite(env, b) {
  const name = str(b.name, 120), password = String(b.password || '');
  if (!name) throw new HttpError(400, 'Vyplňte své jméno. Kolegové ho uvidí u nabídek, které uděláte.');
  if (password.length < 10) throw new HttpError(400, 'Heslo musí mít aspoň 10 znaků.');
  if (password.length > 200) throw new HttpError(400, 'Heslo je příliš dlouhé.');
  const i = await loadInvite(env, b.token);
  if (isAdminEmail(env, i.email)) throw new HttpError(403, 'Na tenhle e-mail pozvánku použít nejde.');
  const { hash, salt } = await hashPassword(password);
  const userId = uid(), t = now();
  let res;
  try {
    res = await env.DB.batch([
      env.DB.prepare(`UPDATE invites SET used_at = ?2, used_by = ?3 WHERE id = ?1 AND token_hash = ?5 AND ${PENDING} AND expires > ?2
         AND (SELECT COUNT(*) FROM memberships WHERE tenant_id = invites.tenant_id) < ?4`).bind(i.id, t, userId, i.max, i.token_hash),
      // Odkaz přišel do schránky pozvaného, e-mail je tím ověřený.
      env.DB.prepare('INSERT INTO users (id, email, name, pass_hash, pass_salt, created, last_login, email_verified) SELECT ?1, email, ?2, ?3, ?4, ?5, ?5, 1 FROM invites WHERE used_by = ?1')
        .bind(userId, name, hash, salt, t),
      env.DB.prepare('INSERT INTO memberships (user_id, tenant_id, role, created, all_companies) SELECT ?1, tenant_id, role, ?2, all_companies FROM invites WHERE used_by = ?1').bind(userId, t),
      // Firma mohla mezitím zmizet, přidají se jen ty, které v účtu pořád jsou.
      env.DB.prepare(`INSERT INTO member_companies (tenant_id, user_id, company_id)
         SELECT i.tenant_id, ?1, c.id FROM invites i JOIN companies c ON c.tenant_id = i.tenant_id AND c.id IN (SELECT value FROM json_each(i.companies)) WHERE i.used_by = ?1 AND i.all_companies = 0`).bind(userId),
    ]);
  } catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) throw new HttpError(409, 'S tímhle e-mailem mezitím vznikl jiný účet v Kraftu, a proto pozvánku použít nejde. Řekněte si o pozvánku na jinou adresu.');
    throw e;
  }
  if (!res[0].meta.changes) { await loadInvite(env, b.token); throw full(i.max); }
  return { userId, tenantId: i.tenant_id };
}

// ---------- Členové ----------

export async function updateMember(env, tenantId, userId, b) {
  const a = await readAccess(env, tenantId, b);
  const member = `EXISTS (SELECT 1 FROM memberships WHERE tenant_id = ?1 AND user_id = ?2 AND role <> '${OWNER}')`;
  const res = await env.DB.batch([
    env.DB.prepare(`UPDATE memberships SET all_companies = ?3 WHERE tenant_id = ?1 AND user_id = ?2 AND role <> '${OWNER}'`).bind(tenantId, userId, a.all),
    env.DB.prepare('DELETE FROM member_companies WHERE tenant_id = ?1 AND user_id = ?2').bind(tenantId, userId),
    env.DB.prepare(`INSERT INTO member_companies (tenant_id, user_id, company_id) SELECT ?1, ?2, id FROM companies WHERE tenant_id = ?1 AND id IN (SELECT value FROM json_each(?3)) AND ${member}`)
      .bind(tenantId, userId, JSON.stringify(a.companies)),
  ]);
  if (!res[0].meta.changes) throw new HttpError(404, 'Člen týmu nenalezen.');
}

// Odebere člena: členství, všechna přihlášení a přihlašovací údaje. Nabídky, faktury a výdaje patří účtu a zůstávají.
export async function removeMember(env, tenantId, userId) {
  const alone = 'NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = ?1)';
  const res = await env.DB.batch([
    env.DB.prepare(`DELETE FROM memberships WHERE tenant_id = ?2 AND user_id = ?1 AND role <> '${OWNER}'`).bind(userId, tenantId),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1 AND tenant_id = ?2 AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = ?1 AND m.tenant_id = ?2)').bind(userId, tenantId),
    env.DB.prepare('DELETE FROM member_companies WHERE user_id = ?1 AND tenant_id = ?2 AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = ?1 AND m.tenant_id = ?2)').bind(userId, tenantId),
    env.DB.prepare(`DELETE FROM auth_tokens WHERE user_id = ?1 AND ${alone}`).bind(userId),
  ]);
  if (!res[0].meta.changes) throw new HttpError(404, 'Člen týmu nenalezen.');
  // Bez členství by e-mail zůstal zabraný a člověk by si nemohl založit vlastní účet.
  await env.DB.prepare(`DELETE FROM users WHERE id = ?1 AND ${alone}`).bind(userId).run();
}
