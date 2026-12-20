-- Poslední přihlášení uživatele (zůstává i po odhlášení, na rozdíl od relací).
ALTER TABLE users ADD COLUMN last_login INTEGER;
