import { PGlite } from '@electric-sql/pglite';
import {
  exportBackup,
  migrate,
  parseBackup,
  pgliteDb,
  restoreBackup,
  type BackupFile,
  type Db,
  type Migration,
} from '@diamond/services';

/**
 * The books live in this browser, in IndexedDB, as a real Postgres database
 * (PGlite). Nothing is sent to any server.
 */

// Every migration file is bundled into the app at build time.
const migrationFiles = import.meta.glob<string>('../../../db/migrations/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
});
export const MIGRATIONS: Migration[] = Object.entries(migrationFiles)
  .map(([path, sql]) => ({ name: path.split('/').pop()!, sql }))
  .sort((a, b) => a.name.localeCompare(b.name));

const NAME_KEY = 'diamond-books.database';
const BACKUP_KEY = 'diamond-books.last-backup';
const DEFAULT_NAME = 'diamond-books';
const LOCK_NAME = 'diamond-books.open';

/** Thrown when another tab already has the books open. */
export class BooksBusyError extends Error {
  constructor() {
    super('Diamond Books is already open in another tab');
    this.name = 'BooksBusyError';
  }
}

function currentName(): string {
  return localStorage.getItem(NAME_KEY) ?? DEFAULT_NAME;
}

/**
 * Two tabs writing to the same browser database would overwrite each other,
 * so the first tab takes a lock and keeps it until it closes.
 */
function takeTabLock(): Promise<boolean> {
  if (!navigator.locks) return Promise.resolve(true);
  return new Promise((resolve) => {
    void navigator.locks.request(LOCK_NAME, { ifAvailable: true }, (lock) => {
      resolve(lock !== null);
      // Hold the lock for the life of the tab.
      return lock ? new Promise<void>(() => {}) : undefined;
    });
  });
}

let opened: Promise<Db> | null = null;

export function openBooks(): Promise<Db> {
  opened ??= (async () => {
    if (!(await takeTabLock())) throw new BooksBusyError();
    const lite = await PGlite.create(`idb://${currentName()}`);
    const db = pgliteDb(lite);
    await migrate(db, MIGRATIONS);
    // Ask the browser not to clear this data when disk space runs low.
    void navigator.storage?.persist?.();
    return db;
  })();
  return opened;
}

/** Whether the browser has promised to keep the data. Null if it cannot say. */
export async function storageIsPersistent(): Promise<boolean | null> {
  if (!navigator.storage?.persisted) return null;
  return navigator.storage.persisted();
}

export async function requestPersistentStorage(): Promise<boolean | null> {
  if (!navigator.storage?.persist) return null;
  return navigator.storage.persist();
}

// ---------------------------------------------------------------------------
// Backup and restore
// ---------------------------------------------------------------------------

const BACKUP_EVENT = 'diamond-books:backup';

/** When the last backup was made on this device, as stored (ISO text). */
export const lastBackupStamp = (): string | null => localStorage.getItem(BACKUP_KEY);

/** Tell every part of the screen that shows the backup date to refresh. */
export function subscribeToBackups(onChange: () => void): () => void {
  window.addEventListener(BACKUP_EVENT, onChange);
  return () => window.removeEventListener(BACKUP_EVENT, onChange);
}

const two = (n: number) => String(n).padStart(2, '0');

/** Build a backup file and hand it to the browser to save. */
export async function downloadBackup(): Promise<string> {
  const db = await openBooks();
  const backup = await exportBackup(db);
  // File name in the user's own clock time, e.g. diamond-books-backup-2026-12-26-1815.json
  const at = new Date(backup.createdAt);
  const stamp = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}`;
  const fileName = `diamond-books-backup-${stamp}.json`;
  const url = URL.createObjectURL(new Blob([JSON.stringify(backup)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  localStorage.setItem(BACKUP_KEY, backup.createdAt);
  window.dispatchEvent(new Event(BACKUP_EVENT));
  return fileName;
}

export async function readBackupFile(file: File): Promise<BackupFile> {
  return parseBackup(await file.text());
}

function deleteBrowserDatabase(name: string): Promise<void> {
  return new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(`/pglite/${name}`);
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });
}

/**
 * Replace the books on this device with a backup. The backup is loaded into
 * a new database first; the current one is only dropped once that worked.
 * Reload the page afterwards.
 */
export async function restoreBooks(backup: BackupFile): Promise<void> {
  const previous = currentName();
  const next = `${DEFAULT_NAME}-${Date.now()}`;
  const fresh = pgliteDb(await PGlite.create(`idb://${next}`));
  try {
    await restoreBackup(fresh, backup, MIGRATIONS);
    await fresh.close();
  } catch (error) {
    await fresh.close().catch(() => {});
    await deleteBrowserDatabase(next);
    throw error;
  }
  localStorage.setItem(NAME_KEY, next);
  const current = await opened?.catch(() => null);
  await current?.close().catch(() => {});
  opened = null;
  await deleteBrowserDatabase(previous);
}
