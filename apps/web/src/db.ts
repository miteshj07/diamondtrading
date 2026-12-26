import { AppError, type Db, type Queryable } from '@diamond/services';
import type { Reply, Request } from './db.worker.js';

type Ask = Request extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;

/** Start the database's own thread (`db.worker.ts`) and a way to ask it things. */
function startWorker() {
  const worker = new Worker(new URL('./db.worker.ts', import.meta.url), { type: 'module' });
  const waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
  let last = 0;
  let dead: Error | null = null;
  const fail = (error: Error) => {
    dead = error;
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
  };
  worker.onerror = (event) => fail(new Error(event.message || 'The database could not be loaded. Check the internet connection and reload the page.'));
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    const { resolve, reject } = waiting.get(data.id) ?? {};
    waiting.delete(data.id);
    if (data.error) reject?.(data.error.status ? new AppError(data.error.status, data.error.message) : new Error(data.error.message));
    else resolve?.(data.value as never);
  };
  const ask = <T>(request: Ask): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (dead) return reject(dead);
      const id = ++last;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ ...request, id });
    });
  const stop = () => {
    worker.terminate();
    fail(new Error('The books are closed. Reload the page.'));
  };
  return { ask, stop };
}

/** Open a database: in memory, or kept in the browser under an `idb://` name. */
export async function openDb(dataDir?: string): Promise<Db> {
  const { ask, stop } = startWorker();
  const on = (tx?: number): Queryable => ({
    query: (sql, params) => ask({ op: 'query', sql, params, tx }),
    exec: (sql) => ask({ op: 'exec', sql, tx }),
  });
  try {
    await ask({ op: 'open', dataDir });
  } catch (error) {
    stop();
    throw error;
  }
  return {
    ...on(),
    transaction: async (fn) => {
      const tx = await ask<number>({ op: 'begin' });
      let result;
      try {
        result = await fn(on(tx));
      } catch (error) {
        await ask({ op: 'end', tx, commit: false });
        throw error;
      }
      await ask({ op: 'end', tx, commit: true });
      return result;
    },
    close: async () => {
      await ask({ op: 'close' }).finally(stop);
    },
  };
}

/** What to send when the books will not open. It holds nothing from the books. */
export async function failureDetails(message: string): Promise<string> {
  const { ask, stop } = startWorker();
  const found = await ask<string[]>({ op: 'diagnose' }).catch((error: unknown) => [`Test: ${String(error)}`]);
  stop();
  const memory = (navigator as { deviceMemory?: number }).deviceMemory;
  return [
    `Diamond Books: ${message}`,
    `Browser: ${navigator.userAgent}`,
    `Computer memory: ${memory ? `about ${memory} GB` : 'not known'}`,
    ...found,
  ].join('\n');
}
