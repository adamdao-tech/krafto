-- Výdaje pro účetní, s nepovinnou fotkou nebo PDF účtenky. Soubor leží v R2, tady je jen jeho klíč a údaje.
CREATE TABLE expenses (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  company_id TEXT,                        -- za kterou firmu účtu (NULL = neurčeno)
  spent_on   TEXT NOT NULL,               -- den zaplacení (YYYY-MM-DD)
  supplier   TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  category   TEXT NOT NULL DEFAULT 'ostatni',
  doc_no     TEXT NOT NULL DEFAULT '',    -- číslo dokladu
  amount     REAL NOT NULL,               -- zaplaceno celkem včetně DPH
  vat        REAL,                        -- z toho DPH, NULL = neuvedeno
  file_key   TEXT,
  file_name  TEXT,
  file_mime  TEXT,
  file_size  INTEGER NOT NULL DEFAULT 0,
  created    INTEGER NOT NULL
);
CREATE INDEX expenses_day ON expenses(tenant_id, spent_on);

-- Výdaje provozovatele Krafta (AI, hosting…). Data platformy, žádný zákazník.
CREATE TABLE platform_expenses (
  id         TEXT PRIMARY KEY,
  spent_on   TEXT NOT NULL,
  supplier   TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  category   TEXT NOT NULL DEFAULT 'ostatni',
  doc_no     TEXT NOT NULL DEFAULT '',
  amount     REAL NOT NULL,
  vat        REAL,
  file_key   TEXT,
  file_name  TEXT,
  file_mime  TEXT,
  file_size  INTEGER NOT NULL DEFAULT 0,
  created    INTEGER NOT NULL
);
CREATE INDEX platform_expenses_day ON platform_expenses(spent_on);
