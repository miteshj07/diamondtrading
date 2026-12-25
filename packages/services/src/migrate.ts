import type { Db } from './db.js';

export interface Migration {
  /** File name, e.g. "001_init.sql". Migrations run in name order. */
  name: string;
  sql: string;
}

/**
 * Apply every migration that has not run yet, in name order. Each one runs
 * in its own transaction. Returns the names applied.
 *
 * The caller supplies the SQL: the API reads the files from disk, and the
 * browser app has them bundled in.
 */
export async function migrate(db: Db, migrations: readonly Migration[]): Promise<string[]> {
  await db.exec(
    `CREATE TABLE IF NOT EXISTS schema_migration (
       name text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     )`,
  );
  const done = new Set((await db.query<{ name: string }>('SELECT name FROM schema_migration')).rows.map((r) => r.name));
  const pending = [...migrations].sort((a, b) => a.name.localeCompare(b.name)).filter((m) => !done.has(m.name));

  for (const migration of pending) {
    await db.transaction(async (tx) => {
      await tx.exec(migration.sql);
      await tx.query('INSERT INTO schema_migration (name) VALUES ($1)', [migration.name]);
    });
  }
  return pending.map((m) => m.name);
}
