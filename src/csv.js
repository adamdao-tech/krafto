// CSV pro český Excel: středník, desetinná čárka a BOM.
const enc = new TextEncoder();
const cell = (v) => {
  let s = v == null ? '' : typeof v === 'number' ? String(v).replace('.', ',') : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // ať Excel text nespustí jako vzorec
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const csv = (head, rows) => enc.encode(`\uFEFF${[head, ...rows].map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`);
