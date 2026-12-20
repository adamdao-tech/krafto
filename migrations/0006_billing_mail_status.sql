-- Předplatné, odeslané e-maily, stav služby a záznam chyb.

-- Do kdy platí zaplacený tarif (YYYY-MM-DD). NULL = bez konce (zkušební, tester, ručně nastavený tarif).
ALTER TABLE tenants ADD COLUMN plan_until TEXT;

-- Objednávky a platby předplatného. Tržby v adminu se počítají jen ze zaplacených záznamů.
CREATE TABLE subscriptions (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan        TEXT NOT NULL,
  months      INTEGER NOT NULL,
  amount_czk  INTEGER NOT NULL,
  vs          TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',   -- pending | paid | cancelled
  source      TEXT NOT NULL DEFAULT 'order',     -- order (objednal zákazník) | manual (zadal admin)
  period_from TEXT,
  period_to   TEXT,
  created     INTEGER NOT NULL,
  paid_at     INTEGER
);
CREATE INDEX subscriptions_tenant ON subscriptions(tenant_id, created);
CREATE INDEX subscriptions_status ON subscriptions(status, created);
CREATE UNIQUE INDEX subscriptions_vs ON subscriptions(vs);

-- Odeslané nabídky e-mailem (kvůli limitům a dohledání, kam co odešlo).
CREATE TABLE email_log (
  id        TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  quote_id  TEXT,
  to_addr   TEXT NOT NULL,
  kind      TEXT NOT NULL,        -- quote | quote_self
  status    TEXT NOT NULL,        -- sent | failed
  error     TEXT,
  created   INTEGER NOT NULL
);
CREATE INDEX email_log_tenant ON email_log(tenant_id, created);
CREATE INDEX email_log_created ON email_log(created);

-- Oznámení na stránce krafto.cz/status (údržba, výpadky). Data platformy, ne zákazníků.
CREATE TABLE status_notices (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,      -- maintenance | incident | info
  title       TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  starts      INTEGER NOT NULL,
  ends        INTEGER,
  resolved_at INTEGER,
  created     INTEGER NOT NULL
);
CREATE INDEX status_notices_starts ON status_notices(starts);

-- Chyby serveru bez obsahu požadavků (jen cesta a krátký popis) pro stav služby a admin.
CREATE TABLE error_log (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  created INTEGER NOT NULL,
  path    TEXT NOT NULL,
  status  INTEGER NOT NULL,
  message TEXT NOT NULL DEFAULT ''
);
CREATE INDEX error_log_created ON error_log(created);
