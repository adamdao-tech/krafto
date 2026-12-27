// Drobné pomocné funkce sdílené celým Workerem.

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const json = (obj, status = 200, headers = {}) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });

export const uid = () => crypto.randomUUID();
export const now = () => Date.now();

export async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, 'Neplatná data (očekávám JSON).');
  }
}

// Text: ořízne mezery a délku.
export const str = (v, max = 500) => (v == null ? '' : String(v)).trim().slice(0, max);

// Číslo: přijme i „1 234,50“.
export const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const n = Number(String(v ?? '').replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};

export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// ArrayBuffer → base64 po kouscích (velké soubory by jinak přetekly zásobník).
export function bufToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

// Kalendářní den v Česku (RRRR-MM-DD). Worker běží v UTC, takže by po půlnoci hodinu až dvě ukazoval včerejšek.
const DAY_CZ = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague', year: 'numeric', month: '2-digit', day: '2-digit' });
export const dayCz = (ms) => { const p = Object.fromEntries(DAY_CZ.formatToParts(new Date(ms)).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}`; };
export const today = () => dayCz(Date.now());
