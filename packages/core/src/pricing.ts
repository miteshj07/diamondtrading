import { defaultRules, type Rules } from './rules.js';
import { divRound, type Bps, type Carats, type Minor, type Rate } from './units.js';

/**
 * How a purchase line or a sale line is priced.
 *
 * RAP   Rapaport price per carat (USD) with a signed discount and terms,
 *       e.g. 35% below Rap with 2% terms is discountBps -3500, termsBps -200.
 * FLAT  a typed rate per carat, in USD or INR, with optional terms.
 */
export type Pricing =
  | { mode: 'RAP'; rap: Minor; discountBps: Bps; termsBps: Bps }
  | { mode: 'FLAT'; ratePerCarat: Minor; termsBps: Bps };

export interface PricedLine {
  /** Price per carat in the line's currency, rounded to 2 decimals. */
  pricePerCarat: Minor;
  /** Line total in the line's currency. */
  total: Minor;
}

const HUNDRED_PCT = 10_000n; // 100% in basis points

function factor(bps: Bps, label: string): bigint {
  const f = HUNDRED_PCT + bps;
  if (f < 0n) throw new RangeError(`${label} cannot be below -100%`);
  return f;
}

/** Exact price per carat as a fraction, before any rounding. */
function exactPricePerCarat(p: Pricing, rules: Rules): { num: bigint; den: bigint } {
  if (p.mode === 'FLAT') {
    if (p.ratePerCarat < 0n) throw new RangeError('Rate per carat cannot be negative');
    return { num: p.ratePerCarat * factor(p.termsBps, 'Terms'), den: HUNDRED_PCT };
  }
  if (p.rap < 0n) throw new RangeError('Rap cannot be negative');
  if (rules.discountTermsCombine === 'additive') {
    return { num: p.rap * factor(p.discountBps + p.termsBps, 'Discount plus terms'), den: HUNDRED_PCT };
  }
  return {
    num: p.rap * factor(p.discountBps, 'Discount') * factor(p.termsBps, 'Terms'),
    den: HUNDRED_PCT * HUNDRED_PCT,
  };
}

/** Price one stone or lot. `weight` is in hundredths of a carat. */
export function priceLine(p: Pricing, weight: Carats, rules: Rules = defaultRules): PricedLine {
  if (weight <= 0n) throw new RangeError('Carats must be greater than zero');
  const { num, den } = exactPricePerCarat(p, rules);
  const pricePerCarat = divRound(num, den);
  const total = rules.roundPricePerCarat
    ? divRound(pricePerCarat * weight, 100n)
    : divRound(num * weight, den * 100n);
  return { pricePerCarat, total };
}

/** Convert USD cents to INR paise at a bank rate (INR per USD x 10,000). */
export function usdToInr(usd: Minor, bankRate: Rate, rules: Rules = defaultRules): Minor {
  if (bankRate <= 0n) throw new RangeError('Bank rate must be greater than zero');
  const paise = divRound(usd * bankRate, 10_000n);
  return rules.inrRounding === 'rupee' ? divRound(paise, 100n) * 100n : paise;
}
