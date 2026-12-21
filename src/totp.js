// Dvoufázové ověření: časové kódy TOTP (RFC 6238, SHA-1, 6 číslic, 30 s), jak je čte Google Authenticator,
// Microsoft Authenticator nebo 1Password. Záložní kódy se ukládají jen jako SHA-256 hashe.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const enc = new TextEncoder();

export function base32(bytes) {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function fromBase32(s) {
  const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}

export const newSecret = () => base32(crypto.getRandomValues(new Uint8Array(20)));

export async function codeAt(secret, step) {
  const key = await crypto.subtle.importKey('raw', fromBase32(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new Uint8Array(8);
  let x = step;
  for (let i = 7; i >= 0; i--) { msg[i] = x & 255; x = Math.floor(x / 256); }
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = h[19] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, '0');
}

// Ověří kód a vrátí jeho časový krok (kvůli zákazu opakovaného použití), jinak null.
// Tolerance ±1 krok (30 s) na rozjeté hodiny v telefonu.
export async function verifyTotp(secret, code, lastStep = 0, t = Date.now()) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const now = Math.floor(t / 30000);
  for (const step of [now, now - 1, now + 1]) {
    if (step <= lastStep) continue;
    if ((await codeAt(secret, step)) === c) return step;
  }
  return null;
}

export const otpUri = (secret, email) =>
  `otpauth://totp/${encodeURIComponent(`Krafto:${email}`)}?secret=${secret}&issuer=Krafto&algorithm=SHA1&digits=6&period=30`;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const hashRecovery = async (code) => hex(await crypto.subtle.digest('SHA-256', enc.encode(String(code).toLowerCase().replace(/[^a-z0-9]/g, ''))));

// 8 záložních kódů ve tvaru xxxx-xxxx (bez snadno zaměnitelných znaků).
export function newRecoveryCodes() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: 8 }, () => {
    const r = crypto.getRandomValues(new Uint8Array(8));
    const s = [...r].map((b) => abc[b % abc.length]).join('');
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
}
