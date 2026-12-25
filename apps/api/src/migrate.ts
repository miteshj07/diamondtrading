import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate, type Db, type Migration } from '@diamond/services';

const DEFAULT_DIR = fileURLToPath(new URL('../../../db/migrations', import.meta.url));

/** Read the migration files from disk. */
export function loadMigrations(dir: string = DEFAULT_DIR): Migration[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(dir, name), 'utf8') }));
}

/** Apply every migration file that has not run yet. Returns the files applied. */
export const migrateFromDisk = (db: Db, dir?: string): Promise<string[]> => migrate(db, loadMigrations(dir));
