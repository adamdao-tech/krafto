// Sady položek pod zkratkou: řemeslník napíše „plot1 25“ a aplikace doplní všechny položky ve správném množství.
// Množství počítá jen tenhle soubor (ne AI ani prohlížeč), ceny se berou vždy z aktuálního ceníku.
import { HttpError, str, num, round2, uid, now } from './util.js';

export const MAX_KITS = 50, MAX_ROWS = 30;
const MAX_QTY = 10000, MAX_AMOUNT = 100000;
const round4 = (n) => Math.round(n * 10000) / 10000;
const cz = (n) => String(round4(n)).replace('.', ',');

export function kitQty(row, amount) {
  const qty = row.per_unit * amount + row.fixed;
  // Odečtení 1e-9 zabrání tomu, aby nepřesnost desetinných čísel přidala kus navíc.
  return row.round_up ? Math.max(0, Math.ceil(qty - 1e-9)) : round2(qty);
}

export function kitAmount(v) {
  const n = num(v);
  if (!(n > 0) || n > MAX_AMOUNT) throw new HttpError(400, 'Zadejte množství větší než 0.');
  return n;
}

function cleanRows(raw) {
  const rows = Array.isArray(raw) ? raw : [];
  if (!rows.length) throw new HttpError(400, 'Přidejte do sady aspoň jednu položku.');
  if (rows.length > MAX_ROWS) throw new HttpError(400, `Sada může mít nejvýš ${MAX_ROWS} položek.`);
  return rows.map((r, i) => {
    const per = round4(num(r && r.per_unit)), fixed = round4(num(r && r.fixed));
    if (per < 0 || fixed < 0 || per > MAX_QTY || fixed > MAX_QTY) throw new HttpError(400, `Položka ${i + 1}: množství musí být od 0 do 10 000.`);
    if (!per && !fixed) throw new HttpError(400, `Položka ${i + 1}: zadejte množství.`);
    return { item_id: str(r.item_id, 60), per_unit: per, fixed, round_up: r.round_up ? 1 : 0 };
  });
}

export function cleanKit(b) {
  const code = str(b.code, 60).toLowerCase();
  if (!/^[a-z0-9-]{2,20}$/.test(code)) throw new HttpError(400, 'Zkratka musí mít 2 až 20 znaků: malá písmena bez háčků a čárek, číslice nebo pomlčka (např. plot1).');
  const name = str(b.name, 200);
  if (!name) throw new HttpError(400, 'Zadejte název sady.');
  const unit = str(b.unit, 20);
  if (!unit) throw new HttpError(400, 'Zadejte jednotku sady (např. bm, m² nebo ks).');
  return { code, name, unit, note: str(b.note, 1000), rows: cleanRows(b.rows) };
}

// Ověří, že všechny položky patří do ceníku tohoto účtu, a doplní k nim údaje z ceníku.
async function attachItems(env, tenantId, rows) {
  const ids = [...new Set(rows.map((r) => r.item_id))];
  const { results } = await env.DB.prepare(
    `SELECT id, name, unit, price, kind, markup FROM price_items WHERE tenant_id = ?1 AND id IN (${ids.map((_, i) => `?${i + 2}`).join(',')})`
  ).bind(tenantId, ...ids).all();
  const byId = new Map(results.map((i) => [i.id, i]));
  return rows.map((r, i) => {
    const item = byId.get(r.item_id);
    if (!item) throw new HttpError(400, `Položka ${i + 1} není ve vašem ceníku. Vyberte ji znovu.`);
    return { ...r, item, item_name: item.name, item_unit: item.unit };
  });
}

// Sady účtu i s položkami. Položka, která už v ceníku není pod svým id (ceník se nahradil novou verzí),
// se najde podle názvu a jednotky; když neexistuje ani tak, má item = null.
export async function loadKits(env, tenantId, kitId = null) {
  const one = kitId ? ' AND k.id = ?2' : '';
  const bind = kitId ? [tenantId, kitId] : [tenantId];
  const [k, r] = await env.DB.batch([
    env.DB.prepare(`SELECT id, code, name, unit, note, updated FROM kits k WHERE k.tenant_id = ?1${one} ORDER BY code`).bind(...bind),
    env.DB.prepare(
      `SELECT ki.kit_id, ki.item_name, ki.item_unit, ki.per_unit, ki.fixed, ki.round_up,
              p.id AS p_id, p.name AS p_name, p.unit AS p_unit, p.price AS p_price, p.kind AS p_kind, p.markup AS p_markup
         FROM kit_items ki JOIN kits k ON k.id = ki.kit_id AND k.tenant_id = ?1
         LEFT JOIN price_items p ON p.tenant_id = ?1 AND p.id = COALESCE(
           (SELECT a.id FROM price_items a WHERE a.tenant_id = ?1 AND a.id = ki.item_id),
           (SELECT b.id FROM price_items b WHERE b.tenant_id = ?1 AND b.name = ki.item_name AND b.unit = ki.item_unit ORDER BY b.created DESC LIMIT 1))
        WHERE ki.tenant_id = ?1${one} ORDER BY ki.kit_id, ki.position`).bind(...bind),
  ]);
  const kits = k.results.map((x) => ({ ...x, rows: [] }));
  const byId = new Map(kits.map((x) => [x.id, x]));
  for (const x of r.results) {
    byId.get(x.kit_id)?.rows.push({
      per_unit: x.per_unit, fixed: x.fixed, round_up: x.round_up, item_name: x.item_name, item_unit: x.item_unit,
      item: x.p_id ? { id: x.p_id, name: x.p_name, unit: x.p_unit, price: x.p_price, kind: x.p_kind, markup: x.p_markup } : null,
    });
  }
  return kits;
}

// Sada × množství → řádky nabídky. priceOf počítá prodejní cenu (přirážky) stejně jako u běžné položky.
export function expandKit(kit, amount, priceOf) {
  const lines = [], warnings = [];
  for (const r of kit.rows) {
    if (!r.item) { warnings.push(`Položka „${r.item_name}“ ze sady ${kit.code} už v ceníku není.`); continue; }
    const parts = [r.per_unit ? `${cz(amount)} ${kit.unit} × ${cz(r.per_unit)}` : '', r.fixed ? cz(r.fixed) : ''].filter(Boolean).join(' + ');
    lines.push({
      item_id: r.item.id, kind: r.item.kind, name: r.item.name, unit: r.item.unit,
      qty: kitQty(r, amount), unit_price: priceOf(r.item),
      reason: `Sada ${kit.code}: ${parts}${r.round_up ? ', zaokrouhleno nahoru' : ''}`,
    });
  }
  return { lines, warnings };
}

// Náhled ještě neuložené sady (stejný výpočet jako u uložené).
export async function previewKit(env, tenantId, b, priceOf) {
  const rows = await attachItems(env, tenantId, cleanRows(b.rows));
  return expandKit({ code: str(b.code, 20).toLowerCase() || 'nová', unit: str(b.unit, 20), rows }, kitAmount(b.amount), priceOf);
}

export async function saveKit(env, tenantId, b, id = null) {
  const kit = cleanKit(b);
  if (id && !(await env.DB.prepare('SELECT 1 FROM kits WHERE id = ?1 AND tenant_id = ?2').bind(id, tenantId).first())) throw new HttpError(404, 'Sada nenalezena.');
  const dupMsg = `Sada se zkratkou „${kit.code}“ už existuje.`;
  if (await env.DB.prepare('SELECT 1 FROM kits WHERE tenant_id = ?1 AND code = ?2 AND id <> ?3').bind(tenantId, kit.code, id || '').first()) throw new HttpError(409, dupMsg);
  if (!id) {
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM kits WHERE tenant_id = ?1').bind(tenantId).first();
    if (n >= MAX_KITS) throw new HttpError(400, `Můžete mít nejvýš ${MAX_KITS} sad.`);
  }
  const rows = await attachItems(env, tenantId, kit.rows);
  const kitId = id || uid(), t = now();
  const head = id
    ? env.DB.prepare('UPDATE kits SET code = ?3, name = ?4, unit = ?5, note = ?6, updated = ?7 WHERE id = ?1 AND tenant_id = ?2').bind(kitId, tenantId, kit.code, kit.name, kit.unit, kit.note, t)
    : env.DB.prepare('INSERT INTO kits (id, tenant_id, code, name, unit, note, created, updated) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)').bind(kitId, tenantId, kit.code, kit.name, kit.unit, kit.note, t);
  try {
    // Jeden batch = jedna transakce: sada se uloží celá, nebo vůbec.
    await env.DB.batch([
      head,
      env.DB.prepare('DELETE FROM kit_items WHERE tenant_id = ?1 AND kit_id = ?2').bind(tenantId, kitId),
      ...rows.map((r, i) => env.DB.prepare(
        'INSERT INTO kit_items (id, tenant_id, kit_id, position, item_id, item_name, item_unit, per_unit, fixed, round_up) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)'
      ).bind(uid(), tenantId, kitId, i, r.item_id, r.item_name, r.item_unit, r.per_unit, r.fixed, r.round_up)),
    ]);
  } catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) throw new HttpError(409, dupMsg);
    throw e;
  }
  return kitId;
}
