-- Platební podmínky a vícepráce u každé nabídky, faktura vystavená z nabídky.
ALTER TABLE quotes ADD COLUMN payment_terms TEXT;     -- NULL = výchozí text z Nastavení
ALTER TABLE quotes ADD COLUMN extra_work TEXT;        -- NULL = výchozí text z Nastavení
ALTER TABLE quotes ADD COLUMN invoice_no TEXT;        -- číslo faktury, NULL = faktura zatím nevystavená
ALTER TABLE quotes ADD COLUMN invoice_issued TEXT;    -- datum vystavení (YYYY-MM-DD)
ALTER TABLE quotes ADD COLUMN invoice_duzp TEXT;      -- datum uskutečnění plnění
ALTER TABLE quotes ADD COLUMN invoice_due TEXT;       -- datum splatnosti
CREATE UNIQUE INDEX quotes_invoice_no ON quotes(tenant_id, invoice_no) WHERE invoice_no IS NOT NULL;
