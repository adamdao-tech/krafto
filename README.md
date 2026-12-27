# Krafto

Cenové nabídky pro řemeslníky. Řemeslník si nahraje ceník, zakázku popíše, nadiktuje nebo vyfotí a Krafto z toho poskládá nabídku podle jeho cen. Vychází z tátovy aplikace na ploty ([adamdao-tech/tata](https://github.com/adamdao-tech/tata)), ale je pro víc řemeslníků a oborů najednou.

## Co umí (verze 0.1)

- **Účty.** Registrace e-mailem a heslem, každý účet vidí jen svá data.
- **Firmy.** Jeden účet může mít víc fakturačních subjektů (třeba s. r. o. a živnost). Údaje se načtou z ARES podle IČO.
- **Ceník.** Vlastní položky s cenou bez DPH a bez přirážky. Přirážka zvlášť pro práci a pro materiál, případně vlastní u každé položky. Import ceníku z PDF, fotky nebo CSV přes AI s kontrolou před uložením.
- **Nabídky.** Číslování N{rok}{pořadí}, stavy, položky z ceníku nebo vlastní, DPH podle firmy, automatické ukládání a tisk do PDF.
- **Rychlé zadání.** Popis zakázky (psaný nebo diktovaný) a fotky. AI navrhne položky z ceníku a množství, ceny dopočítá aplikace. Když něco chybí, AI se zeptá místo hádání.
- **Fotky k nabídce.** Uložené v R2, přístupné jen přihlášenému majiteli.

## Architektura

```
prohlížeč / telefon (public/, PWA bez build kroku)
   │  cookie session (HttpOnly)
   ▼
Cloudflare Worker (src/worker.js)
   ├─ D1 krafto-db     – účty, firmy, ceníky, nabídky
   ├─ R2 krafto-files  – fotky (klíč t/<tenant_id>/…)
   ├─ Claude API       – čtení ceníků, fotek a popisů zakázek
   └─ Workers AI       – přepis řeči (jen záloha pro prohlížeče bez diktování)
```

### Izolace účtů

- Každá tabulka s daty má `tenant_id`. Každý dotaz ve Workeru filtruje `tenant_id` z ověřené session, nikdy z dat poslaných prohlížečem.
- Odkazy mezi daty (firma na nabídce, položka ceníku na řádku nabídky) se ověřují proti stejnému účtu. Cizí ID se odmítne nebo zahodí.
- Soubory v R2 mají klíč `t/<tenant_id>/q/<nabídka>/<soubor>` a vydávají se jen přes záznam v tabulce `files` se stejným `tenant_id`.
- Hesla: PBKDF2-SHA256 (100 000 iterací). Session token je jen v HttpOnly cookie, v databázi je jeho hash. Max. 8 špatných pokusů o přihlášení za 15 minut.
- Změnové požadavky z cizí domény se odmítají (kontrola Origin).

Ověřeno testy: druhý účet nevidí, nemění ani nemaže cizí nabídky, ceník, firmy ani fotky a nemůže na nabídce použít cizí firmu nebo položku ceníku.

### AI a náklady

- Ceny nikdy nepočítá AI. AI jen převádí neuspořádaný vstup na položky a množství, cenu bere aplikace z ceníku.
- Každý účet má denní limit volání AI (`AI_DAILY_LIMIT`, výchozí 40), aby jeden uživatel nevyčerpal kredity.
- Diktování běží primárně v prohlížeči (Chrome, Safari), takže nic nestojí. Server přepisuje řeč jen tam, kde to prohlížeč neumí.
- Fotky se v telefonu zmenší (AI na 1568 px, uložení na 2000 px), takže odesílání je rychlé a levné.

### Úložiště

Text (ceníky, nabídky) zabírá málo místa: i tisíce nabídek mají jednotky MB. D1 má v placeném plánu Workers 5 GB v ceně. Místo zabírají jen fotky: R2 má 10 GB měsíčně zdarma a výdej dat je bez poplatků. Při zhruba 400 kB na fotku je to asi 25 000 fotek, než začneš platit.

## Nasazení (jednou)

V Cloudflare dashboardu:

1. **D1:** Storage & databases → D1 → Create → `krafto-db`. ID je už v `wrangler.jsonc`.
2. **R2:** R2 → Create bucket → `krafto-files`.
3. **Worker:** Workers & Pages → Create → Import a repository → `adamdao-tech/krafto`.
   - Deploy command: `npx wrangler d1 migrations apply krafto-db --remote && npx wrangler deploy`
   - Migrace databáze se tak provedou automaticky při každém nasazení.
   - Build command nech prázdný a sestavování ostatních větví (Previews Base → Builds for Preview branches) vypnuté. Build command běží pro každou větev, takže migrace v něm by měnily ostrou databázi už při pushi do `dev`.
4. **Tajné hodnoty:** Worker → Settings → Variables and secrets → Add → typ *Secret*:
   - `ANTHROPIC_API_KEY` – klíč Claude API
   - `ADMIN_EMAILS` – tvůj e-mail (víc adres odděl čárkou). Admin uvidí záložku Admin.
5. **Doména:** `krafto.cz` a `www.krafto.cz` jsou ve `wrangler.jsonc` jako custom domain a připojí se při nasazení (zóna krafto.cz musí být v Cloudflaru aktivní). Adresa `*.workers.dev` je vypnutá a www se přesměruje na krafto.cz.

Nebo z příkazové řádky:

```bash
npm install
npx wrangler d1 create krafto-db          # ID → wrangler.jsonc
npx wrangler r2 bucket create krafto-files
npx wrangler secret put ANTHROPIC_API_KEY
npm run db:migrate
npm run deploy
```

## Správa platformy (admin)

Admin je ten, jehož e-mail je v tajné hodnotě `ADMIN_EMAILS`. Přidělit se nedá přes aplikaci ani databázi. V záložce Admin vidí všechny účty: stav, počet nabídek a položek ceníku, velikost fotek, využití AI a poslední přihlášení. Účet může schválit, zablokovat (uživatel se hned odhlásí) a nastavit mu vlastní denní limit AI. Obsah nabídek a ceníků ostatních účtů admin nevidí.

`REGISTRATION_MODE` ve `wrangler.jsonc`: `open` (kdokoli se zaregistruje) nebo `approval` (nový účet čeká na schválení).

## Lokální vývoj

```bash
npm install
npm run db:migrate:local
echo "ANTHROPIC_API_KEY=sk-ant-..." > .dev.vars   # nepovinné, bez klíče AI hlásí, že není zapnutá
npm run dev
```

## Struktura

```
migrations/0001_init.sql   schéma databáze
src/worker.js              API a router
src/auth.js                hesla, session, ochrana přihlášení
src/ai.js                  Claude API, přepis řeči, denní limit
src/util.js                pomocné funkce
public/                    aplikace (index.html, app.js, style.css, manifest)
```

## Větve a nasazení

| Větev | Kam se nasadí | Databáze | Kdo do ní píše |
| --- | --- | --- | --- |
| `main` | krafto.cz (ostrý web) | `krafto-db` | jen pull request z `dev` po vyzkoušení |
| `dev` | dev.krafto.cz | `krafto-db-dev` | pull requesty z pracovních větví |
| pracovní větve (`qr-instalace`…) | nikam | – | lidé a agenti, zakládají se z `dev` |

Postup: pracovní větev z `dev` → pull request do `dev` → vyzkoušet na dev.krafto.cz → pull request `dev` → `main` → krafto.cz.
Na dev.krafto.cz svítí v horní liště žlutý štítek DEV, běží tam jen noční záloha (žádné připomínky zákazníkům) a denní strop AI je 3 USD.

## Další kroky

- Obchodní podmínky a ochrana osobních údajů (po přidělení IČO).
- Platební brána Comgate pro předplatné a AI balíčky.
- Adresář zákazníků s historií nabídek a faktur.
- Zaměstnanci v jednom účtu (tabulka `memberships` je na to připravená).
- Množstevní ceny v ceníku a dobropis k faktuře.

## Obnova databáze ze zálohy

Denní a týdenní záloha leží v R2 pod `sys/backup/` (viz `src/backup.js`). Obnova do nové databáze:

```
npx wrangler r2 object get krafto-files/sys/backup/denni.sql.gz --file denni.sql.gz --remote
gunzip denni.sql.gz
npx wrangler d1 create krafto-db-obnova
npx wrangler d1 execute krafto-db-obnova --remote --file denni.sql
```

Pak v `wrangler.jsonc` přepnout `database_id` na novou databázi a nasadit. Pro návrat o pár hodin nebo dní zpět je rychlejší D1 Time Travel: `npx wrangler d1 time-travel restore krafto-db --timestamp <čas>` (posledních 30 dní).

## Předplatné, e-maily a stav služby

- **Platby předplatného:** číslo účtu patří do proměnné `PAY_ACCOUNT` v `wrangler.jsonc` (tvar `123456789/0800`). Z něj se dopočítá IBAN pro QR platbu. Bez účtu zákazník uvidí jen variabilní symbol. Zaplacenou objednávku potvrdíte v Adminu na záložce Předplatné.
- **Odesílání nabídek e-mailem:** Cloudflare Email Service, binding `EMAIL`. V dashboardu je potřeba přidat krafto.cz jako odesílací doménu (Email Service → Email Sending → Onboard domain), Cloudflare doplní DNS záznamy. E-maily odcházejí z `MAIL_FROM` pod jménem řemeslníka, odpovědi jdou jemu (Reply-To). Workers Paid obsahuje 3 000 e-mailů měsíčně.
- **PDF nabídky** vzniká ve Workeru (pdf-lib, písmo Archivo pod licencí SIL OFL v `src/fonts/`).
- **Stav služby:** veřejně na `/status`, oznámení o údržbě a výpadcích se zakládají v Adminu na záložce Stav služby.
