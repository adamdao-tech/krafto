-- Souhlas s obchodními podmínkami při registraci: verze podmínek a čas (NULL = účet založený dřív).
ALTER TABLE users ADD COLUMN terms_version TEXT;
ALTER TABLE users ADD COLUMN terms_at INTEGER;
