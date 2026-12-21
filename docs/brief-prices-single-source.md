# Brief: plan prices in one place

For an agent working in the `adamdao-tech/krafto` repository. Read `CLAUDE.md` first (it is in Czech; the key rules are repeated below).

## Branches

1. Create the branch `prices-single-source` from the current `dev` (`git fetch && git switch -c prices-single-source origin/dev`).
2. Submit the work as a pull request into **`dev`** (base: `dev`, not `main`).
3. Never push directly to `main` or `dev`. `main` is the live site krafto.cz; only the owner merges into it.

## Problem

Plan prices and limits are currently written in three places and have to be kept in sync by hand:

- `src/plans.js`: `PLANS` (AI requests per month, number of companies), `PRICES` (price for 1, 3, 6 and 12 months), `PACKS` (AI request packs). **This is the single source of truth.**
- `public/landing.js`: a copy of `PRICES`.
- `public/index.html`: the pricing table with hardcoded prices (249, 449, 849 Kč), AI request counts (50, 150, 250), company counts (1, 3, 10) and pack prices (100 za 149 Kč, 300 za 399 Kč).

The app (`public/app.js`, the Předplatné screen) already reads prices from `/api/billing`. Do not change it.

## What to do

1. **Public endpoint** `GET /api/plans` in `src/worker.js`, no login required (`{ auth: false }`, same as `/api/config`). It returns only public data from `src/plans.js`, nothing from the database:
   ```json
   {
     "trial": { "days": 14, "quotes": 3, "ai": 15 },
     "plans": [{ "id": "start", "name": "Start", "aiMonth": 50, "companies": 1, "prices": { "1": 249, "3": 709, "6": 1349, "12": 2390 } }],
     "packs": [{ "id": "ai100", "calls": 100, "price": 149 }]
   }
   ```
   Only paid plans from `PAID`, never `tester`. Add the header `Cache-Control: public, max-age=300`.
2. **`public/landing.js`**: remove `PRICES`; on page load fetch `/api/plans` and fill in the price, AI requests, company count and packs in the table. Switching between 1/3/6/12 months must work as it does today.
3. **`public/index.html`**: keep the numbers in the table as default text (the page must still be correct without JS or when the API fails); only add `data-` attributes to the cells so the script can find them. Also fill the trial texts ("14 dní zdarma: 3 nabídky a 15 dotazů na AI") from `trial`.
4. **Comments** in `src/plans.js` that say "Musí odpovídat public/landing.js" must be updated to match the new setup.

## Rules

- No build step, no libraries, plain JS. The Worker in `src/` is an ES module.
- The CSP forbids inline scripts: put nothing into `<script>` tags in HTML and no `onclick` attributes.
- If `/api/plans` fails, the page keeps the default numbers and there is no unhandled error in the console.
- The endpoint must not return anything about users, accounts or the `tester` plan.
- All user-facing text stays in **Czech**: natural sentences starting with a capital letter, no ALL CAPS labels. Code comments may be in Czech or English.

## Tests

- `node --check` on every changed JS file.
- Locally run `npm run dev`, open `/` and check the pricing table shows the same numbers as today for all 4 periods.
- Try a change: temporarily set the Start price in `src/plans.js` to 299; the landing page pricing must change with no other edits. Then revert it.
- Run the tests as described in `tests/README.md` (all 5 suites on a clean database). Add a check to `tests/features_test.py` that `/api/plans` returns 200 without login, contains `start`, `profi`, `tym` and does not contain `tester`.

## What to return

A pull request into `dev` with a short description of the change and the test results. Mention in the description any other place where you found a hardcoded price.

## Reviewer checklist

- [ ] The PR base is `dev`.
- [ ] `public/landing.js` contains no price numbers.
- [ ] `/api/plans` works without login and returns neither `tester` nor anything from the database.
- [ ] The landing pricing matches for 1, 3, 6 and 12 months.
- [ ] With the API failing, the page shows the default numbers without errors.
- [ ] Tests passed.
