/**
 * Business rules the trader still has to confirm.
 *
 * Every assumption that changes a calculated number lives in this file, so a
 * different answer means changing one place. "Q3", "Q11" and so on refer to
 * the "Questions for the trader" table in PRD v1.1.
 */

/** Q3: how Discount % and Terms % combine on a Rap-based price. */
export type CombineMode =
  /** Rap x (1 + D) x (1 + T): terms taken off the discounted price. */
  | 'compound'
  /** Rap x (1 + D + T): the two percentages are added first. */
  | 'additive';

/** Q11: how INR totals are rounded. */
export type InrRounding = 'rupee' | 'paise';

export interface Rules {
  discountTermsCombine: CombineMode;
  /**
   * Q11: round the per-carat price to 2 decimals before multiplying by
   * carats (true), or carry full precision and round only the total (false).
   */
  roundPricePerCarat: boolean;
  inrRounding: InrRounding;
}

export const defaultRules: Rules = {
  discountTermsCombine: 'compound',
  roundPricePerCarat: true,
  inrRounding: 'rupee',
};
