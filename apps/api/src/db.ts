import type { Db, Queryable } from '@diamond/services';
import pg from 'pg';

/** Database adapter for a hosted Postgres server, through node-postgres. */
export function pgDb(connectionString: string): Db {
  const pool = new pg.Pool({ connectionString });
  const wrap = (runner: pg.Pool | pg.PoolClient): Queryable => ({
    query: async <T>(sql: string, params?: unknown[]) => {
      const result = await runner.query(sql, params as never[]);
      return { rows: result.rows as T[] };
    },
    exec: async (sql) => {
      await runner.query(sql);
    },
  });
  return {
    ...wrap(pool),
    transaction: async <T>(fn: (tx: Queryable) => Promise<T>) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(wrap(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}
