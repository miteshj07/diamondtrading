# Diamond Books

A trading and accounts book for one polished-diamond trader. It tracks every
stone or parcel from purchase to sale to final payment, keyed by Stock ID.
The spec is `docs/PRD-v1.1.md`; notes for Claude Code are in `CLAUDE.md`.

**Everything stays on the trader's own computer.** The app is a static web
page. Its database is a real Postgres (PGlite, compiled to WebAssembly) that
lives in the browser's own storage. No server receives any data.

## What is built so far

| Part | Where | State |
| --- | --- | --- |
| Calculation module | `packages/core` | Done, 24 tests |
| Database schema | `db/migrations/001_init.sql` | Done, 11 tests |
| Business logic: parties, Stock IDs, purchase entry, stock, backup and restore | `packages/services` | Done, 3 backup tests plus the API tests |
| Web app: stock, purchase entry, parties, settings, backup | `apps/web` | Done, 25 checks in a real browser |
| Sales, payments, memo, cash and bank books | schema only | Next slices |
| Excel export | not started | Later |
| Server API (optional, not needed for the browser app) | `apps/api` | Done for the same features, 14 tests |

## Run it

Needs Node 20 or newer.

```bash
npm install
npm run dev        # the app, at http://localhost:5173
npm test           # unit, schema and API tests
npm run typecheck
npm run build      # static site in apps/web/dist
npm run e2e        # browser walk-through of the built site (needs Chrome)
```

## Put it on GitHub Pages

1. Push this repository to GitHub.
2. In the repository: Settings, Pages, Build and deployment, Source: **GitHub Actions**.
3. Push to `main`. `.github/workflows/pages.yml` tests, builds and publishes the site.

The site uses relative paths, so it works at `https://<user>.github.io/<repo>/`
with no extra configuration.

On a free GitHub account, Pages needs a public repository, and a Pages site
is public either way. That exposes the app's code, not the trader's data:
anyone who opens the address gets their own empty books in their own browser.

## Where the data lives, and how to keep it

- The books are stored in the browser (IndexedDB) on the computer where they
  were entered. A different browser, a private window or another device
  starts with empty books.
- Clearing the browser's site data deletes the books.
- **Settings, Download backup** saves everything as one `.json` file. The app
  reminds the user when there is data and no backup in the last two days.
- **Settings, Restore from a backup** loads that file on a new computer or
  after data was cleared.
- The app opens in one tab at a time, so two tabs cannot overwrite each other.

A backup is a logical copy (every row of every table, as text), not a copy of
the database's internal files, so a later version of the app can still read
it. On restore the app rebuilds the schema the backup was made on, loads the
rows, then applies any newer migrations.

## Layout

```
packages/core/src/       exact arithmetic and every pricing rule
  rules.ts               the assumptions the trader still has to confirm
packages/services/src/   business logic, written against a small Db interface
  purchases.ts           save a deal: price, Stock IDs, stock, payable, audit log
  backup.ts              export and restore
apps/web/                the browser app (React + Vite)
  src/books.ts           opens the in-browser database, backup, restore
  src/screens/           Stock, Purchase, Parties, Settings
  e2e/smoke.mjs          browser walk-through
apps/api/                the same logic behind HTTP, for a hosted Postgres
db/migrations/           tables, views and guards
.github/workflows/       GitHub Pages deploy
```

The services run unchanged in three places: in the browser on PGlite, in
tests on PGlite, and in `apps/api` on a Postgres server.

## Units

Nothing uses floating point. Every quantity is an integer in its smallest unit.

| Quantity | Stored as | Example |
| --- | --- | --- |
| Money | paise or cents | 3,508.60 is `350860` |
| Carats | hundredths | 1.02 ct is `102` |
| Percent | basis points, signed | 35.5% below Rap is `-3550` |
| FX rate | INR per USD x 10,000 | 83.25 is `832500` |

## Assumptions to confirm with the trader

These follow the "Questions for the trader" table in the PRD. Changing an
answer means changing the place named here.

| Question | Current assumption | Where |
| --- | --- | --- |
| Q3 Discount and terms | Compounding: Rap x (1 + D) x (1 + T) | `rules.ts` `discountTermsCombine` |
| Q4 Brokerage | % of sale value, or a flat amount | `profit.ts` `expenseAmount` |
| Q5 Part-sale cost | Remaining cost spread over remaining carats | `cost.ts` `allocateCost` |
| Q7 Payment allocation | Oldest due date first, user can override | `dues.ts` `autoAllocate` |
| Q11 Rounding | Price per carat to 2 decimals, then the total; INR to whole rupees | `rules.ts` `roundPricePerCarat`, `inrRounding` |

The expected values in the tests were worked out by hand. Replace them with
ten of the trader's real deals as soon as his sheets arrive.

## Purchase rules

- A line priced in USD (Rap or flat USD) on an INR settlement needs the bank
  rate, and its INR cost is locked at that rate.
- On a USD settlement the INR cost stays pending.
- A line priced in INR cannot be settled in USD.
- A certified stone needs a lab and a report number.
- A discount is typed with its sign: `-35` is 35% below Rap. The form flags a
  positive discount as above Rap.
- A deal is saved in one transaction. If any line fails, nothing is saved and
  the Stock IDs go back to the counter.

## What the database guarantees

- A lot's status (Available, On memo, Partial left, Sold, Returned) comes from
  `v_lot_balance`. It is never typed.
- A lot cannot sell, lend or return more carats than it has.
- A due's status and pending amount come from `v_due_status`.
- A payment can only settle dues of the same party and direction, and
  allocations can never exceed the payment or the due.
- Cash, bank and USD book balances come from `v_account_balance`.
- Rows are voided with a reason, never deleted.

Not enforced yet: a certified or single stone selling whole, audit entries for
edits and voids, and the edit-lock rules.

## The optional server

`npm run api` starts the same features behind HTTP on `127.0.0.1:3000`, using
`DATABASE_URL` if set. It has no login, so keep it on localhost. The browser
app does not use it.

## Known limits

- Tested in Chrome. Other browsers are untested.
- The first load downloads about 17 MB before compression (mostly the database engine). After that the
  browser caches it, but the app has no offline installer yet.
- Backups are manual. A scheduled or automatic backup needs the browser's
  file-access permission and is not built.
