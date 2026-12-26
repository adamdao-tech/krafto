-- Záloha jako samostatné nastavení nabídky. NULL = starší nabídka, u ní se záloha dál čte z textu
-- platebních podmínek (src/docs.js), aby se hotové doklady samy nezměnily.
ALTER TABLE quotes ADD COLUMN deposit_type TEXT;    -- none | percentage | fixed
ALTER TABLE quotes ADD COLUMN deposit_value REAL;   -- procenta, nebo částka v Kč

-- Verze nabídky, které zákazník dostal. Snímek se po vytvoření nemění, zákazník přijímá vždy jednu konkrétní.
CREATE TABLE quote_versions (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  quote_id    TEXT NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  version     INTEGER NOT NULL,
  total       REAL NOT NULL,
  snapshot    TEXT NOT NULL,       -- JSON: nabídka, položky a dodavatel (src/versions.js)
  created     INTEGER NOT NULL,
  accepted_at INTEGER,
  accepted_by TEXT,
  accepted_ip TEXT,
  UNIQUE (quote_id, version)
);
CREATE INDEX quote_versions_tenant ON quote_versions(tenant_id, quote_id);
