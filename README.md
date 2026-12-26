# Diamond Books

A trading and accounts book for one polished-diamond trader. It tracks every
stone or parcel from purchase to sale to final payment, keyed by Stock ID.
The spec is `docs/PRD-v1.1.md`; notes for Claude Code are in `CLAUDE.md`.

**Everything stays on the trader's own computer.** The app is a static web
page. Its database is a real Postgres (PGlite, compiled to WebAssembly) that
lives in the browser's own storage. No server receives any data.

## What is built

Everything in the PRD's "In v1" list:

- **Home:** profit in the last 30 days, stock at cost, what to collect and pay,
  what is due next, memo stones to call back.
- **Stock:** search by Stock ID, report number or specs. One card per stone
  with its purchase, sale, profit, payments and history. Broker-safe list.
- **Deals:** purchases and sales, local and overseas, part-sales, brokerage,
  shipping, commission, returns, corrections and voids.
- **Memo:** out, back, or sold from the memo.
- **Payments:** oldest bill first or split by hand, advances, due this week.
- **Cash and bank:** one book per account, entries, transfers, dollar conversion.
- **Parties:** running ledger and an Excel statement.
- **Settings:** backup, restore, five Excel files, numbering, financial year,
  closing a year, and a log of every change.
- **Sample books:** two months of made-up trading, held in memory only, apart
  from the real books.

The PRD's "Later" list is not built: importing seller sheets, reports, reading
certificates, splitting or mixing parcels, automatic backups and logins.

## How it is tested

| Check | What it covers |
| --- | --- |
| `npm test` | Hand-worked money values, schema guards, hostile input, damaged backups, and 700 random deals after which every balance must still agree |
| `npm run e2e` | Two walks through the built site in Chrome: every screen, crash straight after a save, tampered files, injected scripts, phone width |

With five years of books (5,000 stones, 4,000 sales) every screen opened in
about a quarter of a second on the development Mac.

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
  purchases.ts           save, correct, void and return a purchase
  sales.ts, money.ts     sales and memo; payments, ledgers and books
  ripple.ts              re-share cost, dues and rates after a change
  backup.ts              export and restore
apps/web/                the browser app (React + Vite)
  src/books.ts           opens the in-browser database, backup, restore
  src/screens/           one file per screen
  e2e/                   browser walk-throughs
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

The services add: a single stone moves whole, a sold or paid purchase needs a
reason to be changed, and a closed year is read-only.

## The optional server

`npm run api` starts parties, purchases and stock behind HTTP on
`127.0.0.1:3000`, using `DATABASE_URL` if set. It has no login, so it answers
only this computer: other host names and other sites are refused. The browser
app does not use it.

## Known limits

- Shipping on a sale lowers its profit but is not taken out of a cash or bank
  book by itself. Add it there as an entry.
- Correcting a purchase cannot add or remove stones. Void it and enter it again.
- Anything published under the same `<user>.github.io` address shares browser
  storage with this app. Publish only pages you trust there.
- Windows 7 stops at Chrome 109, which the database engine does not support. The
  tests copy that version's known limits, but do not run the real browser. Starting new books needs about 275 MB of free memory.
- Tested in Chrome. Other browsers are untested.
- The first load downloads about 17 MB before compression (mostly the database engine). After that the
  browser caches it, but the app has no offline installer yet.
- Backups are manual. A scheduled or automatic backup needs the browser's
  file-access permission and is not built.
