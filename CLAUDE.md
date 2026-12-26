# Krafto – pokyny pro práci v repozitáři

Krafto je aplikace na cenové nabídky pro řemeslníky. Běží na ní skuteční zákazníci, každý vidí jen svoje data.

## Větve a prostředí

- `main` je ostrý web krafto.cz. Každá změna v `main` se hned nasadí zákazníkům a spustí migrace na ostré databázi. Dostává se tam jen pull requestem z `dev`, který Dao vyzkoušel. Do `main` nepushuj a pull request do něj neslučuj, dokud ti to Dao sám výslovně neřekne.
- `dev` je testovací web dev.krafto.cz s vlastní databází a úložištěm (`env.dev` ve `wrangler.jsonc`). Změna v `dev` se tam sama nasadí.
- Pracuj ve vlastní větvi založené z `dev` a odevzdej ji jako pull request do `dev`.

## Data a peníze

- Izolace účtů je nejdůležitější pravidlo, protože chyba by jednomu řemeslníkovi ukázala ceny a zákazníky druhého. Každý SQL dotaz nad daty má `tenant_id = ?` se `session.tenantId`. Účet ani vlastnictví neber z těla požadavku a odkazy na jiné záznamy (company_id, item_id, quote_id, sady) ověř proti stejnému účtu.
- Soubory v R2 patří pod `t/<tenant_id>/`. Zálohy databáze jsou pod `sys/backup/` a přes API se nevydávají.
- Nová tabulka s daty uživatelů má sloupec `tenant_id` a index. Patří i do `TENANT_TABLES` v `src/account.js`, jinak by po smazání účtu její data zůstala. Schéma měň novou migrací v `migrations/`; staré needituj, na ostré databázi už proběhly.
- Ceny a množství počítá kód, AI vrací jen data podle schématu.
- Tajné hodnoty jsou jen v Cloudflaru (Variables and Secrets), ne v repozitáři ani v chatu.

## Kód a vzhled

- `public/app.js` a `src/worker.js` nečti celé. Oddíl najdeš přes `node .claude/skills/krafto-mapa/scripts/osnova.mjs <slovo>`. Co se musí měnit společně, je ve skillu `krafto-mapa`, postup pro migrace ve skillu `krafto-databaze`.
- Projekt nemá build krok: `public/` je čisté HTML, CSS a JS, `src/` jsou ES moduly. Framework nebo knihovnu přidej jen po dohodě.
- CSP zakazuje inline skripty, proto se události v `public/app.js` obsluhují delegací (`data-act`, `data-form`), ne přes `onclick`.
- Texty v aplikaci jsou česky, přirozeně, s velkým písmenem na začátku věty a bez nápisů verzálkami.
- Barvy ber z proměnných v `public/style.css`. Oranžová `--signal` je jen pro hlavní akci a součet nabídky.

## Volání Claude API (`src/ai.js`)

- Návrh položek běží pro všechny tarify na stejném modelu: `CLAUDE_MODEL` a `CLAUDE_EFFORT`. Opus 5.6 v testu 22. 12. 2026 nebyl přesnější (oba 64 z 65 položek) a stál o 70 % víc. Čtení ceníků má `CLAUDE_MODEL_IMPORT` a `CLAUDE_EFFORT_IMPORT`. Všechno je ve `wrangler.jsonc`, zvlášť pro ostrý web a pro `env.dev`. V aplikaci se názvy modelů neuvádějí.
- Ceník nad `INTAKE_CATALOG_MAX` položek se AI neposílá celý: levný model sepíše, co hledat (`planNeeds`), a `src/catalog.js` vybere položky z celého ceníku.
- Modely 5.6 vrací chybu 400 na `temperature`, `top_p`, `top_k`, vypnuté přemýšlení, vynucený nástroj a předvyplněnou odpověď. Neposílej je; když má model přemýšlet míň, sniž effort.
- `max_tokens` zahrnuje i přemýšlení, nech ho s rezervou. JSON čti jen při `stop_reason` `end_turn`.
- Nový model přidej i do tabulky `PRICES`, počítá se z ní denní strop útraty.

## Testy

- Během práce spusť `tests/spustit.sh <sady>` podle tabulky v `tests/README.md` a na konci jednou `tests/spustit.sh`, který projde všechny sady na čisté databázi.
- U migrací, plateb a izolace účtů ověřuj tak důkladně, jak je potřeba.
- Udělej, co je v zadání. Když narazíš na něco dalšího, napiš to na konec a neměň to.
