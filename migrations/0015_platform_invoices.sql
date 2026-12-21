-- Fakturace Krafta: faktury za předplatné a AI balíčky (dodavatel = provozovatel Krafta, odběratel = účet řemeslníka).
-- Účetní záznamy se musí uchovat, i když si řemeslník účet smaže, proto tabulka nemá cizí klíče
-- a údaje dodavatele i odběratele drží jako snímek v okamžiku vystavení.
CREATE TABLE platform_invoices (
  id              TEXT PRIMARY KEY,
  number          TEXT NOT NULL UNIQUE,     -- K20270001: K + rok + pořadí v roce
  subscription_id TEXT NOT NULL UNIQUE,     -- jedna faktura na jednu zaplacenou objednávku
  tenant_id       TEXT NOT NULL,
  issued          TEXT NOT NULL,            -- datum vystavení (YYYY-MM-DD)
  paid            TEXT NOT NULL,            -- datum úhrady (YYYY-MM-DD)
  amount_czk      INTEGER NOT NULL,
  item            TEXT NOT NULL,            -- popis položky
  period_from     TEXT,
  period_to       TEXT,
  vs              TEXT NOT NULL,
  supplier        TEXT NOT NULL,            -- JSON snímek údajů dodavatele
  customer        TEXT NOT NULL,            -- JSON snímek údajů odběratele
  created         INTEGER NOT NULL
);
CREATE INDEX platform_invoices_tenant ON platform_invoices(tenant_id, issued);
CREATE INDEX platform_invoices_issued ON platform_invoices(issued);

-- Nastavení platformy upravované v adminu (např. fakturační údaje dodavatele). Data platformy, ne zákazníků.
CREATE TABLE sys_settings (
  key     TEXT PRIMARY KEY,
  value   TEXT NOT NULL,
  updated INTEGER NOT NULL
);
