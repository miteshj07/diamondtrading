import { formatCarats, formatMoney, money, weekRange } from '@diamond/core';
import { shiftDate } from './common.js';
import type { Queryable } from './db.js';
import { listDues, totalOwed, type DueView } from './money.js';
import { listOpenMemos, listSoldLines, profitPercent, type SoldLine } from './sales.js';
import { getStock } from './stock.js';

const PROFIT_DAYS = 30;

/** The figures on the Home screen. `today` is the trader's own date. */
export async function getHome(db: Queryable, today: string) {
  const stock = (
    await db.query<{ lots: number; onMemo: number; inr: string; usd: string }>(
      // Unsold cost is what was paid less what sales and returns carried away.
      // USD is only what has no rupee value yet.
      `SELECT count(*)::int AS lots,
              (count(*) FILTER (WHERE b.on_memo_carats > 0))::int AS "onMemo",
              coalesce(sum(l.cost_inr - coalesce(s.inr, 0) - coalesce(r.inr, 0)), 0)::text AS inr,
              coalesce(sum(l.cost_usd - coalesce(s.usd, 0) - coalesce(r.usd, 0)) FILTER (WHERE l.cost_inr IS NULL), 0)::text AS usd
         FROM lot l
         JOIN v_lot_balance b ON b.lot_id = l.id
         LEFT JOIN (SELECT lot_id, sum(cost_inr) AS inr, sum(cost_usd) AS usd FROM sale_line WHERE voided_at IS NULL GROUP BY lot_id) s ON s.lot_id = l.id
         LEFT JOIN (SELECT lot_id, sum(cost_inr) AS inr, sum(cost_usd) AS usd FROM lot_movement
                     WHERE kind = 'PURCHASE_RETURN' AND voided_at IS NULL GROUP BY lot_id) r ON r.lot_id = l.id
        WHERE b.unsold_carats > 0`,
    )
  ).rows[0]!;
  const purchases = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM purchase WHERE voided_at IS NULL')).rows[0]!.n;

  const dues = await listDues(db, { openOnly: true });
  const week = weekRange(today);
  const side = (direction: DueView['direction']) => {
    const all = dues.filter((d) => d.direction === direction);
    return {
      total: totalOwed(all),
      late: totalOwed(all.filter((d) => d.dueDate < today)),
      thisWeek: totalOwed(all.filter((d) => d.dueDate >= today && d.dueDate <= week.to)),
    };
  };

  const sold = await listSoldLines(db);
  const since = shiftDate(today, 1 - PROFIT_DAYS);
  const recent = sold.filter((s) => s.saleDate >= since && s.saleDate <= today);
  const known = recent.filter((s): s is SoldLine & { amountInr: string; costInr: string; profitInr: string } => s.profitInr !== null);
  const add = (pick: (s: (typeof known)[number]) => string) => known.reduce((a, s) => a + money(pick(s)), 0n);
  const profit = add((s) => s.profitInr);

  return {
    hasPurchases: purchases > 0,
    hasSales: sold.length > 0,
    stock: { lots: stock.lots, onMemo: stock.onMemo, costInr: formatMoney(BigInt(stock.inr)), pendingUsd: formatMoney(BigInt(stock.usd)) },
    toCollect: side('RECEIVABLE'),
    toPay: side('PAYABLE'),
    dues,
    lateMemos: (await listOpenMemos(db)).filter((m) => m.expectedReturn !== null && m.expectedReturn < today),
    profit: {
      days: PROFIT_DAYS,
      count: known.length,
      waitingForRate: recent.length - known.length,
      sold: formatMoney(add((s) => s.amountInr)),
      profit: formatMoney(profit),
      percent: profitPercent(profit, add((s) => s.costInr)),
    },
    bestSales: known
      .filter((s) => money(s.profitInr) > 0n)
      .sort((a, b) => (money(b.profitInr) > money(a.profitInr) ? 1 : -1))
      .slice(0, 5),
  };
}

export type HomeView = Awaited<ReturnType<typeof getHome>>;

export interface StonePayment {
  date: string;
  amount: string;
  currency: 'INR' | 'USD';
  mode: string;
}

/** Everything about one Stock ID: how it was bought, sold and paid for. */
export async function getStoneCard(db: Queryable, stockId: string) {
  const lot = await getStock(db, stockId);
  const purchase = (
    await db.query<{ id: number; supplier: string; date: string }>(
      `SELECT p.id::int AS id, s.name AS supplier, p.purchase_date::text AS date FROM lot l JOIN purchase p ON p.id = l.purchase_id JOIN party s ON s.id = p.supplier_id WHERE l.id = $1`,
      [lot.id],
    )
  ).rows[0]!;
  const sales = (await listSoldLines(db)).filter((s) => s.lotId === lot.id);
  const saleIds = new Set(sales.map((s) => s.saleId));
  const dues = (await listDues(db)).filter((d) => d.purchaseId === purchase.id || (d.saleId !== null && saleIds.has(d.saleId)));
  const payments = (
    await db.query<StonePayment & { dueId: number }>(
      `SELECT pa.due_id::int AS "dueId", p.payment_date::text AS date, pa.amount::text AS amount, d.currency, p.mode
         FROM payment_allocation pa JOIN payment p ON p.id = pa.payment_id JOIN due d ON d.id = pa.due_id
        WHERE pa.voided_at IS NULL AND p.voided_at IS NULL AND pa.due_id = ANY($1::int[]) ORDER BY p.payment_date, p.id`,
      [dues.map((d) => d.id)],
    )
  ).rows;
  const moves = (
    await db.query<{ date: string; kind: string; carats: number; party: string | null; note: string | null }>(
      `SELECT m.movement_date::text AS date, m.kind, m.carats, p.name AS party, m.note FROM lot_movement m LEFT JOIN party p ON p.id = m.party_id
        WHERE m.lot_id = $1 AND m.voided_at IS NULL ORDER BY m.movement_date, m.id`,
      [lot.id],
    )
  ).rows;
  return {
    lot,
    purchase,
    sales,
    memos: (await listOpenMemos(db)).filter((m) => m.stockId === lot.stockId),
    dues: dues.map((d) => ({ ...d, payments: payments.filter((p) => p.dueId === d.id).map((p) => ({ ...p, amount: formatMoney(BigInt(p.amount)) })) })),
    history: moves.map((m) => ({ ...m, carats: formatCarats(BigInt(m.carats)) })),
  };
}

export type StoneCard = Awaited<ReturnType<typeof getStoneCard>>;
