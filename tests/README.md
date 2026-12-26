# Testy

Všechno spustíš jedním příkazem. Připraví konfiguraci, databázi i náhradní Claude API v dočasné kopii repozitáře, pustí každou sadu na čisté databázi a po sobě uklidí. Vypíše jen výsledky a nepovedené kontroly.

```
tests/spustit.sh                # všechny sady, asi 5 minut
tests/spustit.sh kits flows     # jen vybrané
tests/spustit.sh --server       # jen server na http://127.0.0.1:8787, na ruční zkoušení nebo snímky obrazovky
```

Je potřeba Node, Python s balíčky `requests` a `playwright` (s Chromiem) a `pdftotext` z balíčku poppler-utils.

| Měníš | Sady |
| --- | --- |
| nabídky, slevy, součty, sdílení zákazníkovi | `flows dph security` |
| faktury, platby, výdaje, podklady pro účetní | `income dph` |
| vzhled dokladu, PDF, DPH | `dph income flows` |
| ceník, sady položek | `kits ai security` |
| AI, import ceníku, fotky z rychlého zadání | `ai photos kits` |
| tarify, předplatné, fakturace Krafta | `billing support features landing` |
| přihlášení, hesla, dvoufázové ověření, e-maily | `security features flows` |
| odeslání nabídky | `flows ownmail` |
| migrace, tabulky, export a smazání účtu, zálohy | `account security features` |
| podpora | `support dph` |
| úvodní stránka | `landing` |

## Ruční spuštění

Bezpečnostní testy běží proti lokálnímu `wrangler dev` a náhradnímu Claude API (žádný skutečný klíč ani kredit).

```
cp wrangler.test.jsonc wrangler.mock.jsonc   # nebo použijte připravený wrangler.mock.jsonc (viz níže)
python3 tests/mock_claude.py &
npx wrangler d1 migrations apply krafto-db --local -c wrangler.mock.jsonc
npx wrangler dev -c wrangler.mock.jsonc --port 8787 --ip 127.0.0.1 --test-scheduled &
python3 tests/security_test.py
python3 tests/features_test.py   # balíčky AI, upozornění na útratu, dvoufázové ověření, zálohy a jejich obnova
python3 tests/flows_test.py
python3 tests/billing_test.py    # limity požadavků (Rate Limiting) a fakturace Krafta v adminu
python3 tests/support_test.py    # zkušební verze na 14 dní a podpora s tikety
python3 tests/dph_test.py        # plátce/neplátce DPH na dokladu a portál podpory v prohlížeči (potřebuje Playwright)
python3 tests/ai_test.py         # převod cen s DPH při importu ceníku počítá aplikace
#   tests/mimo_obor.js – dotazy mimo zakázky na skutečném modelu, spouští se ručně v konzoli na dev.krafto.cz (po změně modelu nebo pokynů)
python3 tests/kits_test.py       # sady položek pod zkratkou: výpočet, izolace účtů, AI, výměna ceníku
python3 tests/photos_test.py     # fotky z rychlého zadání se uloží k nabídce (potřebuje Playwright s Chromiem)
python3 tests/account_test.py    # správa účtů, prodloužení zkušební verze, export a smazání účtu
python3 tests/income_test.py     # faktury, platby a podklady pro účetní
python3 tests/ownmail_test.py    # odeslání nabídky z vlastní pošty (potřebuje Playwright)
python3 tests/landing_test.py    # ukázka podle oboru na úvodní stránce (potřebuje Playwright)
python3 tests/zaloha_verze_test.py # záloha, verze nabídky u zákazníka a referenční výpočet (Playwright, pdftotext)
python3 tests/tester_ux_test.py  # první spuštění, otázky AI, položky mimo ceník, počítadla, přeplatek (Playwright)
python3 tests/soubeh_test.py     # výpadek připojení, víc oken najednou, dvojklik, konec a změna tarifu (Playwright)
```

`wrangler.mock.jsonc` je kopie `wrangler.jsonc` bez vlastních domén a bez bindingu `ai` (ten by chtěl přihlášení do Cloudflaru), včetně `ratelimits`, a s těmito hodnotami ve `vars`:
`ANTHROPIC_API_URL=http://127.0.0.1:8799/v1/messages`, `ANTHROPIC_API_KEY=sk-test-SECRET-123`,
`STORAGE_LIMIT_MB=1`, `MAIL_GLOBAL_DAILY=4`, `REGISTER_PER_HOUR=200`, `ALLOW_ADMIN_SIGNUP=0`.
V `.dev.vars` musí být `ADMIN_EMAILS=boss@x.cz`.
