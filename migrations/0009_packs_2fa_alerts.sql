-- Dokoupené AI dotazy, dvoufázové ověření a jednorázová systémová upozornění.

-- Dokoupené AI dotazy navíc k měsíčnímu limitu tarifu. Nepropadají, čerpají se až po vyčerpání tarifu.
ALTER TABLE tenants ADD COLUMN ai_extra INTEGER NOT NULL DEFAULT 0;

-- Dvoufázové ověření (TOTP). Tajemství je v base32, záložní kódy jako JSON pole SHA-256 hashů.
-- totp_pending drží tajemství během nastavování, než ho uživatel potvrdí kódem.
ALTER TABLE users ADD COLUMN totp_secret TEXT;
ALTER TABLE users ADD COLUMN totp_pending TEXT;
ALTER TABLE users ADD COLUMN totp_recovery TEXT;
-- Poslední použitý časový krok TOTP, aby stejný kód nešel použít dvakrát.
ALTER TABLE users ADD COLUMN totp_last INTEGER NOT NULL DEFAULT 0;

-- Systémová upozornění, která se mají poslat jen jednou (např. útrata AI za den). Data platformy, ne zákazníků.
CREATE TABLE sys_flags (
  key     TEXT PRIMARY KEY,
  created INTEGER NOT NULL
);
