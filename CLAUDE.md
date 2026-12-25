# Diamond Books: notes for Claude Code

## What this is

A trading and accounts book for one polished-diamond trader (the owner's
cousin). It tracks every stone or parcel from purchase to sale to final
payment, keyed by Stock ID.

The trader wants everything local, so:

- The app is a static web page. There is no server and no login.
- The database is PGlite (Postgres compiled to WebAssembly) stored in the
  browser's IndexedDB on his computer.
- Hosting is GitHub Pages, static files only.

The spec is `docs/PRD-v1.1.md`. The brief it grew from is
`docs/Polished_Diamond_Trading__Accounting_System_PRD_3.md` (v1.0, from
Gemini). Where they disagree, v1.1 wins.

## Commands

```bash
npm install
npm run dev        # the app at http://localhost:5173
npm test           # unit, schema, API and backup tests (vitest)
npm run typecheck  # root project and apps/web
npm run build      # static site into apps/web/dist
npm run e2e        # browser walk-through of the built site; needs Chrome
```

`npm run e2e` looks for Chrome in the usual macOS, Linux and Windows places.
Set `CHROME_PATH` if it is somewhere else. Run `npm run build` first.

## Layout

```
packages/core/       exact arithmetic and every pricing rule (pure functions)
packages/services/   business logic against a small Db interface
apps/web/            the browser app: React + Vite, PGlite in IndexedDB
apps/api/            optional: the same services behind HTTP for a hosted Postgres
db/migrations/       schema: tables, views, guards (plpgsql triggers)
docs/                PRDs and screenshots
.github/workflows/   GitHub Pages deploy
```

The services run unchanged in three places: the browser (PGlite), tests
(PGlite in memory) and `apps/api` (node-postgres).

## Rules that must hold

- **No floating point for money, carats, percents or rates.** Everything is a
  bigint in its smallest unit: paise or cents, hundredths of a carat, basis
  points, INR per USD x 10,000. See `packages/core/src/units.ts`.
- **Numbers cross boundaries as decimal strings** (`"3508.60"`, `"-35"`).
- **Assumptions the trader has not confirmed live in one place:**
  `packages/core/src/rules.ts`, plus `expenseAmount`, `allocateCost` and
  `autoAllocate`. The README maps each one to its question in the PRD.
- **Status and balances are never stored.** They come from the views
  `v_lot_balance`, `v_due_status`, `v_payment_balance`, `v_account_balance`.
- **Rows are voided with a reason, never deleted.**
- **SQL conventions in services:** select ids as `::int`, money and other
  bigints as `::text`, dates as `::text`; pass jsonb parameters as JSON text
  with a `::jsonb` cast. This keeps PGlite and node-postgres returning the
  same shapes.
- **Migrations:** once the trader has real data, never edit an applied
  migration. Add a new numbered file. Backups record which migrations they
  were made on, and restore replays newer ones on top.
- **A save is one transaction.** If any line of a deal fails, nothing is
  saved and reserved Stock IDs go back to the counter.

## Tests

- Expected money values in the tests were worked out by hand, not by the
  code. Keep it that way. They should be replaced with ten of the trader's
  real deals once his Excel sheets arrive.
- Schema and API tests run the real migration inside PGlite, so no database
  server is needed.
- `apps/web/e2e/smoke.mjs` drives the built site in headless Chrome: purchase
  entry, persistence across reload, the one-tab lock, backup download, and
  restore in a fresh browser profile.

## Interface conventions

- Words are for a trader, not a developer: sentence case, plain verbs, a
  button says exactly what it does ("Save purchase").
- Rupees use lakh grouping (`₹2,92,091`); dollars use `$3,508.60`.
- Look and feel is in `apps/web/src/styles.css`: one typeface (Archivo
  variable, condensed for figures and tables), square corners, ruled lines,
  no shadows. The "parcel paper" card (`StonePaper` in `ui.tsx`) is the one
  decorative element.

## Where things stand (26 Dec 2026)

Built and tested:

- Calculation module, database schema, backup and restore.
- Screens: stock list with search and detail, purchase entry with live
  pricing, parties, settings (Stock ID numbering, backup, restore).

Next, in PRD build order:

3. Local sales: sale, sale lines, `SALE_OUT` movement, receivable, profit
   (use `allocateCost` and `netProfit` from core), plus the Stock ID lookup.
4. Payments with allocation, advances, party ledger, weekly due view.
5. USD deals: overseas purchases and sales, pending FX, conversions, sale
   expenses.
6. Multi-stone deals from a sheet, parcels with part-sales, memo, returns.
7. Cash, bank and USD books, financial year, Excel exports.

Known gaps:

- Not enforced yet: a certified or single stone selling whole, audit entries
  for edits and voids, the edit-lock rules.
- Only tested in Chrome. No offline install (no service worker).
- Backups are a manual download. The app reminds after two days.
- `apps/api` has no login. It is not used by the browser app.
- Thirteen questions for the trader are open. See "Questions for the trader"
  in the PRD.

## GitHub and Pages

Repository: https://github.com/miteshj07/diamondtrading (public)
Site: https://miteshj07.github.io/diamondtrading/

Every push to `main` tests, builds and publishes the site through
`.github/workflows/pages.yml`.

A free GitHub account needs the repository to be public for Pages. The site
is public either way. That exposes the code, not the trader's data: his data
never leaves his browser.
