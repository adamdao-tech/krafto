-- Podpora jako zákaznický portál: druh požadavku a příznak nepřečtené odpovědi pro řemeslníka.
ALTER TABLE tickets ADD COLUMN category TEXT NOT NULL DEFAULT 'dotaz';   -- dotaz | chyba | platby | napad
ALTER TABLE tickets ADD COLUMN unread INTEGER NOT NULL DEFAULT 0;        -- 1 = odpověď podpory, kterou řemeslník ještě neotevřel
