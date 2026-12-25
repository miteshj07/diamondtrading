import type { Minor } from './units.js';

const DAY_MS = 86_400_000;

function parseDate(iso: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new SyntaxError(`Not a date (YYYY-MM-DD): "${iso}"`);
  const ms = Date.parse(iso + 'T00:00:00Z');
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== iso) {
    throw new RangeError(`Not a real date: "${iso}"`);
  }
  return ms;
}

const toIso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** "CASH" means due the same day; otherwise a whole number of credit days. */
export function parseDueDays(input: string | number): number {
  if (typeof input === 'string' && input.trim().toUpperCase() === 'CASH') return 0;
  const days = typeof input === 'number' ? input : Number(input.trim());
  if (!Number.isInteger(days) || days < 0) throw new RangeError(`Due days must be CASH or a whole number: "${input}"`);
  return days;
}

/** Due date = deal date + due days. Dates are plain YYYY-MM-DD strings. */
export function dueDate(dealDate: string, dueDays: number): string {
  if (!Number.isInteger(dueDays) || dueDays < 0) throw new RangeError('Due days must be a whole number');
  return toIso(parseDate(dealDate) + dueDays * DAY_MS);
}

/** Monday-to-Sunday week containing `today`, for the "Due this week" view. */
export function weekRange(today: string): { from: string; to: string } {
  const ms = parseDate(today);
  const sinceMonday = (new Date(ms).getUTCDay() + 6) % 7;
  const monday = ms - sinceMonday * DAY_MS;
  return { from: toIso(monday), to: toIso(monday + 6 * DAY_MS) };
}

export interface OpenDue {
  id: number;
  /** Amount still unpaid, in the due's currency. */
  pending: Minor;
  dueDate: string;
}

export interface AllocationPlan {
  allocations: { dueId: number; amount: Minor }[];
  /** What is left over: an advance on the party's account. */
  unallocated: Minor;
}

/**
 * Q7: spread a payment over a party's open dues, oldest due date first.
 * This is only the proposal shown to the user, who can change the split.
 */
export function autoAllocate(amount: Minor, openDues: readonly OpenDue[]): AllocationPlan {
  if (amount <= 0n) throw new RangeError('Payment amount must be greater than zero');
  const ordered = [...openDues]
    .filter((d) => d.pending > 0n)
    .sort((a, b) => (a.dueDate === b.dueDate ? a.id - b.id : a.dueDate < b.dueDate ? -1 : 1));

  let left = amount;
  const allocations: AllocationPlan['allocations'] = [];
  for (const due of ordered) {
    if (left === 0n) break;
    const take = left < due.pending ? left : due.pending;
    allocations.push({ dueId: due.id, amount: take });
    left -= take;
  }
  return { allocations, unallocated: left };
}
