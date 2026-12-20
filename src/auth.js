// Přihlašování: hesla PBKDF2-SHA256, session token v HttpOnly cookie, v DB jen jeho hash.
import { HttpError, uid, now } from './util.js';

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

// Vrátí { userId, tenantId, role, email, name } nebo null.
export async function getSession(env, request) {
  const token = readCookie(request);
  if (!token || token.length > 100) return null;
  const row = await env.DB.prepare(
    `SELECT s.user_id, s.tenant_id, s.expires, u.email, u.name, m.role, t.status
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN memberships m ON m.user_id = s.user_id AND m.tenant_id = s.tenant_id
       JOIN tenants t ON t.id = s.tenant_id
      WHERE s.id = ?1`
  ).bind(await sha256(token)).first();
  if (!row) return null;
  if (row.expires < now()) {
    await env.DB.prepare('DELETE FROM sessions WHERE id = ?1').bind(await sha256(token)).run();
    return null;
  }
  return {
    userId: row.user_id, tenantId: row.tenant_id, role: row.role, email: row.email, name: row.name,
    status: row.status || 'active', isAdmin: isAdminEmail(env, row.email),
  };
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
  if (!allowInactive && s.status !== 'active' && !s.isAdmin) {
    throw new HttpError(403, s.status === 'pending' ? 'Účet čeká na schválení.' : 'Účet je zablokovaný.');
  }
  return s;
}

// Jednoduchá ochrana proti hádání hesla: max. 8 neúspěšných pokusů za 15 minut na e-mail.
export async function checkLoginThrottle(env, key) {
  const since = now() - 15 * 60000;
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE key = ?1 AND ts > ?2').bind(key, since).first();
  if (row && row.n >= 8) throw new HttpError(429, 'Příliš mnoho pokusů. Zkuste to znovu za 15 minut.');
}

export async function recordFailedLogin(env, key) {
  await env.DB.batch([
    env.DB.prepare('INSERT INTO login_attempts (key, ts) VALUES (?1, ?2)').bind(key, now()),
    env.DB.prepare('DELETE FROM login_attempts WHERE ts < ?1').bind(now() - 86400000),
  ]);
}

export { uid };
