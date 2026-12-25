import { divRound, type Carats, type Minor } from './units.js';

/** Cost per carat in minor units, for display. */
export function costPerCarat(cost: Minor, weight: Carats): Minor {
  if (weight <= 0n) throw new RangeError('Carats must be greater than zero');
  return divRound(cost * 100n, weight);
}

/**
 * Cost carried by a sale of `sellCarats` out of a lot (Q5).
 *
 * The lot's remaining cost is spread evenly over its remaining carats, so:
 *   - a part-sale carries cost per carat x carats sold;
 *   - the final sale carries whatever cost is left, and rounding never
 *     leaves a balance behind;
 *   - after a weight adjustment the remaining cost stays on the remaining
 *     carats.
 *
 * @param remainingCost  lot cost not yet allocated to a sale
 * @param balanceCarats  unsold carats before this sale
 * @param sellCarats     carats in this sale
 */
export function allocateCost(remainingCost: Minor, balanceCarats: Carats, sellCarats: Carats): Minor {
  if (sellCarats <= 0n) throw new RangeError('Carats sold must be greater than zero');
  if (sellCarats > balanceCarats) throw new RangeError('Cannot sell more carats than the lot has left');
  if (remainingCost < 0n) throw new RangeError('Remaining cost cannot be negative');
  return divRound(remainingCost * sellCarats, balanceCarats);
}
