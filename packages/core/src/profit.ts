import { divRound, type Bps, type Minor } from './units.js';

/**
 * Split `total` across `weights` in proportion, so the parts always add up
 * to `total` exactly. Used to share a sale's expenses across its lines by
 * sale amount. Leftover units go to the largest remainders, earliest first.
 */
export function splitByWeight(total: Minor, weights: readonly bigint[]): Minor[] {
  if (total < 0n) throw new RangeError('Total cannot be negative');
  if (weights.some((w) => w < 0n)) throw new RangeError('Weights cannot be negative');
  const sum = weights.reduce((a, b) => a + b, 0n);
  if (sum === 0n) throw new RangeError('Weights add up to zero');

  const parts = weights.map((w) => (total * w) / sum);
  const remainders = weights.map((w, i) => ({ i, r: (total * w) % sum }));
  let leftover = total - parts.reduce((a, b) => a + b, 0n);
  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of remainders) {
    if (leftover === 0n) break;
    parts[i] = parts[i]! + 1n;
    leftover -= 1n;
  }
  return parts;
}

/** Q4: brokerage is a % of sale value, or a flat amount typed on the sale. */
export type ExpenseBasis = { kind: 'PERCENT'; pctBps: Bps } | { kind: 'FLAT'; amount: Minor };

export function expenseAmount(saleAmount: Minor, basis: ExpenseBasis): Minor {
  if (basis.kind === 'FLAT') {
    if (basis.amount < 0n) throw new RangeError('Expense cannot be negative');
    return basis.amount;
  }
  if (basis.pctBps < 0n) throw new RangeError('Expense % cannot be negative');
  return divRound(saleAmount * basis.pctBps, 10_000n);
}

export interface ProfitInput {
  saleAmount: Minor;
  costAllocated: Minor;
  brokerage?: Minor;
  shipping?: Minor;
  staffCommission?: Minor;
}

export interface ProfitResult {
  netProfit: Minor;
  /** Net profit as a % of cost, in basis points. Null when cost is zero. */
  netProfitPctBps: Bps | null;
}

/**
 * Net profit for one sale line. Every amount must already be in the same
 * currency: INR once FX is locked, or USD when both sides are USD.
 */
export function netProfit(input: ProfitInput): ProfitResult {
  const { saleAmount, costAllocated, brokerage = 0n, shipping = 0n, staffCommission = 0n } = input;
  const profit = saleAmount - costAllocated - brokerage - shipping - staffCommission;
  return {
    netProfit: profit,
    netProfitPctBps: costAllocated === 0n ? null : divRound(profit * 10_000n, costAllocated),
  };
}
