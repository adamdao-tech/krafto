-- Změna tarifu uprostřed zaplaceného období. plan a plan_until dál říkají, co platí teď.
-- plan_segments je celý rozvrh zaplaceného času (JSON): [{ plan, from, to, czk }], kde czk je zaplacená hodnota
-- úseku v Kč (null = neznámá, třeba u tarifu nastaveného správcem). NULL = jen jeden úsek, jako dřív.
ALTER TABLE tenants ADD COLUMN plan_segments TEXT;

-- Co má objednávka udělat se zbytkem jiného tarifu: keep = pozastavit a dojet potom, convert = přepočítat na dny.
ALTER TABLE subscriptions ADD COLUMN change_mode TEXT NOT NULL DEFAULT 'keep';
