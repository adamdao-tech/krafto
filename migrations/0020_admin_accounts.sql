-- Správa účtů: nabídky navíc ke zkušební verzi a kdy se správce řemeslníkovi naposledy ozval.
ALTER TABLE tenants ADD COLUMN quote_extra INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tenants ADD COLUMN contacted_at INTEGER;
