# Polished Diamond Trading & Accounting System PRD v1.1

Dec 25, 2026 · @Mitesh

## Summary

This is the build spec for one polished-diamond trader: a web app that runs entirely in his own browser and tracks every stone or parcel from purchase to sale to final payment, keyed by Stock ID.

- **Users:** one trader on one computer. There is no login, because the data never leaves that computer.
- **Role:** an internal management book. GST invoices and statutory filing stay in the accountant’s software.
- **Platform:** a static web page on GitHub Pages. The database runs inside the browser, so no server holds any data.
- **Currencies:** INR and USD. An INR value is final only when a real conversion rate exists.

v1.1 adds these to the v1.0 draft:

- Parcel part-sales, tracked through a carat movement ledger with per-carat cost.
- Memo (jangad) and returns.
- Payments allocated across several bills, with advances and a party ledger.
- One profit formula that deducts brokerage, shipping and staff commission.
- Pending FX on USD purchases as well as sales, plus USD account books.
- A downloaded backup file as the recovery path, with Excel as export only.
- Void rules and an audit log.
- A smaller first release, built in seven slices.

Several rules here are working assumptions. The next section lists them for the trader to confirm.

## Questions for the trader

Thirteen answers from the trader settle the formulas and the setup. Until then the build uses the working assumption in each row.

First step: collect two to three months of his Purchase, Sales and Payments sheets, then check every formula below against ten real deals.

| # | Question | Working assumption |
| --- | --- | --- |
| 1 | Is this the statutory book, or an internal book beside the accountant’s software? | Internal book. GST and filing stay with the accountant. |
| 2 | Which computer and browser will hold the books, and where will the daily backup file be copied? | One office PC in Chrome. The backup goes to a pen drive or a cloud folder each day. |
| 3 | Do Discount % and Terms % apply one after the other, or are they added together? | One after the other: Rap × (1 + Disc) × (1 + Terms). |
| 4 | How is sale brokerage worked out, and in which currency is it paid? | A % of sale value typed per sale, with a flat-amount override, in the sale’s currency. |
| 5 | When part of a parcel sells, how is its cost worked out? | Purchase cost per carat × carats sold. |
| 6 | Do stones go out on memo (jangad), and to brokers, buyers or both? | Yes, to both. Track party, date out and expected return. |
| 7 | Do parties pay one lump sum against several bills, or pay in advance? | Yes. Allocate to the oldest due first, with manual override. |
| 8 | Are USD funds held before conversion, and are USD purchases ever paid straight from USD receipts? | Yes to both. Each USD holding gets its own book. |
| 9 | Are parcels re-sorted, split into new Stock IDs or mixed together? | Not in v1. Part-sales from one Stock ID only. |
| 10 | Which financial year: April–March or Diwali–Diwali? | Chosen at setup. |
| 11 | How are carats, USD and INR rounded? | Carats and USD to 2 decimals, INR to whole rupees. |
| 12 | Is the Rap price typed per stone at entry? | Yes. No price-list import. |
| 13 | Does anyone else use that computer? | No. The local design has no login. |

## Scope

v1 covers the daily trading loop for one office. Imports, analytics and lab look-ups come later.

**In v1**

- Purchases typed by hand: single stone or deal; certified, non-certified and loose parcel; INR or USD.
- Stock: derived status, search by Stock ID, report number or specs, and the broker-safe daily list.
- Sales: local and overseas, part-sales of parcels, pending FX.
- Memo out, memo return and conversion of a memo to a sale; sale and purchase returns.
- Sale expenses: brokerage, shipping and staff commission.
- Payments: payables, receivables, allocation across bills, advances, party ledger, weekly due view and Stock ID lookup.
- Cash, bank and USD books with manual entries and conversions.
- Backups, Excel export, void rules and the audit log.

**Later**

- Bulk import of seller Excel sheets with a column mapper.
- Supplier, client and monthly profit reports; client tags; buyer match suggestions.
- Certificate details read from an uploaded report PDF.
- Export of entries to the accountant’s software.
- Parcel splitting and mixing; set-off between one party’s payable and receivable.
- Automatic backups, logins and access from a second device.

**Out of scope**

- GST invoices, e-way bills and statutory accounts.
- Rapaport price-list import. The list’s API needs an active Rapaport subscription, and its licence limits the data to internal use ([Rapaport help](https://help.rapaport.com/en/articles/2982686-rapaport-price-list-format-apis-sdk-packages), [data licence](https://rapaport.com/wp-content/uploads/2026/09/RAPAPORT-DATA-LICENSING-AGREEMENT-Price-List-Update-March-2026-1.pdf)). Rap is typed per stone.
- Live lab look-ups. GIA’s Report Results API needs a GIA client account and formal approval ([GIA](https://www.gia.edu/FAQ/gia-faq-how-to-request-access-gia-report-results-api)). No public IGI API was found.

## Data model

The tables below hold everything. Status, balances and profit are calculated from them and never typed.

| Table | Holds | Key fields |
| --- | --- | --- |
| `party` | Suppliers, buyers, brokers, staff | name, roles, region (Local or Overseas), default currency |
| `account` | Cash, bank and USD holdings | name, kind, currency, opening balance, opening date |
| `purchase` | Deal header | date, supplier, purchase broker (reference only), settlement currency, bank rate, default terms %, due days, due date, comments |
| `lot` | One stone or parcel, which is one Stock ID | stock ID, purchase, kind, shape, carats, pcs, color, clarity, cut, polish, symmetry, fluorescence, lab, report no., measurements, table %, depth %, notes, pricing mode, Rap, discount %, terms %, rate per carat, cost USD, cost INR |
| `lot_movement` | Every change in a lot’s carats | lot, date, type, carats (+ or −), pcs, party, linked sale line or memo |
| `memo`, `memo_line` | Stones out on approval | party, date out, expected return; per line: lot, carats, asking price, outcome |
| `sale` | Sale header | date, buyer, type (Local or Overseas), currency, bank rate, terms, due days, due date, payment mode |
| `sale_line` | A lot sold in a sale | sale, lot, carats, sale Rap, discount %, terms %, rate per carat, amount, cost allocated |
| `sale_expense` | Brokerage, shipping, staff commission | sale, type, party, % or flat, currency, amount |
| `due` | One amount owed, either way | direction (Payable or Receivable), party, source record, currency, amount, due date |
| `payment` | Money actually moved | date, party, direction, account, currency, amount, mode, reference |
| `payment_allocation` | Which payment settles which due | payment, due, amount, FX rate when currencies differ |
| `fx_conversion` | USD turned into INR | date, from account, to account, USD amount, rate, INR amount |
| `book_entry` | Manual cash and bank entries | date, account, in or out, amount, category, counter-account for transfers |
| `audit_log` | Who changed what | time, user, record, action, before, after |
| `setting`, `user` | Setup | financial year, Stock ID prefix and next number, logins |

How the tables link:

- A purchase has one or more lots, and each lot has many movements.
- A sale has one or more sale lines, each pointing at one lot, plus any number of expenses.
- Saving a purchase creates one payable due. Saving a sale creates one receivable due, plus one payable due per brokerage or commission.
- A payment settles dues through allocations. One payment can cover many dues, and one due can take many payments.

Storage rules:

- Money is stored as whole paise and cents, and carats as whole hundredths. No floating-point maths.
- Movement types are Purchase in, Sale out, Memo out, Memo return, Sale return, Purchase return and Adjustment.
- Every record carries created, updated and voided stamps.
- A Stock ID is unique and never reused.

## Stock lifecycle

A lot’s status is worked out from its movements: carats on hand, carats out on memo and carats sold.

![Status follows the carats: on hand, on memo or sold](stock-lifecycle.png)

Purchase saved\
Available\
Returned · to supplier\
On memo\
Partial left\
Sold\
memo out / return\
part-sale\
full sale\
sale return\
sold from memo\
last carats sold

Every lot enters as Available. Memo and part-sales are stops on the way to Sold, and a sale return brings a sold lot back.

| Status | Means |
| --- | --- |
| Available | All unsold carats are on hand. |
| On memo | Some or all unsold carats are out on approval. |
| Partial left | Part of a parcel is sold and carats remain. |
| Sold | No carats remain. |
| Returned | The lot went back to the supplier. |

**Parcels**

- Cost per carat is fixed at purchase: lot cost ÷ carats bought.
- A part-sale carries cost per carat × carats sold. The final sale carries whatever cost remains, so rounding never leaves a balance.
- A weight adjustment changes carats only. The remaining cost stays on the remaining carats.
- A certified or single stone sells whole.

**Memo (jangad)**

- Memo out moves carats off hand without a sale, a receivable or any change in cost.
- Each memo line ends as returned or sold. Sold opens a sale with that line filled in.
- The daily stock list shows stones on hand, with a switch to include stones on memo.
- Memos past their expected return date show on the home screen.

**Returns**

- A sale return puts the carats back in stock and reduces the receivable and any brokerage due.
- A purchase return takes the carats out of stock and reduces the payable.

## Pricing, profit and FX

One shared calculation module produces every price, cost and profit figure, and it is tested against the trader’s real deals.

**Price per carat.** Discount (D) and terms (T) are signed percentages, so 35% below Rap is typed as −35.

```latex
\text{Price/ct} = \text{Rap} \times \left(1 + \frac{D}{100}\right) \times \left(1 + \frac{T}{100}\right)
```

Flat pricing, in USD or INR per carat, skips Rap and discount:

```latex
\text{Total} = \text{Rate/ct} \times \left(1 + \frac{T}{100}\right) \times \text{Carats}
```

The same two modes price a sale line.

**Net profit** is worked out per sale line, in INR:

```latex
\text{Net profit} = \text{Sale amount} - \text{Cost allocated} - \text{Brokerage} - \text{Shipping} - \text{Staff commission}
```

```latex
\text{Net profit \%} = \frac{\text{Net profit}}{\text{Cost allocated}} \times 100
```

- Expenses on a sale with several lines are shared across the lines by sale amount.
- Brokerage is a % of sale value or a flat amount, typed per sale. A purchase broker is recorded for reference and creates no due.
- When purchase and sale are both in USD, USD profit shows at once.

**FX**

- Every USD amount is either Pending or Locked for its INR value.
- A USD-priced deal settled in INR takes the bank rate typed on the deal and is locked at entry.
- A USD due locks when its payment carries a rate: the bank’s rate on a conversion, or the amount-weighted average over several payments.
- A USD due paid from USD holdings stays Pending until the owner locks a rate by hand.
- INR profit shows as Pending conversion until both cost and sale value are locked.
- Any gap between the deal-day rate and the conversion rate lands in net profit. v1 has no separate FX gain or loss line.

## Payments and party ledger

Money is recorded once, as a payment against a party, and then allocated to that party’s dues.

- **Dues are created by the system.** A purchase creates one payable for the deal total. A sale creates one receivable, plus a payable for each brokerage or commission.
- **Due date** is the deal date plus due days. CASH means due the same day.
- **Allocation.** A payment is spread over the party’s open dues, oldest due date first. The user can change the split.
- **Advances.** Any unallocated amount stays on the party’s account and can be allocated later.
- **Status** is derived: Unpaid, Partial, then Paid or Received. Overdue shows when a balance remains past the due date.
- **Currency.** A payment settles dues in its own currency. A USD due settled in INR records the rate on the allocation, which locks its FX.

Screens:

- **Party ledger:** every due and payment for one party in date order, with a running balance per currency. It exports as a statement.
- **Due this week:** Payable and Receivable tabs, grouped by day from Monday to Sunday, with Overdue and Next week switches. INR and USD totals stay apart, and each row has a Record payment button.
- **Stock ID lookup:** one card with the purchase payable, sale receivable and brokerage for that stone, each with its payment history.

## Cash, bank and USD books

Each account has its own book, filled automatically from payments and conversions.

- **Accounts:** cash in hand (INR), one or more bank accounts (INR), and one or more USD holdings such as an overseas account or cash held abroad.
- **Manual entries** cover office expenses, personal drawings and transfers between accounts.
- **A conversion** takes USD out of a USD book and puts INR into a bank book at the bank’s rate.
- **Views:** today, this week, this month or the full financial year. Opening balance, total in, total out and closing balance stay visible.
- **Financial year** is April–March, Diwali–Diwali or a custom range. Closing balances carry forward as the next year’s opening balances.

```latex
\text{Closing balance} = \text{Opening balance} + \sum \text{In} - \sum \text{Out}
```

## Edit, void and audit rules

Nothing is deleted. A record is voided with a reason, stays visible, and every change is logged.

| Record | Rule |
| --- | --- |
| Purchase or lot | Free to edit until the lot has a sale, a memo or a payment against it. After that, cost fields need an unlock with a reason, and linked profit is recalculated. |
| Sale | Voiding returns the carats to stock and cancels its dues. Its payments must be unallocated first. |
| Payment | Editing or voiding recalculates the status of every due it touched. |
| Locked FX rate | Changing it needs an unlock with a reason. |
| Closed financial year | Read-only. |
| Stock ID | Never reused, even after a void. |

The audit log records the user, the time, and the before and after values for every create, edit and void.

## Backup, export and restore

The books live in the browser on the trader’s computer, so a downloaded backup file is the only copy outside it. Excel files are a readable export and are never read back in.

- **Where the books live:** in the browser’s own storage on one computer, as a Postgres database that runs inside the page. A different browser, a private window or another device starts with empty books.
- **Backup file:** Download backup, on the Settings screen, saves every row of every table as one file. It is a logical copy, so later versions of the app can still read it.
- **Second location:** the trader copies each backup to a pen drive or a synced cloud folder at the end of the working day.
- **Backup alert:** a red reminder shows on every screen when the books hold data and no backup was made in the last two days.
- **Restore:** a backup is loaded into a fresh database and brought up to the current schema. The existing books are dropped only after the load succeeds.
- **One tab at a time:** a second tab is refused, so two tabs cannot overwrite each other.
- **What deletes the books:** clearing the browser’s site data. The browser is asked to keep the data, and the Settings screen shows whether it agreed.
- **Excel export:** one click produces `Purchases.xlsx`, `Sales.xlsx` (Local and Overseas sheets), `Payments.xlsx`, `Stock_List.xlsx` and `Cash_Bank_Flow.xlsx`.
- **Daily stock list:** the broker-safe export has Stock ID, shape, size, color, clarity, cut/polish/symmetry, fluorescence, measurements, table and depth, lab and report no. It carries no cost, party or profit data.
- **Before go-live:** one full restore is rehearsed on a second computer.

## Tech stack and build plan

The app is a static web app: a React front end with a Postgres database running inside the browser.

| Layer | Choice | Why |
| --- | --- | --- |
| Front end | React + TypeScript | Fast keyboard entry with live pricing as he types |
| Database | PGlite, which is Postgres compiled to run in the browser | Real transactions and constraints with no server |
| Business logic | Shared TypeScript services with one calculation module | The same code can sit behind a server later |
| Hosting | GitHub Pages, static files only | Free, and the host never sees the data |
| Login | None | The data stays on the trader’s own computer |
| Excel files | Generated in the browser on request | An open workbook never blocks a save |

**Where it runs**

|  | In the browser (chosen) | Hosted server (later option) |
| --- | --- | --- |
| Access | One computer, one browser | Any PC or phone with internet |
| Where the data sits | His own computer | A cloud server |
| Cost | Free | A hosting fee |
| Backups | Manual download, with a reminder | Automatic |
| Updates | Published by pushing to GitHub | Deployed to the server |
| Login | Not needed | Required |

The trader wants everything local, so the app runs in the browser. The business logic is written so it can move behind a server later without a rewrite.

**Build order**

Each slice ends with the trader entering real deals. All slices are built and tested with made-up deals; the trader's real deals come next.

1. Foundations: confirm the thirteen questions, create the schema, and build the calculation module with tests taken from ten real deals. Set up backup and restore.
2. Parties and certified single-stone purchases, which create stock and a payable.
3. Local sales, which create a receivable and show profit, plus the Stock ID lookup.
4. Payments with allocation, advances, the party ledger and the weekly due view.
5. USD deals: overseas purchases and sales, pending FX, conversions and sale expenses.
6. Multi-stone deals, non-certified stones, parcels with part-sales, memo and returns.
7. Cash, bank and USD books, the financial year, Excel exports and the restore rehearsal.

**Go-live**

- Load opening data as of the start date: unsold stock, open payables and receivables, and account balances.
- Run the app beside his Excel for one month and reconcile weekly.
- Switch over when stock, dues and balances match for two weeks in a row.
