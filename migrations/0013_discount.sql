-- Sleva na celou nabídku v procentech, kterou si řemeslník nastaví sám.
-- subtotal = součet položek před slevou, discount = sleva v Kč, DPH se počítá ze základu po slevě.
ALTER TABLE quotes ADD COLUMN discount_pct REAL NOT NULL DEFAULT 0;
ALTER TABLE quotes ADD COLUMN discount REAL NOT NULL DEFAULT 0;
