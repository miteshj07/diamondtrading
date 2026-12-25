import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { lastBackupStamp, subscribeToBackups } from './books.js';

/** When the last backup was made on this device. Updates everywhere at once. */
export function useLastBackup(): Date | null {
  const stamp = useSyncExternalStore(subscribeToBackups, lastBackupStamp);
  return useMemo(() => {
    if (!stamp) return null;
    const date = new Date(stamp);
    return Number.isNaN(date.getTime()) ? null : date;
  }, [stamp]);
}

/** Read something from the books. `reload` reads it again after a change. */
export function useData<T>(read: () => Promise<T>, deps: readonly unknown[]): { data: T | null; error: unknown; reload: () => void } {
  const [state, setState] = useState<{ data: T | null; error: unknown }>({ data: null, error: null });
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let live = true;
    read().then(
      (data) => live && setState({ data, error: null }),
      (error) => live && setState((s) => ({ ...s, error })),
    );
    return () => {
      live = false;
    };
  }, [...deps, turn]);
  return { ...state, reload: useCallback(() => setTurn((t) => t + 1), []) };
}

/** Run a change once at a time and keep what went wrong. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function run(change: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await change();
      return true;
    } catch (problem) {
      setError(problem);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { run, busy, error, setError };
}
