import { allocateCost, divRound, usdToInr, weightedRate, type RatedPart } from '@diamond/core';
import type { Queryable } from './db.js';

/**
 * What has to be worked out again after a change. Every sale, return, edit,
 * payment and rate goes through these, so the figures have one source.
 */

const big = (v: string | null) => (v === null ? null : BigInt(v));

interface Move {
  id: number;
  kind: string;
  carats: number;
  lineId: number | null;
}

/** Walk a lot's movements in order and work out the cost each one carries. */
function replay(cost: bigint | null, moves: readonly Move[]): { lines: Map<number, bigint | null>; returns: Map<number, bigint | null>; left: bigint | null } {
  const lines = new Map<number, bigint | null>();
  const returns = new Map<number, bigint | null>();
  const sold = new Map<number, bigint>();
  let left = cost;
  let balance = 0n;
  for (const m of moves) {
    const weight = BigInt(m.carats);
    if (m.kind === 'PURCHASE_IN' || m.kind === 'ADJUSTMENT') {
      balance += weight;
    } else if (m.kind === 'SALE_OUT' || m.kind === 'PURCHASE_RETURN') {
      const part = left === null ? null : allocateCost(left, balance, weight);
      if (left !== null) left -= part!;
      balance -= weight;
      if (m.kind === 'SALE_OUT') {
        lines.set(m.lineId!, part);
        sold.set(m.lineId!, weight);
      } else {
        returns.set(m.id, part);
      }
    } else if (m.kind === 'SALE_RETURN') {
      const carried = lines.get(m.lineId!) ?? null;
      const weightSold = sold.get(m.lineId!)!;
      const back = carried === null ? null : divRound(carried * weight, weightSold);
      if (left !== null) left += back!;
      balance += weight;
      lines.set(m.lineId!, carried === null ? null : carried - back!);
      sold.set(m.lineId!, weightSold - weight);
    }
  }
  return { lines, returns, left };
}

async function lotMoves(tx: Queryable, lotId: number): Promise<Move[]> {
  return (
    await tx.query<Move>(
      `SELECT id::int AS id, kind, carats, sale_line_id::int AS "lineId"
         FROM lot_movement WHERE lot_id = $1 AND voided_at IS NULL ORDER BY id`,
      [lotId],
    )
  ).rows;
}

/** Re-share a lot's cost over its sales and returns. */
export async function recostLot(tx: Queryable, lotId: number): Promise<void> {
  const lot = (await tx.query<{ usd: string | null; inr: string | null }>('SELECT cost_usd::text AS usd, cost_inr::text AS inr FROM lot WHERE id = $1', [lotId])).rows[0]!;
  const moves = await lotMoves(tx, lotId);
  const usd = replay(big(lot.usd), moves);
  const inr = replay(big(lot.inr), moves);
  for (const line of usd.lines.keys()) {
    await tx.query('UPDATE sale_line SET cost_usd = $2::bigint, cost_inr = $3::bigint, updated_at = now() WHERE id = $1 AND voided_at IS NULL', [
      line, usd.lines.get(line)?.toString() ?? null, inr.lines.get(line)?.toString() ?? null,
    ]);
  }
  for (const move of usd.returns.keys()) {
    await tx.query('UPDATE lot_movement SET cost_usd = $2::bigint, cost_inr = $3::bigint WHERE id = $1', [
      move, usd.returns.get(move)?.toString() ?? null, inr.returns.get(move)?.toString() ?? null,
    ]);
  }
}

/**
 * Change what is owed on a due. If more than the new amount was already
 * paid, the extra is freed and becomes an advance on the party's account.
 */
export async function setDueAmount(tx: Queryable, dueId: number, amount: bigint, reason: string): Promise<void> {
  const allocations = (
    await tx.query<{ id: number; amount: string; paid: string }>(
      `SELECT pa.id::int AS id, pa.amount::text AS amount, pa.payment_amount::text AS paid
         FROM payment_allocation pa WHERE pa.due_id = $1 AND pa.voided_at IS NULL ORDER BY pa.id DESC`,
      [dueId],
    )
  ).rows;
  let extra = allocations.reduce((a, r) => a + BigInt(r.amount), 0n) - amount;
  for (const a of allocations) {
    if (extra <= 0n) break;
    const settled = BigInt(a.amount);
    const freed = extra < settled ? extra : settled;
    const keep = settled - freed;
    const keepPaid = divRound(BigInt(a.paid) * keep, settled);
    if (keep === 0n || keepPaid === 0n) {
      await tx.query('UPDATE payment_allocation SET voided_at = now(), void_reason = $2 WHERE id = $1', [a.id, reason]);
    } else {
      await tx.query('UPDATE payment_allocation SET amount = $2::bigint, payment_amount = $3::bigint WHERE id = $1', [a.id, keep.toString(), keepPaid.toString()]);
    }
    extra -= freed;
  }
  if (amount > 0n) await tx.query('UPDATE due SET amount = $2::bigint, updated_at = now() WHERE id = $1', [dueId, amount.toString()]);
  else await tx.query('UPDATE due SET voided_at = now(), void_reason = $2 WHERE id = $1 AND voided_at IS NULL', [dueId, reason]);
}

/** The payable of a purchase: what its lots cost, less what went back. */
export async function refreshPurchaseDue(tx: Queryable, purchaseId: number, reason: string): Promise<void> {
  const row = (
    await tx.query<{ dueId: number | null; inr: string; usd: string; currency: string }>(
      `SELECT (SELECT id::int FROM due WHERE purchase_id = p.id AND voided_at IS NULL) AS "dueId", p.settlement_currency AS currency,
              (coalesce(sum(l.cost_inr), 0) - coalesce(sum(r.inr), 0))::text AS inr,
              (coalesce(sum(l.cost_usd), 0) - coalesce(sum(r.usd), 0))::text AS usd
         FROM purchase p
         JOIN lot l ON l.purchase_id = p.id AND l.voided_at IS NULL
         LEFT JOIN (SELECT lot_id, sum(cost_inr) AS inr, sum(cost_usd) AS usd FROM lot_movement
                     WHERE kind = 'PURCHASE_RETURN' AND voided_at IS NULL GROUP BY lot_id) r ON r.lot_id = l.id
        WHERE p.id = $1 GROUP BY p.id`,
      [purchaseId],
    )
  ).rows[0]!;
  if (row.dueId !== null) await setDueAmount(tx, row.dueId, BigInt(row.currency === 'INR' ? row.inr : row.usd), reason);
}

/** Give a USD sale its rupee value at a rate, or set it back to pending. */
export async function applySaleRate(tx: Queryable, saleId: number, rate: bigint | null): Promise<void> {
  const lines = (await tx.query<{ id: number; amount: string }>('SELECT id::int AS id, amount::text AS amount FROM sale_line WHERE sale_id = $1 AND voided_at IS NULL', [saleId])).rows;
  for (const l of lines) {
    await tx.query('UPDATE sale_line SET amount_inr = $2::bigint, fx_rate = $3, updated_at = now() WHERE id = $1', [
      l.id, rate === null ? null : usdToInr(BigInt(l.amount), rate).toString(), rate === null ? null : Number(rate),
    ]);
  }
}

/** Give a USD purchase its rupee cost at a rate, or set it back to pending. */
export async function applyPurchaseRate(tx: Queryable, purchaseId: number, rate: bigint | null): Promise<void> {
  const lots = (await tx.query<{ id: number; usd: string }>('SELECT id::int AS id, cost_usd::text AS usd FROM lot WHERE purchase_id = $1 AND voided_at IS NULL', [purchaseId])).rows;
  for (const l of lots) {
    await tx.query('UPDATE lot SET cost_inr = $2::bigint, cost_fx_rate = $3, updated_at = now() WHERE id = $1', [
      l.id, rate === null ? null : usdToInr(BigInt(l.usd), rate).toString(), rate === null ? null : Number(rate),
    ]);
    await recostLot(tx, l.id);
  }
}

/**
 * A USD deal gets its rupee value once it is fully settled by payments that
 * all carry a rate (their amount-weighted average). A rate the owner typed
 * is left alone.
 */
export async function refreshRate(tx: Queryable, dueId: number): Promise<void> {
  const due = (
    await tx.query<{ amount: string; currency: string; purchaseId: number | null; saleId: number | null; byHand: boolean | null }>(
      `SELECT d.amount::text AS amount, d.currency, d.purchase_id::int AS "purchaseId", d.sale_id::int AS "saleId",
              coalesce(p.rate_by_hand, s.rate_by_hand) AS "byHand"
         FROM due d LEFT JOIN purchase p ON p.id = d.purchase_id LEFT JOIN sale s ON s.id = d.sale_id
        WHERE d.id = $1 AND d.voided_at IS NULL`,
      [dueId],
    )
  ).rows[0];
  if (!due || due.currency !== 'USD' || due.byHand || (due.purchaseId === null && due.saleId === null)) return;
  const parts = (
    await tx.query<{ usd: string; rate: number | null }>('SELECT amount::text AS usd, fx_rate AS rate FROM payment_allocation WHERE due_id = $1 AND voided_at IS NULL', [dueId])
  ).rows;
  const settled = parts.reduce((a, p) => a + BigInt(p.usd), 0n) === BigInt(due.amount);
  const rate = settled && parts.every((p) => p.rate !== null) ? weightedRate(parts.map((p): RatedPart => ({ usd: BigInt(p.usd), rate: BigInt(p.rate!) }))) : null;
  if (due.saleId !== null) await applySaleRate(tx, due.saleId, rate);
  else await applyPurchaseRate(tx, due.purchaseId!, rate);
}
