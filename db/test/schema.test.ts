import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';

// Applies the migration to a real Postgres engine (PGlite, in memory) and
// checks that the views and guards behave as PRD v1.1 says.

const migration = readFileSync(fileURLToPath(new URL('../migrations/001_init.sql', import.meta.url)), 'utf8');

let db: PGlite;

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const result = await db.query<T>(sql, params);
  return result.rows;
}

async function one<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> {
  const r = await rows<T>(sql, params);
  expect(r).toHaveLength(1);
  return r[0]!;
}

async function insertId(sql: string, params: unknown[] = []): Promise<number> {
  const row = await one<{ id: string }>(sql + ' RETURNING id::text AS id', params);
  return Number(row.id);
}

const lotBalance = (lotId: number) =>
  one<{ status: string; unsold: number; on_memo: number; on_hand: number }>(
    `SELECT status, unsold_carats AS unsold, on_memo_carats AS on_memo, on_hand_carats AS on_hand
       FROM v_lot_balance WHERE lot_id = $1`,
    [lotId],
  );

const dueStatus = (dueId: number) =>
  one<{ status: string; pending: string; overdue: boolean }>(
    `SELECT status, pending::text AS pending, overdue FROM v_due_status WHERE due_id = $1`,
    [dueId],
  );

const balance = (accountId: number) =>
  one<{ total_in: string; total_out: string; closing: string }>(
    `SELECT total_in::text AS total_in, total_out::text AS total_out, closing_balance::text AS closing
       FROM v_account_balance WHERE account_id = $1`,
    [accountId],
  );

// Fixture ids
let supplier: number, buyer: number, otherParty: number;
let cash: number, bank: number, usdAccount: number;
let purchase: number, stone: number, parcel: number;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(migration);

  supplier = await insertId(`INSERT INTO party (name, is_supplier) VALUES ('Shree Gems', true)`);
  buyer = await insertId(`INSERT INTO party (name, is_buyer) VALUES ('Mehta Jewels', true)`);
  otherParty = await insertId(`INSERT INTO party (name, is_buyer) VALUES ('Someone Else', true)`);

  cash = await insertId(`INSERT INTO account (name, kind, currency, opening_balance, opening_date) VALUES ('Cash', 'CASH', 'INR', 0, '2026-01-01')`);
  bank = await insertId(`INSERT INTO account (name, kind, currency, opening_balance, opening_date) VALUES ('Bank', 'BANK', 'INR', 100000000, '2026-01-01')`);
  usdAccount = await insertId(`INSERT INTO account (name, kind, currency, opening_balance, opening_date) VALUES ('HK USD', 'BANK', 'USD', 500000, '2026-01-01')`);

  purchase = await insertId(
    `INSERT INTO purchase (purchase_date, supplier_id, settlement_currency, due_days, due_date)
     VALUES ('2026-01-01', $1, 'INR', 0, '2026-01-01')`,
    [supplier],
  );
  stone = await insertId(
    `INSERT INTO lot (stock_id, purchase_id, kind, carats, lab, report_no, pricing_mode, rap, discount_bps, terms_bps, price_per_carat, cost_usd, cost_inr)
     VALUES ('RI 3122', $1, 'CERTIFIED', 102, 'GIA', '2141438169', 'RAP', 540000, -3500, -200, 343980, 350860, 29209100)`,
    [purchase],
  );
  parcel = await insertId(
    `INSERT INTO lot (stock_id, purchase_id, kind, carats, pricing_mode, rate_per_carat, terms_bps, price_per_carat, cost_inr)
     VALUES ('RI 3123', $1, 'PARCEL', 1235, 'FLAT_INR', 4850000, -400, 4656000, 57501600)`,
    [purchase],
  );
});

describe('schema', () => {
  it('creates every table and view', async () => {
    const tables = await rows<{ name: string }>(
      `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`,
    );
    expect(tables.map((t) => t.name)).toEqual([
      'account', 'app_user', 'audit_log', 'book_entry', 'due', 'fx_conversion', 'lot', 'lot_movement',
      'memo', 'memo_line', 'party', 'payment', 'payment_allocation', 'purchase', 'sale', 'sale_expense',
      'sale_line', 'setting', 'v_account_balance', 'v_account_ledger', 'v_due_status', 'v_lot_balance',
      'v_payment_balance',
    ]);
  });
});

describe('stock lifecycle', () => {
  it('starts a lot as Available with its purchase movement written for it', async () => {
    expect(await lotBalance(stone)).toEqual({ status: 'AVAILABLE', unsold: 102, on_memo: 0, on_hand: 102 });
    const m = await one<{ kind: string; carats: number; party_id: string }>(
      `SELECT kind, carats, party_id::text AS party_id FROM lot_movement WHERE lot_id = $1`,
      [stone],
    );
    expect(m).toEqual({ kind: 'PURCHASE_IN', carats: 102, party_id: String(supplier) });
  });

  it('follows a parcel through memo, part-sale, final sale and sale return', async () => {
    const memo = await insertId(`INSERT INTO memo (party_id, date_out) VALUES ($1, '2026-01-05')`, [buyer]);
    const memoLine = await insertId(`INSERT INTO memo_line (memo_id, lot_id, carats) VALUES ($1, $2, 300)`, [memo, parcel]);

    await db.query(`INSERT INTO lot_movement (lot_id, movement_date, kind, carats, memo_line_id) VALUES ($1, '2026-01-05', 'MEMO_OUT', 300, $2)`, [parcel, memoLine]);
    expect(await lotBalance(parcel)).toEqual({ status: 'ON_MEMO', unsold: 1235, on_memo: 300, on_hand: 935 });

    // cannot sell carats that are out on memo
    const sale = await insertId(
      `INSERT INTO sale (sale_date, buyer_id, sale_type, currency, due_days, due_date) VALUES ('2026-01-10', $1, 'LOCAL', 'INR', 7, '2026-01-17')`,
      [buyer],
    );
    const line = await insertId(
      `INSERT INTO sale_line (sale_id, lot_id, carats, pricing_mode, rate_per_carat, price_per_carat, amount, amount_inr, cost_inr)
       VALUES ($1, $2, 500, 'FLAT_INR', 5200000, 5200000, 26000000, 26000000, 23280000)`,
      [sale, parcel],
    );
    await expect(
      db.query(`INSERT INTO lot_movement (lot_id, movement_date, kind, carats, sale_line_id) VALUES ($1, '2026-01-10', 'SALE_OUT', 1000, $2)`, [parcel, line]),
    ).rejects.toThrow(/on hand/);

    await db.query(`INSERT INTO lot_movement (lot_id, movement_date, kind, carats, memo_line_id) VALUES ($1, '2026-01-08', 'MEMO_RETURN', 300, $2)`, [parcel, memoLine]);
    expect((await lotBalance(parcel)).status).toBe('AVAILABLE');

    // cannot return more from memo than went out
    await expect(
      db.query(`INSERT INTO lot_movement (lot_id, movement_date, kind, carats, memo_line_id) VALUES ($1, '2026-01-09', 'MEMO_RETURN', 1, $2)`, [parcel, memoLine]),
    ).rejects.toThrow(/on memo/);

    await db.query(`INSERT INTO lot_movement (lot_id, movement_date, kind, carats, sale_line_id) VALUES ($1, '2026-01-10', 'SALE_OUT', 500, $2)`, [parcel, line]);
    expect(await lotBalance(parcel)).toEqual({ status: 'PARTIAL_LEFT', unsold: 735, on_memo: 0, on_hand: 735 });

    // cannot sell more than is left
    await expect(
      db.query(`INSERT INTO lot_movement (lot_id, movement_date, kind, carats, sale_line_id) VALUES ($1, '2026-01-11', 'SALE_OUT', 736, $2)`, [parcel, line]),
    ).rejects.toThrow(/carats/);

    await db.query(`INSERT INTO lot_movement (lot_id, movement_date, kind, carats, sale_line_id) VALUES ($1, '2026-01-12', 'SALE_OUT', 735, $2)`, [parcel, line]);
    expect(await lotBalance(parcel)).toEqual({ status: 'SOLD', unsold: 0, on_memo: 0, on_hand: 0 });

    await db.query(`INSERT INTO lot_movement (lot_id, movement_date, kind, carats, sale_line_id) VALUES ($1, '2026-01-15', 'SALE_RETURN', 735, $2)`, [parcel, line]);
    expect(await lotBalance(parcel)).toEqual({ status: 'PARTIAL_LEFT', unsold: 735, on_memo: 0, on_hand: 735 });
  });

  it('keeps the purchase movement in step when the weight bought is corrected', async () => {
    await db.query(`UPDATE lot SET carats = 103 WHERE id = $1`, [stone]);
    expect((await lotBalance(stone)).unsold).toBe(103);
    await db.query(`UPDATE lot SET carats = 102 WHERE id = $1`, [stone]);
    expect((await lotBalance(stone)).unsold).toBe(102);
  });

  it('marks a lot Returned after a purchase return', async () => {
    await db.query(`INSERT INTO lot_movement (lot_id, movement_date, kind, carats, party_id) VALUES ($1, '2026-01-20', 'PURCHASE_RETURN', 102, $2)`, [stone, supplier]);
    expect(await lotBalance(stone)).toEqual({ status: 'RETURNED', unsold: 0, on_memo: 0, on_hand: 0 });
  });

  it('enforces the lot rules', async () => {
    // a certified stone needs its lab and report number
    await expect(
      db.query(`INSERT INTO lot (stock_id, purchase_id, kind, carats, pricing_mode, rate_per_carat, price_per_carat, cost_inr) VALUES ('RI 3124', $1, 'CERTIFIED', 100, 'FLAT_INR', 100, 100, 100)`, [purchase]),
    ).rejects.toThrow();
    // a Stock ID is never reused
    await expect(
      db.query(`INSERT INTO lot (stock_id, purchase_id, kind, carats, pricing_mode, rate_per_carat, price_per_carat, cost_inr) VALUES ('RI 3123', $1, 'PARCEL', 100, 'FLAT_INR', 100, 100, 100)`, [purchase]),
    ).rejects.toThrow();
    // Rap pricing needs Rap and a discount
    await expect(
      db.query(`INSERT INTO lot (stock_id, purchase_id, kind, carats, pricing_mode, price_per_carat, cost_usd) VALUES ('RI 3125', $1, 'PARCEL', 100, 'RAP', 100, 100)`, [purchase]),
    ).rejects.toThrow();
  });
});

describe('dues and payments', () => {
  let due: number;

  it('derives Unpaid, Partial and Paid from allocations', async () => {
    due = await insertId(
      `INSERT INTO due (direction, party_id, purchase_id, currency, amount, due_date) VALUES ('PAYABLE', $1, $2, 'INR', 50000000, '2026-01-01')`,
      [supplier, purchase],
    );
    expect(await dueStatus(due)).toEqual({ status: 'UNPAID', pending: '50000000', overdue: true });

    const p1 = await insertId(
      `INSERT INTO payment (payment_date, party_id, direction, account_id, currency, amount, mode) VALUES ('2026-01-03', $1, 'OUT', $2, 'INR', 20000000, 'RTGS')`,
      [supplier, bank],
    );
    await db.query(`INSERT INTO payment_allocation (payment_id, due_id, amount, payment_amount) VALUES ($1, $2, 20000000, 20000000)`, [p1, due]);
    expect(await dueStatus(due)).toEqual({ status: 'PARTIAL', pending: '30000000', overdue: true });

    const p2 = await insertId(
      `INSERT INTO payment (payment_date, party_id, direction, account_id, currency, amount, mode) VALUES ('2026-01-06', $1, 'OUT', $2, 'INR', 40000000, 'RTGS')`,
      [supplier, bank],
    );
    // cannot allocate more than the due has left
    await expect(
      db.query(`INSERT INTO payment_allocation (payment_id, due_id, amount, payment_amount) VALUES ($1, $2, 40000000, 40000000)`, [p2, due]),
    ).rejects.toThrow(/exceed the amount of due/);

    await db.query(`INSERT INTO payment_allocation (payment_id, due_id, amount, payment_amount) VALUES ($1, $2, 30000000, 30000000)`, [p2, due]);
    expect(await dueStatus(due)).toEqual({ status: 'PAID', pending: '0', overdue: false });

    // the rest of the second payment is an advance
    const adv = await one<{ unallocated: string }>(`SELECT unallocated::text AS unallocated FROM v_payment_balance WHERE payment_id = $1`, [p2]);
    expect(adv.unallocated).toBe('10000000');
  });

  it('refuses allocations that do not belong together', async () => {
    const sale = await insertId(
      `INSERT INTO sale (sale_date, buyer_id, sale_type, currency, due_days, due_date) VALUES ('2026-02-01', $1, 'LOCAL', 'INR', 0, '2026-02-01')`,
      [buyer],
    );
    const receivable = await insertId(
      `INSERT INTO due (direction, party_id, sale_id, currency, amount, due_date) VALUES ('RECEIVABLE', $1, $2, 'INR', 26000000, '2026-02-01')`,
      [buyer, sale],
    );

    // a receipt from a different party
    const wrongParty = await insertId(
      `INSERT INTO payment (payment_date, party_id, direction, account_id, currency, amount, mode) VALUES ('2026-02-02', $1, 'IN', $2, 'INR', 26000000, 'RTGS')`,
      [otherParty, bank],
    );
    await expect(
      db.query(`INSERT INTO payment_allocation (payment_id, due_id, amount, payment_amount) VALUES ($1, $2, 1000, 1000)`, [wrongParty, receivable]),
    ).rejects.toThrow(/different parties/);

    // a payment out cannot settle a receivable
    const wrongWay = await insertId(
      `INSERT INTO payment (payment_date, party_id, direction, account_id, currency, amount, mode) VALUES ('2026-02-02', $1, 'OUT', $2, 'INR', 1000, 'Cash')`,
      [buyer, cash],
    );
    await expect(
      db.query(`INSERT INTO payment_allocation (payment_id, due_id, amount, payment_amount) VALUES ($1, $2, 1000, 1000)`, [wrongWay, receivable]),
    ).rejects.toThrow(/settles a payable/);

    // a due points at exactly one source record
    await expect(
      db.query(`INSERT INTO due (direction, party_id, purchase_id, sale_id, currency, amount, due_date) VALUES ('PAYABLE', $1, $2, $3, 'INR', 1, '2026-02-01')`, [supplier, purchase, sale]),
    ).rejects.toThrow();

    // a USD payment cannot go through an INR account
    await expect(
      db.query(`INSERT INTO payment (payment_date, party_id, direction, account_id, currency, amount, mode) VALUES ('2026-02-02', $1, 'IN', $2, 'USD', 1000, 'Wire')`, [buyer, bank]),
    ).rejects.toThrow();

    // tidy up so the book totals below only include intended entries
    await db.query(`UPDATE payment SET voided_at = now(), void_reason = 'test' WHERE id = ANY($1::bigint[])`, [[wrongParty, wrongWay]]);
  });
});

describe('cash, bank and USD books', () => {
  it('builds each book from payments, conversions and manual entries', async () => {
    // $1,000 converted at 83.25 into the bank
    await db.query(
      `INSERT INTO fx_conversion (conversion_date, from_account_id, to_account_id, usd_amount, rate, inr_amount) VALUES ('2026-02-10', $1, $2, 100000, 832500, 8325000)`,
      [usdAccount, bank],
    );
    // 50,000 withdrawn from bank to cash, then 2,000 cash expense
    await db.query(
      `INSERT INTO book_entry (entry_date, account_id, currency, direction, amount, category, counter_account_id, description) VALUES ('2026-02-11', $1, 'INR', 'OUT', 5000000, 'TRANSFER', $2, 'Cash withdrawal')`,
      [bank, cash],
    );
    await db.query(
      `INSERT INTO book_entry (entry_date, account_id, currency, direction, amount, category, description) VALUES ('2026-02-12', $1, 'INR', 'OUT', 200000, 'EXPENSE', 'Office tea')`,
      [cash],
    );

    // Bank: 1,000,000 - 200,000 - 400,000 + 83,250 - 50,000 = 433,250
    expect(await balance(bank)).toEqual({ total_in: '8325000', total_out: '65000000', closing: '43325000' });
    // Cash: 0 + 50,000 - 2,000 = 48,000
    expect(await balance(cash)).toEqual({ total_in: '5000000', total_out: '200000', closing: '4800000' });
    // USD: 5,000 - 1,000 = 4,000
    expect(await balance(usdAccount)).toEqual({ total_in: '0', total_out: '100000', closing: '400000' });
  });

  it('ignores entries dated before an account was opened', async () => {
    await db.query(
      `INSERT INTO book_entry (entry_date, account_id, currency, direction, amount, category, description) VALUES ('2025-12-31', $1, 'INR', 'OUT', 999900, 'EXPENSE', 'Before opening')`,
      [cash],
    );
    expect((await balance(cash)).closing).toBe('4800000');
  });

  it('keeps a conversion between a USD account and an INR account', async () => {
    await expect(
      db.query(`INSERT INTO fx_conversion (conversion_date, from_account_id, to_account_id, usd_amount, rate, inr_amount) VALUES ('2026-02-10', $1, $2, 100, 832500, 8325)`, [bank, cash]),
    ).rejects.toThrow();
  });
});
