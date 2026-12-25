/** Stock IDs are a prefix plus a running number, e.g. "RI 3122". */
export function formatStockId(prefix: string, n: number): string {
  if (!Number.isInteger(n) || n < 0) throw new RangeError('Stock number must be a whole number');
  const p = prefix.trim();
  return p === '' ? String(n) : `${p} ${n}`;
}

/** The next `count` Stock IDs in sequence, for a deal with several stones. */
export function nextStockIds(prefix: string, next: number, count: number): string[] {
  if (!Number.isInteger(count) || count < 1) throw new RangeError('Count must be at least 1');
  return Array.from({ length: count }, (_, i) => formatStockId(prefix, next + i));
}
