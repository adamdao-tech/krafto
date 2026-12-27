// Přihlašování: hesla PBKDF2-SHA256, session token v HttpOnly cookie, v DB jen jeho hash.
import { HttpError, uid, now } from './util.js';
import { effectivePlan, teamSeats } from './plans.js';
import { OWNER } from './access.js';

const ITERATIONS = 100000; // maximum, které Workers u PBKDF2 povolí
const SESSION_DAYS = 30;
const COOKIE = 'krafto_session';
const enc = new TextEncoder();

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function hashPassword(password, saltB64) {
  const salt = saltB64 ? fromB64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, key, 256);
  return { hash: b64(bits), salt: b64(salt) };
}

export function safeEqual(a, b) {
  const x = enc.encode(a), y = enc.encode(b);
  if (x.length !== y.length) return false;
  let r = 0;
  for (let i = 0; i < x.length; i++) r |= x[i] ^ y[i];
  return r === 0;
}

async function sha256(s) {
  return b64(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function readCookie(request) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return '';
}

export async function createSession(env, userId, tenantId, secure) {
  const token = randomToken();
  const expires = now() + SESSION_DAYS * 86400000;
  await env.DB.prepare('INSERT INTO sessions (id, user_id, tenant_id, expires, created) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(await sha256(token), userId, tenantId, expires, now()).run();
  const cookie = `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`;
  return cookie;
}

export function clearCookie(secure) {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

export async function destroySession(env, request) {
  const token = readCookie(request);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE id = ?1').bind(await sha256(token)).run();
}

// Vrátí { userId, tenantId, role, companies, email, name… } nebo null. Členství, firmy i tarif se čtou při každém požadavku,
// takže odebraný člen, změna firem nebo konec tarifu platí hned, i pro už přihlášená zařízení.
export async function getSession(env, request) {
  const token = readCookie(request);
  if (!token || token.length > 100) return null;
  const sessionId = await sha256(token);
  const row = await env.DB.prepare(
    `SELECT s.user_id, s.tenant_id, s.expires, u.email, u.name, u.email_verified, m.role, t.status, t.plan, t.plan_until, t.plan_segments,
            CASE WHEN m.role = '${OWNER}' OR m.all_companies = 1 THEN NULL ELSE
              (SELECT json_group_array(mc.company_id) FROM member_companies mc WHERE mc.tenant_id = m.tenant_id AND mc.user_id = m.user_id) END AS companies
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN memberships m ON m.user_id = s.user_id AND m.tenant_id = s.tenant_id
       JOIN tenants t ON t.id = s.tenant_id
      WHERE s.id = ?1`
  ).bind(sessionId).first();
  if (!row) return null;
  if (row.expires < now()) {
    await env.DB.prepare('DELETE FROM sessions WHERE id = ?1').bind(sessionId).run();
    return null;
  }
  return {
    sessionId, userId: row.user_id, tenantId: row.tenant_id, role: row.role, companies: row.companies === null ? null : JSON.parse(row.companies),
    email: row.email, name: row.name, status: row.status || 'active', isAdmin: isAdminEmail(env, row.email), verified: !!row.email_verified,
    teamOff: !memberAllowed(env, row),
  };
}

// Kolega má přístup, jen dokud má účet tarif pro víc lidí. Majitele se to netýká.
const memberAllowed = (env, row) => row.role === OWNER || teamSeats(env, effectivePlan(row).plan) > 1;
const teamOffError = () => new HttpError(403, 'Přístup pro členy týmu je pozastavený, protože účet teď nemá tarif Tým. Domluvte se s majitelem účtu.', 'team_off');

// Účet, do kterého se člověk po zadání hesla nebo načtení QR kódu přihlásí.
export async function homeTenant(env, userId) {
  const m = await env.DB.prepare(
    'SELECT m.tenant_id, m.role, t.plan, t.plan_until, t.plan_segments FROM memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ?1 ORDER BY m.created LIMIT 1'
  ).bind(userId).first();
  if (!m) throw new HttpError(403, 'Účet nemá přiřazenou firmu.');
  if (!memberAllowed(env, m)) throw teamOffError();
  return m.tenant_id;
}

// Admin = e-mail uvedený v tajné proměnné ADMIN_EMAILS (čárkami oddělený seznam).
export function isAdminEmail(env, email) {
  const list = String(env.ADMIN_EMAILS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  return list.includes(String(email || '').toLowerCase());
}

// allowInactive: i účet čekající na schválení nebo zablokovaný (jen /api/me a odhlášení).
export async function requireSession(env, request, { allowInactive = false } = {}) {
  const s = await getSession(env, request);
  if (!s) throw new HttpError(401, 'Nejste přihlášeni.');
  if (s.teamOff) throw teamOffError();
  if (!allowInactive && s.status !== 'active' && !s.isAdmin) {
    throw new HttpError(403, s.status === 'pending' ? 'Účet čeká na schválení.' : 'Účet je zablokovaný.');
  }
  return s;
}

// Ochrana proti hádání hesla:
//  - 8 neúspěšných pokusů za 15 minut na kombinaci e-mail + IP (útočník tak nezamkne cizí účet všem),
//  - 30 neúspěšných pokusů za 15 minut z jedné IP napříč e-maily (zkoušení uniklých hesel),
//  - 100 neúspěšných pokusů za 15 minut na jeden e-mail odkudkoli (rozprostřený útok).
const LIMITS = [['ei', 8], ['ip', 30], ['em', 100]];
const keysFor = (email, ip) => ({ ei: `l:${email}|${ip}`, ip: `ip:${ip}`, em: `em:${email}` });

export async function checkLoginThrottle(env, email, ip = '') {
  const since = now() - 15 * 60000;
  const k = keysFor(email, ip);
  const row = await env.DB.prepare(
    `SELECT SUM(key = ?1) AS ei, SUM(key = ?2) AS ip, SUM(key = ?3) AS em
       FROM login_attempts WHERE key IN (?1, ?2, ?3) AND ts > ?4`
  ).bind(k.ei, k.ip, k.em, since).first();
  for (const [name, max] of LIMITS) {
    if (row && row[name] >= max) throw new HttpError(429, 'Příliš mnoho pokusů. Zkuste to znovu za 15 minut.');
  }
}

export async function recordFailedLogin(env, email, ip = '') {
  const k = keysFor(email, ip);
  const t = now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO login_attempts (key, ts) VALUES (?1, ?4), (?2, ?4), (?3, ?4)').bind(k.ei, k.ip, k.em, t),
    env.DB.prepare('DELETE FROM login_attempts WHERE ts < ?1').bind(t - 86400000),
  ]);
}

// Obecný počítadlový limit nad stejnou tabulkou (registrace z jedné IP, objednávky…).
export async function hitLimit(env, key, max, windowMs, message) {
  const t = now();
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE key = ?1 AND ts > ?2').bind(key, t - windowMs).first();
  if (row && row.n >= max) throw new HttpError(429, message);
  await env.DB.prepare('INSERT INTO login_attempts (key, ts) VALUES (?1, ?2)').bind(key, t).run();
}

export const clientIp = (request) => request.headers.get('cf-connecting-ip') || request.headers.get('x-real-ip') || 'local';

export { uid };

// Jednorázové odkazy z e-mailů (ověření e-mailu, nové heslo). V DB je jen hash tokenu.
export async function createAuthToken(env, userId, kind, ttlMs) {
  const token = randomToken();
  const t = now();
  await env.DB.batch([
    // Starší nepoužité odkazy stejného druhu přestanou platit, platí jen ten poslední. Ověření e-mailu je výjimka:
    // všechny odkazy vedou do stejné schránky a lidé často otevřou ten dřívější.
    env.DB.prepare("UPDATE auth_tokens SET used = ?3 WHERE user_id = ?1 AND kind = ?2 AND used IS NULL AND kind <> 'verify'").bind(userId, kind, t),
    env.DB.prepare('INSERT INTO auth_tokens (id, user_id, kind, expires, created) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(await sha256(token), userId, kind, t + ttlMs, t),
    env.DB.prepare('DELETE FROM auth_tokens WHERE expires < ?1').bind(t - 7 * 86400000),
  ]);
  return token;
}

// Spotřebuje platný token a vrátí user_id, jinak null. Jde použít jen jednou.
export async function consumeAuthToken(env, token, kind) {
  const t = String(token || '');
  if (t.length < 20 || t.length > 100) return null;
  const id = await sha256(t);
  const res = await env.DB.prepare('UPDATE auth_tokens SET used = ?3 WHERE id = ?1 AND kind = ?2 AND used IS NULL AND expires > ?3 RETURNING user_id')
    .bind(id, kind, now()).first();
  return res ? res.user_id : null;
}

// Ověření e-mailu z odkazu: 'ok' | 'already' (už je potvrzený) | 'expired' | null (neznámý odkaz).
// Použitý odkaz u nepotvrzeného účtu je dřívější odkaz, který starší verze aplikace zneplatnila novým zasláním.
export async function verifyByToken(env, token) {
  const t = String(token || '');
  if (t.length < 20 || t.length > 100) return null;
  const row = await env.DB.prepare("SELECT a.user_id, a.expires, u.email_verified FROM auth_tokens a JOIN users u ON u.id = a.user_id WHERE a.id = ?1 AND a.kind = 'verify'")
    .bind(await sha256(t)).first();
  if (!row) return null;
  if (row.email_verified) return 'already';
  if (row.expires <= now()) return 'expired';
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET email_verified = 1 WHERE id = ?1').bind(row.user_id),
    env.DB.prepare("UPDATE auth_tokens SET used = ?2 WHERE user_id = ?1 AND kind = 'verify' AND used IS NULL").bind(row.user_id, now()),
  ]);
  return 'ok';
}

// Token do odkazu z pozvánky a jeho otisk pro databázi.
export const newSecretToken = randomToken;
export const hashToken = sha256;

// Náhodný token pro veřejný odkaz na nabídku.
export const newShareToken = () => randomToken().slice(0, 32);
