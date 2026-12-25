import {
  carats, divRound, dueDate, expenseAmount, formatCarats, formatMoney, formatPct, formatRate, money, netProfit,
  parseDueDays, pct, priceLine, rate, splitByWeight, usdToInr,
} from '@diamond/core';
import { z } from 'zod';
import { assertOpen, audit, dateInput, decimalInput, idInput, insert, reasonInput, requireParty, textInput } from './common.js';
import type { Db, Queryable } from './db.js';
import { badRequest, conflict, FieldErrors, notFound, parseBody } from './errors.js';
import { applyPurchaseRate, applySaleRate, recostLot, refreshRate, setDueAmount } from './ripple.js';

const saleInput = z.object({
  saleDate: dateInput,
  buyerId: idInput,
  currency: z.enum(['INR', 'USD']),
  /** INR per USD. Needed when a USD price or expense meets an INR sale. */
  bankRate: decimalInput.nullish(),
  defaultTermsPct: decimalInput.nullish(),
  dueDays: z.union([z.number().int().min(0), textInput]),
  comments: textInput.nullish(),
  lines: z
    .array(
      z.object({
        stockId: textInput,
        carats: decimalInput,
        /** Set when the stone is being sold from a memo. */
        memoLineId: idInput.nullish(),
        pricing: z.discriminatedUnion('mode', [
          z.object({ mode: z.literal('RAP'), rap: decimalInput, discountPct: decimalInput, termsPct: decimalInput.nullish() }),
          z.object({ mode: z.literal('FLAT_USD'), ratePerCarat: decimalInput, termsPct: decimalInput.nullish() }),
          z.object({ mode: z.literal('FLAT_INR'), ratePerCarat: decimalInput, termsPct: decimalInput.nullish() }),
        ]),
      }),
    )
    .min(1, 'Add at least one stone'),
  expenses: z
    .array(
      z.object({
        kind: z.enum(['BROKERAGE', 'SHIPPING', 'STAFF_COMMISSION']),
        partyId: idInput.nullish(),
        /** One of the two: a % of the sale, or a flat amount. */
        pct: decimalInput.nullish(),
        amount: decimalInput.nullish(),
        currency: z.enum(['INR', 'USD']).nullish(),
      }),
    )
    .default([]),
});

const EXPENSE_LABEL = { BROKERAGE: 'Brokerage', SHIPPING: 'Shipping', STAFF_COMMISSION: 'Staff commission' } as const;

interface LotForSale {
  id: number;
  stockId: string;
  kind: string;
  unsold: number;
  onHand: number;
  onMemo: number;
  purchaseDate: string;
}

export async function lotForUse(tx: Queryable, stockId: string): Promise<LotForSale> {
  const lot = (
    await tx.query<LotForSale>(
      `SELECT l.id::int AS id, l.stock_id AS "stockId", l.kind, b.unsold_carats AS unsold, b.on_hand_carats AS "onHand",
              b.on_memo_carats AS "onMemo", p.purchase_date::text AS "purchaseDate"
         FROM lot l JOIN v_lot_balance b ON b.lot_id = l.id JOIN purchase p ON p.id = l.purchase_id
        WHERE lower(l.stock_id) = lower($1)`,
      [stockId.trim()],
    )
  ).rows[0];
  if (!lot) throw notFound(`Stock ID ${stockId} not found`);
  return lot;
}

/** Shared by sales, memos and returns: is that weight really here to move? */
export function checkWeight(lot: LotForSale, weight: bigint, date: string): void {
  if (weight <= 0n) throw badRequest(`${lot.stockId}: carats must be greater than zero`);
  if (date < lot.purchaseDate) throw badRequest(`${lot.stockId} was bought on ${lot.purchaseDate}, after this date`);
  if (weight > BigInt(lot.onHand)) {
    const memo = lot.onMemo > 0 ? `, and ${formatCarats(BigInt(lot.onMemo))} ct is out on memo` : '';
    throw conflict(`${lot.stockId} has ${formatCarats(BigInt(lot.onHand))} ct in hand${memo}`);
  }
  if (lot.kind !== 'PARCEL' && weight !== BigInt(lot.onHand)) {
    throw badRequest(`${lot.stockId} is a single stone, so it moves whole: ${formatCarats(BigInt(lot.onHand))} ct`);
  }
}

/** Save a sale: stock goes out, the buyer owes, brokers and staff are owed. */
export async function createSale(db: Db, body: unknown): Promise<number> {
  const input = parseBody(saleInput, body);
  const errors = new FieldErrors();
  const bankRate = input.bankRate != null ? errors.read('bankRate', () => rate(input.bankRate!)) : null;
  if (typeof bankRate === 'bigint' && bankRate <= 0n) errors.add('bankRate', 'Must be greater than zero');
  const defaultTerms = input.defaultTermsPct != null ? errors.read('defaultTermsPct', () => pct(input.defaultTermsPct!)) : 0n;
  const dueDays = errors.read('dueDays', () => parseDueDays(input.dueDays));
  const isInr = input.currency === 'INR';
  if (isInr && bankRate === null && (input.lines.some((l) => l.pricing.mode !== 'FLAT_INR') || input.expenses.some((e) => e.pct == null && e.currency === 'USD'))) {
    errors.add('bankRate', 'Needed to turn dollars into rupees');
  }

  const priced = input.lines.map((line, i) =>
    errors.read(`lines.${i}`, () => {
      const p = line.pricing;
      if (p.mode === 'FLAT_INR' && !isInr) throw new RangeError('A stone priced in INR cannot be sold in USD');
      const weight = carats(line.carats);
      const termsBps = p.termsPct != null ? pct(p.termsPct) : (defaultTerms ?? 0n);
      const rap = p.mode === 'RAP' ? money(p.rap) : null;
      const discountBps = p.mode === 'RAP' ? pct(p.discountPct) : null;
      const ratePerCarat = p.mode === 'RAP' ? null : money(p.ratePerCarat);
      const result = priceLine(rap !== null ? { mode: 'RAP', rap, discountBps: discountBps!, termsBps } : { mode: 'FLAT', ratePerCarat: ratePerCarat!, termsBps }, weight);
      const converts = isInr && p.mode !== 'FLAT_INR';
      if (converts && !(bankRate && bankRate > 0n)) return undefined;
      const amount = converts ? usdToInr(result.total, bankRate!) : result.total;
      return { line, weight, termsBps, rap, discountBps, ratePerCarat, pricePerCarat: result.pricePerCarat, amount, fxRate: converts ? bankRate! : null };
    }),
  );
  input.expenses.forEach((e, i) => {
    if (e.kind !== 'SHIPPING' && e.partyId == null) errors.add(`expenses.${i}`, `${EXPENSE_LABEL[e.kind]}: choose who is paid`);
    if ((e.pct == null) === (e.amount == null)) errors.add(`expenses.${i}`, `${EXPENSE_LABEL[e.kind]}: type a % or an amount`);
  });
  errors.throwIfAny();
  const lines = priced.map((p) => p!);
  const total = lines.reduce((a, l) => a + l.amount, 0n);
  if (total <= 0n) throw badRequest('The sale total must be greater than zero');
  const expenses = input.expenses.map((e, i) => {
    const pctBps = e.pct != null ? errors.read(`expenses.${i}`, () => pct(e.pct!)) : null;
    const amount = errors.read(`expenses.${i}`, () => expenseAmount(total, e.pct != null ? { kind: 'PERCENT', pctBps: pct(e.pct) } : { kind: 'FLAT', amount: money(e.amount!) }));
    return { ...e, pctBps, amount, currency: e.pct != null ? input.currency : (e.currency ?? input.currency) };
  });
  errors.throwIfAny();
  const due = dueDate(input.saleDate, dueDays!);

  return db.transaction(async (tx) => {
    await assertOpen(tx, input.saleDate);
    await requireParty(tx, input.buyerId, 'buyerId');
    await tx.query('UPDATE party SET is_buyer = true, updated_at = now() WHERE id = $1 AND NOT is_buyer', [input.buyerId]);
    const saleId = await insert(tx, 'sale', {
      sale_date: input.saleDate, buyer_id: input.buyerId, sale_type: isInr ? 'LOCAL' : 'OVERSEAS', currency: input.currency,
      bank_rate: bankRate ? Number(bankRate) : null, due_days: dueDays!, due_date: due, comments: input.comments,
    });

    for (const l of lines) {
      const lot = await lotForUse(tx, l.line.stockId);
      if (l.line.memoLineId != null) {
        await closeMemoLine(tx, l.line.memoLineId, input.saleDate, 'SOLD', lot.id);
        Object.assign(lot, await lotForUse(tx, l.line.stockId));
      }
      checkWeight(lot, l.weight, input.saleDate);
      const lineId = await insert(tx, 'sale_line', {
        sale_id: saleId, lot_id: lot.id, carats: Number(l.weight), pricing_mode: l.line.pricing.mode, rap: l.rap,
        discount_bps: l.discountBps === null ? null : Number(l.discountBps), terms_bps: Number(l.termsBps), rate_per_carat: l.ratePerCarat,
        price_per_carat: l.pricePerCarat, amount: l.amount, amount_inr: isInr ? l.amount : null, fx_rate: l.fxRate === null ? null : Number(l.fxRate),
      });
      await insert(tx, 'lot_movement', {
        lot_id: lot.id, movement_date: input.saleDate, kind: 'SALE_OUT', carats: Number(l.weight), party_id: input.buyerId, sale_line_id: lineId,
      });
      await recostLot(tx, lot.id);
    }

    await insert(tx, 'due', { direction: 'RECEIVABLE', party_id: input.buyerId, sale_id: saleId, currency: input.currency, amount: total, due_date: due });
    for (const e of expenses) {
      if (!e.amount) continue;
      if (e.partyId != null) {
        await requireParty(tx, e.partyId, 'expenses');
        if (e.kind !== 'SHIPPING') {
          const role = e.kind === 'BROKERAGE' ? 'is_broker' : 'is_staff';
          await tx.query(`UPDATE party SET ${role} = true, updated_at = now() WHERE id = $1 AND NOT ${role}`, [e.partyId]);
        }
      }
      const expenseId = await insert(tx, 'sale_expense', {
        sale_id: saleId, kind: e.kind, party_id: e.partyId, basis: e.pctBps === null ? 'FLAT' : 'PERCENT',
        pct_bps: e.pctBps == null ? null : Number(e.pctBps), currency: e.currency, amount: e.amount,
      });
      // Shipping is paid on the spot from a cash or bank book, so nobody is owed for it.
      if (e.kind !== 'SHIPPING') {
        await insert(tx, 'due', { direction: 'PAYABLE', party_id: e.partyId, sale_expense_id: expenseId, currency: e.currency, amount: e.amount, due_date: due });
      }
    }
    await audit(tx, 'sale', saleId, 'CREATE', { after: input });
    return saleId;
  });
}

// ---------------------------------------------------------------------------
// Memo (jangad)
// ---------------------------------------------------------------------------

const memoInput = z.object({
  partyId: idInput,
  dateOut: dateInput,
  expectedReturn: dateInput.nullish(),
  notes: textInput.nullish(),
  lines: z.array(z.object({ stockId: textInput, carats: decimalInput })).min(1, 'Choose at least one stone'),
});

export async function createMemo(db: Db, body: unknown): Promise<number> {
  const input = parseBody(memoInput, body);
  if (input.expectedReturn && input.expectedReturn < input.dateOut) throw badRequest('The return date is before the date out');
  return db.transaction(async (tx) => {
    await assertOpen(tx, input.dateOut);
    await requireParty(tx, input.partyId, 'partyId');
    const memoId = await insert(tx, 'memo', { party_id: input.partyId, date_out: input.dateOut, expected_return: input.expectedReturn, notes: input.notes });
    for (const line of input.lines) {
      const lot = await lotForUse(tx, line.stockId);
      let weight: bigint;
      try {
        weight = carats(line.carats);
      } catch {
        throw badRequest(`${line.stockId}: carats is not a number`);
      }
      checkWeight(lot, weight, input.dateOut);
      const lineId = await insert(tx, 'memo_line', { memo_id: memoId, lot_id: lot.id, carats: Number(weight) });
      await insert(tx, 'lot_movement', { lot_id: lot.id, movement_date: input.dateOut, kind: 'MEMO_OUT', carats: Number(weight), party_id: input.partyId, memo_line_id: lineId });
    }
    await audit(tx, 'memo', memoId, 'CREATE', { after: input });
    return memoId;
  });
}

async function closeMemoLine(tx: Queryable, id: number, date: string, outcome: 'RETURNED' | 'SOLD', lotId?: number): Promise<void> {
  const line = (
    await tx.query<{ lotId: number; carats: number; partyId: number; dateOut: string; outcome: string }>(
      `SELECT ml.lot_id::int AS "lotId", ml.carats, m.party_id::int AS "partyId", m.date_out::text AS "dateOut", ml.outcome
         FROM memo_line ml JOIN memo m ON m.id = ml.memo_id WHERE ml.id = $1 AND ml.voided_at IS NULL AND m.voided_at IS NULL FOR UPDATE OF ml`,
      [id],
    )
  ).rows[0];
  if (!line || (lotId !== undefined && line.lotId !== lotId)) throw notFound('That memo entry was not found');
  if (line.outcome !== 'OUT') throw conflict('That memo entry is already closed');
  if (date < line.dateOut) throw badRequest(`This stone went out on ${line.dateOut}, after this date`);
  await tx.query('UPDATE memo_line SET outcome = $2, closed_on = $3, updated_at = now() WHERE id = $1', [id, outcome, date]);
  await insert(tx, 'lot_movement', { lot_id: line.lotId, movement_date: date, kind: 'MEMO_RETURN', carats: line.carats, party_id: line.partyId, memo_line_id: id });
}

export async function returnMemoLine(db: Db, id: number, date: string): Promise<void> {
  const on = parseBody(dateInput, date);
  await db.transaction(async (tx) => {
    await assertOpen(tx, on);
    await closeMemoLine(tx, id, on, 'RETURNED');
    await audit(tx, 'memo_line', id, 'UPDATE', { after: { outcome: 'RETURNED', date: on } });
  });
}

export interface OpenMemo {
  id: number;
  stockId: string;
  carats: string;
  shape: string | null;
  color: string | null;
  clarity: string | null;
  partyId: number;
  party: string;
  dateOut: string;
  expectedReturn: string | null;
}

/** Stones out on approval, soonest expected back first. */
export async function listOpenMemos(db: Queryable): Promise<OpenMemo[]> {
  const rows = (
    await db.query<Omit<OpenMemo, 'carats'> & { carats: number }>(
      `SELECT ml.id::int AS id, l.stock_id AS "stockId", ml.carats, l.shape, l.color, l.clarity, p.id::int AS "partyId", p.name AS party,
              m.date_out::text AS "dateOut", m.expected_return::text AS "expectedReturn"
         FROM memo_line ml JOIN memo m ON m.id = ml.memo_id JOIN lot l ON l.id = ml.lot_id JOIN party p ON p.id = m.party_id
        WHERE ml.outcome = 'OUT' AND ml.voided_at IS NULL AND m.voided_at IS NULL
        ORDER BY m.expected_return NULLS LAST, ml.id`,
    )
  ).rows;
  return rows.map((r) => ({ ...r, carats: formatCarats(BigInt(r.carats)) }));
}

// ---------------------------------------------------------------------------
// Returns, voids and rates
// ---------------------------------------------------------------------------

const returnInput = z.object({ date: dateInput, carats: decimalInput });

/** A buyer sends a stone, or part of a parcel, back. */
export async function returnSaleLine(db: Db, lineId: number, body: unknown): Promise<void> {
  const input = parseBody(returnInput, body);
  const weight = parseCarats(input.carats);
  await db.transaction(async (tx) => {
    const line = (
      await tx.query<{ saleId: number; lotId: number; carats: number; amount: string; kind: string; saleDate: string; buyerId: number; stockId: string }>(
        `SELECT sl.sale_id::int AS "saleId", sl.lot_id::int AS "lotId", sl.carats, sl.amount::text AS amount, l.kind, l.stock_id AS "stockId",
                s.sale_date::text AS "saleDate", s.buyer_id::int AS "buyerId"
           FROM sale_line sl JOIN sale s ON s.id = sl.sale_id JOIN lot l ON l.id = sl.lot_id
          WHERE sl.id = $1 AND sl.voided_at IS NULL AND s.voided_at IS NULL`,
        [lineId],
      )
    ).rows[0];
    if (!line) throw notFound('That sale was not found');
    await assertOpen(tx, input.date, line.saleDate);
    if (input.date < line.saleDate) throw badRequest(`This was sold on ${line.saleDate}, after this date`);
    const sold = BigInt(line.carats);
    if (weight > sold) throw badRequest(`Only ${formatCarats(sold)} ct was sold`);
    if (line.kind !== 'PARCEL' && weight !== sold) throw badRequest(`${line.stockId} is a single stone, so it comes back whole`);

    await insert(tx, 'lot_movement', { lot_id: line.lotId, movement_date: input.date, kind: 'SALE_RETURN', carats: Number(weight), party_id: line.buyerId, sale_line_id: lineId });
    if (weight === sold) {
      await tx.query(`UPDATE sale_line SET voided_at = now(), void_reason = 'Returned by the buyer' WHERE id = $1`, [lineId]);
    } else {
      const keep = (v: string) => (BigInt(v) - divRound(BigInt(v) * weight, sold)).toString();
      await tx.query(
        `UPDATE sale_line SET carats = $2, amount = $3::bigint, amount_inr = CASE WHEN amount_inr IS NULL THEN NULL WHEN amount_inr = amount THEN $3::bigint ELSE amount_inr END, updated_at = now() WHERE id = $1`,
        [lineId, Number(sold - weight), keep(line.amount)],
      );
    }
    await recostLot(tx, line.lotId);
    await refreshSaleDues(tx, line.saleId, 'Returned by the buyer');
    await audit(tx, 'sale_line', lineId, 'UPDATE', { before: { carats: formatCarats(sold), amount: formatMoney(BigInt(line.amount)) }, after: { returned: input.carats, date: input.date } });
  });
}

function parseCarats(text: string): bigint {
  let weight: bigint;
  try {
    weight = carats(text);
  } catch (error) {
    throw badRequest(`Carats: ${error instanceof Error ? error.message : 'not a number'}`);
  }
  if (weight <= 0n) throw badRequest('Carats must be greater than zero');
  return weight;
}
export { parseCarats };

/** After a return: the buyer owes less, and so do brokerage and commission. */
async function refreshSaleDues(tx: Queryable, saleId: number, reason: string): Promise<void> {
  const total = BigInt((await tx.query<{ t: string }>('SELECT coalesce(sum(amount), 0)::text AS t FROM sale_line WHERE sale_id = $1 AND voided_at IS NULL', [saleId])).rows[0]!.t);
  const due = (await tx.query<{ id: number }>('SELECT id::int AS id FROM due WHERE sale_id = $1 AND voided_at IS NULL', [saleId])).rows[0];
  if (due) await setDueAmount(tx, due.id, total, reason);
  const expenses = (
    await tx.query<{ id: number; bps: number | null; dueId: number | null }>(
      `SELECT e.id::int AS id, e.pct_bps AS bps, d.id::int AS "dueId" FROM sale_expense e LEFT JOIN due d ON d.sale_expense_id = e.id AND d.voided_at IS NULL
        WHERE e.sale_id = $1 AND e.voided_at IS NULL`,
      [saleId],
    )
  ).rows;
  for (const e of expenses) {
    if (e.bps === null && total > 0n) continue;
    const amount = e.bps === null ? 0n : expenseAmount(total, { kind: 'PERCENT', pctBps: BigInt(e.bps) });
    if (amount > 0n) await tx.query('UPDATE sale_expense SET amount = $2::bigint, updated_at = now() WHERE id = $1', [e.id, amount.toString()]);
    else await tx.query('UPDATE sale_expense SET voided_at = now(), void_reason = $2 WHERE id = $1', [e.id, reason]);
    if (e.dueId !== null) await setDueAmount(tx, e.dueId, amount, reason);
  }
  if (due) {
    // Keep the rate that was set, on the amounts that are left.
    const sale = (await tx.query<{ byHand: boolean; currency: string; rate: number | null }>(
      `SELECT s.rate_by_hand AS "byHand", s.currency, (SELECT max(fx_rate) FROM sale_line WHERE sale_id = s.id) AS rate FROM sale s WHERE s.id = $1`, [saleId])).rows[0]!;
    if (sale.currency === 'USD' && sale.byHand && sale.rate !== null) await applySaleRate(tx, saleId, BigInt(sale.rate));
    else await refreshRate(tx, due.id);
  }
}

export async function voidSale(db: Db, id: number, reason: string): Promise<void> {
  const why = parseBody(reasonInput, reason);
  await db.transaction(async (tx) => {
    const sale = (await tx.query<{ date: string }>('SELECT sale_date::text AS date FROM sale WHERE id = $1 AND voided_at IS NULL FOR UPDATE', [id])).rows[0];
    if (!sale) throw notFound('That sale was not found');
    await assertOpen(tx, sale.date);
    const paid = await tx.query(
      `SELECT 1 FROM payment_allocation pa JOIN due d ON d.id = pa.due_id LEFT JOIN sale_expense e ON e.id = d.sale_expense_id
        WHERE pa.voided_at IS NULL AND (d.sale_id = $1 OR e.sale_id = $1)`,
      [id],
    );
    if (paid.rows.length > 0) throw conflict('A payment is linked to this sale. Unlink it on the Payments screen first.');
    const lots = (await tx.query<{ id: number }>('SELECT DISTINCT lot_id::int AS id FROM sale_line WHERE sale_id = $1', [id])).rows;
    await tx.query(`UPDATE lot_movement SET voided_at = now(), void_reason = $2 WHERE voided_at IS NULL AND sale_line_id IN (SELECT id FROM sale_line WHERE sale_id = $1)`, [id, why]);
    await tx.query(`UPDATE due SET voided_at = now(), void_reason = $2 WHERE voided_at IS NULL AND (sale_id = $1 OR sale_expense_id IN (SELECT id FROM sale_expense WHERE sale_id = $1))`, [id, why]);
    for (const table of ['sale_line', 'sale_expense']) {
      await tx.query(`UPDATE ${table} SET voided_at = now(), void_reason = $2 WHERE voided_at IS NULL AND sale_id = $1`, [id, why]);
    }
    await tx.query('UPDATE sale SET voided_at = now(), void_reason = $2 WHERE id = $1', [id, why]);
    for (const lot of lots) await recostLot(tx, lot.id);
    await audit(tx, 'sale', id, 'VOID', { reason: why });
  });
}

const rateInput = z.object({ rate: decimalInput, reason: textInput.nullish() });

/** The owner sets the rupee rate of a USD purchase or sale by hand. */
export async function setDealRate(db: Db, deal: 'purchase' | 'sale', id: number, body: unknown): Promise<void> {
  const input = parseBody(rateInput, body);
  let value: bigint;
  try {
    value = rate(input.rate);
  } catch {
    throw badRequest('Type the rate as rupees per dollar, for example 90.25');
  }
  if (value <= 0n) throw badRequest('The rate must be greater than zero');
  await db.transaction(async (tx) => {
    const row = (
      await tx.query<{ currency: string; date: string; current: number | null }>(
        deal === 'sale'
          ? `SELECT currency, sale_date::text AS date, (SELECT max(fx_rate) FROM sale_line WHERE sale_id = sale.id AND voided_at IS NULL) AS current FROM sale WHERE id = $1 AND voided_at IS NULL`
          : `SELECT settlement_currency AS currency, purchase_date::text AS date, (SELECT max(cost_fx_rate) FROM lot WHERE purchase_id = purchase.id AND voided_at IS NULL) AS current FROM purchase WHERE id = $1 AND voided_at IS NULL`,
        [id],
      )
    ).rows[0];
    if (!row) throw notFound(`That ${deal} was not found`);
    if (row.currency !== 'USD') throw badRequest('Only a USD deal needs a rate');
    await assertOpen(tx, row.date);
    if (row.current !== null && !input.reason) throw conflict('This deal already has a rate. Type a reason to change it.');
    await tx.query(`UPDATE ${deal} SET rate_by_hand = true, updated_at = now() WHERE id = $1`, [id]);
    if (deal === 'sale') await applySaleRate(tx, id, value);
    else await applyPurchaseRate(tx, id, value);
    await audit(tx, deal, id, row.current === null ? 'UPDATE' : 'UNLOCK', {
      reason: input.reason, before: { rate: row.current === null ? null : formatRate(BigInt(row.current)) }, after: { rate: input.rate },
    });
  });
}

// ---------------------------------------------------------------------------
// Reading sales
// ---------------------------------------------------------------------------

export interface SoldLine {
  id: number;
  saleId: number;
  lotId: number;
  stockId: string;
  kind: string;
  saleDate: string;
  buyer: string;
  carats: string;
  shape: string | null;
  color: string | null;
  clarity: string | null;
  lab: string | null;
  currency: 'INR' | 'USD';
  /** In the sale's currency. */
  amount: string;
  /** Null, like the profit, until the rupee value is known. */
  amountInr: string | null;
  costInr: string | null;
  profitInr: string | null;
  profitPct: string | null;
  /** Known at once when the stone was bought and sold in dollars. */
  profitUsd: string | null;
}

interface SoldRow {
  id: number;
  saleId: number;
  lotId: number;
  stockId: string;
  kind: string;
  saleDate: string;
  buyer: string;
  carats: number;
  shape: string | null;
  color: string | null;
  clarity: string | null;
  lab: string | null;
  currency: 'INR' | 'USD';
  amount: string;
  amountInr: string | null;
  fxRate: number | null;
  costInr: string | null;
  costUsd: string | null;
}

/**
 * Every stone or part-lot sold, newest first, with its net profit. A sale's
 * brokerage, shipping and commission are shared over its lines by amount.
 */
// ponytail: reads every sale each time; add a date filter if the books outgrow it
export async function listSoldLines(db: Queryable): Promise<SoldLine[]> {
  const rows = (
    await db.query<SoldRow>(
      `SELECT sl.id::int AS id, sl.sale_id::int AS "saleId", sl.lot_id::int AS "lotId", l.stock_id AS "stockId", l.kind,
              s.sale_date::text AS "saleDate", p.name AS buyer, sl.carats, l.shape, l.color, l.clarity, l.lab,
              s.currency, sl.amount::text AS amount, sl.amount_inr::text AS "amountInr",
              CASE WHEN s.currency = 'INR' THEN coalesce(sl.fx_rate, s.bank_rate) ELSE sl.fx_rate END AS "fxRate",
              sl.cost_inr::text AS "costInr", sl.cost_usd::text AS "costUsd"
         FROM sale_line sl
         JOIN sale s ON s.id = sl.sale_id
         JOIN party p ON p.id = s.buyer_id
         JOIN lot l ON l.id = sl.lot_id
        WHERE sl.voided_at IS NULL AND s.voided_at IS NULL
        ORDER BY s.sale_date DESC, sl.id DESC`,
    )
  ).rows;
  const expenses = new Map<number, { currency: string; amount: bigint }[]>();
  for (const e of (
    await db.query<{ saleId: number; currency: string; amount: string }>(
      `SELECT sale_id::int AS "saleId", currency, sum(amount)::text AS amount FROM sale_expense WHERE voided_at IS NULL GROUP BY sale_id, currency`,
    )
  ).rows) {
    const list = expenses.get(e.saleId) ?? [];
    list.push({ currency: e.currency, amount: BigInt(e.amount) });
    expenses.set(e.saleId, list);
  }
  const sales = new Map<number, SoldRow[]>();
  for (const row of rows) {
    const list = sales.get(row.saleId) ?? [];
    list.push(row);
    sales.set(row.saleId, list);
  }

  // Each line's share of its sale's expenses. Null when it cannot be known yet.
  const share = new Map<SoldRow, { inr: bigint | null; usd: bigint | null }>();
  for (const [saleId, lines] of sales) {
    const fx = lines.find((l) => l.fxRate !== null)?.fxRate ?? null;
    let inr: bigint | null = 0n;
    let usd: bigint | null = 0n;
    for (const e of expenses.get(saleId) ?? []) {
      if (e.currency === 'INR') {
        if (inr !== null) inr += e.amount;
        usd = null;
      } else {
        inr = inr === null || fx === null ? null : inr + usdToInr(e.amount, BigInt(fx));
        if (usd !== null) usd += e.amount;
      }
    }
    const amounts = lines.map((l) => BigInt(l.amount));
    const weights = amounts.some((a) => a > 0n) ? amounts : amounts.map(() => 1n);
    const inrParts = inr === null ? null : splitByWeight(inr, weights);
    const usdParts = usd === null ? null : splitByWeight(usd, weights);
    lines.forEach((l, i) => share.set(l, { inr: inrParts?.[i] ?? null, usd: usdParts?.[i] ?? null }));
  }

  return rows.map((row) => {
    const { fxRate: _fx, costUsd, ...line } = row;
    const expense = share.get(row)!;
    const result =
      row.amountInr === null || row.costInr === null || expense.inr === null
        ? null
        : netProfit({ saleAmount: BigInt(row.amountInr), costAllocated: BigInt(row.costInr), brokerage: expense.inr });
    return {
      ...line,
      carats: formatCarats(BigInt(row.carats)),
      amount: formatMoney(BigInt(row.amount)),
      amountInr: row.amountInr === null ? null : formatMoney(BigInt(row.amountInr)),
      costInr: row.costInr === null ? null : formatMoney(BigInt(row.costInr)),
      profitInr: result ? formatMoney(result.netProfit) : null,
      profitPct: result && result.netProfitPctBps !== null ? formatPct(result.netProfitPctBps) : null,
      profitUsd: row.currency === 'USD' && costUsd !== null && expense.usd !== null ? formatMoney(BigInt(row.amount) - BigInt(costUsd) - expense.usd) : null,
    };
  });
}

/** Profit as a % of cost, for a total. */
export const profitPercent = (profit: bigint, cost: bigint): string | null => (cost === 0n ? null : formatPct(divRound(profit * 10_000n, cost)));

export interface SaleExpenseView {
  saleId: number;
  kind: keyof typeof EXPENSE_LABEL;
  label: string;
  party: string | null;
  currency: 'INR' | 'USD';
  amount: string;
}

export async function listSaleExpenses(db: Queryable, saleId?: number): Promise<SaleExpenseView[]> {
  const rows = (
    await db.query<Omit<SaleExpenseView, 'label'>>(
      `SELECT e.sale_id::int AS "saleId", e.kind, p.name AS party, e.currency, e.amount::text AS amount
         FROM sale_expense e LEFT JOIN party p ON p.id = e.party_id
        WHERE e.voided_at IS NULL AND ($1::int IS NULL OR e.sale_id = $1) ORDER BY e.id`,
      [saleId ?? null],
    )
  ).rows;
  return rows.map((e) => ({ ...e, label: EXPENSE_LABEL[e.kind], amount: formatMoney(BigInt(e.amount)) }));
}
