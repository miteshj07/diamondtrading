import { autoAllocate, divRound, formatMoney, formatRate, money, rate, usdToInr } from '@diamond/core';
import { z } from 'zod';
import { assertOpen, audit, dateInput, decimalInput, idInput, insert, reasonInput, requireParty, shiftDate, textInput } from './common.js';
import type { Db, Queryable } from './db.js';
import { badRequest, conflict, notFound, parseBody } from './errors.js';
import { refreshRate } from './ripple.js';

type Currency = 'INR' | 'USD';

function parseAmount(text: string, label = 'Amount'): bigint {
  let value: bigint;
  try {
    value = money(text);
  } catch (error) {
    throw badRequest(`${label}: ${error instanceof Error ? error.message : 'not a number'}`);
  }
  if (value <= 0n) throw badRequest(`${label} must be greater than zero`);
  return value;
}

function parseRate(text: string): bigint {
  let value: bigint;
  try {
    value = rate(text);
  } catch {
    throw badRequest('Type the rate as rupees per dollar, for example 90.25');
  }
  if (value <= 0n) throw badRequest('The rate must be greater than zero');
  return value;
}

// ---------------------------------------------------------------------------
// Dues
// ---------------------------------------------------------------------------

export interface DueView {
  id: number;
  direction: 'PAYABLE' | 'RECEIVABLE';
  /** What it is for. */
  source: 'PURCHASE' | 'SALE' | 'BROKERAGE' | 'STAFF_COMMISSION';
  partyId: number;
  party: string;
  currency: Currency;
  amount: string;
  pending: string;
  status: 'UNPAID' | 'PARTIAL' | 'PAID' | 'RECEIVED';
  dealDate: string;
  dueDate: string;
  purchaseId: number | null;
  saleId: number | null;
  stockIds: string[];
}

const SELECT_DUES = `
  SELECT v.due_id::int AS id, v.direction, coalesce(e.kind, CASE WHEN v.sale_id IS NULL THEN 'PURCHASE' ELSE 'SALE' END) AS source,
         v.party_id::int AS "partyId", p.name AS party, v.currency, v.amount::text AS amount, v.pending::text AS pending, v.status,
         coalesce(pu.purchase_date, s.sale_date)::text AS "dealDate", v.due_date::text AS "dueDate",
         v.purchase_id::int AS "purchaseId", s.id::int AS "saleId",
         coalesce(pl.ids, sl.ids, '') AS "stockIds"
    FROM v_due_status v
    JOIN party p ON p.id = v.party_id
    LEFT JOIN sale_expense e ON e.id = v.sale_expense_id
    LEFT JOIN purchase pu ON pu.id = v.purchase_id
    LEFT JOIN sale s ON s.id = coalesce(v.sale_id, e.sale_id)
    LEFT JOIN (SELECT purchase_id, string_agg(stock_id, '|' ORDER BY id) AS ids FROM lot WHERE voided_at IS NULL GROUP BY purchase_id) pl ON pl.purchase_id = v.purchase_id
    LEFT JOIN (SELECT x.sale_id, string_agg(l.stock_id, '|' ORDER BY x.id) AS ids FROM sale_line x JOIN lot l ON l.id = x.lot_id WHERE x.voided_at IS NULL GROUP BY x.sale_id) sl ON sl.sale_id = s.id`;

/** What is owed, either way, soonest due first. */
export async function listDues(db: Queryable, filter: { openOnly?: boolean; partyId?: number } = {}): Promise<DueView[]> {
  const rows = (
    await db.query<Omit<DueView, 'stockIds'> & { stockIds: string }>(
      `${SELECT_DUES} WHERE ($1::boolean IS NOT TRUE OR v.pending > 0) AND ($2::int IS NULL OR v.party_id = $2) ORDER BY v.due_date, v.due_id`,
      [filter.openOnly ?? false, filter.partyId ?? null],
    )
  ).rows;
  return rows.map((d) => ({ ...d, amount: formatMoney(BigInt(d.amount)), pending: formatMoney(BigInt(d.pending)), stockIds: d.stockIds ? d.stockIds.split('|') : [] }));
}

export interface Owed {
  INR: string;
  USD: string;
}

export function totalOwed(dues: readonly { currency: Currency; pending: string }[]): Owed {
  const sum = (c: Currency) => formatMoney(dues.filter((d) => d.currency === c).reduce((a, d) => a + money(d.pending), 0n));
  return { INR: sum('INR'), USD: sum('USD') };
}

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

const allocationsInput = z.array(z.object({ dueId: idInput, amount: decimalInput }));
const paymentInput = z.object({
  paymentDate: dateInput,
  partyId: idInput,
  direction: z.enum(['IN', 'OUT']),
  accountId: idInput,
  amount: decimalInput,
  mode: textInput,
  reference: textInput.nullish(),
  remarks: textInput.nullish(),
  /** Currency of the bills it settles, when that is not the account's. */
  dueCurrency: z.enum(['INR', 'USD']).nullish(),
  rate: decimalInput.nullish(),
  /** Left out: oldest due first. Empty: keep it all as an advance. */
  allocations: allocationsInput.nullish(),
});

interface PaymentRow {
  id: number;
  partyId: number;
  direction: 'IN' | 'OUT';
  currency: Currency;
  date: string;
  left: string;
}

async function readPayment(tx: Queryable, id: number): Promise<PaymentRow> {
  const row = (
    await tx.query<PaymentRow>(
      `SELECT p.id::int AS id, p.party_id::int AS "partyId", p.direction, p.currency, p.payment_date::text AS date, b.unallocated::text AS left
         FROM payment p JOIN v_payment_balance b ON b.payment_id = p.id WHERE p.id = $1`,
      [id],
    )
  ).rows[0];
  if (!row) throw notFound('That payment was not found');
  return row;
}

/** Spread what is left of a payment over the party's open bills. */
async function allocate(tx: Queryable, p: PaymentRow, dueCurrency: Currency, fx: bigint | null, chosen?: readonly { dueId: number; amount: string }[] | null): Promise<void> {
  const cross = dueCurrency !== p.currency;
  if (cross && fx === null) throw badRequest('Type the bank rate, because the bill and the payment are in different currencies');
  const open = (await listDues(tx, { openOnly: true, partyId: p.partyId })).filter((d) => d.currency === dueCurrency && (d.direction === 'PAYABLE') === (p.direction === 'OUT'));
  let left = BigInt(p.left);
  const toDue = (v: bigint) => (!cross ? v : p.currency === 'INR' ? divRound(v * 10_000n, fx!) : usdToInr(v, fx!));
  const toPayment = (v: bigint) => (!cross ? v : p.currency === 'INR' ? divRound(v * fx!, 10_000n) : divRound(v * 10_000n, fx!));
  const budget = toDue(left);
  if (budget <= 0n) return;

  const plan = chosen
    ? chosen.map((c) => ({ dueId: c.dueId, amount: parseAmount(c.amount, 'Amount set against a bill') }))
    : autoAllocate(budget, open.map((d) => ({ id: d.id, pending: money(d.pending), dueDate: d.dueDate }))).allocations;
  const planned = plan.reduce((a, x) => a + x.amount, 0n);
  if (planned > budget) throw badRequest('The amounts set against bills add up to more than the payment');
  for (const [i, a] of plan.entries()) {
    const due = open.find((d) => d.id === a.dueId);
    if (!due) throw badRequest('One of those bills is not open for this party');
    if (a.amount > money(due.pending)) throw badRequest(`Only ${due.pending} is pending on that bill`);
    // If the whole payment is used, the last bill takes the odd paisa of rounding.
    let paid = i === plan.length - 1 && planned === budget ? left : toPayment(a.amount);
    if (paid > left) paid = left;
    if (paid <= 0n) throw badRequest('That amount is too small to set against a bill');
    await insert(tx, 'payment_allocation', { payment_id: p.id, due_id: a.dueId, amount: a.amount, payment_amount: paid, fx_rate: dueCurrency === 'USD' || cross ? (fx === null ? null : Number(fx)) : null });
    left -= paid;
    await refreshRate(tx, a.dueId);
  }
}

export async function createPayment(db: Db, body: unknown): Promise<number> {
  const input = parseBody(paymentInput, body);
  const amount = parseAmount(input.amount);
  const fx = input.rate != null ? parseRate(input.rate) : null;
  return db.transaction(async (tx) => {
    await assertOpen(tx, input.paymentDate);
    await requireParty(tx, input.partyId, 'partyId');
    const account = await readAccount(tx, input.accountId, input.paymentDate);
    const id = await insert(tx, 'payment', {
      payment_date: input.paymentDate, party_id: input.partyId, direction: input.direction, account_id: input.accountId, currency: account.currency,
      amount, mode: input.mode, reference: input.reference, remarks: input.remarks,
    });
    await allocate(tx, await readPayment(tx, id), input.dueCurrency ?? account.currency, fx, input.allocations);
    await audit(tx, 'payment', id, 'CREATE', { after: input });
    return id;
  });
}

/** Set an advance against the party's open bills. */
export async function useAdvance(db: Db, paymentId: number, allocations?: { dueId: number; amount: string }[]): Promise<void> {
  const chosen = allocations ? parseBody(allocationsInput, allocations) : null;
  await db.transaction(async (tx) => {
    const p = await readPayment(tx, paymentId);
    await assertOpen(tx, p.date);
    const before = p.left;
    await allocate(tx, p, p.currency, null, chosen);
    const after = await readPayment(tx, paymentId);
    if (after.left === before) throw conflict('There is no open bill to set this against');
    await audit(tx, 'payment', paymentId, 'UPDATE', { before: { unallocated: formatMoney(BigInt(before)) }, after: { unallocated: formatMoney(BigInt(after.left)) } });
  });
}

async function freeAllocations(tx: Queryable, paymentId: number, reason: string): Promise<void> {
  const dues = (await tx.query<{ id: number }>('UPDATE payment_allocation SET voided_at = now(), void_reason = $2 WHERE payment_id = $1 AND voided_at IS NULL RETURNING due_id::int AS id', [paymentId, reason])).rows;
  for (const d of dues) await refreshRate(tx, d.id);
}

/** Free a payment from its bills. The money stays, as an advance. */
export async function unlinkPayment(db: Db, id: number, reason: string): Promise<void> {
  const why = parseBody(reasonInput, reason);
  await db.transaction(async (tx) => {
    await assertOpen(tx, (await readPayment(tx, id)).date);
    await freeAllocations(tx, id, why);
    await audit(tx, 'payment', id, 'UPDATE', { reason: why, after: { unlinked: true } });
  });
}

export async function voidPayment(db: Db, id: number, reason: string): Promise<void> {
  const why = parseBody(reasonInput, reason);
  await db.transaction(async (tx) => {
    await assertOpen(tx, (await readPayment(tx, id)).date);
    await freeAllocations(tx, id, why);
    await tx.query('UPDATE payment SET voided_at = now(), void_reason = $2 WHERE id = $1', [id, why]);
    await audit(tx, 'payment', id, 'VOID', { reason: why });
  });
}

export interface PaymentView {
  id: number;
  date: string;
  partyId: number;
  party: string;
  direction: 'IN' | 'OUT';
  account: string;
  currency: Currency;
  amount: string;
  advance: string;
  mode: string;
  reference: string | null;
  remarks: string | null;
  /** Set when the payment settled a bill in the other currency, or carried a rate. */
  rate: string | null;
  stockIds: string[];
}

export async function listPayments(db: Queryable): Promise<PaymentView[]> {
  const rows = (
    await db.query<Omit<PaymentView, 'rate' | 'stockIds'> & { fx: number | null; ids: string | null }>(
      `SELECT p.id::int AS id, p.payment_date::text AS date, p.party_id::int AS "partyId", t.name AS party, p.direction, a.name AS account, p.currency,
              p.amount::text AS amount, b.unallocated::text AS advance, p.mode, p.reference, p.remarks, x.fx, x.ids
         FROM payment p JOIN party t ON t.id = p.party_id JOIN account a ON a.id = p.account_id JOIN v_payment_balance b ON b.payment_id = p.id
         LEFT JOIN (
           SELECT pa.payment_id, max(pa.fx_rate) AS fx, string_agg(DISTINCT l.stock_id, '|') AS ids
             FROM payment_allocation pa JOIN due d ON d.id = pa.due_id
             LEFT JOIN sale_expense e ON e.id = d.sale_expense_id
             LEFT JOIN sale_line sl ON sl.sale_id = coalesce(d.sale_id, e.sale_id) AND sl.voided_at IS NULL
             LEFT JOIN lot l ON (l.purchase_id = d.purchase_id OR l.id = sl.lot_id) AND l.voided_at IS NULL
            WHERE pa.voided_at IS NULL GROUP BY pa.payment_id) x ON x.payment_id = p.id
        ORDER BY p.payment_date DESC, p.id DESC`,
    )
  ).rows;
  return rows.map(({ fx, ids, ...p }) => ({
    ...p, amount: formatMoney(BigInt(p.amount)), advance: formatMoney(BigInt(p.advance)), rate: fx === null ? null : formatRate(BigInt(fx)), stockIds: ids ? ids.split('|') : [],
  }));
}

// ---------------------------------------------------------------------------
// Party ledger
// ---------------------------------------------------------------------------

export interface LedgerEntry {
  date: string;
  text: string;
  currency: Currency;
  /** They owe you more (+) or less (-). */
  change: string;
  balance: string;
}

/** Every bill and payment of one party in date order. Positive: they owe you. */
export async function getPartyLedger(db: Queryable, partyId: number): Promise<{ entries: LedgerEntry[]; balance: Owed }> {
  type Entry = { date: string; text: string; currency: Currency; change: bigint };
  const label = { PURCHASE: 'Bought', SALE: 'Sold', BROKERAGE: 'Brokerage on', STAFF_COMMISSION: 'Commission on' } as const;
  const entries: Entry[] = (await listDues(db, { partyId })).map((d) => ({
    date: d.dealDate, text: `${label[d.source]} ${d.stockIds.join(', ')}`.trim(), currency: d.currency, change: (d.direction === 'RECEIVABLE' ? 1n : -1n) * money(d.amount),
  }));
  const payments = (
    await db.query<{ date: string; direction: string; currency: Currency; amount: string; mode: string; reference: string | null; crossPaid: string; crossSettled: string }>(
      `SELECT p.payment_date::text AS date, p.direction, p.currency, p.amount::text AS amount, p.mode, p.reference,
              coalesce(sum(pa.payment_amount) FILTER (WHERE d.currency <> p.currency), 0)::text AS "crossPaid",
              coalesce(sum(pa.amount) FILTER (WHERE d.currency <> p.currency), 0)::text AS "crossSettled"
         FROM payment p LEFT JOIN payment_allocation pa ON pa.payment_id = p.id AND pa.voided_at IS NULL LEFT JOIN due d ON d.id = pa.due_id
        WHERE p.party_id = $1 AND p.voided_at IS NULL GROUP BY p.id ORDER BY p.payment_date, p.id`,
      [partyId],
    )
  ).rows;
  for (const p of payments) {
    const sign = p.direction === 'IN' ? -1n : 1n;
    const text = `${p.direction === 'IN' ? 'Received' : 'Paid'} by ${p.mode}${p.reference ? `, ${p.reference}` : ''}`;
    // The part that settled bills in the other currency counts in that currency.
    const own = BigInt(p.amount) - BigInt(p.crossPaid);
    if (own > 0n) entries.push({ date: p.date, text, currency: p.currency, change: sign * own });
    if (BigInt(p.crossSettled) > 0n) entries.push({ date: p.date, text: `${text}, in ${p.currency}`, currency: p.currency === 'INR' ? 'USD' : 'INR', change: sign * BigInt(p.crossSettled) });
  }
  const running = { INR: 0n, USD: 0n };
  // Sorting is stable, so a bill and its same-day payment stay in that order.
  const ordered = entries.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((e) => {
    running[e.currency] += e.change;
    return { ...e, change: formatMoney(e.change), balance: formatMoney(running[e.currency]) };
  });
  return { entries: ordered, balance: { INR: formatMoney(running.INR), USD: formatMoney(running.USD) } };
}

/** Net balance of every party. Positive: they owe you. Advances count. */
export async function partyBalances(db: Queryable): Promise<Map<number, Owed>> {
  const rows = (
    await db.query<{ partyId: number; currency: Currency; net: string }>(
      `SELECT "partyId", currency, sum(net)::text AS net FROM (
         SELECT party_id::int AS "partyId", currency, CASE direction WHEN 'RECEIVABLE' THEN pending ELSE -pending END AS net FROM v_due_status
         UNION ALL
         SELECT party_id::int, currency, CASE direction WHEN 'OUT' THEN unallocated ELSE -unallocated END FROM v_payment_balance) x
       GROUP BY "partyId", currency`,
    )
  ).rows;
  const out = new Map<number, Owed>();
  for (const r of rows) {
    const o = out.get(r.partyId) ?? { INR: '0.00', USD: '0.00' };
    o[r.currency] = formatMoney(BigInt(r.net));
    out.set(r.partyId, o);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Cash, bank and USD books
// ---------------------------------------------------------------------------

async function readAccount(tx: Queryable, id: number, date: string): Promise<{ id: number; name: string; currency: Currency }> {
  const a = (await tx.query<{ id: number; name: string; currency: Currency; opened: string }>('SELECT id::int AS id, name, currency, opening_date::text AS opened FROM account WHERE id = $1 AND voided_at IS NULL', [id])).rows[0];
  if (!a) throw badRequest('Choose a cash or bank book');
  if (date < a.opened) throw badRequest(`${a.name} starts on ${a.opened}. Use that date or later.`);
  return a;
}

const accountInput = z.object({
  name: textInput, kind: z.enum(['CASH', 'BANK']), currency: z.enum(['INR', 'USD']), openingBalance: decimalInput.nullish(), openingDate: dateInput,
});

export async function createAccount(db: Db, body: unknown): Promise<number> {
  const input = parseBody(accountInput, body);
  let opening = 0n;
  try {
    opening = money(input.openingBalance ?? '0');
  } catch (error) {
    throw badRequest(`Opening balance: ${error instanceof Error ? error.message : 'not a number'}`);
  }
  return db.transaction(async (tx) => {
    const id = await insert(tx, 'account', { name: input.name, kind: input.kind, currency: input.currency, opening_balance: opening, opening_date: input.openingDate });
    await audit(tx, 'account', id, 'CREATE', { after: input });
    return id;
  });
}

export interface AccountView {
  id: number;
  name: string;
  kind: 'CASH' | 'BANK';
  currency: Currency;
  balance: string;
}

export async function listAccounts(db: Queryable): Promise<AccountView[]> {
  const rows = (await db.query<AccountView>(`SELECT account_id::int AS id, name, kind, currency, closing_balance::text AS balance FROM v_account_balance ORDER BY account_id`)).rows;
  return rows.map((a) => ({ ...a, balance: formatMoney(BigInt(a.balance)) }));
}

const entryInput = z.object({
  date: dateInput, accountId: idInput, direction: z.enum(['IN', 'OUT']), amount: decimalInput,
  category: z.enum(['EXPENSE', 'DRAWINGS', 'TRANSFER', 'OTHER']), toAccountId: idInput.nullish(), description: textInput.nullish(),
});

/** Office expense, personal drawing, transfer between books, or other. */
export async function createBookEntry(db: Db, body: unknown): Promise<number> {
  const input = parseBody(entryInput, body);
  const amount = parseAmount(input.amount);
  const transfer = input.category === 'TRANSFER';
  if (transfer && input.toAccountId == null) throw badRequest('Choose the book the money goes to');
  if (transfer && input.toAccountId === input.accountId) throw badRequest('Choose two different books');
  return db.transaction(async (tx) => {
    await assertOpen(tx, input.date);
    const from = await readAccount(tx, input.accountId, input.date);
    if (transfer) {
      const to = await readAccount(tx, input.toAccountId!, input.date);
      if (to.currency !== from.currency) throw badRequest('Use "Convert dollars" to move money between a USD and an INR book');
    }
    const id = await insert(tx, 'book_entry', {
      entry_date: input.date, account_id: input.accountId, currency: from.currency, direction: transfer ? 'OUT' : input.direction, amount,
      category: input.category, counter_account_id: transfer ? input.toAccountId : null, description: input.description,
    });
    await audit(tx, 'book_entry', id, 'CREATE', { after: input });
    return id;
  });
}

const conversionInput = z.object({
  date: dateInput, fromAccountId: idInput, toAccountId: idInput, usd: decimalInput, rate: decimalInput,
  /** The overseas sale these dollars came from, if any. */
  saleId: idInput.nullish(), note: textInput.nullish(),
});

/** Turn dollars into rupees at the bank's rate. */
export async function createConversion(db: Db, body: unknown): Promise<number> {
  const input = parseBody(conversionInput, body);
  const usd = parseAmount(input.usd, 'Dollars');
  const fx = parseRate(input.rate);
  return db.transaction(async (tx) => {
    await assertOpen(tx, input.date);
    const from = await readAccount(tx, input.fromAccountId, input.date);
    const to = await readAccount(tx, input.toAccountId, input.date);
    if (from.currency !== 'USD' || to.currency !== 'INR') throw badRequest('Dollars go from a USD book to an INR book');
    const id = await insert(tx, 'fx_conversion', {
      conversion_date: input.date, from_account_id: from.id, to_account_id: to.id, usd_amount: usd, rate: Number(fx), inr_amount: usdToInr(usd, fx), sale_id: input.saleId, note: input.note,
    });
    if (input.saleId != null) {
      const due = (await tx.query<{ id: number }>(`SELECT id::int AS id FROM due WHERE sale_id = $1 AND currency = 'USD' AND voided_at IS NULL`, [input.saleId])).rows[0];
      if (!due) throw badRequest('Choose an overseas sale');
      await tx.query('UPDATE payment_allocation SET fx_rate = $2 WHERE due_id = $1 AND voided_at IS NULL AND fx_rate IS NULL', [due.id, Number(fx)]);
      await refreshRate(tx, due.id);
    }
    await audit(tx, 'fx_conversion', id, 'CREATE', { after: input });
    return id;
  });
}

export async function voidBookItem(db: Db, source: 'BOOK_ENTRY' | 'FX_CONVERSION', id: number, reason: string): Promise<void> {
  const why = parseBody(reasonInput, reason);
  const [table, column] = source === 'BOOK_ENTRY' ? ['book_entry', 'entry_date'] : ['fx_conversion', 'conversion_date'];
  await db.transaction(async (tx) => {
    const row = (await tx.query<{ date: string }>(`SELECT ${column}::text AS date FROM ${table} WHERE id = $1 AND voided_at IS NULL`, [id])).rows[0];
    if (!row) throw notFound('That entry was not found');
    await assertOpen(tx, row.date);
    await tx.query(`UPDATE ${table} SET voided_at = now(), void_reason = $2 WHERE id = $1`, [id, why]);
    await audit(tx, table!, id, 'VOID', { reason: why });
  });
}

export interface BookLine {
  source: 'PAYMENT' | 'FX_CONVERSION' | 'BOOK_ENTRY';
  sourceId: number;
  date: string;
  text: string;
  change: string;
  balance: string;
}

export interface BookView {
  account: { id: number; name: string; currency: Currency };
  opening: string;
  totalIn: string;
  totalOut: string;
  closing: string;
  lines: BookLine[];
}

/** One book between two dates, with its opening and running balance. */
export async function getBook(db: Queryable, accountId: number, from: string, to: string): Promise<BookView> {
  const account = (
    await db.query<{ id: number; name: string; currency: Currency; opening: string; opened: string }>(
      'SELECT id::int AS id, name, currency, opening_balance::text AS opening, opening_date::text AS opened FROM account WHERE id = $1 AND voided_at IS NULL', [accountId],
    )
  ).rows[0];
  if (!account) throw notFound('That book was not found');
  const rows = (
    await db.query<{ source: BookLine['source']; sourceId: number; date: string; amount: string; text: string }>(
      `SELECT g.source, g.source_id::int AS "sourceId", g.entry_date::text AS date, g.amount::text AS amount,
              CASE g.source
                WHEN 'PAYMENT' THEN t.name || ', ' || p.mode || coalesce(', ' || p.reference, '')
                WHEN 'FX_CONVERSION' THEN 'Converted dollars at ' || trim_scale(f.rate / 10000.0)::text
                ELSE CASE b.category WHEN 'EXPENSE' THEN 'Expense' WHEN 'DRAWINGS' THEN 'Drawings'
                       WHEN 'TRANSFER' THEN CASE WHEN g.amount < 0 THEN 'Transfer to ' || c.name ELSE 'Transfer from ' || o.name END
                       ELSE 'Other' END || coalesce(': ' || b.description, '') END AS text
         FROM v_account_ledger g
         LEFT JOIN payment p ON g.source = 'PAYMENT' AND p.id = g.source_id LEFT JOIN party t ON t.id = p.party_id
         LEFT JOIN fx_conversion f ON g.source = 'FX_CONVERSION' AND f.id = g.source_id
         LEFT JOIN book_entry b ON g.source = 'BOOK_ENTRY' AND b.id = g.source_id LEFT JOIN account c ON c.id = b.counter_account_id LEFT JOIN account o ON o.id = b.account_id
        WHERE g.account_id = $1 AND g.entry_date >= $2 AND g.entry_date <= $3
        ORDER BY g.entry_date, g.source, g.source_id`,
      [accountId, account.opened, to],
    )
  ).rows;
  let balance = BigInt(account.opening);
  for (const r of rows) if (r.date < from) balance += BigInt(r.amount);
  const opening = balance;
  let totalIn = 0n;
  let totalOut = 0n;
  const lines = rows.filter((r) => r.date >= from).map((r) => {
    const amount = BigInt(r.amount);
    balance += amount;
    if (amount > 0n) totalIn += amount;
    else totalOut -= amount;
    return { source: r.source, sourceId: r.sourceId, date: r.date, text: r.text, change: formatMoney(amount), balance: formatMoney(balance) };
  });
  return {
    account: { id: account.id, name: account.name, currency: account.currency },
    opening: formatMoney(opening), totalIn: formatMoney(totalIn), totalOut: formatMoney(totalOut), closing: formatMoney(balance), lines,
  };
}

// ---------------------------------------------------------------------------
// Financial year
// ---------------------------------------------------------------------------

export interface FinancialYear {
  from: string;
  to: string;
}

export async function getFinancialYear(db: Queryable): Promise<FinancialYear | null> {
  return (await db.query<{ value: FinancialYear }>(`SELECT value FROM setting WHERE key = 'financial_year'`)).rows[0]?.value ?? null;
}

async function saveSetting(tx: Queryable, key: string, value: unknown): Promise<void> {
  await tx.query(`INSERT INTO setting (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [key, JSON.stringify(value)]);
}

export async function setFinancialYear(db: Db, body: unknown): Promise<void> {
  const input = parseBody(z.object({ from: dateInput, to: dateInput }), body);
  if (input.to <= input.from) throw badRequest('The year has to end after it starts');
  if (input.to > shiftDate(input.from, 400)) throw badRequest('A financial year cannot be longer than 400 days');
  await saveSetting(db, 'financial_year', input);
}

/** April to March around a date. */
export function aprilYear(today: string): FinancialYear {
  const year = Number(today.slice(0, 4)) - (today.slice(5) < '04-01' ? 1 : 0);
  return { from: `${year}-04-01`, to: `${year + 1}-03-31` };
}

/** Make everything up to a date read-only, or reopen the books with null. */
export async function setClosedUntil(db: Db, date: string | null, reason: string): Promise<void> {
  const why = parseBody(reasonInput, reason);
  const until = date === null ? null : parseBody(dateInput, date);
  await db.transaction(async (tx) => {
    if (until === null) await tx.query(`DELETE FROM setting WHERE key = 'closed_until'`);
    else await saveSetting(tx, 'closed_until', until);
    await audit(tx, 'setting', 0, 'UNLOCK', { reason: why, after: { closedUntil: until } });
  });
}
