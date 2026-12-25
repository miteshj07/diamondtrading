-- Polished Diamond Trading & Accounting System: initial schema (PRD v1.1)
--
-- Units, everywhere:
--   money   bigint, minor units (paise for INR, cents for USD)
--   carats  integer, hundredths of a carat           1.02 ct -> 102
--   percent integer, basis points (signed)           -35.5 % -> -3550
--   fx rate integer, INR per USD x 10,000            83.25   -> 832500
--
-- Status, balances and pending amounts are never stored. They come from the
-- views at the end of this file.
-- Nothing is deleted: a row is voided (voided_at + void_reason) and stays.

-- ---------------------------------------------------------------------------
-- Setup
-- ---------------------------------------------------------------------------

CREATE TABLE app_user (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email         text NOT NULL,
  display_name  text NOT NULL,
  password_hash text NOT NULL,
  role          text NOT NULL DEFAULT 'OWNER' CHECK (role IN ('OWNER', 'ACCOUNTANT')),
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX app_user_email_uq ON app_user (lower(email));

-- Financial year, Stock ID prefix and next number, backup settings.
CREATE TABLE setting (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by bigint REFERENCES app_user (id)
);

-- ---------------------------------------------------------------------------
-- Parties and accounts
-- ---------------------------------------------------------------------------

CREATE TABLE party (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name             text NOT NULL CHECK (btrim(name) <> ''),
  is_supplier      boolean NOT NULL DEFAULT false,
  is_buyer         boolean NOT NULL DEFAULT false,
  is_broker        boolean NOT NULL DEFAULT false,
  is_staff         boolean NOT NULL DEFAULT false,
  region           text NOT NULL DEFAULT 'LOCAL' CHECK (region IN ('LOCAL', 'OVERSEAS')),
  default_currency text NOT NULL DEFAULT 'INR' CHECK (default_currency IN ('INR', 'USD')),
  phone            text,
  notes            text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       bigint REFERENCES app_user (id),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  voided_at        timestamptz,
  voided_by        bigint REFERENCES app_user (id),
  void_reason      text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL)
);
CREATE UNIQUE INDEX party_name_uq ON party (lower(btrim(name))) WHERE voided_at IS NULL;

-- Cash in hand, bank accounts and USD holdings. Each has its own book.
CREATE TABLE account (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name            text NOT NULL CHECK (btrim(name) <> ''),
  kind            text NOT NULL CHECK (kind IN ('CASH', 'BANK')),
  currency        text NOT NULL CHECK (currency IN ('INR', 'USD')),
  opening_balance bigint NOT NULL DEFAULT 0,
  opening_date    date NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      bigint REFERENCES app_user (id),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  voided_at       timestamptz,
  voided_by       bigint REFERENCES app_user (id),
  void_reason     text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL),
  UNIQUE (id, currency)
);
CREATE UNIQUE INDEX account_name_uq ON account (lower(btrim(name))) WHERE voided_at IS NULL;

-- ---------------------------------------------------------------------------
-- Purchases and stock
-- ---------------------------------------------------------------------------

CREATE TABLE purchase (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  purchase_date       date NOT NULL,
  invoice_ref         text,
  supplier_id         bigint NOT NULL REFERENCES party (id),
  broker_id           bigint REFERENCES party (id),            -- reference only, creates no due
  settlement_currency text NOT NULL CHECK (settlement_currency IN ('INR', 'USD')),
  bank_rate           integer CHECK (bank_rate > 0),           -- typed on the deal; reference only when settled in USD
  default_terms_bps   integer NOT NULL DEFAULT 0,
  due_days            integer NOT NULL DEFAULT 0 CHECK (due_days >= 0),  -- 0 = CASH
  due_date            date NOT NULL,
  comments            text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          bigint REFERENCES app_user (id),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  voided_at           timestamptz,
  voided_by           bigint REFERENCES app_user (id),
  void_reason         text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL),
  CHECK (due_date >= purchase_date)
);
CREATE INDEX purchase_supplier_ix ON purchase (supplier_id);

-- One stone or parcel = one Stock ID.
CREATE TABLE lot (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  stock_id        text NOT NULL UNIQUE,                        -- never reused, even after a void
  purchase_id     bigint NOT NULL REFERENCES purchase (id),
  seller_ref      text,
  kind            text NOT NULL CHECK (kind IN ('CERTIFIED', 'NON_CERT_SINGLE', 'PARCEL')),
  shape           text,
  carats          integer NOT NULL CHECK (carats > 0),         -- weight bought
  pcs             integer CHECK (pcs > 0),
  color           text,
  clarity         text,
  cut             text,
  polish          text,
  symmetry        text,
  fluorescence    text,
  lab             text,
  report_no       text,
  measurements    text,
  table_pct       numeric(5, 2),
  depth_pct       numeric(5, 2),
  culet           text,
  girdle          text,
  brown           text,
  milky           text,
  natts           text,
  remarks         text,
  pricing_mode    text NOT NULL CHECK (pricing_mode IN ('RAP', 'FLAT_USD', 'FLAT_INR')),
  rap             bigint CHECK (rap >= 0),                     -- USD cents per carat
  discount_bps    integer,
  terms_bps       integer NOT NULL DEFAULT 0,
  rate_per_carat  bigint CHECK (rate_per_carat >= 0),          -- flat modes, in the price currency
  price_per_carat bigint NOT NULL CHECK (price_per_carat >= 0),
  cost_usd        bigint CHECK (cost_usd >= 0),
  cost_inr        bigint CHECK (cost_inr >= 0),                -- NULL = pending conversion
  cost_fx_rate    integer CHECK (cost_fx_rate > 0),            -- rate that locked cost_inr
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      bigint REFERENCES app_user (id),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  voided_at       timestamptz,
  voided_by       bigint REFERENCES app_user (id),
  void_reason     text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL),
  CHECK (cost_usd IS NOT NULL OR cost_inr IS NOT NULL),
  CHECK (kind <> 'CERTIFIED' OR (lab IS NOT NULL AND report_no IS NOT NULL)),
  CHECK (pricing_mode <> 'RAP' OR (rap IS NOT NULL AND discount_bps IS NOT NULL)),
  CHECK (pricing_mode = 'RAP' OR rate_per_carat IS NOT NULL),
  CHECK (pricing_mode <> 'FLAT_INR' OR cost_inr IS NOT NULL)
);
CREATE INDEX lot_purchase_ix ON lot (purchase_id);
CREATE INDEX lot_report_ix ON lot (report_no) WHERE report_no IS NOT NULL;

-- Stones out on approval (jangad).
CREATE TABLE memo (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  party_id        bigint NOT NULL REFERENCES party (id),
  date_out        date NOT NULL,
  expected_return date,
  notes           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      bigint REFERENCES app_user (id),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  voided_at       timestamptz,
  voided_by       bigint REFERENCES app_user (id),
  void_reason     text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL),
  CHECK (expected_return IS NULL OR expected_return >= date_out)
);

CREATE TABLE memo_line (
  id                     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  memo_id                bigint NOT NULL REFERENCES memo (id),
  lot_id                 bigint NOT NULL REFERENCES lot (id),
  carats                 integer NOT NULL CHECK (carats > 0),
  asking_price_per_carat bigint CHECK (asking_price_per_carat >= 0),
  asking_currency        text CHECK (asking_currency IN ('INR', 'USD')),
  outcome                text NOT NULL DEFAULT 'OUT' CHECK (outcome IN ('OUT', 'RETURNED', 'SOLD')),
  closed_on              date,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  voided_at              timestamptz,
  void_reason            text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL),
  CHECK ((outcome = 'OUT') = (closed_on IS NULL))
);
CREATE INDEX memo_line_memo_ix ON memo_line (memo_id);
CREATE INDEX memo_line_lot_ix ON memo_line (lot_id);

-- ---------------------------------------------------------------------------
-- Sales
-- ---------------------------------------------------------------------------

CREATE TABLE sale (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sale_date    date NOT NULL,
  buyer_id     bigint NOT NULL REFERENCES party (id),
  sale_type    text NOT NULL CHECK (sale_type IN ('LOCAL', 'OVERSEAS')),
  currency     text NOT NULL CHECK (currency IN ('INR', 'USD')),
  bank_rate    integer CHECK (bank_rate > 0),
  terms_label  text,
  due_days     integer NOT NULL DEFAULT 0 CHECK (due_days >= 0),
  due_date     date NOT NULL,
  payment_mode text,
  comments     text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   bigint REFERENCES app_user (id),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  voided_at    timestamptz,
  voided_by    bigint REFERENCES app_user (id),
  void_reason  text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL),
  CHECK (due_date >= sale_date)
);
CREATE INDEX sale_buyer_ix ON sale (buyer_id);

CREATE TABLE sale_line (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sale_id         bigint NOT NULL REFERENCES sale (id),
  lot_id          bigint NOT NULL REFERENCES lot (id),
  carats          integer NOT NULL CHECK (carats > 0),
  pricing_mode    text NOT NULL CHECK (pricing_mode IN ('RAP', 'FLAT_USD', 'FLAT_INR')),
  rap             bigint CHECK (rap >= 0),
  discount_bps    integer,
  terms_bps       integer NOT NULL DEFAULT 0,
  rate_per_carat  bigint CHECK (rate_per_carat >= 0),
  price_per_carat bigint NOT NULL CHECK (price_per_carat >= 0),
  amount          bigint NOT NULL CHECK (amount >= 0),         -- in the sale's currency
  amount_inr      bigint CHECK (amount_inr >= 0),              -- NULL = pending conversion
  fx_rate         integer CHECK (fx_rate > 0),                 -- rate that locked amount_inr
  cost_usd        bigint CHECK (cost_usd >= 0),                -- cost allocated to this line
  cost_inr        bigint CHECK (cost_inr >= 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  voided_at       timestamptz,
  void_reason     text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL),
  CHECK (pricing_mode <> 'RAP' OR (rap IS NOT NULL AND discount_bps IS NOT NULL)),
  CHECK (pricing_mode = 'RAP' OR rate_per_carat IS NOT NULL)
);
CREATE INDEX sale_line_sale_ix ON sale_line (sale_id);
CREATE INDEX sale_line_lot_ix ON sale_line (lot_id);

-- Brokerage, shipping and staff commission. All are deducted from net profit.
CREATE TABLE sale_expense (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sale_id     bigint NOT NULL REFERENCES sale (id),
  kind        text NOT NULL CHECK (kind IN ('BROKERAGE', 'SHIPPING', 'STAFF_COMMISSION')),
  party_id    bigint REFERENCES party (id),
  basis       text NOT NULL CHECK (basis IN ('PERCENT', 'FLAT')),
  pct_bps     integer CHECK (pct_bps >= 0),
  currency    text NOT NULL CHECK (currency IN ('INR', 'USD')),
  amount      bigint NOT NULL CHECK (amount >= 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  voided_at   timestamptz,
  void_reason text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL),
  CHECK (kind = 'SHIPPING' OR party_id IS NOT NULL),
  CHECK ((basis = 'PERCENT') = (pct_bps IS NOT NULL))
);
CREATE INDEX sale_expense_sale_ix ON sale_expense (sale_id);

-- ---------------------------------------------------------------------------
-- Stock movements: every change in a lot's carats
-- ---------------------------------------------------------------------------

CREATE TABLE lot_movement (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lot_id        bigint NOT NULL REFERENCES lot (id),
  movement_date date NOT NULL,
  kind          text NOT NULL CHECK (kind IN (
                  'PURCHASE_IN', 'SALE_OUT', 'MEMO_OUT', 'MEMO_RETURN',
                  'SALE_RETURN', 'PURCHASE_RETURN', 'ADJUSTMENT')),
  carats        integer NOT NULL CHECK (carats <> 0),          -- signed only for ADJUSTMENT
  pcs           integer,
  party_id      bigint REFERENCES party (id),
  sale_line_id  bigint REFERENCES sale_line (id),
  memo_line_id  bigint REFERENCES memo_line (id),
  note          text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    bigint REFERENCES app_user (id),
  voided_at     timestamptz,
  void_reason   text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL),
  CHECK (kind = 'ADJUSTMENT' OR carats > 0),
  CHECK (kind NOT IN ('SALE_OUT', 'SALE_RETURN') OR sale_line_id IS NOT NULL),
  CHECK (kind NOT IN ('MEMO_OUT', 'MEMO_RETURN') OR memo_line_id IS NOT NULL)
);
CREATE INDEX lot_movement_lot_ix ON lot_movement (lot_id);
-- Exactly one live PURCHASE_IN per lot.
CREATE UNIQUE INDEX lot_movement_purchase_in_uq ON lot_movement (lot_id)
  WHERE kind = 'PURCHASE_IN' AND voided_at IS NULL;

-- ---------------------------------------------------------------------------
-- Dues, payments and allocations
-- ---------------------------------------------------------------------------

-- One amount owed, either way. Created by the system, never typed.
CREATE TABLE due (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  direction       text NOT NULL CHECK (direction IN ('PAYABLE', 'RECEIVABLE')),
  party_id        bigint NOT NULL REFERENCES party (id),
  purchase_id     bigint REFERENCES purchase (id),
  sale_id         bigint REFERENCES sale (id),
  sale_expense_id bigint REFERENCES sale_expense (id),
  currency        text NOT NULL CHECK (currency IN ('INR', 'USD')),
  amount          bigint NOT NULL CHECK (amount > 0),
  due_date        date NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  voided_at       timestamptz,
  void_reason     text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL),
  CHECK (num_nonnulls(purchase_id, sale_id, sale_expense_id) = 1),
  CHECK (purchase_id IS NULL OR direction = 'PAYABLE'),
  CHECK (sale_id IS NULL OR direction = 'RECEIVABLE'),
  CHECK (sale_expense_id IS NULL OR direction = 'PAYABLE')
);
CREATE INDEX due_party_ix ON due (party_id, due_date);
CREATE UNIQUE INDEX due_purchase_uq ON due (purchase_id) WHERE purchase_id IS NOT NULL AND voided_at IS NULL;
CREATE UNIQUE INDEX due_sale_uq ON due (sale_id) WHERE sale_id IS NOT NULL AND voided_at IS NULL;
CREATE UNIQUE INDEX due_sale_expense_uq ON due (sale_expense_id) WHERE sale_expense_id IS NOT NULL AND voided_at IS NULL;

-- Money that actually moved, recorded once against a party.
CREATE TABLE payment (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_date date NOT NULL,
  party_id     bigint NOT NULL REFERENCES party (id),
  direction    text NOT NULL CHECK (direction IN ('IN', 'OUT')),
  account_id   bigint NOT NULL,
  currency     text NOT NULL CHECK (currency IN ('INR', 'USD')),
  amount       bigint NOT NULL CHECK (amount > 0),
  mode         text NOT NULL,                                  -- Cash, RTGS, NEFT, Cheque, Wire...
  reference    text,
  remarks      text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   bigint REFERENCES app_user (id),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  voided_at    timestamptz,
  voided_by    bigint REFERENCES app_user (id),
  void_reason  text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL),
  -- a payment moves through an account of its own currency
  FOREIGN KEY (account_id, currency) REFERENCES account (id, currency)
);
CREATE INDEX payment_party_ix ON payment (party_id, payment_date);
CREATE INDEX payment_account_ix ON payment (account_id, payment_date);

-- Which payment settles which due. Anything left unallocated on a payment is
-- an advance on the party's account.
CREATE TABLE payment_allocation (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_id     bigint NOT NULL REFERENCES payment (id),
  due_id         bigint NOT NULL REFERENCES due (id),
  amount         bigint NOT NULL CHECK (amount > 0),           -- in the due's currency
  payment_amount bigint NOT NULL CHECK (payment_amount > 0),   -- in the payment's currency
  fx_rate        integer CHECK (fx_rate > 0),                  -- locks the due's INR value
  created_at     timestamptz NOT NULL DEFAULT now(),
  voided_at      timestamptz,
  void_reason    text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL)
);
CREATE INDEX payment_allocation_due_ix ON payment_allocation (due_id);
CREATE INDEX payment_allocation_payment_ix ON payment_allocation (payment_id);

-- USD turned into INR at the bank.
CREATE TABLE fx_conversion (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversion_date date NOT NULL,
  from_account_id bigint NOT NULL,
  from_currency   text NOT NULL DEFAULT 'USD' CHECK (from_currency = 'USD'),
  to_account_id   bigint NOT NULL,
  to_currency     text NOT NULL DEFAULT 'INR' CHECK (to_currency = 'INR'),
  usd_amount      bigint NOT NULL CHECK (usd_amount > 0),
  rate            integer NOT NULL CHECK (rate > 0),
  inr_amount      bigint NOT NULL CHECK (inr_amount > 0),
  sale_id         bigint REFERENCES sale (id),
  purchase_id     bigint REFERENCES purchase (id),
  note            text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      bigint REFERENCES app_user (id),
  voided_at       timestamptz,
  void_reason     text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL),
  FOREIGN KEY (from_account_id, from_currency) REFERENCES account (id, currency),
  FOREIGN KEY (to_account_id, to_currency) REFERENCES account (id, currency)
);

-- Manual cash and bank entries: expenses, drawings, transfers.
CREATE TABLE book_entry (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_date         date NOT NULL,
  account_id         bigint NOT NULL,
  currency           text NOT NULL CHECK (currency IN ('INR', 'USD')),
  direction          text NOT NULL CHECK (direction IN ('IN', 'OUT')),
  amount             bigint NOT NULL CHECK (amount > 0),
  category           text NOT NULL CHECK (category IN ('EXPENSE', 'DRAWINGS', 'TRANSFER', 'OTHER')),
  counter_account_id bigint,                                   -- the other side of a transfer
  description        text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         bigint REFERENCES app_user (id),
  voided_at          timestamptz,
  void_reason        text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL),
  CHECK ((category = 'TRANSFER') = (counter_account_id IS NOT NULL)),
  CHECK (counter_account_id IS NULL OR counter_account_id <> account_id),
  FOREIGN KEY (account_id, currency) REFERENCES account (id, currency),
  FOREIGN KEY (counter_account_id, currency) REFERENCES account (id, currency)
);
CREATE INDEX book_entry_account_ix ON book_entry (account_id, entry_date);

-- ---------------------------------------------------------------------------
-- Audit log
-- ---------------------------------------------------------------------------

CREATE TABLE audit_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  user_id    bigint REFERENCES app_user (id),
  table_name text NOT NULL,
  record_id  bigint NOT NULL,
  action     text NOT NULL CHECK (action IN ('CREATE', 'UPDATE', 'VOID', 'UNLOCK')),
  reason     text,
  before     jsonb,
  after      jsonb,
  CHECK (action NOT IN ('VOID', 'UNLOCK') OR reason IS NOT NULL)
);
CREATE INDEX audit_log_record_ix ON audit_log (table_name, record_id);

-- ---------------------------------------------------------------------------
-- Views: derived status and balances
-- ---------------------------------------------------------------------------

-- Carats and status per lot, worked out from its movements.
CREATE VIEW v_lot_balance AS
SELECT
  l.id                                               AS lot_id,
  l.stock_id,
  l.kind,
  l.carats                                           AS purchased_carats,
  COALESCE(m.sold, 0)::integer                       AS sold_carats,
  COALESCE(m.returned, 0)::integer                   AS returned_carats,
  COALESCE(m.unsold, 0)::integer                     AS unsold_carats,
  COALESCE(m.on_memo, 0)::integer                    AS on_memo_carats,
  (COALESCE(m.unsold, 0) - COALESCE(m.on_memo, 0))::integer AS on_hand_carats,
  CASE
    WHEN COALESCE(m.unsold, 0) = 0 AND COALESCE(m.sold, 0) > 0     THEN 'SOLD'
    WHEN COALESCE(m.unsold, 0) = 0 AND COALESCE(m.returned, 0) > 0 THEN 'RETURNED'
    WHEN COALESCE(m.on_memo, 0) > 0                                THEN 'ON_MEMO'
    WHEN COALESCE(m.sold, 0) > 0                                   THEN 'PARTIAL_LEFT'
    ELSE 'AVAILABLE'
  END                                                AS status
FROM lot l
LEFT JOIN (
  SELECT
    lot_id,
    SUM(CASE kind
          WHEN 'PURCHASE_IN'     THEN carats
          WHEN 'SALE_RETURN'     THEN carats
          WHEN 'ADJUSTMENT'      THEN carats
          WHEN 'SALE_OUT'        THEN -carats
          WHEN 'PURCHASE_RETURN' THEN -carats
          ELSE 0 END)                                              AS unsold,
    SUM(CASE kind WHEN 'SALE_OUT' THEN carats WHEN 'SALE_RETURN' THEN -carats ELSE 0 END) AS sold,
    SUM(CASE kind WHEN 'PURCHASE_RETURN' THEN carats ELSE 0 END)   AS returned,
    SUM(CASE kind WHEN 'MEMO_OUT' THEN carats WHEN 'MEMO_RETURN' THEN -carats ELSE 0 END) AS on_memo
  FROM lot_movement
  WHERE voided_at IS NULL
  GROUP BY lot_id
) m ON m.lot_id = l.id
WHERE l.voided_at IS NULL;

-- Allocated, pending and status per due.
CREATE VIEW v_due_status AS
SELECT
  d.id                                   AS due_id,
  d.direction,
  d.party_id,
  d.purchase_id,
  d.sale_id,
  d.sale_expense_id,
  d.currency,
  d.amount,
  d.due_date,
  COALESCE(a.allocated, 0)::bigint       AS allocated,
  (d.amount - COALESCE(a.allocated, 0))::bigint AS pending,
  CASE
    WHEN COALESCE(a.allocated, 0) = 0       THEN 'UNPAID'
    WHEN COALESCE(a.allocated, 0) < d.amount THEN 'PARTIAL'
    WHEN d.direction = 'PAYABLE'            THEN 'PAID'
    ELSE 'RECEIVED'
  END                                    AS status,
  (d.amount > COALESCE(a.allocated, 0) AND d.due_date < CURRENT_DATE) AS overdue
FROM due d
LEFT JOIN (
  SELECT pa.due_id, SUM(pa.amount) AS allocated
  FROM payment_allocation pa
  JOIN payment p ON p.id = pa.payment_id
  WHERE pa.voided_at IS NULL AND p.voided_at IS NULL
  GROUP BY pa.due_id
) a ON a.due_id = d.id
WHERE d.voided_at IS NULL;

-- Unallocated part of each payment: an advance on the party's account.
CREATE VIEW v_payment_balance AS
SELECT
  p.id                                        AS payment_id,
  p.party_id,
  p.direction,
  p.currency,
  p.amount,
  COALESCE(a.used, 0)::bigint                 AS allocated,
  (p.amount - COALESCE(a.used, 0))::bigint    AS unallocated
FROM payment p
LEFT JOIN (
  SELECT payment_id, SUM(payment_amount) AS used
  FROM payment_allocation
  WHERE voided_at IS NULL
  GROUP BY payment_id
) a ON a.payment_id = p.id
WHERE p.voided_at IS NULL;

-- Every entry in every cash, bank and USD book, signed (+ in, - out).
CREATE VIEW v_account_ledger AS
SELECT p.account_id, p.payment_date AS entry_date, 'PAYMENT' AS source, p.id AS source_id,
       CASE p.direction WHEN 'IN' THEN p.amount ELSE -p.amount END AS amount
FROM payment p
WHERE p.voided_at IS NULL
UNION ALL
SELECT f.from_account_id, f.conversion_date, 'FX_CONVERSION', f.id, -f.usd_amount
FROM fx_conversion f
WHERE f.voided_at IS NULL
UNION ALL
SELECT f.to_account_id, f.conversion_date, 'FX_CONVERSION', f.id, f.inr_amount
FROM fx_conversion f
WHERE f.voided_at IS NULL
UNION ALL
SELECT b.account_id, b.entry_date, 'BOOK_ENTRY', b.id,
       CASE b.direction WHEN 'IN' THEN b.amount ELSE -b.amount END
FROM book_entry b
WHERE b.voided_at IS NULL
UNION ALL
SELECT b.counter_account_id, b.entry_date, 'BOOK_ENTRY', b.id,
       CASE b.direction WHEN 'IN' THEN -b.amount ELSE b.amount END
FROM book_entry b
WHERE b.voided_at IS NULL AND b.category = 'TRANSFER';

-- Closing balance = opening balance + total in - total out.
CREATE VIEW v_account_balance AS
SELECT
  a.id                                                             AS account_id,
  a.name,
  a.kind,
  a.currency,
  a.opening_balance,
  COALESCE(SUM(l.amount) FILTER (WHERE l.amount > 0), 0)::bigint   AS total_in,
  COALESCE(-SUM(l.amount) FILTER (WHERE l.amount < 0), 0)::bigint  AS total_out,
  (a.opening_balance + COALESCE(SUM(l.amount), 0))::bigint         AS closing_balance
FROM account a
LEFT JOIN v_account_ledger l ON l.account_id = a.id AND l.entry_date >= a.opening_date
WHERE a.voided_at IS NULL
GROUP BY a.id;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

-- Saving a lot writes its PURCHASE_IN movement, so a lot can never exist
-- without stock behind it.
CREATE FUNCTION lot_write_purchase_in() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p purchase%ROWTYPE;
BEGIN
  SELECT * INTO p FROM purchase WHERE id = NEW.purchase_id;
  INSERT INTO lot_movement (lot_id, movement_date, kind, carats, pcs, party_id, created_by)
  VALUES (NEW.id, p.purchase_date, 'PURCHASE_IN', NEW.carats, NEW.pcs, p.supplier_id, NEW.created_by);
  RETURN NULL;
END;
$$;

CREATE TRIGGER lot_purchase_in
AFTER INSERT ON lot
FOR EACH ROW EXECUTE FUNCTION lot_write_purchase_in();

-- Editing the weight bought keeps that movement in step.
CREATE FUNCTION lot_sync_purchase_in() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE lot_movement
     SET carats = NEW.carats, pcs = NEW.pcs
   WHERE lot_id = NEW.id AND kind = 'PURCHASE_IN' AND voided_at IS NULL;
  RETURN NULL;
END;
$$;

CREATE TRIGGER lot_purchase_in_sync
AFTER UPDATE OF carats, pcs ON lot
FOR EACH ROW
WHEN (OLD.carats IS DISTINCT FROM NEW.carats OR OLD.pcs IS DISTINCT FROM NEW.pcs)
EXECUTE FUNCTION lot_sync_purchase_in();

-- A lot can never sell, lend or return more carats than it has.
CREATE FUNCTION lot_movement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  b record;
BEGIN
  PERFORM 1 FROM lot WHERE id = NEW.lot_id FOR UPDATE;
  SELECT unsold_carats, on_memo_carats, on_hand_carats INTO b
    FROM v_lot_balance WHERE lot_id = NEW.lot_id;
  IF b.unsold_carats < 0 THEN
    RAISE EXCEPTION 'Lot % does not have that many carats left', NEW.lot_id USING ERRCODE = 'check_violation';
  END IF;
  IF b.on_memo_carats < 0 THEN
    RAISE EXCEPTION 'Lot % has fewer carats on memo than are being returned', NEW.lot_id USING ERRCODE = 'check_violation';
  END IF;
  IF b.on_hand_carats < 0 THEN
    RAISE EXCEPTION 'Lot % does not have that many carats on hand', NEW.lot_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER lot_movement_balance
AFTER INSERT OR UPDATE ON lot_movement
FOR EACH ROW EXECUTE FUNCTION lot_movement_guard();

-- An allocation must join a payment and a due of the same party and
-- direction, and can never exceed either of them.
CREATE FUNCTION payment_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p payment%ROWTYPE;
  d due%ROWTYPE;
  due_total bigint;
  pay_total bigint;
BEGIN
  SELECT * INTO p FROM payment WHERE id = NEW.payment_id FOR UPDATE;
  SELECT * INTO d FROM due WHERE id = NEW.due_id FOR UPDATE;

  IF p.party_id <> d.party_id THEN
    RAISE EXCEPTION 'Payment % and due % belong to different parties', p.id, d.id USING ERRCODE = 'check_violation';
  END IF;
  IF (p.direction = 'OUT') <> (d.direction = 'PAYABLE') THEN
    RAISE EXCEPTION 'A payment out settles a payable, and a payment in settles a receivable' USING ERRCODE = 'check_violation';
  END IF;
  IF p.currency = d.currency AND NEW.payment_amount <> NEW.amount THEN
    RAISE EXCEPTION 'Same-currency allocation must use one amount' USING ERRCODE = 'check_violation';
  END IF;
  IF p.currency <> d.currency AND NEW.fx_rate IS NULL THEN
    RAISE EXCEPTION 'A cross-currency allocation needs an FX rate' USING ERRCODE = 'check_violation';
  END IF;

  SELECT COALESCE(SUM(amount), 0) INTO due_total
    FROM payment_allocation WHERE due_id = NEW.due_id AND voided_at IS NULL;
  IF due_total > d.amount THEN
    RAISE EXCEPTION 'Allocations exceed the amount of due %', d.id USING ERRCODE = 'check_violation';
  END IF;

  SELECT COALESCE(SUM(payment_amount), 0) INTO pay_total
    FROM payment_allocation WHERE payment_id = NEW.payment_id AND voided_at IS NULL;
  IF pay_total > p.amount THEN
    RAISE EXCEPTION 'Allocations exceed the amount of payment %', p.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER payment_allocation_limits
AFTER INSERT OR UPDATE ON payment_allocation
FOR EACH ROW EXECUTE FUNCTION payment_allocation_guard();
