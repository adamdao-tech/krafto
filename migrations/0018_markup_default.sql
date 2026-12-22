-- Výchozí přirážka pro nové účty je od 22. 12. 2026 0 % (ceny z ceníku jdou do nabídky beze změny).
-- Účty, které přirážku nikdy neměnily, dosud počítaly s výchozími 30 %. Uložíme jim 30 % natvrdo,
-- aby se jim ceny v nabídkách nezměnily.
UPDATE tenants SET settings = json_set(settings, '$.markupWork', 30)
 WHERE json_valid(settings) AND json_type(settings, '$.markupWork') IS NULL;
UPDATE tenants SET settings = json_set(settings, '$.markupMaterial', 30)
 WHERE json_valid(settings) AND json_type(settings, '$.markupMaterial') IS NULL;
