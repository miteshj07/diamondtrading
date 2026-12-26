import { PGlite } from '@electric-sql/pglite';
import { AppError, pgliteDb, type Db, type Queryable } from '@diamond/services';

/**
 * The database runs here, off the page's own thread. Chrome before 115 refuses
 * to load Postgres's libraries on the page thread, and Windows 7 stops at 109.
 * `db.ts` is the page's side of this.
 *
 * The page's Content-Security-Policy does not apply here, so this file must only
 * answer database requests: never fetch, import or run anything it is sent.
 */

export type Request = { id: number } & (
  | { op: 'open'; dataDir?: string }
  | { op: 'query'; sql: string; params?: unknown[]; tx?: number }
  | { op: 'exec'; sql: string; tx?: number }
  | { op: 'begin' }
  | { op: 'end'; tx: number; commit: boolean }
  | { op: 'close' }
  | { op: 'diagnose' }
);
export type Reply = { id: number; value?: unknown; error?: { message: string; status?: number } };

// Postgres sets aside 128 MB for its cache by default. One trader's books do
// not need it, and an old laptop may not have it.
const start = (dataDir?: string, debug?: 1): Promise<PGlite> =>
  new Promise((resolve, reject) => {
    // If its files do not download, PGlite waits for ever and the reason only
    // shows up as an unhandled rejection.
    addEventListener('unhandledrejection', (event) => reject(event.reason), { once: true });
    PGlite.create({
      dataDir,
      debug,
      initDbStartParams: ['--set', 'shared_buffers=16MB', '--set', 'max_connections=5'],
      startParams: [...PGlite.defaultStartParams, '-c', 'shared_buffers=16MB', '-c', 'max_connections=5'],
    }).then(resolve, reject);
  });

/**
 * PGlite prints the real reason for a failed start only in debug mode, so this
 * starts an empty database in memory and listens. It reads nothing from the books.
 */
async function diagnose(): Promise<string[]> {
  const heard: string[] = [];
  console.log = console.error = (...parts: unknown[]) => void heard.push(parts.map(String).join(' '));
  let result = 'an empty test database opened';
  try {
    await (await start(undefined, 1)).close();
  } catch (error) {
    result = `an empty test database failed too: ${String(error)}`;
  }
  return [`Test: ${result}`, ...heard.filter((line) => /FATAL|PANIC|ERROR|out of memory/i.test(line)).slice(-8).map((line) => line.slice(0, 300))];
}

let db: Db;
/** Transactions the page has open, by the id of the request that began them. */
const open = new Map<number, { tx: Queryable; end: (commit: boolean) => void; done: Promise<void> }>();

function begin(id: number): Promise<number> {
  return new Promise((begun, failed) => {
    const done = db.transaction(
      (tx) =>
        new Promise<void>((resolve, reject) => {
          open.set(id, { tx, done, end: (commit) => (commit ? resolve() : reject(new Error('rolled back'))) });
          begun(id);
        }),
    );
    done.catch(failed);
  });
}

function inside(tx: number | undefined): Queryable {
  if (tx === undefined) return db;
  const found = open.get(tx);
  if (!found) throw new Error('This save has already ended');
  return found.tx;
}

async function answer(request: Request): Promise<unknown> {
  switch (request.op) {
    case 'open':
      db = pgliteDb(await start(request.dataDir));
      return;
    case 'query':
      return inside(request.tx).query(request.sql, request.params);
    case 'exec':
      return inside(request.tx).exec(request.sql);
    case 'begin':
      return begin(request.id);
    case 'end': {
      const { end, done } = open.get(request.tx)!;
      open.delete(request.tx);
      end(request.commit);
      // On commit this waits until the browser has stored it. See pgliteDb.
      return request.commit ? done : done.catch(() => {});
    }
    case 'close':
      return db.close();
    case 'diagnose':
      return diagnose();
  }
}

addEventListener('message', ({ data }: MessageEvent<Request>) => {
  answer(data).then(
    (value) => postMessage({ id: data.id, value } satisfies Reply),
    (error: unknown) =>
      postMessage({
        id: data.id,
        error: { message: error instanceof Error ? error.message : String(error), status: error instanceof AppError ? error.status : undefined },
      } satisfies Reply),
  );
});
