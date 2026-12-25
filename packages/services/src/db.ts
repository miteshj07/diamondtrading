import type { PGlite } from '@electric-sql/pglite';
import { AppError } from './errors.js';

/**
 * The small database surface the services use. It has two adapters:
 *   - PGlite (below): Postgres compiled to WebAssembly. This is what the
 *     browser app runs on, and what the tests use.
 *   - node-postgres (in apps/api): for a hosted Postgres server.
 *
 * Conventions for every query in this app:
 *   - ids are selected as ::int, money and other bigints as ::text,
 *     dates as ::text (YYYY-MM-DD), so both adapters return the same shapes;
 *   - jsonb parameters are passed as JSON text with a ::jsonb cast.
 */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Run several statements with no parameters, e.g. a migration file. */
  exec(sql: string): Promise<void>;
}

export interface Db extends Queryable {
  /** Everything inside `fn` commits together or not at all. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function pgliteDb(lite: PGlite): Db {
  return {
    query: async <T>(sql: string, params?: unknown[]) => {
      const result = await lite.query<T>(sql, params as never[]);
      return { rows: result.rows };
    },
    exec: async (sql) => {
      await lite.exec(sql);
    },
    transaction: async <T>(fn: (tx: Queryable) => Promise<T>) => {
      const result = await lite.transaction(async (tx) =>
        fn({
          query: async <R>(sql: string, params?: unknown[]) => {
            const r = await tx.query<R>(sql, params as never[]);
            return { rows: r.rows };
          },
          exec: async (sql) => {
            await tx.exec(sql);
          },
        }),
      );
      // PGlite's own transaction() returns before the browser has stored the
      // commit, so closing the tab right after "saved" would lose it.
      try {
        await lite.syncToFs();
      } catch {
        throw new AppError(507, 'This was entered, but the computer could not store it. Download a backup now, free some disk space, then reload.');
      }
      return result as T;
    },
    close: () => lite.close(),
  };
}
