---
name: krafto-mapa
description: Kde v kódu Krafta co je a která místa se musí měnit společně. Použij před hledáním v src/worker.js nebo public/app.js a před změnou výpočtu, dokladu, pole nabídky, obrazovky nebo API cesty.
---

# Mapa kódu Krafta

`public/app.js` a `src/worker.js` mají dohromady přes 6 000 řádků. Nečti je celé. Najdi oddíl a přečti jen jeho řádky:

```
node .claude/skills/krafto-mapa/scripts/osnova.mjs            # oddíly s rozsahy řádků
node .claude/skills/krafto-mapa/scripts/osnova.mjs faktur     # oddíly, funkce a API cesty podle slova
```

Osnova se počítá z aktuálního kódu, proto tu čísla řádků nejsou. Nadpisy oddílů jsou česky, funkce a cesty anglicky, takže když `faktur` nestačí, zkus `invoice`. Hledat jde i podle cesty (`/api/quotes`). Nový oddíl v těchto souborech označ stejně, `// ---------- Název ----------`, jinak ho osnova nenajde.

Menší moduly v `src/` mají účel napsaný v prvních řádcích: `head -8 src/*.js`.

## Od kliknutí k databázi

1. Tlačítko má `data-act="nazev"` a obsluhuje ho `actions.nazev` v `public/app.js`. Formulář má `data-form="nazev"` a obsluhuje ho větev `kind === 'nazev'` v posluchači `submit`.
2. Obrazovku podle adresy `#/neco` vybírá `route()`, administraci `viewAdmin()`.
3. Volání serveru jde přes `api(metoda, cesta, tělo)`. Při načítání obrazovky ho obal do `fresh(...)`, aby pozdní odpověď nepřepsala obrazovku, na kterou uživatel mezitím přešel.
4. Server má cestu v `route('METODA', '/api/...', handler, { auth, admin, allowInactive })`. Výchozí je přihlášený uživatel s aktivním účtem.
5. Chyba pro uživatele je `throw new HttpError(kód, 'Česká věta.')`.

Hodnoty od uživatelů vkládej do HTML vždy přes `esc()`, na serveru přes `escHtml()`.

## Co se mění společně

Kód nemá build krok, proto má prohlížeč vlastní kopie některých pravidel. Když změníš jen jednu stranu, náhled ukáže jinou cenu než doklad. Nástroje na hledání referencí (LSP) kopie v `public/app.js` nenajdou, protože se neimportují. Hledej je přes `grep -rnw nazev src public`.

| Měníš | Uprav i |
| --- | --- |
| `discountOf`, `depositOf`, `czIban`, `ibanOf`, `vsOf`, `spayd` v `src/docs.js` | stejnojmennou funkci v `public/app.js` |
| `kindMarkup`, `finalPrice` v `src/worker.js` | `kindMarkup`, `sellPrice` v `public/app.js` |
| součty nabídky v `PUT /api/quotes/:id` | `quoteTotals` v `public/app.js` |
| vzhled nebo údaje na dokladu | tři podoby: `docHtml` v `public/app.js` (náhled), `src/pdf.js` (PDF), `quoteDocHtml` v `src/public.js` (stránka pro zákazníka) |
| nové pole nabídky | migraci, `PUT /api/quotes/:id`, u textu `QUOTE_TEXT` ve `worker.js`, `QUOTE_FIELDS` v `app.js` a případně všechny tři podoby dokladu |
| druh položky | `KINDS` ve `worker.js`, `KIND` a `DISCOUNT_KINDS` v `app.js`, `DISCOUNT_KINDS` v `docs.js`, `kindMarkup` na obou stranách, schéma v `src/ai.js` |
| cesta, která přijímá soubor | výjimku pro velikost těla v `handleApi` (`worker.js`), jinak platí strop 2 MB |
| proměnná nebo binding ve `wrangler.jsonc` | stejnou hodnotu v `env.dev`, do prostředí se nedědí |
| nový soubor, který aplikace potřebuje při startu | `SHELL` v `public/sw.js` |
| cena nebo limit tarifu | zdroj je `src/plans.js`, úvodní stránka si hodnoty načte z `/api/plans`. Záložní čísla v `public/index.html` a text o zkušební verzi v `showAuth` (`app.js`) jsou napsané ručně |
| tabulka v databázi | postup je ve skillu `krafto-databaze` |

Po změně spusť sady testů podle tabulky v `tests/README.md`.
