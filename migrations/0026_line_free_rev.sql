-- Položka za 0 Kč: 1 = řemeslník potvrdil, že je zdarma. 0 = cena nejspíš chybí a aplikace na ni upozorní.
ALTER TABLE quote_lines ADD COLUMN free INTEGER NOT NULL DEFAULT 0;

-- Souběžná práce ve více oknech: rev roste s každým uložením nabídky, editor je náhodné označení okna,
-- které ukládalo naposledy. Uložení ze staršího okna se podle toho pozná a nepřepíše novější úpravy.
ALTER TABLE quotes ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
ALTER TABLE quotes ADD COLUMN editor TEXT;
