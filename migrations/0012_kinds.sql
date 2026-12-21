-- Ceník rozdělený na práci, materiál, dopravu a beton (sloupec kind: prace | material | doprava | beton).
-- Stávající položky zařadíme opatrně jen podle jasných názvů; ostatní zůstanou, jak byly, a jdou přepnout v Ceníku.
UPDATE price_items SET kind = 'doprava'
 WHERE kind IN ('prace', 'material') AND (lower(name) LIKE 'doprava%' OR lower(category) LIKE 'doprava%');
UPDATE price_items SET kind = 'beton'
 WHERE kind = 'material' AND (lower(name) = 'beton' OR lower(name) LIKE 'beton %' OR lower(name) LIKE 'beton,%' OR lower(name) LIKE 'beton (%'
   OR lower(name) LIKE 'betonová směs%' OR lower(category) = 'beton');
