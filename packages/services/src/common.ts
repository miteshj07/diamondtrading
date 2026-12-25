import { dueDate } from '@diamond/core';
import { z } from 'zod';
import type { Queryable } from './db.js';
import { badRequest, conflict } from './errors.js';

export const textInput = z.string().trim().min(1);
export const decimalInput = z.string().trim().min(1);
export const idInput = z.number().int().positive();
export const dateInput = z.string().refine((d) => {
  try {
    return dueDate(d, 0) === d;
  } catch {
    return false;
  }
}, 'Choose a real date');
export const reasonInput = z.string().trim().min(1, 'Type a reason');

export function shiftDate(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

type Value = string | number | bigint | boolean | null | undefined;

/** Insert one row. Table and column names come from code, never from input. */
export async function insert(tx: Queryable, table: string, row: Record<string, Value>): Promise<number> {
  const columns = Object.keys(row);
  const values = Object.values(row).map((v) => (typeof v === 'bigint' ? v.toString() : (v ?? null)));
  const places = columns.map((_, i) => `$${i + 1}`).join(', ');
  const result = await tx.query<{ id: number }>(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${places}) RETURNING id::int AS id`, values);
  return result.rows[0]!.id;
}

export async function audit(
  tx: Queryable,
  table: string,
  id: number,
  action: 'CREATE' | 'UPDATE' | 'VOID' | 'UNLOCK',
  change: { reason?: string | null; before?: unknown; after?: unknown } = {},
): Promise<void> {
  const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
  await tx.query(
    `INSERT INTO audit_log (table_name, record_id, action, reason, before, after) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`,
    [table, id, action, change.reason ?? null, json(change.before), json(change.after)],
  );
}

const CLOSED_KEY = 'closed_until';

export async function getClosedUntil(db: Queryable): Promise<string | null> {
  return (await db.query<{ value: string }>('SELECT value FROM setting WHERE key = $1', [CLOSED_KEY])).rows[0]?.value ?? null;
}

/** A closed financial year is read-only: nothing dated in it can change. */
export async function assertOpen(tx: Queryable, ...dates: string[]): Promise<void> {
  const closed = await getClosedUntil(tx);
  if (closed && dates.some((d) => d <= closed)) {
    throw conflict(`The books are closed up to ${closed}. Use a later date, or reopen the year in Settings.`);
  }
}

export async function requireParty(tx: Queryable, id: number, field: string): Promise<void> {
  const found = await tx.query('SELECT 1 FROM party WHERE id = $1 AND voided_at IS NULL', [id]);
  if (found.rows.length === 0) throw badRequest('Some fields are missing or invalid', [`${field}: no such party`]);
}
