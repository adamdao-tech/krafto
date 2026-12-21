# Zadání: ceny tarifů na jednom místě

Pro agenta, který pracuje v repozitáři `adamdao-tech/krafto`. Nejdřív si přečti `CLAUDE.md`.

## Postup s větvemi

1. Založ větev `ceny-na-jednom-miste` z aktuální `dev` (`git fetch && git switch -c ceny-na-jednom-miste origin/dev`).
2. Práci odevzdej jako pull request do **`dev`** (base: `dev`, ne `main`).
3. Do `main` ani `dev` nepushuj napřímo.

## Problém

Ceny a limity tarifů jsou dnes napsané na třech místech a musí se ručně držet stejné:

- `src/plans.js`: `PLANS` (AI dotazy měsíčně, počet firem), `PRICES` (cena za 1, 3, 6 a 12 měsíců), `PACKS` (AI balíčky). **Tohle je jediný zdroj pravdy.**
- `public/landing.js`: kopie `PRICES`.
- `public/index.html`: tabulka „Ceník“ s napevno napsanými cenami (249, 449, 849 Kč), počty AI dotazů (50, 150, 250), počty firem (1, 3, 10) a cenami balíčků (100 za 149 Kč, 300 za 399 Kč).

Aplikace (`public/app.js`, obrazovka Předplatné) už bere ceny z `/api/billing`, tu neměň.

## Co udělat

1. **Veřejný endpoint** `GET /api/plans` v `src/worker.js`, bez přihlášení (`{ auth: false }`, stejně jako `/api/config`). Vrací jen veřejná data z `src/plans.js`, nic z databáze:
   ```json
   {
     "trial": { "days": 14, "quotes": 3, "ai": 15 },
     "plans": [{ "id": "start", "name": "Start", "aiMonth": 50, "companies": 1, "prices": { "1": 249, "3": 709, "6": 1349, "12": 2390 } }],
     "packs": [{ "id": "ai100", "calls": 100, "price": 149 }]
   }
   ```
   Jen placené tarify z `PAID`, žádný `tester`. Přidej hlavičku `Cache-Control: public, max-age=300`.
2. **`public/landing.js`**: smaž `PRICES`, při načtení stránky stáhni `/api/plans` a z něj vyplň cenu, AI dotazy, počet firem a balíčky v tabulce. Přepínání 1/3/6/12 měsíců musí fungovat jako dnes.
3. **`public/index.html`**: čísla v tabulce nech jako výchozí text (stránka se má zobrazit správně i bez JS nebo při chybě API), jen buňkám přidej `data-` atributy, aby je skript našel. Texty o zkušební verzi („14 dní zdarma: 3 nabídky a 15 dotazů na AI“) taky vyplň z `trial`.
4. **Komentáře** „Musí odpovídat public/landing.js“ v `src/plans.js` uprav, ať odpovídají novému stavu.

## Pravidla

- Žádný build krok, žádné knihovny, čisté JS.
- CSP zakazuje inline skripty, nic nepiš do `<script>` v HTML.
- Když `/api/plans` selže, stránka zůstane s výchozími čísly a v konzoli nesmí být neošetřená chyba.
- Endpoint nesmí vracet nic o uživatelích, účtech ani tarifu `tester`.
- Texty česky, věty velkým písmenem.

## Testy

- `node --check` na změněné JS soubory.
- Lokálně `npm run dev`, otevřít `/` a ověřit, že ceník ukazuje stejná čísla jako dnes pro všechna 4 období.
- Vyzkoušet změnu: dočasně změň cenu Start v `src/plans.js` na 299, ceník na úvodní stránce se musí změnit bez dalších úprav. Pak vrať zpět.
- Spustit testy podle `tests/README.md` (všech 5 sad na čisté databázi). Do `tests/features_test.py` přidej kontrolu, že `/api/plans` vrací 200 bez přihlášení, obsahuje `start`, `profi`, `tym` a neobsahuje `tester`.

## Co vrátit

Pull request do `dev` s krátkým popisem, co se změnilo, a výsledkem testů. Do popisu napiš, jestli jsi narazil na další místo s napevno napsanou cenou.

## Kontrola pro recenzenta

- [ ] PR má base `dev`.
- [ ] `public/landing.js` už neobsahuje žádná čísla cen.
- [ ] `/api/plans` je bez přihlášení, nevrací `tester` ani nic z databáze.
- [ ] Ceník na úvodní stránce sedí pro 1, 3, 6 a 12 měsíců.
- [ ] Při vypnutém API stránka ukazuje výchozí čísla bez chyby.
- [ ] Testy prošly.
