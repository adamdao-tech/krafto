-- Sady položek pod zkratkou (např. „plot1“ = panely, sloupky, beton a montáž na běžný metr).
-- Ceny se v sadě neukládají, berou se vždy z aktuálního ceníku.
CREATE TABLE kits (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code       TEXT NOT NULL,            -- zkratka malými písmeny, např. plot1
  name       TEXT NOT NULL,
  unit       TEXT NOT NULL,            -- jednotka, ve které se zadává množství sady (bm, m², ks…)
  note       TEXT NOT NULL DEFAULT '',
  created    INTEGER NOT NULL,
  updated    INTEGER NOT NULL
);
CREATE UNIQUE INDEX kits_code ON kits(tenant_id, code);

CREATE TABLE kit_items (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kit_id     TEXT NOT NULL REFERENCES kits(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  item_id    TEXT NOT NULL,            -- price_items.id stejného účtu
  item_name  TEXT NOT NULL,            -- název a jednotka v době uložení: podle nich se položka najde znovu,
  item_unit  TEXT NOT NULL DEFAULT '', -- když se ceník nahradí novou verzí (položky dostanou nová id)
  per_unit   REAL NOT NULL DEFAULT 0,  -- množství na 1 jednotku sady
  fixed      REAL NOT NULL DEFAULT 0,  -- množství navíc jednou za použití
  round_up   INTEGER NOT NULL DEFAULT 0 -- 1 = zaokrouhlit nahoru na celé (kusy, pytle, role)
);
CREATE INDEX kit_items_kit ON kit_items(tenant_id, kit_id, position);
