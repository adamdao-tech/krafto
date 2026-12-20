-- Stav účtu (active | pending | blocked) a vlastní denní limit AI nastavitelný adminem.
ALTER TABLE tenants ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE tenants ADD COLUMN ai_limit INTEGER;
