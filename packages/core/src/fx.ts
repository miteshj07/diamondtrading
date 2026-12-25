import { usdToInr } from './pricing.js';
import { defaultRules, type Rules } from './rules.js';
import { divRound, type Minor, type Rate } from './units.js';

/** One settlement of USD at a known rate. */
export interface RatedPart {
  usd: Minor;
  rate: Rate;
}

/** Amount-weighted average rate over several settlements. */
export function weightedRate(parts: readonly RatedPart[]): Rate {
  const totalUsd = parts.reduce((a, p) => a + p.usd, 0n);
  if (totalUsd <= 0n) throw new RangeError('No USD amount to average over');
  const weighted = parts.reduce((a, p) => a + p.usd * p.rate, 0n);
  return divRound(weighted, totalUsd);
}

export type InrValue = { status: 'PENDING' } | { status: 'LOCKED'; inr: Minor; rate: Rate };

/**
 * INR value of a USD amount.
 *
 * It stays PENDING until rated settlements cover the whole amount. Once they
 * do, the INR value is the sum of each settlement at its own rate, and the
 * reported rate is the amount-weighted average.
 */
export function inrValueOf(usd: Minor, parts: readonly RatedPart[], rules: Rules = defaultRules): InrValue {
  if (usd <= 0n) throw new RangeError('USD amount must be greater than zero');
  const settled = parts.reduce((a, p) => a + p.usd, 0n);
  if (settled > usd) throw new RangeError('Settlements exceed the USD amount');
  if (settled < usd) return { status: 'PENDING' };
  const inr = parts.reduce((a, p) => a + usdToInr(p.usd, p.rate, rules), 0n);
  return { status: 'LOCKED', inr, rate: weightedRate(parts) };
}
