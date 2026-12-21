-- Ověření e-mailu, obnova hesla, odkaz na nabídku pro zákazníka a připomínky nabídek.

-- Ověřený e-mail. Účty založené před zavedením ověřování bereme jako ověřené.
ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;
UPDATE users SET email_verified = 1;

-- Jednorázové odkazy z e-mailů (ověření e-mailu, nové heslo). Ukládá se jen SHA-256 hash tokenu.
-- Přihlašovací tabulka jako sessions: patří uživateli, ne datům účtu.
CREATE TABLE auth_tokens (
  id      TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind    TEXT NOT NULL,            -- verify | reset
  expires INTEGER NOT NULL,
  used    INTEGER,
  created INTEGER NOT NULL
);
CREATE INDEX auth_tokens_user ON auth_tokens(user_id, kind);

-- Odkaz na nabídku pro zákazníka a její přijetí online.
ALTER TABLE quotes ADD COLUMN share_token TEXT;
ALTER TABLE quotes ADD COLUMN accepted_at INTEGER;
ALTER TABLE quotes ADD COLUMN accepted_by TEXT;
ALTER TABLE quotes ADD COLUMN accepted_ip TEXT;
-- Kdy nabídka naposledy odešla zákazníkovi e-mailem a kdy k ní odešla připomínka.
ALTER TABLE quotes ADD COLUMN sent_at INTEGER;
ALTER TABLE quotes ADD COLUMN reminded_at INTEGER;
CREATE UNIQUE INDEX quotes_share_token ON quotes(share_token) WHERE share_token IS NOT NULL;
CREATE INDEX quotes_remind ON quotes(status, sent_at) WHERE sent_at IS NOT NULL AND reminded_at IS NULL;
