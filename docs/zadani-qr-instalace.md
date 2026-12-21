# Zadání pro agenta: Krafto – přihlášení telefonu QR kódem, viditelný účet a instalace jako aplikace

## Kontext

Krafto (krafto.cz) je SaaS pro řemeslníky na cenové nabídky a faktury. Repo: GitHub `adamdao-tech/krafto`.

- Vycházej z větve **`dev`** (vývojové prostředí dev.krafto.cz), pracuj ve větvi **`qr-instalace`** a výsledek odevzdej jako pull request do `dev`.
- Do `main` nikdy nic nepushuj ani nemerguj: push do `main` = automatický deploy na ostrý krafto.cz. Pravidla větví jsou nahoře v `CLAUDE.md`.
- Než začneš, přečti `CLAUDE.md` v kořeni repa. Jeho pravidla platí vždy, hlavně tahle:
  - Bez build kroku: `public/` je čisté HTML/CSS/JS, Worker `src/worker.js` je ES modul. Žádné nové knihovny ani frameworky.
  - CSP zakazuje inline skripty. Události v `public/app.js` jdou přes delegaci (`data-act` pro kliknutí, `data-form` pro formuláře), žádné `onclick`.
  - Izolace účtů: každý SQL dotaz nad daty má `tenant_id = ?` ze session, nic o vlastnictví se nebere z těla požadavku.
  - Texty v aplikaci píšeš česky, přirozeně, věty začínají velkým písmenem, žádné CAPSLOCK popisky.
  - Vzhled používá tokeny v `public/style.css` (`--paper`, `--ink`, `--signal`…). Oranžová `--signal` je jen pro hlavní akce.

## Referenční verze

Ve větvi **`qr-instalace-claude`** je rozpracovaná verze, kterou napsal Claude, než se práce předala dál. Je v ní všechno ze zadání: endpointy `/api/auth/device-link` a `/api/auth/device`, QR dialog, karty instalace, text na landingu a testy v `tests/support_test.py`. Proběhly sady `support` a `flows`. Sady `security`, `features` a `billing` na čisté databázi zatím neproběhly.

Můžeš z ní vyjít, nebo ji použít jen jako vodítko. Výsledek každopádně pushni do vlastní větve `qr-instalace`, ověř ho všemi pěti sadami testů a projdi kontrolní seznam na konci.

## Proč to děláme

Řemeslník si na počítači připravil nabídku a chtěl ji hned vidět v mobilu. Nešlo to: na telefonu byl přihlášený do jiného účtu, nebo vůbec, a nebylo poznat, do kterého účtu se dívá. Nabídky patří k účtu, ne k zařízení, jen to aplikace nijak nevysvětluje ani neusnadňuje. Navíc chceme řemeslníkům jasně ukázat, jak si Krafto nainstalovat jako aplikaci do iPhonu, Androidu i počítače. Krafto už je PWA (manifest, ikony, service worker), chybí jen návod a tlačítka.

## Úkol 1: Přihlášení telefonu QR kódem

Počítač ukáže QR kód. Telefon ho naskenuje fotoaparátem, přihlásí se do stejného účtu a rovnou otevře konkrétní nabídku.

### Server (`src/worker.js`)

Použij existující jednorázové tokeny z `src/auth.js`: `createAuthToken(env, userId, kind, ttlMs)` a `consumeAuthToken(env, token, kind)` (tabulka `auth_tokens`). Nový druh tokenu je `'device'`. **Migrace není potřeba.**

1. **`POST /api/auth/device-link`** (jen přihlášený, `{ allowInactive: true }`)
   - Limit: `hitLimit(env, \`devlink:${session.userId}\`, 20, 3600000, '…')`.
   - Vytvoří token `createAuthToken(env, session.userId, 'device', 5 * 60000)` (platí 5 minut). Starší nepoužitý token stejného druhu tím přestane platit, to `createAuthToken` dělá samo.
   - Vrátí `{ token, expiresIn: 300 }`.
2. **`POST /api/auth/device`** s tělem `{ token }` (bez přihlášení, `{ auth: false }`)
   - Limit podle IP: `hitLimit(env, \`device:${clientIp(request)}\`, 20, 3600000, '…')`.
   - `consumeAuthToken(..., 'device')`. Když token neplatí, vrať 400 s textem „Kód už neplatí. Na počítači vytvořte nový a naskenujte ho do 5 minut.“
   - Firmu najdi stejně jako přihlášení (`/api/auth/login`): `SELECT tenant_id FROM memberships WHERE user_id = ?1 ORDER BY created LIMIT 1`.
   - Telefon mohl být přihlášený do jiného účtu: nejdřív zavolej `destroySession(env, request)`, pak aktualizuj `users.last_login` a vytvoř novou session `createSession(env, userId, tenantId, secure)`. Cookie vrať v hlavičce `set-cookie` jako v loginu.
3. Bezpečnost:
   - Token se nikdy nesmí objevit v query stringu ani v logu. Je jen ve fragmentu adresy (`#/qr/…`) a na server jde v těle POST.
   - Obě routy začínají `/api/auth/`, takže na ně automaticky platí i Cloudflare Rate Limiting `RL_AUTH`. Nic dalšího tam nepřidávej.

### Klient (`public/app.js`, `public/style.css`)

1. **Router.** Adresa `#/qr/<token>/<quoteId?>` se zpracuje dřív, než router zjišťuje přihlášení (vedle existujících `#/overit/…` a `#/heslo/…`). Funkce `deviceLogin(token, quoteId)`:
   - nejdřív `history.replaceState(null, '', '/app' + next)`, kde `next` je `#/nabidka/<quoteId>`, pokud `quoteId` odpovídá `/^[\w-]{1,80}$/`, jinak `#/nabidky`. Token tak nezůstane v historii.
   - pak `POST /api/auth/device`, `S.me = null`, toast „Telefon je přihlášený.“ a `router()`. Při chybě ukáže toast s chybou a také zavolá `router()`.
2. **Dialog s QR.** Funkce `openPhoneQr(quoteId)`:
   - použij existující `<dialog class="dlg">`, stejně jako dialog pro odeslání nabídky (`#sendDlg`);
   - QR vykresli existující knihovnou: `loadQrLib()` a pak `window.qrcode(0, 'M')` / `createSvgTag`, viz funkce `drawQr`;
   - URL v QR je `${location.origin}/app#/qr/<token>/<quoteId>`;
   - text: „Naskenujte kód fotoaparátem telefonu. Telefon se přihlásí jako **<email>** a otevře tuhle nabídku.“ Pod tím odpočet „Kód platí ještě 4:59 a jde použít jen jednou. Neukazujte ho nikomu jinému, přihlásil by se do vašeho účtu.“;
   - po vypršení místo QR text „Kód vypršel. Klikněte na Nový kód.“;
   - tlačítka „Nový kód“ (vygeneruje nový) a „Hotovo“ (zavře, existující akce `closeDlg`);
   - QR ať je velký a čitelný: bílé pozadí, zhruba `min(260px, 70vw)`, i v tmavém režimu.
3. **Tlačítka.** Tlačítko se ukáže jen na počítači, tedy když neplatí `isMobile()` ani `isStandalone()` (obě funkce v `app.js` už existují):
   - v hlavičce editoru nabídky (`viewQuote`, vedle tlačítka Smazat) „Otevřít v mobilu“, `data-act="phoneQr" data-id="<quoteId>"`;
   - v Nastavení v sekci Přihlášení „Přihlásit telefon QR kódem“, `data-act="phoneQr"` bez id (telefon pak otevře seznam nabídek).

## Úkol 2: Je vidět, do jakého účtu jsem přihlášený

1. Nastavení, sekce Přihlášení: místo samotného e-mailu text „Na tomto zařízení jste přihlášeni jako **<email>** (<název firmy z S.me.tenant.name>). Nabídky, ceník a firmy patří k účtu, ne k zařízení: na jiném zařízení je uvidíte po přihlášení stejným e-mailem.“ Pod tím tlačítka „Přihlásit telefon QR kódem“ (jen na počítači) a „Odhlásit se“.
2. Tlačítko odhlášení v horní liště (`.bar .logout`) dostane `title` „Odhlásit se (<email>)“. Nastav ho v routeru po načtení `S.me`.

## Úkol 3: Krafto jako aplikace na všech zařízeních

Dnešní stav: `installSection()` v `app.js` (Nastavení, `#install`) mluví jen o mobilu a `installHint()` na stránce Nabídky se ukazuje jen na mobilu. Uprav to takhle:

1. **Nastavení → sekce „Krafto jako aplikace“.** Tři karty jako přepínač (`role="tablist"`, `data-act="instTab"`): **iPhone a iPad**, **Android**, **Počítač**.
   - Výchozí karta podle zařízení: iOS (existující `isIos()`) → iPhone, user agent obsahuje Android → Android, jinak Počítač.
   - Úvodní text: „Krafto si nainstalujete do telefonu i do počítače, bez stahování z obchodu. Otevře se jako samostatná aplikace a po přihlášení v ní uvidíte stejné nabídky jako všude jinde.“
   - Kroky (číslovaný seznam, existující třída `.steps`):
     - iPhone: otevřít krafto.cz v Safari → tlačítko Sdílet (čtvereček se šipkou nahoru; na novějších iPhonech je v nabídce se třemi tečkami) → sjet níž a vybrat „Přidat na plochu“ → potvrdit tlačítkem Přidat.
     - Android: Chrome → menu se třemi tečkami → „Nainstalovat aplikaci“ nebo „Přidat na plochu“.
     - Počítač: v Chrome nebo Edge ikona instalace vpravo v adresním řádku, případně v menu „Nainstalovat Krafto“ nebo „Aplikace → Nainstalovat tento web jako aplikaci“. Na Macu v Safari menu Soubor → „Přidat do Docku“. Krafto se pak otevírá ve vlastním okně s ikonou na liště nebo v Docku.
   - Když prohlížeč nabídne instalaci (existující `S.installPrompt` z události `beforeinstallprompt`), ukaž nad kartami tlačítko „Nainstalovat Krafto na tomto zařízení“ (existující akce `installApp`).
   - Na počítači přidej poznámku: „Do telefonu se nemusíte přihlašovat ručně: v části Přihlášení klikněte na ‚Přihlásit telefon QR kódem‘.“
   - Když aplikace už běží nainstalovaná (`isStandalone()`): „Krafto máte nainstalované jako aplikaci. Aktualizace se stáhnou samy.“
2. **Nápověda na Nabídkách** (`installHint()`): ukaž ji i na počítači, ale jen když je k dispozici `S.installPrompt`, a s textem „Nainstalujte si Krafto, otevře se ve vlastním okně s ikonou na liště.“ Událost `beforeinstallprompt` často přijde až po vykreslení stránky. Obal proto nápovědu na Nabídkách do `<div id="installSlot">` a v handleru `beforeinstallprompt` ho překresli, pokud nápověda ještě není zobrazená.
3. **Landing** (`public/index.html`, sekce `#proc`, odrážka „Nic neinstalujete“): nahraď ji odrážkou **„V mobilu i v počítači, bez stahování z obchodu.“** s textem: „Krafto běží v prohlížeči. Na iPhonu i Androidu si ho přidáte na plochu, v počítači nainstalujete z Chrome, Edge nebo Safari jako aplikaci s vlastním oknem. Nabídky jsou všude stejné, telefon přihlásíte QR kódem z počítače.“

## Testy

Postup je v `tests/README.md`: lokální `wrangler dev` s `wrangler.mock.jsonc` a mock Claude API. Soubory `wrangler.mock.jsonc` a `.dev.vars` jsou v `.gitignore`, vytvoř si je podle README. Z mock konfigurace vyhoď binding `ai` (chce přihlášení do Cloudflaru), `ratelimits` v ní nech.

Do `tests/support_test.py` přidej sekci **„5. Přihlášení telefonu QR kódem“** s těmito kontrolami:
- nepřihlášený `POST /api/auth/device-link` vrátí 401;
- přihlášený dostane token (aspoň 20 znaků) a `expiresIn == 300`;
- telefon přihlášený do účtu X po `POST /api/auth/device` s tokenem účtu A vrátí 200 a `/api/me` ukazuje e-mail účtu A;
- stejný token podruhé vrátí 400;
- vymyšlený token (`'x' * 40`) vrátí 400;
- po vytvoření dvou tokenů za sebou ten první vrátí 400 a druhý 200.

Pak spusť všech pět sad (`security`, `features`, `flows`, `billing`, `support`). `security_test.py` potřebuje čistou databázi: `rm -rf .wrangler/state` a znovu aplikovat migrace. Na změněné soubory spusť `node --check`.

UI ověř Playwrightem: cookies z `requests.Session` přenes do kontextu, pošli hlavičku `cf-connecting-ip`. Udělej screenshoty na šířce 1000 a 400 px:
- editor nabídky s tlačítkem „Otevřít v mobilu“;
- otevřený QR dialog;
- Nastavení se sekcí Přihlášení a s kartami instalace.

## Co odevzdat

1. Push větve `qr-instalace` (nejlépe jeden commit s českou zprávou) a pull request do `dev`. Nic do `main`.
2. Krátké shrnutí: co se změnilo a v kterých souborech, výsledek všech pěti sad testů, cesty ke screenshotům.
3. Pokud se od zadání odchýlíš, napiš proč.

Kontrolní seznam pro review:
- Token není nikde v query stringu ani v `console.log`.
- `deviceLogin` smaže token z adresy dřív, než cokoli zavolá.
- Žádný nový inline skript ani `onclick`.
- Na mobilu se tlačítka pro QR nezobrazují.
- Všech pět sad testů prošlo.
