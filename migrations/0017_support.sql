-- Podpora: tikety řemeslníků a odpovědi správce. Odpověď správce odchází e-mailem na adresu z tiketu.
CREATE TABLE tickets (
  id         TEXT PRIMARY KEY,
  number     INTEGER NOT NULL UNIQUE,           -- pořadové číslo pro komunikaci (#12)
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id    TEXT,
  email      TEXT NOT NULL,                     -- kam poslat odpověď
  subject    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'nova',      -- nova (čeká na nás) | odpovezeno | uzavreno
  context    TEXT NOT NULL DEFAULT '',          -- stránka a prohlížeč v době založení, pro dohledání chyby
  created    INTEGER NOT NULL,
  updated    INTEGER NOT NULL
);
CREATE INDEX tickets_tenant ON tickets(tenant_id, updated);
CREATE INDEX tickets_status ON tickets(status, updated);

CREATE TABLE ticket_messages (
  id         TEXT PRIMARY KEY,
  ticket_id  TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  tenant_id  TEXT NOT NULL,
  author     TEXT NOT NULL,                     -- user | admin
  body       TEXT NOT NULL,
  file_id    TEXT,                              -- přiložený snímek obrazovky (tabulka files)
  created    INTEGER NOT NULL
);
CREATE INDEX ticket_messages_ticket ON ticket_messages(ticket_id, created);
CREATE INDEX ticket_messages_tenant ON ticket_messages(tenant_id);

-- Přílohy tiketů leží ve stejné tabulce jako fotky k nabídkám, jen s ticket_id místo quote_id.
ALTER TABLE files ADD COLUMN ticket_id TEXT;
CREATE INDEX files_ticket ON files(tenant_id, ticket_id);
