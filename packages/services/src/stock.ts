import { formatCarats } from '@diamond/core';
import type { Queryable } from './db.js';
import { badRequest, notFound } from './errors.js';
import { LOT_COLUMNS, toLotView, type LotView } from './purchases.js';

const STATUSES = ['AVAILABLE', 'ON_MEMO', 'PARTIAL_LEFT', 'SOLD', 'RETURNED'] as const;
export type LotStatus = (typeof STATUSES)[number];

export interface StockFilter {
  status?: string;
  /** Matches Stock ID, report number or specs, e.g. "round f vs1". */
  search?: string;
}

interface BalanceRow {
  unsold_carats: number;
  on_memo_carats: number;
  on_hand_carats: number;
}

export type StockRow = LotView & {
  unsoldCarats: string;
  onMemoCarats: string;
  onHandCarats: string;
};

function toStockRow(row: unknown): StockRow {
  const b = row as BalanceRow;
  return {
    ...toLotView(row),
    unsoldCarats: formatCarats(BigInt(b.unsold_carats)),
    onMemoCarats: formatCarats(BigInt(b.on_memo_carats)),
    onHandCarats: formatCarats(BigInt(b.on_hand_carats)),
  };
}

const SELECT_STOCK = `
  SELECT ${LOT_COLUMNS}, b.unsold_carats, b.on_memo_carats, b.on_hand_carats
    FROM lot l JOIN v_lot_balance b ON b.lot_id = l.id
   WHERE l.voided_at IS NULL`;

/** Internal stock list. It includes cost, so it is not the broker-safe export. */
export async function listStock(db: Queryable, filter: StockFilter = {}): Promise<StockRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter.status) {
    const status = filter.status.toUpperCase();
    if (!(STATUSES as readonly string[]).includes(status)) {
      throw badRequest(`status must be one of ${STATUSES.join(', ')}`);
    }
    params.push(status);
    where.push(`b.status = $${params.length}`);
  }
  if (filter.search?.trim()) {
    // Every word has to match somewhere, and % or _ are ordinary characters.
    for (const word of filter.search.trim().toLowerCase().split(/\s+/)) {
      params.push(`%${word.replace(/[\\%_]/g, '\\$&')}%`);
      where.push(`lower(concat_ws(' ', l.stock_id, l.report_no, l.shape, l.color, l.clarity, l.lab)) LIKE $${params.length}`);
    }
  }
  const sql = SELECT_STOCK + where.map((w) => ` AND ${w}`).join('') + ' ORDER BY l.id';
  return (await db.query(sql, params)).rows.map(toStockRow);
}

export async function getStock(db: Queryable, stockId: string): Promise<StockRow> {
  const row = (await db.query(SELECT_STOCK + ' AND lower(l.stock_id) = lower($1)', [stockId.trim()])).rows[0];
  if (!row) throw notFound(`Stock ID ${stockId} not found`);
  return toStockRow(row);
}
