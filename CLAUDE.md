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
- `apps/web/e2e/smoke.mjs` and `uat.mjs` drive the built site in headless
  Chrome. Set `SITE_URL` to run them against the live site.

## Interface conventions

- Words are for a trader, not a developer: sentence case, plain verbs, a
  button says exactly what it does ("Save purchase").
- Rupees use lakh grouping (`₹2,92,091`); dollars use `$3,508.60`.
- Look and feel is in `apps/web/src/styles.css`: one typeface (Archivo
  variable, condensed for figures and tables), square corners, ruled lines,
  no shadows. The "parcel paper" card (`StonePaper` in `ui.tsx`) is the one
  decorative element.

## Where things stand (26 Dec 2026)

Everything in the PRD's "In v1" list is built and tested: purchases, stock,
sales, memo, returns, payments, ledgers, cash/bank/USD books, FX, exports,
backup, change log, year closing, plus sample books. The README lists it.

Things worth knowing:

- `ripple.ts` is the only place that re-shares cost, dues and FX rates after a
  change. Call it rather than patching amounts.
- `pgliteDb().transaction` flushes to IndexedDB itself. PGlite's own
  `transaction()` does not, and a save was lost when the tab closed at once.
- The database runs in a worker (`db.worker.ts`, with `db.ts` on the page side).
  Chrome before 115 refuses to load Postgres's libraries on the page thread, and
  the trader has Windows 7, where Chrome stops at 109. Do not move it back.
- The worker keeps Postgres's cache at 16 MB, so an old laptop needs less memory.
- `ANALYZE` runs when the books open. PGlite has no autovacuum.
- The sample (`sample.ts`) goes through the real services and lives in memory.
  It must never reach IndexedDB or a backup.
- The built page has a Content-Security-Policy (`apps/web/vite.config.ts`): no
  inline script or style, no request to another site. It does not cover the
  database worker, because GitHub Pages cannot send headers. So the worker must
  only answer database requests, and never load or run anything it is given.

Next: the trader tests it, and his answers and ten real deals replace the
assumptions and sample test values. Then the PRD's "Later" list.

Known gaps:

- Shipping is not posted to a cash or bank book by itself.
- A correction cannot add or remove stones on a purchase.
- Memo asking price is in the schema but not on the screen.
- PGlite does not support Chrome 109. The smoke test copies the limits we know
  of, but not the real browser. Avoid newer functions such as `toSorted`.
- Only tested in Chrome. No offline install (no service worker).
- Backups are a manual download. The app reminds after two days.
- `apps/api` has no login and covers only parties, purchases and stock.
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
