-- Tarif účtu: free (zkušební), start, profi, tym, tester (zdarma pro testující řemeslníky).
ALTER TABLE tenants ADD COLUMN plan TEXT NOT NULL DEFAULT 'free';
-- Účty založené před zavedením tarifů jsou testovací (vlastní testy a první testeři).
UPDATE tenants SET plan = 'tester';
