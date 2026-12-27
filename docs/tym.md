# Tým: návrh týmové spolupráce

Stav: 27. 12. 2026, vývoj jen na dev.krafto.cz. Tarif Tým zůstává za 849 Kč: 5 lidí včetně majitele, 10 firem, 250 společných dotazů na AI měsíčně.

## Co už v aplikaci je a co z toho použijeme

- Účet řemeslníka (`tenants`) je od začátku oddělený od člověka (`users`). Spojuje je `memberships` se sloupcem `role`.
- Každé přihlášení (`sessions`) patří konkrétnímu člověku a účtu a při každém požadavku se znovu ověřuje proti `memberships`. Zrušené členství tak přestane platit hned dalším požadavkem.
- Když stejnou nabídku upraví dvě okna, server druhé uložení odmítne (409).

Co chybí: role se kontroluje jen u smazání účtu, firmy nemají žádné omezení podle člověka a u nabídky není vidět, kdo ji založil.

## Role v první fázi

| | Majitel | Kolega |
|---|---|---|
| Nabídky, fotky, PDF, odesílání, odkazy | vše | jen u svých firem |
| Smazat nabídku | ano | jen vlastní koncept, který ještě nikdo nedostal |
| Faktury, platby, výdaje, podklady pro účetní | vše | jen u svých firem |
| Ceník a sady: přidat a upravit | ano | ano |
| Ceník: smazat celý nahraný soubor nebo ho nahradit | ano | ne |
| Nákupní ceny a přirážky | vidí | vidí (majitel je na to před pozváním upozorněný) |
| AI | ano | ano, ze společného limitu |
| Údaje firem a bankovní účty | mění | vidí jen u svých firem, nemění |
| Nastavení, předplatné, tým, export a smazání účtu | ano | ne |
| Podpora | všechny požadavky účtu | jen svoje |

Ceník, sady a číselné řady jsou společné pro celý účet, nepatří k firmě. Kolega omezený na jednu firmu proto vidí celý ceník.

## Jak se oprávnění kontroluje

1. `src/access.js` má jednu tabulku pravidel: ke každé cestě API jaké oprávnění potřebuje a jaký záznam se má ověřit. Cesta bez pravidla aplikaci nespustí, takže na novou nejde zapomenout.
2. Router ověří oprávnění i konkrétní záznam (nabídka, fotka, platba, výdaj, požadavek na podporu) dřív, než se spustí samotný kód cesty. Cizí záznam se tváří jako neexistující (404).
3. Seznamy a exporty dostanou povolené firmy přímo do dotazu do databáze.
4. Skrytá tlačítka v prohlížeči jsou jen kvůli přehlednosti, bezpečnost na nich nestojí.

`costs` (nákupní ceny a přirážky) je samostatné oprávnění. Server je umí z odpovědi vynechat, prodejní cenu počítá sám. V první fázi ho mají obě role.

## Změny v databázi

Všechny migrace jen přidávají, stará verze aplikace nad nimi běží dál.

- `0029_team_access`: `memberships.all_companies` a tabulka `member_companies` (ke kterým firmám má člen přístup). Výchozí je bez přístupu.
- `0030_invites`: tabulka `invites`. Ukládá se jen otisk odkazu, platnost 48 hodin, použití, odvolání.
- `0031_authors`: autor a poslední editor nabídky včetně jména v době úpravy (zůstane i po odebrání člena), tabulka `ai_usage_members`.

## Životní cyklus člena

- **Pozvánka:** majitel zadá e-mail a vybere firmy. Odkaz platí 48 hodin a jde použít jednou, nové poslání ten starý zneplatní, majitel ho může odvolat. Čekající pozvánka zabírá místo v tarifu.
- **Přijetí:** pozvaný zadá jméno a vlastní heslo. E-mail tím má ověřený, protože odkaz přišel do jeho schránky.
- **Odebrání:** zmizí členství, všechna přihlášení i přihlašovací údaje. Nabídky, faktury a výdaje zůstanou v účtu i se jménem autora.
- **Konec tarifu:** kolegové se do účtu nedostanou od prvního dne bez tarifu Tým. Členství zůstane uložené, po prodloužení se dostanou zpátky.
- **E-maily o přijaté nabídce:** majiteli a autorovi nabídky, ne celému týmu.

E-mail, který už v Kraftu účet má, v první fázi pozvat nejde.

## Pořadí

1. Oprávnění na serveru a oddělení firem (`0029`). Bez viditelné změny pro dnešní uživatele.
2. Pozvánky, členové, odebrání, limit lidí a konec tarifu (`0030`).
3. Autor a poslední editor, spotřeba AI podle členů, bezpečné současné ukládání (`0031`).
4. Obrazovky: sekce Tým, přijetí pozvánky, zobrazení pro kolegu.
5. Útoky na oprávnění, celá sada testů, ověření na dev.

Tým zapíná proměnná `TEAM_ENABLED`, nastavená jen pro dev. Bez ní server pozvánky ani členy nepustí.

## Druhá fáze

Role Účetní (faktury, výdaje a podklady, bez ceníku), individuální oprávnění včetně vypnutí `costs`, historie aktivit, pozvání člověka s vlastním účtem a přepínání mezi účty.
