-- Přijaté platby k vystaveným fakturám řemeslníka. Jedna faktura může mít plateb víc (záloha a doplatek).
CREATE TABLE payments (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  quote_id   TEXT NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  paid_on    TEXT NOT NULL,               -- den přijetí peněz (YYYY-MM-DD)
  amount     REAL NOT NULL,
  method     TEXT NOT NULL,               -- prevod | hotove | karta | qr (karta a qr = při osobním setkání)
  created    INTEGER NOT NULL
);
CREATE INDEX payments_quote ON payments(tenant_id, quote_id);
CREATE INDEX payments_day ON payments(tenant_id, paid_on);
CREATE INDEX quotes_invoices ON quotes(tenant_id, invoice_issued) WHERE invoice_no IS NOT NULL;
