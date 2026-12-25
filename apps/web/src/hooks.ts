import { useMemo, useSyncExternalStore } from 'react';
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
