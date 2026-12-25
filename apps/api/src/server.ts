import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from './app.js';
import { pgliteDb, type Db } from '@diamond/services';
import { pgDb } from './db.js';
import { migrateFromDisk } from './migrate.js';

/**
 * Start the API.
 *
 *   DATABASE_URL  Postgres connection string. Without it the app keeps its
 *                 data in a local PGlite folder (PGLITE_DIR, default
 *                 ./.data/pglite), which needs no database server.
 *   PORT          default 3000
 *   HOST          default 127.0.0.1. There is no login yet: do not expose
 *                 this beyond localhost.
 */
function openDb(): Db {
  const url = process.env.DATABASE_URL;
  if (url) return pgDb(url);
  const dir = process.env.PGLITE_DIR ?? './.data/pglite';
  mkdirSync(dir, { recursive: true });
  return pgliteDb(new PGlite(dir));
}

const db = openDb();
const applied = await migrateFromDisk(db);
if (applied.length > 0) console.log(`Applied migrations: ${applied.join(', ')}`);

const app = buildApp(db);
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
await app.listen({ port, host });
console.log(`API listening on http://${host}:${port}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    await app.close();
    await db.close();
    process.exit(0);
  });
}
