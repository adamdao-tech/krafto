-- Slevy podle druhu položek (práce, materiál, doprava, beton) jako JSON {"material": 10, ...}.
-- quotes.discount dál drží celkovou slevu v Kč (druhy + sleva na celou nabídku).
ALTER TABLE quotes ADD COLUMN discount_kinds TEXT;
