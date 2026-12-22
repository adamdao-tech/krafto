# Brief: price list in panels and item kits under a shortcut (sady položek)

For an agent working in the `adamdao-tech/krafto` repository. Read `CLAUDE.md` first (it is in Czech; the key rules are repeated at the end of this brief).

## Branches

1. Create the branch `sady` from the current `dev` (`git fetch && git switch -c sady origin/dev`).
2. Submit the work as a pull request into **`dev`** (base: `dev`, not `main`).
3. Never push directly to `main` or `dev`.

## Two parts

1. **Part A – price list in panels.** Today the price list page (`#/cenik`, `viewItems` in `public/app.js`) shows everything on one long page: import, uploaded price lists, the new item form and a table that renders every row at once. With 1 000+ items it is hard to find anything and slow to render. Split it into panels and show items by category.
2. **Part B – kits.** A new panel **Sady** on the same page.

Do Part A first (its own commit), then Part B.

## Part A: price list in panels

- At the top of the Ceník page, a tab row (same style as the existing `kind-tabs`): **Položky** | **Sady** | **Nahrané ceníky**. Each tab has its own URL so it survives reload and the back button: `#/cenik` (Položky), `#/cenik/sady`, `#/cenik/nahrane` (the router already splits `#/view/id/sub`). Only the active panel is rendered.
- The **Nahrát ceník** button stays in the page header and opens the import in the **Nahrané ceníky** panel. That panel holds the import section and the list of uploaded price lists with **Smazat ceník** (as today). If the price list is empty, open this panel by default.
- **Položky** panel:
  - Keep the kind tabs (Vše, Práce, Materiál, Doprava, Beton) and the search box.
  - The **Nová položka** form is hidden behind a button **Přidat položku** (opens the form inline; after adding it stays open for the next item, with a **Zavřít** button).
  - Without a search text, show the items **grouped by category as collapsible sections** (`<details>` is fine): the category name, the number of items and the price range, e.g. `Plotové panely 3D · 15 položek`. If the list has up to 150 items, all categories are open; above that, all are closed and the user opens what he needs. Remember the open categories in `S` while the user stays on the page.
  - With a search text, show only matching rows (all categories, opened) and the count `Nalezeno 23 položek`.
  - Never render more than 300 item rows at once: show `Zobrazit dalších 300` at the end of a long category or search result.
  - Editing a row works exactly as today (same `data-item` / `data-f` handlers, same autosave).
- Keep all existing behaviour: empty state with **Vložit vzorové položky pro můj obor**, kinds, per-item markup, delete.
- Check on a test account with 1 200 items (you can create them via `POST /api/items/bulk` in a local test) that the page opens quickly and search stays responsive.

## Part B: kits

### What we are building and why

Tradespeople keep pricing the same combinations again and again: "a panel fence 1.53 m anthracite" is always panels, posts, concrete, digging and installation in the same ratios. A **kit** (Czech UI name: **sada**) is a saved combination of the user's own price list items under a short code (Czech: **zkratka**), for example `plot1`.

- The user types `plot1 25` in the quote editor, and the app adds all the kit lines with quantities calculated for 25 m.
- The AI knows the user's kits. If the user dictates "u Nováků plot1, dvacet pět metrů, jedna branka", the AI uses the kit instead of guessing items one by one.
- **The user builds every kit himself.** The app only shows recommended kits for his trade as a starting point ("Doporučené sady pro váš obor"), which he can take over, change and save. Nothing is created without the user saving it.

### Data model

New migration `migrations/0019_kits.sql` (0018 is the default markup change; check the next free number first and never edit old migrations):

```sql
CREATE TABLE kits (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code       TEXT NOT NULL,          -- shortcut, lowercase, e.g. "plot1"
  name       TEXT NOT NULL,          -- e.g. "Panelový plot 1,53 m antracit"
  unit       TEXT NOT NULL,          -- base unit the user types the amount in: bm, m², ks…
  note       TEXT NOT NULL DEFAULT '',
  created    INTEGER NOT NULL,
  updated    INTEGER NOT NULL
);
CREATE UNIQUE INDEX kits_code ON kits(tenant_id, code);

CREATE TABLE kit_items (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kit_id     TEXT NOT NULL REFERENCES kits(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  item_id    TEXT NOT NULL,          -- price_items.id of the SAME tenant
  per_unit   REAL NOT NULL DEFAULT 0, -- quantity per 1 base unit of the kit
  fixed      REAL NOT NULL DEFAULT 0, -- quantity added once per use, regardless of amount
  round_up   INTEGER NOT NULL DEFAULT 0 -- 1 = round the result up to a whole number (pieces, bags, rolls)
);
CREATE INDEX kit_items_kit ON kit_items(tenant_id, kit_id, position);
```

Kits store **no prices**. Prices always come from the current price list (`finalPrice(item, settings)`), so a price change applies to kits automatically.

### Calculation (code, never AI)

Put it in a new module `src/kits.js`:

```
qty = per_unit × amount + fixed
if round_up: qty = ceil(qty - 1e-9)
else: qty = round2(qty)
```

Examples for `plot1` with base unit `bm` and amount 25:
- panel 2.5 m: per_unit 0.4, round_up → ceil(10) = 10 pcs
- post: per_unit 0.4, fixed 1, round_up → 11 pcs
- concrete 2 bags per post: per_unit 0.8, fixed 2, round_up → 22 bags
- installation: per_unit 1 → 25 bm

A row whose price item no longer exists (deleted from the price list) is skipped, and the result includes a warning: `Položka „…“ ze sady už v ceníku není.` Each produced line gets a `reason` such as `Sada plot1: 25 bm × 0,4 + 1, zaokrouhleno nahoru`.

### API (all under the logged-in session, all SQL with `tenant_id = ?` from `session.tenantId`)

- `GET /api/kits`: list with rows (item name, unit and current final price joined from `price_items` of the same tenant).
- `POST /api/kits`, `PUT /api/kits/:id`, `DELETE /api/kits/:id`: body `{ code, name, unit, note, rows: [{ item_id, per_unit, fixed, round_up }] }`. Replace rows inside one `env.DB.batch` (one transaction).
  - `code`: trimmed, lowercased, 2–20 chars of `a-z0-9-` (no spaces, Czech letters are not allowed so it is easy to type and dictate). On a duplicate return 409 `Sada se zkratkou „plot1“ už existuje.`
  - Every `item_id` must exist in `price_items` with the same `tenant_id`, otherwise 400. Never trust ownership from the request body.
  - Limits: max 50 kits per account, max 30 rows per kit, `per_unit` and `fixed` between 0 and 10 000.
- `POST /api/kits/:id/expand` with `{ amount }` → `{ lines: [{ item_id, kind, name, unit, qty, unit_price, reason }], warnings }`. The editor uses this; do not duplicate the formula in `public/app.js`.

### UI (all texts in Czech, as written here)

#### Ceník → panel "Sady" (`#/cenik/sady`)

- The **Sady** panel from Part A, with a short help line at the top: `Sada je vaše uložená kombinace položek pod zkratkou. V nabídce napíšete třeba „plot1 25“ a Krafto doplní všechny položky ve správném množství.`
- List of kits: code, name, unit, number of rows. Buttons: **Nová sada**, and per kit **Upravit**, **Smazat** (with confirmation).
- Kit editor (dialog or sub-view):
  - Fields: **Zkratka** (e.g. plot1), **Název**, **Jednotka** (bm, m², ks, m, hod – free text with suggestions), **Poznámka**.
  - Rows: search in the user's price list (reuse the existing picker search), then for each row **Na 1 {jednotka}** (per_unit), **Navíc jednou** (fixed), checkbox **Zaokrouhlit nahoru na celé**.
  - Live preview: input **Vyzkoušet pro** with a default of 10 and the resulting lines with quantities and prices (calls `expand` or computes from the same rows after save; the preview must match the server result).

#### Recommended kits by trade

- Add `kits` to the trade templates in `src/trades.js` (for every trade, at least 2 recommended kits). Each recommended kit has `code`, `name`, `unit`, `explain` (one Czech sentence on where the ratios come from) and `rows` with `match` (words to find the item in the user's price list, e.g. `['panel']`), a fallback `name` and `unit`, plus `per_unit`, `fixed`, `round_up`. Example for `ploty`:
  - `plot1` "Panelový plot" per `bm`: panel 0.4 ↑, post 0.4 + 1 ↑, concrete 0.8 + 2 ↑, digging and concreting of the footing 0.4 + 1 ↑, fence installation 1. Explain: `Panel má 2,5 m, proto 0,4 panelu a sloupku na metr, jeden sloupek navíc na konec, 2 pytle betonu na sloupek.`
  - `pletivo1` "Pletivový plot" per `bm`: mesh roll 25 m 0.04 ↑, post at 3 m spacing 0.34 + 1 ↑, tension wire 3 wires on 52 m roll 0.058 ↑, braces fixed 2, concrete 0.68 + 2 ↑, installation 1.
  - `branka1` "Branka" per `ks`: gate 1, gate post 2, concrete 4, gate installation 1.
  - For the other trades write similar, realistic kits from their template items (obklady: obklad stěn na m² with penetration, adhesive 4.5 kg/m² in 25 kg bags, grout 0.4 kg/m² in 5 kg packs; dlažba na m²; malíř: bílá malba na m² with penetration; elektro: zásuvka komplet na ks with box, cable and chase; voda: výměna WC na ks; zednik, podlahy, strechy, zahrada: one or two each). Keep every explanation honest and short; the user will check and change the numbers.
- In the Sady panel, below the user's own kits, show **Doporučené sady pro váš obor** (by `settings.tradeKey`; if the user has no trade, show the trade picker hint). Button **Použít** opens the kit editor prefilled:
  - each row is matched to the user's own price list items by the `match` words (reuse the diacritics-insensitive matching idea of `matchByName` / `fold` in the code base; it must only search the current tenant's items),
  - rows without a match are shown highlighted with `Vyberte položku z ceníku` and cannot be saved until the user picks an item or removes the row,
  - nothing is saved until the user clicks **Uložit sadu**.
- Do not show recommendations the user already saved under the same code.

#### Quote editor

- In the item search box (`renderPicker`), if the text starts with a saved kit code (`plot1`, `plot1 25`, `plot1 25,5`), show the kit as the first hit: `Sada plot1 – Panelový plot (na bm)`. Clicking it (or Enter) asks for the amount if none was typed (`Kolik bm?`), calls `expand`, and adds all lines as normal editable lines via the existing `addLine` flow (one save, not one per line).
- Kit lines are ordinary quote lines afterwards; there is no link back to the kit.

#### AI (proposal of lines from text, voice and photos)

In `src/worker.js` `/api/ai/intake` and `src/ai.js` `proposeLines`:
- Load the tenant's kits (max 50) and pass them to the prompt as a compact list: `zkratka | název | jednotka | obsah (názvy položek)`.
- Extend `INTAKE_TOOL` with an optional array `kits: [{ code, amount, reason }]` and the instruction (Czech, in the prompt): use a kit when the tradesperson names its code or when the job clearly matches a kit; then do not list the kit's items again separately; add only what the kit does not cover (e.g. extra posts for corners, a gate).
- The server validates each `code` against the tenant's kits, expands it with `src/kits.js`, and puts the kit lines first, before the AI's other lines. Unknown codes are ignored and listed in a new `warnings` array in the response (not in `questions`); show the warnings in the proposal box.
- The AI never returns prices or computed kit quantities; only `code` and `amount`.
- Update `tests/mock_claude.py` so the intake response can include `kits` (e.g. when the prompt contains `plot1`).

## Rules from CLAUDE.md that matter here

- **Tenant isolation is the most important rule.** Every SQL query on data has `tenant_id = ?` with `session.tenantId`. Never take tenant or ownership from the request body. Validate `kit_id` and every `item_id` against the same tenant.
- New tables with user data: always `tenant_id` with an index. Schema changes only by a new migration.
- Prices are computed by code, not AI. The AI returns only structured data.
- No build step, plain JS, no frameworks. The CSP forbids inline scripts: events in `public/app.js` via delegation (`data-act`, `data-form`), no `onclick`.
- Look: tokens in `public/style.css`; orange `--signal` only for main actions and the quote total.
- User-facing texts in natural Czech, sentences start with a capital letter, no ALL CAPS labels.

## Tests

- `node --check` on every changed JS file.
- New suite `tests/kits_test.py` (follow `tests/helpers.py` and the other suites), add it to `tests/README.md`:
  - create, list, update, delete a kit; duplicate code → 409; invalid code → 400; limits.
  - expansion math: per_unit, fixed, round_up, and a deleted price item producing a warning.
  - isolation: a second account cannot read, change, delete or expand the first account's kit (404), cannot create a kit row with the first account's `item_id` (400), and `/api/ai/intake` of the second account never uses the first account's kit codes.
  - intake with the mock returning `kits: [{code: 'plot1', amount: 25}]` → lines expanded by code with correct quantities and prices; unknown code → warning, no lines.
- Run all suites on a clean local database as described in `tests/README.md`; all must pass.
- Manually in `npm run dev`: switch between the three Ceník panels, open and close categories, search; then take over a recommended kit for "Ploty a brány", save it as `plot1`, type `plot1 25` in a quote, check the lines.

## What to return

A pull request into `dev` with a short description, screenshots of the Položky panel (grouped categories), the Sady panel and the quote after `plot1 25`, and the test results.

## Reviewer checklist

- [ ] PR base is `dev`, migration is new (0019 or next free), no old migration edited.
- [ ] Ceník has the three panels with their own URLs; items are grouped by category, the page stays fast with 1 200 items and editing rows works as before.
- [ ] Every kit query has `tenant_id = ?` from the session; `item_id` validated against the same tenant.
- [ ] Quantities are computed only in `src/kits.js`; the AI returns only codes and amounts.
- [ ] Recommended kits are never saved automatically; unmatched rows block saving.
- [ ] `plot1 25` in the quote editor adds the right lines with current prices.
- [ ] Texts in Czech, no inline scripts, all test suites pass.
