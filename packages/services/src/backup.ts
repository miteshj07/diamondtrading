import type { Db, Queryable } from './db.js';
import { badRequest, conflict } from './errors.js';
import { migrate, type Migration } from './migrate.js';

/**
 * A logical backup: every row of every table, as text.
 *
 * It does not depend on the database engine's file format, so a backup made
 * today can be restored by a later version of the app. Each table's rows are
 * kept as the JSON text Postgres produced and are handed straight back to
 * Postgres on restore, so no number ever passes through JavaScript floats.
 *
 * Restore uses `session_replication_role`, which needs a superuser. That is
 * always the case for the in-browser database. A hosted Postgres should use
 * its own backup tools instead.
 */
export interface BackupFile {
  format: 'diamond-books-backup';
  version: 1;
  createdAt: string;
  /** Migrations that had been applied when the backup was made. */
  migrations: string[];
  /** Row count per table, for showing a summary before restoring. */
  counts: Record<string, number>;
  /** Table name -> JSON array of rows, as text. */
  tables: Record<string, string>;
}

const quote = (identifier: string) => `"${identifier.replaceAll('"', '""')}"`;

async function listTables(db: Queryable): Promise<string[]> {
  const result = await db.query<{ name: string }>(
    `SELECT table_name AS name
       FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'schema_migration'
      ORDER BY table_name`,
  );
  return result.rows.map((r) => r.name);
}

export async function exportBackup(db: Db, now: Date = new Date()): Promise<BackupFile> {
  return db.transaction(async (tx) => {
    // One snapshot for the whole export.
    await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const migrations = (await tx.query<{ name: string }>('SELECT name FROM schema_migration ORDER BY name')).rows.map((r) => r.name);
    const counts: Record<string, number> = {};
    const tables: Record<string, string> = {};
    for (const table of await listTables(tx)) {
      const row = (
        await tx.query<{ n: number; rows: string }>(
          `SELECT count(*)::int AS n, coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb)::text AS rows FROM ${quote(table)} t`,
        )
      ).rows[0]!;
      counts[table] = row.n;
      tables[table] = row.rows;
    }
    return { format: 'diamond-books-backup', version: 1, createdAt: now.toISOString(), migrations, counts, tables };
  });
}

/** Check that something read from a file really is a backup. */
export function parseBackup(text: string): BackupFile {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw badRequest('That file is not a backup: it is not valid JSON');
  }
  const b = data as Partial<BackupFile> | null;
  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (
    !isRecord(b) || b.format !== 'diamond-books-backup' || !Array.isArray(b.migrations) ||
    !b.migrations.every((m) => typeof m === 'string') || !isRecord(b.tables) || !isRecord(b.counts) ||
    !Object.values(b.tables).every((t) => typeof t === 'string') || typeof b.createdAt !== 'string'
  ) {
    throw badRequest('That file is not a Diamond Books backup');
  }
  if (b.version !== 1) throw badRequest('That backup was made by a newer version of the app. Update the app, then restore.');
  return b as BackupFile;
}

const DAMAGED = 'That backup is damaged or was edited, so it was not used. Try an older backup file.';

/** Loading skips the triggers, so check here that every link leads somewhere. */
async function hasLooseEnds(tx: Queryable): Promise<boolean> {
  const links = (
    await tx.query<{ child: string; column: string; parent: string }>(
      `SELECT c.conrelid::regclass::text AS child, a.attname AS "column", c.confrelid::regclass::text AS parent
         FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
        WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace AND cardinality(c.conkey) = 1`,
    )
  ).rows;
  for (const l of links) {
    const loose = await tx.query(
      `SELECT 1 FROM ${l.child} x WHERE x.${quote(l.column)} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${l.parent} y WHERE y.id = x.${quote(l.column)}) LIMIT 1`,
    );
    if (loose.rows.length > 0) return true;
  }
  return (await tx.query('SELECT 1 FROM v_lot_balance WHERE on_hand_carats < 0 OR on_memo_carats < 0 LIMIT 1')).rows.length > 0;
}

/**
 * Load a backup into an empty database.
 *
 * The database is first brought to the schema the backup was made on, the
 * rows are loaded, and then any newer migrations run on top, so an old
 * backup is upgraded the same way live data would have been.
 */
export async function restoreBackup(db: Db, backup: BackupFile, migrations: readonly Migration[]): Promise<void> {
  const known = new Set(migrations.map((m) => m.name));
  if (backup.migrations.some((name) => !known.has(name))) {
    throw badRequest('That backup was made by a newer version of the app. Update the app, then restore.');
  }
  const existing = (await db.query<{ t: string | null }>(`SELECT to_regclass('public.schema_migration')::text AS t`)).rows[0];
  if (existing?.t) throw conflict('A backup can only be restored into an empty database');

  await migrate(db, migrations.filter((m) => backup.migrations.includes(m.name)));

  await db.transaction(async (tx) => {
    // Load rows exactly as they were: no triggers, no foreign-key ordering.
    await tx.exec('SET LOCAL session_replication_role = replica');
    const tables = await listTables(tx);
    const identity = (
      await tx.query<{ table: string; column: string }>(
        `SELECT table_name AS "table", column_name AS "column"
           FROM information_schema.columns
          WHERE table_schema = 'public' AND is_identity = 'YES'`,
      )
    ).rows;

    for (const [name, rows] of Object.entries(backup.tables)) {
      if (!tables.includes(name)) throw badRequest(`That backup has a table this app does not know: ${name}`);
      const overriding = identity.some((i) => i.table === name) ? 'OVERRIDING SYSTEM VALUE' : '';
      const loaded = await tx.query(
        `INSERT INTO ${quote(name)} ${overriding} SELECT * FROM jsonb_populate_recordset(NULL::${quote(name)}, $1::jsonb) RETURNING 1`,
        [rows],
      );
      if (loaded.rows.length !== backup.counts[name]) throw badRequest(DAMAGED);
    }
    const missing = Object.entries(backup.counts).some(([name, n]) => n > 0 && !(name in backup.tables));
    if (missing || (await hasLooseEnds(tx))) throw badRequest(DAMAGED);
    // Continue numbering after the highest restored id.
    for (const { table, column } of identity) {
      await tx.query(
        `SELECT setval(pg_get_serial_sequence($1, $2),
                       coalesce((SELECT max(${quote(column)}) FROM ${quote(table)}), 0) + 1, false)`,
        [quote(table), column],
      );
    }
  });

  await migrate(db, migrations);
}
