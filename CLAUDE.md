# Krafto – pokyny pro práci v repozitáři

## Větve a prostředí (čti jako první)

- `main` = ostrý web **krafto.cz**. Každý push do `main` se hned nasadí zákazníkům a aplikuje migrace na ostrou databázi. **Do `main` nikdy nepushuj a nemerguj.** Do `main` slučuje jen člověk (Dao) přes pull request z `dev`, až je změna vyzkoušená.
- `dev` = vývojové prostředí **dev.krafto.cz** (Worker `krafto-dev`, vlastní databáze `krafto-db-dev` a úložiště `krafto-files-dev`). Push do `dev` se nasadí na dev.krafto.cz.
- Novou práci dělej ve vlastní větvi založené z `dev` (např. `qr-instalace`) a odevzdej ji jako pull request do `dev`. Pokud zadání výslovně neříká jinak, do `dev` nepushuj napřímo.
- Konfigurace dev prostředí je ve `wrangler.jsonc` pod `env.dev` (nasazení: `npx wrangler d1 migrations apply DB --remote --env dev && npx wrangler deploy --env dev`).

## Pravidla kódu

- Komunikace s uživatelem a texty v aplikaci: česky, přirozeně, věty začínají velkým písmenem, žádné CAPSLOCK popisky.
- Bez build kroku: `public/` je čisté HTML/CSS/JS, Worker v `src/` je ES modul. Žádné frameworky bez dohody.
- **Izolace účtů je nejdůležitější pravidlo.** Každý SQL dotaz nad daty musí obsahovat `tenant_id = ?` se `session.tenantId`. Nikdy nebrat tenant ani vlastnictví z těla požadavku. Odkazy na jiné záznamy (company_id, item_id, quote_id) ověřit proti stejnému tenantovi. Soubory v R2 jen pod `t/<tenant_id>/`. Systémové zálohy databáze leží pod `sys/backup/` a přes API se nikdy nevydávají.
- Nové tabulky s daty uživatelů: vždy sloupec `tenant_id` s indexem, změny schématu jen novou migrací v `migrations/` (nikdy needitovat staré).
- Ceny počítá kód, ne AI. AI vrací jen strukturovaná data přes tool use.
- CSP zakazuje inline skripty: události v `public/app.js` přes delegaci (`data-act`, `data-form`), žádné `onclick`.
- Vzhled: tokeny v `public/style.css` (`--paper`, `--ink`, `--signal`…). Oranžová `--signal` jen pro hlavní akce a součet nabídky.
- Před pushem: `node --check` na změněné JS soubory a lokální test přes `npm run dev`.
