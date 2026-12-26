---
name: krafto-databaze
description: Postup pro změnu databáze Krafta (D1). Použij při nové migraci, tabulce nebo sloupci, při ukládání souborů do R2 a při psaní SQL nad daty řemeslníků.
---

# Databáze Krafta

Migrace se po sloučení do `main` spustí sama nad daty skutečných zákazníků, a to ještě před nasazením nového kódu. Chvíli tedy běží starý kód s novým schématem.

## Migrace

1. Další číslo zjisti přes `ls migrations | tail -1`. Podívej se i do `origin/dev` a do otevřených větví, jestli stejné číslo nepoužil někdo jiný. Existující migrace needituj.
2. Schéma jen rozšiřuj. Nový sloupec s `NOT NULL` potřebuje `DEFAULT`. Přejmenování nebo smazání sloupce by rozbilo kód, který ještě běží, proto ho rozděl do dvou nasazení a předem se zeptej.
3. Při změně výchozí hodnoty zvaž stávající účty. Vzor je `0018_markup_default.sql`: účtům, které hodnotu nikdy nenastavily, uložil tu starou, aby se jim nezměnily ceny.
4. Na začátek napiš českým komentářem, k čemu změna je. U sloupců, kde to z názvu není jasné, popiš jednotku a význam `NULL`.

Peníze jsou `REAL` v korunách a zaokrouhlují se přes `round2`, časy `INTEGER` v milisekundách (`now()`), kalendářní dny `TEXT` ve tvaru `YYYY-MM-DD`.

## Nová tabulka s daty řemeslníků

- [ ] Sloupec `tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE` a index, který jím začíná.
- [ ] Přidat do `TENANT_TABLES` v `src/account.js`, závislou tabulku před tu, na kterou odkazuje. Podle seznamu se data účtu mažou i exportují.
- [ ] Interní sloupce, například klíč souboru v R2, v exportu vynechat (viz `r2_key` a `file_key` v `exportFiles`).
- [ ] Soubory ukládat pod `t/<tenant_id>/` a započítat do `storageUsed` v `src/expenses.js`.
- [ ] Do `tests/account_test.py` přidat aspoň jeden záznam v nové tabulce ještě před smazáním účtu. Test hledá zbytky ve všech tabulkách s `tenant_id`, prázdnou ale zkontrolovat neumí.
- [ ] Do testů přidat pokus druhého účtu o čtení, změnu i smazání cizího záznamu. Čeká se 404.

Zálohu upravovat nemusíš, `src/backup.js` bere všechny tabulky sám.

## Dotazy

- Každý `SELECT`, `UPDATE` i `DELETE` nad daty má `tenant_id = ?` ze `session.tenantId`, i když se záznam o řádek výš už ověřil.
- ID jiného záznamu z těla požadavku (firma, položka ceníku, nabídka, sada) před uložením ověř dotazem se stejným `tenant_id`.
- D1 dovolí nejvýš 100 parametrů na dotaz. Dlouhé seznamy děl po 90, jako v `PUT /api/quotes/:id`.
- Změny, které patří k sobě, posílej jedním `env.DB.batch([...])`, který se provede celý, nebo vůbec.

## Ověření

`tests/spustit.sh account security` a k tomu sady podle tabulky v `tests/README.md`. Migrace se přitom provedou na prázdné databázi. Když migrace mění existující data, vyzkoušej ji i nad řádky vloženými před ní.
