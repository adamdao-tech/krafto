-- Zabezpečení a úspory AI (audit 12/2026).
-- Rychlé součty nákladů na AI za den pro globální denní strop.
CREATE INDEX ai_usage_day ON ai_usage(day);
-- Kdy účet naposledy navrhoval položky: cache ceníku u Claude API se vyplatí jen při opakovaném dotazu do 5 minut.
ALTER TABLE tenants ADD COLUMN last_intake_at INTEGER;
