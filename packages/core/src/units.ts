/**
 * Units and exact arithmetic.
 *
 * Nothing in this package uses floating point. Every quantity is a bigint in
 * its smallest unit:
 *
 *   Minor   money in cents (USD) or paise (INR)
 *   Carats  hundredths of a carat          1.02 ct  -> 102n
 *   Bps     hundredths of a percent        -35.5 %  -> -3550n
 *   Rate    INR per USD x 10,000           83.25    -> 832500n
 */

export type Minor = bigint;
export type Carats = bigint;
export type Bps = bigint;
export type Rate = bigint;

export const MONEY_DECIMALS = 2;
export const CARAT_DECIMALS = 2;
export const PCT_DECIMALS = 2;
export const RATE_DECIMALS = 4;

/** Integer division rounded half away from zero. */
export function divRound(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new RangeError('Division by zero');
  let n = numerator;
  let d = denominator;
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const negative = n < 0n;
  const abs = negative ? -n : n;
  const q = (2n * abs + d) / (2n * d);
  return negative ? -q : q;
}

/**
 * Parse a decimal string into a scaled integer.
 * Commas count only as thousands or lakh grouping, so "1,5" is an error and
 * not 15. More decimals than `decimals` is an error, never a silent rounding.
 */
export function toScaled(text: string, decimals: number): bigint {
  const typed = text.trim();
  const grouped = /^[+-]?\d{1,3}(,\d{2,3})*,\d{3}(\.\d*)?$/.test(typed);
  const cleaned = grouped ? typed.replaceAll(',', '') : typed;
  const match = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(cleaned);
  if (!match || (match[2] === '' && (match[3] ?? '') === '')) {
    throw new SyntaxError(`Not a number: "${text}"`);
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const whole = match[2] === '' ? '0' : match[2]!;
  const fraction = match[3] ?? '';
  if (fraction.length > decimals) {
    throw new RangeError(`"${text}" has more than ${decimals} decimal places`);
  }
  return sign * BigInt(whole + fraction.padEnd(decimals, '0'));
}

/** Format a scaled integer back into a plain decimal string. */
export function formatScaled(value: bigint, decimals: number): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = decimals > 0 ? '.' + digits.slice(digits.length - decimals) : '';
  return (negative ? '-' : '') + whole + fraction;
}

export const money = (text: string): Minor => toScaled(text, MONEY_DECIMALS);
export const carats = (text: string): Carats => toScaled(text, CARAT_DECIMALS);
export const pct = (text: string): Bps => toScaled(text, PCT_DECIMALS);
export const rate = (text: string): Rate => toScaled(text, RATE_DECIMALS);

export const formatMoney = (value: Minor): string => formatScaled(value, MONEY_DECIMALS);
export const formatCarats = (value: Carats): string => formatScaled(value, CARAT_DECIMALS);
export const formatPct = (value: Bps): string => formatScaled(value, PCT_DECIMALS);
export const formatRate = (value: Rate): string => formatScaled(value, RATE_DECIMALS);
