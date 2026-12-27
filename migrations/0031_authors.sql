-- Kdo nabídku založil a kdo ji naposledy upravil. Jméno se ukládá v podobě z té chvíle, aby u nabídky zůstalo
-- i po odebrání člena z týmu. (Sloupec editor je označení okna prohlížeče, ne člověka.)
ALTER TABLE quotes ADD COLUMN created_by TEXT;
ALTER TABLE quotes ADD COLUMN created_name TEXT;
ALTER TABLE quotes ADD COLUMN edited_by TEXT;
ALTER TABLE quotes ADD COLUMN edited_name TEXT;
ALTER TABLE quotes ADD COLUMN edited_at INTEGER;

-- Spotřeba AI podle členů. Limit tarifu se dál počítá z ai_usage, tohle je jen rozpis pro majitele.
CREATE TABLE ai_usage_members (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id   TEXT NOT NULL,
  day       TEXT NOT NULL,
  name      TEXT NOT NULL DEFAULT '',
  calls     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, user_id, day)
);

-- Dřív měl každý účet jediného člověka, takže autor i spotřeba jsou jisté.
UPDATE quotes SET (created_by, created_name) =
  (SELECT u.id, COALESCE(NULLIF(u.name, ''), u.email) FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = quotes.tenant_id AND m.role = 'owner' ORDER BY m.created LIMIT 1);
INSERT INTO ai_usage_members (tenant_id, user_id, day, name, calls)
  SELECT a.tenant_id, u.id, a.day, COALESCE(NULLIF(u.name, ''), u.email), a.calls
    FROM ai_usage a JOIN memberships m ON m.tenant_id = a.tenant_id AND m.role = 'owner' JOIN users u ON u.id = m.user_id
   WHERE a.calls > 0 GROUP BY a.tenant_id, a.day;
