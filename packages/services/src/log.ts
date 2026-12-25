import type { Queryable } from './db.js';

export interface LogEntry {
  id: number;
  at: string;
  what: string;
  action: 'CREATE' | 'UPDATE' | 'VOID' | 'UNLOCK';
  reason: string | null;
  /** The values before and after, as JSON text. */
  before: string | null;
  after: string | null;
}

/** What was entered, changed and voided, latest first. */
export async function listLog(db: Queryable, limit = 200): Promise<LogEntry[]> {
  return (
    await db.query<LogEntry>(
      `SELECT a.id::int AS id, a.at::text AS at, a.action, a.reason, jsonb_pretty(a.before) AS before, jsonb_pretty(a.after) AS after,
              CASE a.table_name
                WHEN 'purchase' THEN 'Purchase from ' || (SELECT s.name FROM purchase p JOIN party s ON s.id = p.supplier_id WHERE p.id = a.record_id)
                WHEN 'sale' THEN 'Sale to ' || (SELECT s.name FROM sale p JOIN party s ON s.id = p.buyer_id WHERE p.id = a.record_id)
                WHEN 'sale_line' THEN 'Return of ' || (SELECT l.stock_id FROM sale_line sl JOIN lot l ON l.id = sl.lot_id WHERE sl.id = a.record_id)
                WHEN 'payment' THEN 'Payment, ' || (SELECT s.name FROM payment p JOIN party s ON s.id = p.party_id WHERE p.id = a.record_id)
                WHEN 'lot' THEN (SELECT stock_id FROM lot WHERE id = a.record_id)
                WHEN 'memo' THEN 'Memo to ' || (SELECT s.name FROM memo p JOIN party s ON s.id = p.party_id WHERE p.id = a.record_id)
                WHEN 'memo_line' THEN 'Memo of ' || (SELECT l.stock_id FROM memo_line m JOIN lot l ON l.id = m.lot_id WHERE m.id = a.record_id)
                WHEN 'account' THEN 'Book ' || (SELECT name FROM account WHERE id = a.record_id)
                WHEN 'party' THEN 'Party ' || (SELECT name FROM party WHERE id = a.record_id)
                WHEN 'book_entry' THEN 'Cash or bank entry'
                WHEN 'fx_conversion' THEN 'Dollar conversion'
                WHEN 'setting' THEN 'Year closing'
                ELSE a.table_name
              END AS what
         FROM audit_log a ORDER BY a.id DESC LIMIT $1`,
      [limit],
    )
  ).rows;
}
