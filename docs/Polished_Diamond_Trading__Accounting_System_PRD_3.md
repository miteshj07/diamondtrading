# Product Requirements Document (PRD)
## Polished Diamond Trading & Accounting System

**Version:** 1.0 (Initial Draft)  
**Target Users:** Small & mid-sized polished diamond traders (certified & non-certified stones and loose parcels)  
**Platform Strategy:** Local-first desktop/web application with automated local Excel (`.xlsx`) backup and crash recovery  
**Date:** December 25, 2026  

---

## 1. Product Overview & Objectives

Generic accounting software (such as Tally or Zoho) does not naturally support polished diamond trading workflows—such as Rapaport-based compounding discounts, dual-currency local/overseas settlements, pending USD-to-INR conversion rates, loose parcel tracking, sale-side brokerage tracking, and certificate lookups.

This system replaces fragmented manual spreadsheets with a unified, fast, local-first accounting platform built specifically for polished diamond traders.

**Primary Objectives:**
* Centralize **Purchases**, **Sales**, **Payments**, **Stock**, and **Cash/Bank Flows** in one connected workflow.
* Eliminate duplicate data entry by linking Sales, Payments, Brokerage, and Stock directly to the **Stock ID** assigned at purchase.
* Support both **Local India (INR)** and **Overseas (USD)** trading with pending FX conversion tracking.
* Provide **daily Excel-mirrored backups** on the user's local computer so data is protected against crashes, outages, or vendor lock-in.
* Surface actionable **trader intelligence** (weekly due calendar, client segmentation, monthly net profit trends, and buyer match suggestions).

---

## 2. Module 1: Purchases File

### 2.1 Entry Mode Selection
At the start of every purchase entry, the user selects two radio-button toggles:
* **Input Source:** `Manual` | `From Excel (Bulk Deal Import)`
* **Entry Type:** `Single Stone Entry` | `Deal Entry (Multiple Stones / Lots)`

### 2.2 Supported Purchase Categories
1. **Certified Single Stone** *(e.g., `IGI` / `GIA` / `HRD`)*: Full grading details + Rapaport/Discount/Terms pricing.
2. **Non-Certified Single Stone**: No Rapaport or Certificate No.; flat `USD/ct` or `INR/ct` pricing with optional `Terms %` discount on total value.
3. **Non-Certified Loose Parcel / Multi-Lot**: Supports pointer/sieve labels (e.g., `EM (1/3)`), color ranges (e.g., `HI`), optional `Pcs`, `LOOSE PARCEL` tag, and combined bill total across multiple Stock IDs.
4. **Multi-Stone Deal (Manual or Bulk Excel Import)**: Shared deal header with dynamic `+ Add Stone` rows or uploaded seller Excel spreadsheet.

### 2.3 Header Fields (Deal-Level — Entered Once)
* Purchase Date
* Entry Type / Invoice Reference (e.g., `PURCHASE`)
* Party / Supplier Name
* Purchase Broker Name *(reference only; no brokerage payable is generated on purchases)*
* Settlement Currency: **`Local India (INR)`** | **`Overseas (USD)`**
* USD/INR Bank Rate *(required for USD-priced local INR settlements; optional reference for overseas USD settlements)*
* Default Terms Discount % (e.g., `-4%`, `-7%`, `-8%`)
* Due Days (`CASH` or numeric credit days, e.g., `7`, `15`, `25`, `30` → auto-calculates **Due Date**)
* Deal Comments

### 2.4 Line-Item Fields (Per Stone / Lot)
* **Stock ID / Lot No.** *(auto-incremented sequentially, e.g., `RI 3122`, editable per row)*
* **Seller Ref (`S. NO.`)** *(optional; preserved from seller Excel imports)*
* **Certification Type:** `Certified` | `Non-Cert Single` | `LOOSE PARCEL`
* **Diamond Specs:** Shape / Size label, Carats, Pcs *(optional for parcels)*, Color (single or range like `HI`), Clarity, Cut, Polish, Symmetry, Fluorescence (`FL`)
* **Lab & Report:** Lab Name (`GIA`, `IGI`, `HRD`, etc.), Certificate / Report No.
* **Measurements & Grading Notes:** Measurements/Diameter (`L × W × D`), Total Depth %, Table %, Culet, Girdle, Brown (`B0`–`B3`), Milky (`M0`–`M3`), Natts/Inclusions (`CN1-SN1`, `N0`, etc.)
* **Stone Comment / Remarks** *(free text)*

### 2.5 Pricing Modes & Formulas (Per Line Item)
1. **Rapaport-Based (USD):**
   $$\text{Price/ct (USD)} = \text{Rapa} \times \left(1 + \frac{\text{Discount \%}}{100}\right) \times \left(1 + \frac{\text{Terms \%}}{100}\right)$$
   $$\text{Total USD} = \text{Price/ct (USD)} \times \text{Carats}$$
   $$\text{Total INR (if Local)} = \text{Total USD} \times \text{USD/INR Bank Rate}$$
2. **Flat USD/ct:**
   $$\text{Total USD} = \text{Rate/ct (USD)} \times \left(1 + \frac{\text{Terms \%}}{100}\right) \times \text{Carats}$$
3. **Flat INR/ct:**
   $$\text{Total INR} = \text{Rate/ct (INR)} \times \left(1 + \frac{\text{Terms \%}}{100}\right) \times \text{Carats}$$

### 2.6 Bulk Excel Import & Auto-Fetch from Lab Report
* **Bulk Excel Import:**
  * Accepts `.xls` / `.xlsx` seller sheets (auto-strips title rows, blank separator rows, and summary/total rows).
  * Interactive column-mapping screen (`WEIGHT` → `Carats`, `COLOUR` → `Color`, `REPORT NO.` → `Cert No`, `S. NO.` → `Seller Ref`, etc.).
  * Batch edit grid with one-click sequential Stock ID generation and inline entry of `Rapa`, `Discount %`, or flat rate before saving.
* **Auto-Fetch Certificate Data (`Fetch by Report No.`):**
  * User selects `Lab Name` + enters `Report No.` + clicks **`Fetch Details`** (uses official lab APIs / trade aggregator APIs, with **Certificate PDF/Image OCR upload** as fallback).
  * Auto-populates Shape, Carats, Color, Clarity, Cut, Polish, Symmetry, FL, Measurements, Table %, Total Depth %, Girdle, and Culet.
  * All fields remain editable, with full manual entry fallback if offline or API lookup fails.

### 2.7 On-Save System Actions
* Adds each Stock ID individually to the **Stock File** with status **`Available`**.
* Creates **one combined Payable record** in the **Payments File** with the grand total (`INR` or `USD`) and computed **Due Date**.
* Triggers **Buyer Match Suggestions** (see Module 6).

---

## 3. Module 2: Sales File

### 3.1 Sale Type & Stock Linking
* **Sale Type Toggle:** `Local Sale (INR)` | `Overseas Sale (USD)`
* **Stock ID Selection:** Select one or multiple available Stock IDs (supports combo deals such as `RI 3043-3044` sold together in one invoice).
* **Auto-Pulled from Purchase (Read-Only):** Purchase Party, Purchase Date, Shape, Size/Carats, Color, Clarity, Cut/Polish/Sym/FL, Lab/Cert No., and Purchase Cost (`INR` and/or `USD`).

### 3.2 Local Sale Fields (`INR Settlement`)
* Sale Date, Sale Party, Sale Broker *(triggers Sale-side Brokerage tracking)*, Payment Mode (`Cash`, `Bank Transfer`, `RTGS`, etc.), Comments.
* Sale Rapaport (`S.RAP`), Sale Discount % (`S.DISC`), Terms Discount/Label (`S.TERM` — e.g., `-1%`, `-2 CASH`, `NET BILL`), Terms Days (`7`, `15`, `CASH`, etc. → auto-calculates Due Date), USD/INR Bank Rate (`S.RATE`).
* **Auto-Calculated Metrics:**
  * `SELL TOTAL (INR)`
  * `Net Profit / Loss (INR)` = `SELL TOTAL − PUR TOTAL`
  * `Net Profit / Loss %` = `(Net Profit ÷ PUR TOTAL) × 100`

### 3.3 Overseas Sale Fields (`USD Settlement` + Expenses)
* Captures all sale specs above, settled natively in **USD (`sell $`)**.
* **Pending FX Conversion Workflow:**
  * Until the user actually converts USD to INR at the bank, `S.RATE`, `SELL TOTAL (INR)`, `RS (S-P)`, and `Net Profit %` remain marked **`Pending Conversion`**.
  * Once the conversion **Bank Rate** is entered (either on the Sale record or via the Payments module upon receipt), the system calculates and locks final INR revenue, **Net Profit/Loss**, and **Net Profit %**.
  * If purchased in USD, direct **`$ (S-P)`** profit is also calculated immediately.
* **Shipping Expense:** Dedicated per-sale expense field (supports `USD` or `INR`), deducted from Net Profit.
* **Overseas Staff Commission:** Assign staff member + enter **Commission %** or **Flat Fee**; auto-calculates commission payable and **Net Profit** after shipping + commission.

### 3.4 On-Save System Actions
* Updates linked Stock ID(s) status to **`Sold`** (or **`Partial Left`** if partial parcel weight is sold).
* Creates a **Receivable record** in the **Payments File** with the total (`INR` or `USD`) and computed **Due Date**.
* If a Sale Broker is assigned, creates a **Sale Brokerage Payable** record in the **Payments File**.

---

## 4. Module 3: Payments File

### 4.1 Payable Sub-Module (Against Purchases)
* Auto-created on Purchase save (linked to Stock ID / Deal Ref, Party, Due Date, Currency `INR`/`USD`, Total Payable).
* Record **full or partial payments**: Payment Date, Amount Paid, Payment Mode (`Cash`, `RTGS`, `NEFT`, `Bank Transfer`, `Cheque`, etc.), and Remarks/UTR Ref.
* Automatically calculates **Pending Balance** (`Total Payable − Total Paid`) and updates status: `Unpaid` → `Partial` → `Paid` (+ `Overdue` flag if past Due Date).

### 4.2 Receivable Sub-Module (Against Sales)
* Auto-created on Sale save (linked to Stock ID / Deal Ref, Sale Party, Due Date, Currency `INR`/`USD`, Total Receivable).
* Record **full or partial receipts**: Received Date, Amount Received, Payment Mode (`Cash`, `RTGS`, `Bank Transfer`, `HK Cash`, `Wire/Swift`, etc.), and Remarks/Ref.
* Automatically calculates **Pending Balance** and updates status: `Unpaid` → `Partial` → `Received` (+ `Overdue` flag).
* **FX Settlement Trigger:** Entering the USD-to-INR conversion bank rate on an overseas receipt automatically clears `Pending Conversion` on the linked Sale record.

### 4.3 Brokerage Payment Sub-Module *(Sale Side Only)*
* Linked strictly to **Sales** (no purchase-side brokerage payable is generated).
* Tracks: **Stock ID(s)**, **Sale Broker Name**, **Currency (`INR` / `USD`)**, **Brokerage Amount**, **Status** (`Unpaid` / `Partial` / `Paid`), **Paid Date**, **Payment Mode**, and **Remarks**.
* Filterable by Broker Name, Status, or Stock ID, with totals for Paid vs. Unpaid brokerage.

### 4.4 Stock ID Payment Lookup
* Single search bar where entering any **Stock ID** displays one unified card showing:
  * Purchase Payable status, amount paid, pending balance, and payment history (dates/modes).
  * Sale Receivable status, amount received, pending balance, and receipt history (dates/modes).
  * Sale Brokerage status, paid date, and mode.

### 4.5 Weekly Due View ("Due This Week")
* Displays two tabs/views: **`Payable Due`** and **`Receivable Due`**.
* Lists all `Unpaid` / `Partial` records due during the current week (Mon–Sun, with toggles for `Overdue` and `Next Week`).
* **Day-by-day grouping** showing Date, Party Name, Stock ID(s), Pending Amount (`INR` and `USD` separated), and a quick **`+ Record Payment`** button.
* Shows weekly summary totals (`Total INR Payable`, `Total USD Payable`, `Total INR Receivable`, `Total USD Receivable`).

---

## 5. Module 4: Stock File & Stock Search

### 5.1 One-Click Daily Stock List (Unsold Export)
* Generates a clean, **broker-safe** Excel/CSV (or shareable text) file containing **only unsold / available** stock *(no purchase costs, discounts, party names, or profit data)*.
* **Required Export Columns:**
  1. `STK ID`
  2. `Shape`
  3. `Size`
  4. `Color`
  5. `Clarity`
  6. `Cut / Polish / Symm`
  7. `Fluorescence`
  8. `Measurements`
  9. `Table / Total Depth`
  10. `Lab Name`
  11. `Report No.`

### 5.2 Universal Stock Search
* Search instantly by **Stock ID**, **Report / Certificate No.**, or combined filters (**Shape**, **Size/Carat range**, **Color**, **Clarity**, **Cut/Polish/Sym/FL**, **Lab**, **Cert vs. Non-Cert/Parcel**).
* Displays complete stone specifications plus live **Status** (`Available`, `Partial Left`, `Sold`), with internal quick links to Purchase, Sale, and Payment details.

---

## 6. Module 5: Cash & Bank Flow (Rojmel)

### 6.1 Flexible Financial Year Configuration
* Supports trader-specific accounting years:
  * **April – March** (Standard Indian Financial Year)
  * **Diwali – Diwali** (Vikram Samvat / Muhurat Year)
  * **Custom Date Range**
* **Opening Balances (Entered at Year Start):**
  * Opening **Cash on Hand (`INR`)**
  * Opening **Bank Balance (`INR`)** *(optional multi-bank account support)*
  * Option to auto-carry forward previous year's closing balance.

### 6.2 Side-by-Side Cash Book & Bank Book
Parallel ledgers populated automatically from **Payments** (plus manual entries for office expenses, personal drawings, and Cash ↔ Bank contra transfers):
* **Cash Book:** Inflows (`+` Cash Receipts, Bank-to-Cash withdrawals) vs. Outflows (`−` Cash Purchase Payments, Cash Brokerage, Cash Expenses).
* **Bank Book:** Inflows (`+` RTGS/NEFT/Bank Receipts, Converted Overseas USD credits, Cash deposits) vs. Outflows (`−` Bank Purchase Payments, Bank Brokerage, Shipping/Expenses).

### 6.3 Live Running Balance Formula
$$\text{Closing Balance} = \text{Opening Balance} + \sum \text{Inflows (Receivable)} - \sum \text{Outflows (Payable)}$$
* Persistent bottom summary bar displaying **Opening Balance**, **Total In (+)**, **Total Out (−)**, and **Closing Cash on Hand** / **Closing Bank Balance**.
* Filterable by **Today**, **This Week**, **This Month**, or **Full Financial Year**.

---

## 7. Module 6: Analytics & Buyer Intelligence

### 7.1 Supplier & Broker Purchase Summary
* **By Supplier (Party):** Total carats, stone/lot count, total spend (`INR` & `USD`), average discount/terms, and open payables.
* **By Purchase Broker:** Total deal volume sourced (reference metric).

### 7.2 Client Segmentation & Sales Analytics
* **Total Sales by Client:** Lifetime revenue (`INR` & `USD`), total carats sold, order count, **Net Profit** (after shipping and overseas staff commission), **Net Profit %**, and average days to pay.
* **Client Tags:** Automatically classify buyers as **Cash Cow** (high volume + strong net profit), **Regular**, or **Occasional**.
* **Monthly Sales & Net Profit Report:** Month-by-month breakdown showing Local INR sales, Overseas USD sales (converted vs. pending FX), **Net Profit** (after shipping and overseas staff commission), and **Net Profit %** (aligned with the configured financial year).

### 7.3 Smart Buyer Match Suggestions (On Purchase)
* Automatically runs after saving a Purchase (or when viewing any available Stock ID).
* Scores historical sales on **Shape**, **Carat range**, **Color/Clarity band**, **Lab**, and **preferred currency/region** (`Local INR` vs. `Overseas USD`).
* Displays top matched past buyers with **match reason**, **last purchase date**, and **historical discount/price paid**.

---

## 8. Module 7: Local Excel Storage, Auto-Backup & Crash Recovery

### 8.1 Architecture
* **Working Engine:** Fast local embedded database (e.g., **SQLite**) to ensure instant search, reliable multi-row math, and corruption protection during sudden power loss.
* **Automatic Local Excel Mirroring:** Every save (plus scheduled end-of-day trigger) syncs clean, human-readable `.xlsx` files to a user-selected local folder (e.g., `D:\DiamondAccounts_Backup\`):
  * `Purchases.xlsx`
  * `Sales.xlsx` *(separate sheets: `Overseas` & `Local`)*
  * `Payments.xlsx` *(Payables, Receivables, Sale Brokerage)*
  * `Stock_List.xlsx` *(live unsold inventory)*
  * `Cash_Bank_Flow.xlsx` *(Cash Book & Bank Book)*

### 8.2 Daily Versioned Snapshots & Crash Recovery
* Saves a dated end-of-day snapshot every working day (e.g., `Backup_2026-12-25.xlsx`), retaining the last **30–90 days** locally.
* If the app crashes on Tuesday morning, all transactions up to **Monday evening** remain safely accessible on the local computer.
* **One-Click Restore:** Allows restoring the full system from any local `.xlsx` backup file on a crashed or newly installed machine.

---

## 9. Suggested Phased Rollout

| Phase | Scope | Goal |
| :--- | :--- | :--- |
| **Phase 1 (MVP)** | Purchases (Manual, Single/Deal, Certified/Non-Cert/Parcel, INR/USD), Sales (Local & Overseas + Pending FX), Payments (Payable/Receivable/Partial/Sale Brokerage/Weekly Due/Lookup), Stock List & Search, Local Excel Auto-Backup | Replace daily Excel sheets immediately with safe local backups |
| **Phase 2** | Bulk Seller Excel Import + Column Mapper, Cash & Bank Flow (April–March / Diwali–Diwali), Shipping & Overseas Staff Commission | Full daily accounting & Rojmel visibility |
| **Phase 3** | Auto-Fetch Lab Report API / PDF OCR, Monthly Net Profit Charts, Client Tiering (`Cash Cow`), Buyer Match Suggestions | Speed up entry & boost trading margins |