import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import {
  createParty,
  createPurchase,
  exportBackup,
  getStockIdCounter,
  listStock,
  migrate,
  parseBackup,
  pgliteDb,
  restoreBackup,
  setStockIdCounter,
  type Db,
  type Migration,
} from '../src/index.js';

const MIGRATIONS: Migration[] = [
  { name: '001_init.sql', sql: readFileSync(fileURLToPath(new URL('../../../db/migrations/001_init.sql', import.meta.url)), 'utf8') },
];

const stone = {
  kind: 'CERTIFIED',
  carats: '1.02',
  lab: 'GIA',
  reportNo: '2141438169',
  tablePct: '57',
  pricing: { mode: 'RAP', rap: '5400', discountPct: '-35', termsPct: '-2' },
};

async function freshDb(): Promise<Db> {
  return pgliteDb(new PGlite());
}

async function booksWithData(): Promise<Db> {
  const db = await freshDb();
  await migrate(db, MIGRATIONS);
  await setStockIdCounter(db, { prefix: 'RI', next: 3122 });
  const supplier = await createParty(db, { name: 'Shree Gems', phone: '98250 00000' });
  await createPurchase(db, {
    purchaseDate: '2026-12-25', supplierId: supplier.id, settlementCurrency: 'INR', bankRate: '83.25', dueDays: 7,
    lines: [stone, { kind: 'PARCEL', carats: '12.35', pcs: 40, pricing: { mode: 'FLAT_INR', ratePerCarat: '48500', termsPct: '-4' } }],
  });
  await createPurchase(db, {
    purchaseDate: '2026-12-26', supplierId: supplier.id, settlementCurrency: 'USD', dueDays: 'CASH', lines: [stone],
  });
  // a huge amount, to prove no precision is lost on the way through the file
  await db.query(`UPDATE lot SET cost_inr = 9007199254740993 WHERE stock_id = 'RI 3123'`);
  return db;
}

/** Everything in the database, as text, in a stable order. */
async function fingerprint(db: Db): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const tables = await db.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
  );
  for (const { name } of tables.rows) {
    const r = await db.query<{ rows: string }>(
      `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text), '[]'::jsonb)::text AS rows FROM "${name}" t`,
    );
    out[name] = r.rows[0]!.rows;
  }
  return out;
}

// Each case starts several in-memory databases, so allow more than the default 5 s.
describe('backup and restore', { timeout: 60_000 }, () => {
  it('restores every row, view and counter exactly', async () => {
    const original = await booksWithData();
    const file = JSON.stringify(await exportBackup(original, new Date('2026-12-26T10:00:00Z')));

    const backup = parseBackup(file);
    expect(backup.createdAt).toBe('2026-12-26T10:00:00.000Z');
    expect(backup.migrations).toEqual(['001_init.sql']);
    expect(backup.counts).toMatchObject({ party: 1, purchase: 2, lot: 3, lot_movement: 3, due: 2, audit_log: 3, setting: 1 });

    const restored = await freshDb();
    await restoreBackup(restored, backup, MIGRATIONS);

    const before = await fingerprint(original);
    const after = await fingerprint(restored);
    expect(Object.keys(after)).toEqual(Object.keys(before));
    // schema_migration differs only in applied_at, so compare the names there
    delete before.schema_migration;
    delete after.schema_migration;
    expect(after).toEqual(before);
    expect(after.lot).toContain('9007199254740993');
    expect(await getStockIdCounter(restored)).toEqual({ prefix: 'RI', next: 3125 });
  });

  it('carries on numbering and keeps the database guards working after a restore', async () => {
    const backup = parseBackup(JSON.stringify(await exportBackup(await booksWithData())));
    const restored = await freshDb();
    await restoreBackup(restored, backup, MIGRATIONS);

    const saved = await createPurchase(restored, {
      purchaseDate: '2026-12-27', supplierId: 1, settlementCurrency: 'INR', bankRate: '83.25', dueDays: 0, lines: [stone],
    });
    expect(saved.id).toBe(3);
    expect(saved.lots[0]).toMatchObject({ id: 4, stockId: 'RI 3125', status: 'AVAILABLE' });
    expect((await listStock(restored)).map((l) => l.stockId)).toEqual(['RI 3122', 'RI 3123', 'RI 3124', 'RI 3125']);
    // the purchase movement was written by the trigger exactly once per lot
    const movements = await restored.query<{ n: number }>(`SELECT count(*)::int AS n FROM lot_movement`);
    expect(movements.rows[0]!.n).toBe(4);
    // and the stock guard still refuses to oversell
    await restored.query(`INSERT INTO sale (sale_date, buyer_id, sale_type, currency, due_date) VALUES ('2026-12-27', 1, 'LOCAL', 'INR', '2026-12-27')`);
    await restored.query(`INSERT INTO sale_line (sale_id, lot_id, carats, pricing_mode, rate_per_carat, price_per_carat, amount) VALUES (1, 4, 102, 'FLAT_INR', 1, 1, 1)`);
    await expect(
      restored.query(`INSERT INTO lot_movement (lot_id, movement_date, kind, carats, sale_line_id) VALUES (4, '2026-12-27', 'SALE_OUT', 103, 1)`),
    ).rejects.toThrow(/carats/);
  });

  it('refuses files that are not a usable backup', async () => {
    expect(() => parseBackup('not json')).toThrow(/not valid JSON/);
    expect(() => parseBackup('{"format":"something-else"}')).toThrow(/not a Diamond Books backup/);
    expect(() => parseBackup('[]')).toThrow(/not a Diamond Books backup/);

    const backup = await exportBackup(await booksWithData());
    expect(() => parseBackup(JSON.stringify({ ...backup, version: 2 }))).toThrow(/newer version/);

    // made on a schema this app does not have
    await expect(restoreBackup(await freshDb(), { ...backup, migrations: ['001_init.sql', '999_future.sql'] }, MIGRATIONS)).rejects.toThrow(/newer version/);
    // a table name that is not one of ours never reaches the SQL
    await expect(
      restoreBackup(await freshDb(), { ...backup, tables: { ...backup.tables, 'party"; DROP TABLE lot; --': '[]' } }, MIGRATIONS),
    ).rejects.toThrow(/does not know/);
    // never on top of existing data
    await expect(restoreBackup(await booksWithData(), backup, MIGRATIONS)).rejects.toThrow(/empty database/);
  });
});
