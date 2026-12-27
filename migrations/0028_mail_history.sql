-- Historie odeslaných e-mailů: číslo dokladu a verze nabídky, kterou příjemce dostal. message_id je označení zprávy
-- od poštovní služby, aby šlo později spárovat stav doručení. U starších záznamů zůstávají prázdné, verze se zpětně nedoplňuje.
ALTER TABLE email_log ADD COLUMN doc_no TEXT;
ALTER TABLE email_log ADD COLUMN version INTEGER;
ALTER TABLE email_log ADD COLUMN message_id TEXT;
