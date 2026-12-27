-- Pozvánky do týmu. Odkaz z e-mailu se neukládá, jen jeho SHA-256 otisk. Pozvánka platí 48 hodin, jde použít jednou
-- a majitel ji může odvolat. Nové poslání vymění otisk, takže dřívější odkaz přestane platit.
CREATE TABLE invites (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email         TEXT NOT NULL,
  token_hash    TEXT NOT NULL UNIQUE,
  role          TEXT NOT NULL,
  all_companies INTEGER NOT NULL DEFAULT 0,
  companies     TEXT NOT NULL DEFAULT '[]',   -- JSON seznam ID firem, když nemá přístup ke všem
  invited_by    TEXT NOT NULL,                -- kdo pozval (users.id)
  created       INTEGER NOT NULL,
  expires       INTEGER NOT NULL,
  used_at       INTEGER,
  used_by       TEXT,                         -- založený člen (users.id)
  revoked_at    INTEGER
);
CREATE INDEX invites_tenant ON invites(tenant_id, created);
