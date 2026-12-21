-- Odkud položka ceníku pochází: každé uložení importu (soubor od dodavatele) dostane vlastní source_id,
-- aby šel celý ceník z jednoho souboru smazat nebo nahradit novější verzí. Ručně přidané položky mají NULL.
ALTER TABLE price_items ADD COLUMN source_id TEXT;
ALTER TABLE price_items ADD COLUMN source_name TEXT;
CREATE INDEX price_items_source ON price_items(tenant_id, source_id);
