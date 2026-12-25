import { nextStockIds } from '@diamond/core';
import { z } from 'zod';
import type { Db, Queryable } from './db.js';
import { conflict, parseBody } from './errors.js';

const STOCK_ID_KEY = 'stock_id';

const counterInput = z.object({
  prefix: z.string().trim().max(10),
  next: z.number().int().min(1),
});

export interface StockIdCounter {
  prefix: string;
  next: number;
}

export async function getStockIdCounter(db: Queryable): Promise<StockIdCounter | null> {
  const result = await db.query<{ value: StockIdCounter }>('SELECT value FROM setting WHERE key = $1', [STOCK_ID_KEY]);
  return result.rows[0]?.value ?? null;
}

export async function setStockIdCounter(db: Db, body: unknown): Promise<StockIdCounter> {
  const counter = parseBody(counterInput, body);
  await db.query(
    `INSERT INTO setting (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [STOCK_ID_KEY, JSON.stringify(counter)],
  );
  return counter;
}

/**
 * Take the next `count` Stock IDs and move the counter on. Call inside a
 * transaction: the row lock keeps two saves from getting the same numbers,
 * and a rolled-back save gives its numbers back.
 */
export async function reserveStockIds(tx: Queryable, count: number): Promise<string[]> {
  if (count === 0) return [];
  const result = await tx.query<{ value: StockIdCounter }>('SELECT value FROM setting WHERE key = $1 FOR UPDATE', [
    STOCK_ID_KEY,
  ]);
  const counter = result.rows[0]?.value;
  if (!counter) throw conflict('Set the Stock ID prefix and starting number before saving a purchase');
  const ids = nextStockIds(counter.prefix, counter.next, count);
  await tx.query('UPDATE setting SET value = $2::jsonb, updated_at = now() WHERE key = $1', [
    STOCK_ID_KEY,
    JSON.stringify({ prefix: counter.prefix, next: counter.next + count }),
  ]);
  return ids;
}
