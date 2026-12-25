import { describe, expect, it } from 'vitest';
import {
  allocateCost,
  autoAllocate,
  carats,
  costPerCarat,
  defaultRules,
  divRound,
  dueDate,
  expenseAmount,
  formatMoney,
  formatPct,
  inrValueOf,
  money,
  netProfit,
  nextStockIds,
  parseDueDays,
  pct,
  priceLine,
  rate,
  splitByWeight,
  toScaled,
  usdToInr,
  weekRange,
  weightedRate,
  type Rules,
} from '../src/index.js';

// Expected values below were worked out by hand, not by this code.

describe('units', () => {
  it('parses decimal text into exact integers', () => {
    expect(money('5,400.00')).toBe(540000n);
    expect(money('5400')).toBe(540000n);
    expect(carats('1.02')).toBe(102n);
    expect(pct('-35.5')).toBe(-3550n);
    expect(rate('83.25')).toBe(832500n);
    expect(money('.5')).toBe(50n);
  });

  it('refuses extra decimals instead of rounding silently', () => {
    expect(() => carats('1.023')).toThrow(RangeError);
    expect(() => money('abc')).toThrow(SyntaxError);
    expect(() => money('')).toThrow(SyntaxError);
  });

  it('formats integers back to text', () => {
    expect(formatMoney(350860n)).toBe('3508.60');
    expect(formatMoney(5n)).toBe('0.05');
    expect(formatPct(-3550n)).toBe('-35.50');
    expect(toScaled('7', 0)).toBe(7n);
  });

  it('rounds half away from zero', () => {
    expect(divRound(5n, 2n)).toBe(3n);
    expect(divRound(-5n, 2n)).toBe(-3n);
    expect(divRound(7n, 3n)).toBe(2n);
    expect(divRound(5n, -2n)).toBe(-3n);
    expect(() => divRound(1n, 0n)).toThrow(RangeError);
  });
});

describe('pricing', () => {
  it('prices a Rap stone with compounding discount and terms', () => {
    // 5400 x 0.65 x 0.98 = 3439.80 per carat; x 1.02 ct = 3508.596 -> 3508.60
    const line = priceLine({ mode: 'RAP', rap: money('5400'), discountBps: pct('-35'), termsBps: pct('-2') }, carats('1.02'));
    expect(line.pricePerCarat).toBe(money('3439.80'));
    expect(line.total).toBe(money('3508.60'));
  });

  it('prices the same stone with added discount and terms when the rule says so', () => {
    // 5400 x (1 - 0.35 - 0.02) = 3402.00 per carat; x 1.02 ct = 3470.04
    const additive: Rules = { ...defaultRules, discountTermsCombine: 'additive' };
    const line = priceLine({ mode: 'RAP', rap: money('5400'), discountBps: pct('-35'), termsBps: pct('-2') }, carats('1.02'), additive);
    expect(line.pricePerCarat).toBe(money('3402.00'));
    expect(line.total).toBe(money('3470.04'));
  });

  it('applies the per-carat rounding rule', () => {
    // 4700 x 0.585 x 0.99 = 2722.005 per carat
    const p = { mode: 'RAP', rap: money('4700'), discountBps: pct('-41.5'), termsBps: pct('-1') } as const;
    // rounded first: 2722.01 x 0.73 = 1987.0673 -> 1987.07
    const rounded = priceLine(p, carats('0.73'));
    expect(rounded.pricePerCarat).toBe(money('2722.01'));
    expect(rounded.total).toBe(money('1987.07'));
    // full precision: 2722.005 x 0.73 = 1987.06365 -> 1987.06
    const exact = priceLine(p, carats('0.73'), { ...defaultRules, roundPricePerCarat: false });
    expect(exact.total).toBe(money('1987.06'));
  });

  it('prices a flat-rate parcel with terms', () => {
    // 48,500 x 0.96 = 46,560 per carat; x 12.35 ct = 575,016.00
    const line = priceLine({ mode: 'FLAT', ratePerCarat: money('48500'), termsBps: pct('-4') }, carats('12.35'));
    expect(line.pricePerCarat).toBe(money('46560'));
    expect(line.total).toBe(money('575016'));
  });

  it('rejects impossible inputs', () => {
    expect(() => priceLine({ mode: 'FLAT', ratePerCarat: money('100'), termsBps: 0n }, 0n)).toThrow(RangeError);
    expect(() => priceLine({ mode: 'RAP', rap: money('100'), discountBps: pct('-101'), termsBps: 0n }, 100n)).toThrow(RangeError);
  });

  it('converts USD to INR at a bank rate', () => {
    // 3508.60 x 83.25 = 292,090.95
    expect(usdToInr(money('3508.60'), rate('83.25'))).toBe(money('292091'));
    expect(usdToInr(money('3508.60'), rate('83.25'), { ...defaultRules, inrRounding: 'paise' })).toBe(money('292090.95'));
  });
});

describe('parcel cost', () => {
  it('carries cost per carat on a part-sale', () => {
    // 575,016 over 12.35 ct = 46,560 per carat; 5.00 ct carries 232,800
    expect(costPerCarat(money('575016'), carats('12.35'))).toBe(money('46560'));
    expect(allocateCost(money('575016'), carats('12.35'), carats('5'))).toBe(money('232800'));
  });

  it('leaves no cost behind after the final sale', () => {
    // 10,000.00 over 3.33 ct sold in three equal parts
    let remaining = money('10000');
    let balance = carats('3.33');
    const parts: bigint[] = [];
    for (let i = 0; i < 3; i++) {
      const part = allocateCost(remaining, balance, carats('1.11'));
      parts.push(part);
      remaining -= part;
      balance -= carats('1.11');
    }
    expect(parts).toEqual([money('3333.33'), money('3333.34'), money('3333.33')]);
    expect(remaining).toBe(0n);
    expect(balance).toBe(0n);
  });

  it('refuses to sell more than is left', () => {
    expect(() => allocateCost(money('100'), carats('1'), carats('1.01'))).toThrow(RangeError);
  });
});

describe('profit', () => {
  it('shares an expense across lines so the parts add up', () => {
    expect(splitByWeight(1000n, [1n, 1n, 1n])).toEqual([334n, 333n, 333n]);
    // 100.00 shared by sale amounts 3508.60 and 1987.07 -> 63.84 and 36.16
    expect(splitByWeight(money('100'), [money('3508.60'), money('1987.07')])).toEqual([money('63.84'), money('36.16')]);
  });

  it('works out brokerage as a % of sale value or a flat amount', () => {
    // 1% of 292,091 = 2,920.91
    expect(expenseAmount(money('292091'), { kind: 'PERCENT', pctBps: pct('1') })).toBe(money('2920.91'));
    expect(expenseAmount(money('292091'), { kind: 'FLAT', amount: money('2500') })).toBe(money('2500'));
  });

  it('deducts brokerage, shipping and commission from net profit', () => {
    // 292,091 - 250,000 - 2,920.91 = 39,170.09; / 250,000 = 15.668% -> 15.67%
    const r = netProfit({ saleAmount: money('292091'), costAllocated: money('250000'), brokerage: money('2920.91') });
    expect(r.netProfit).toBe(money('39170.09'));
    expect(r.netProfitPctBps).toBe(pct('15.67'));
    // with 1,200 shipping and 3,000 commission: 34,970.09 -> 13.99%
    const r2 = netProfit({
      saleAmount: money('292091'),
      costAllocated: money('250000'),
      brokerage: money('2920.91'),
      shipping: money('1200'),
      staffCommission: money('3000'),
    });
    expect(r2.netProfit).toBe(money('34970.09'));
    expect(r2.netProfitPctBps).toBe(pct('13.99'));
  });

  it('reports a loss and handles zero cost', () => {
    expect(netProfit({ saleAmount: money('90'), costAllocated: money('100') })).toEqual({ netProfit: money('-10'), netProfitPctBps: pct('-10') });
    expect(netProfit({ saleAmount: money('90'), costAllocated: 0n }).netProfitPctBps).toBeNull();
  });
});

describe('fx', () => {
  const parts = [
    { usd: money('1000'), rate: rate('83') },
    { usd: money('3000'), rate: rate('84') },
  ];

  it('averages conversion rates by amount', () => {
    // (1000 x 83 + 3000 x 84) / 4000 = 83.75
    expect(weightedRate(parts)).toBe(rate('83.75'));
  });

  it('keeps INR value pending until the whole amount is settled', () => {
    expect(inrValueOf(money('4000'), [parts[0]!])).toEqual({ status: 'PENDING' });
    // 83,000 + 252,000 = 335,000
    expect(inrValueOf(money('4000'), parts)).toEqual({ status: 'LOCKED', inr: money('335000'), rate: rate('83.75') });
    expect(() => inrValueOf(money('3000'), parts)).toThrow(RangeError);
  });
});

describe('dues', () => {
  it('reads due days and works out the due date', () => {
    expect(parseDueDays('CASH')).toBe(0);
    expect(parseDueDays(' cash ')).toBe(0);
    expect(parseDueDays('15')).toBe(15);
    expect(() => parseDueDays('soon')).toThrow(RangeError);
    expect(dueDate('2026-12-25', 0)).toBe('2026-12-25');
    expect(dueDate('2026-12-25', 7)).toBe('2027-01-01');
    expect(dueDate('2026-12-25', 30)).toBe('2027-01-24');
    expect(() => dueDate('2026-02-30', 1)).toThrow(RangeError);
  });

  it('finds the Monday-to-Sunday week', () => {
    // 25 Dec 2026 is a Friday
    expect(weekRange('2026-12-25')).toEqual({ from: '2026-12-21', to: '2026-12-27' });
    expect(weekRange('2026-12-27')).toEqual({ from: '2026-12-21', to: '2026-12-27' });
    expect(weekRange('2026-12-28')).toEqual({ from: '2026-12-28', to: '2027-01-03' });
  });

  const dues = [
    { id: 1, pending: money('200000'), dueDate: '2026-12-10' },
    { id: 2, pending: money('250000'), dueDate: '2026-12-05' },
    { id: 3, pending: money('300000'), dueDate: '2026-12-20' },
  ];

  it('allocates a payment to the oldest due first', () => {
    expect(autoAllocate(money('500000'), dues)).toEqual({
      allocations: [
        { dueId: 2, amount: money('250000') },
        { dueId: 1, amount: money('200000') },
        { dueId: 3, amount: money('50000') },
      ],
      unallocated: 0n,
    });
  });

  it('keeps an overpayment as an advance', () => {
    const plan = autoAllocate(money('900000'), dues);
    expect(plan.allocations).toHaveLength(3);
    expect(plan.unallocated).toBe(money('150000'));
  });
});

describe('stock ids', () => {
  it('numbers the stones of a deal in sequence', () => {
    expect(nextStockIds('RI', 3122, 3)).toEqual(['RI 3122', 'RI 3123', 'RI 3124']);
  });
});
