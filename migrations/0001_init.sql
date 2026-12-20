-- Krafto – výchozí schéma.
-- Izolace účtů: každá tabulka s daty zákazníka má sloupec tenant_id a každý dotaz
-- v src/worker.js ho povinně filtruje (viz funkce scoped… a requireTenant).

CREATE TABLE users (
  id         TEXT PRIMARY KEY,
  email      TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL DEFAULT '',
  pass_hash  TEXT NOT NULL,
  pass_salt  TEXT NOT NULL,
  created    INTEGER NOT NULL
);

-- Tenant = jeden účet řemeslníka (může mít víc fakturačních firem a později i zaměstnance).
CREATE TABLE tenants (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  settings  TEXT NOT NULL DEFAULT '{}',
  created   INTEGER NOT NULL
);

CREATE TABLE memberships (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  role       TEXT NOT NULL DEFAULT 'owner',
  created    INTEGER NOT NULL,
  PRIMARY KEY (user_id, tenant_id)
);

-- Uloženy jsou jen hashe tokenů, samotný token má jen prohlížeč v HttpOnly cookie.
CREATE TABLE sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  expires    INTEGER NOT NULL,
  created    INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE login_attempts (
  key  TEXT NOT NULL,
  ts   INTEGER NOT NULL
);
CREATE INDEX login_attempts_key ON login_attempts(key, ts);

-- Fakturační subjekty (dodavatel na nabídce/faktuře). Jeden účet jich může mít víc.
CREATE TABLE companies (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  ico           TEXT NOT NULL DEFAULT '',
  dic           TEXT NOT NULL DEFAULT '',
  vat_payer     INTEGER NOT NULL DEFAULT 0,
  street        TEXT NOT NULL DEFAULT '',
  city          TEXT NOT NULL DEFAULT '',
  zip           TEXT NOT NULL DEFAULT '',
  bank_account  TEXT NOT NULL DEFAULT '',
  iban          TEXT NOT NULL DEFAULT '',
  email         TEXT NOT NULL DEFAULT '',
  phone         TEXT NOT NULL DEFAULT '',
  is_default    INTEGER NOT NULL DEFAULT 0,
  created       INTEGER NOT NULL,
  updated       INTEGER NOT NULL
);
CREATE INDEX companies_tenant ON companies(tenant_id);

-- Ceník. price = základní cena bez DPH a bez přirážky.
-- kind: 'prace' | 'material'; markup = vlastní přirážka v % (NULL = výchozí z nastavení).
CREATE TABLE price_items (
  id        TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  category  TEXT NOT NULL DEFAULT '',
  name      TEXT NOT NULL,
  unit      TEXT NOT NULL DEFAULT 'ks',
  price     REAL NOT NULL DEFAULT 0,
  kind      TEXT NOT NULL DEFAULT 'prace',
  markup    REAL,
  created   INTEGER NOT NULL,
  updated   INTEGER NOT NULL
);
CREATE INDEX price_items_tenant ON price_items(tenant_id, category, name);

CREATE TABLE quotes (
  id               TEXT PRIMARY KEY,
  tenant_id        TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  number           TEXT NOT NULL,
  company_id       TEXT,
  status           TEXT NOT NULL DEFAULT 'koncept',
  title            TEXT NOT NULL DEFAULT '',
  customer_name    TEXT NOT NULL DEFAULT '',
  customer_address TEXT NOT NULL DEFAULT '',
  customer_email   TEXT NOT NULL DEFAULT '',
  customer_phone   TEXT NOT NULL DEFAULT '',
  customer_ico     TEXT NOT NULL DEFAULT '',
  valid_until      TEXT NOT NULL DEFAULT '',
  note             TEXT NOT NULL DEFAULT '',
  vat_payer        INTEGER NOT NULL DEFAULT 0,
  vat_rate         REAL NOT NULL DEFAULT 21,
  subtotal         REAL NOT NULL DEFAULT 0,
  vat              REAL NOT NULL DEFAULT 0,
  total            REAL NOT NULL DEFAULT 0,
  created          INTEGER NOT NULL,
  updated          INTEGER NOT NULL,
  UNIQUE (tenant_id, number)
);
CREATE INDEX quotes_tenant ON quotes(tenant_id, created);

CREATE TABLE quote_lines (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  quote_id    TEXT NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  item_id     TEXT,
  kind        TEXT NOT NULL DEFAULT 'prace',
  name        TEXT NOT NULL,
  unit        TEXT NOT NULL DEFAULT 'ks',
  qty         REAL NOT NULL DEFAULT 1,
  unit_price  REAL NOT NULL DEFAULT 0
);
CREATE INDEX quote_lines_quote ON quote_lines(tenant_id, quote_id, position);

-- Soubory v R2 (fotky k nabídkám). Klíč v R2 vždy začíná t/<tenant_id>/.
CREATE TABLE files (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  quote_id   TEXT REFERENCES quotes(id) ON DELETE CASCADE,
  r2_key     TEXT NOT NULL,
  name       TEXT NOT NULL DEFAULT '',
  mime       TEXT NOT NULL DEFAULT '',
  size       INTEGER NOT NULL DEFAULT 0,
  created    INTEGER NOT NULL
);
CREATE INDEX files_quote ON files(tenant_id, quote_id);

-- Počítadlo volání AI na účet a den (ochrana kreditů).
CREATE TABLE ai_usage (
  tenant_id  TEXT NOT NULL,
  day        TEXT NOT NULL,
  calls      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, day)
);
