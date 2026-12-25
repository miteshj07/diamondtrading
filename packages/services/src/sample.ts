import { shiftDate } from './common.js';
import type { Db } from './db.js';
import { conflict } from './errors.js';
import { createAccount, createBookEntry, createConversion, createPayment, listDues } from './money.js';
import { createParty } from './parties.js';
import { createPurchase } from './purchases.js';
import { createMemo, createSale } from './sales.js';
import { setStockIdCounter } from './settings.js';

/**
 * Two months of made-up trading for the sample books, saved through the same
 * code as real entries. Every party is invented. Dates count back from
 * `today`, so the sample always looks current.
 */

const certified = (shape: string, ct: string, color: string, clarity: string, lab: string, reportNo: string, rap: string, discountPct: string) => ({
  kind: 'CERTIFIED', shape, carats: ct, color, clarity, lab, reportNo,
  ...(shape === 'Round' ? { cut: 'EX' } : {}),
  polish: 'EX', symmetry: shape === 'Round' ? 'EX' : 'VG', fluorescence: 'NON',
  pricing: { mode: 'RAP', rap, discountPct },
});
const parcel = (shape: string, ct: string, pcs: number, color: string, clarity: string, ratePerCarat: string) => ({
  kind: 'PARCEL', shape, carats: ct, pcs, color, clarity, pricing: { mode: 'FLAT_INR', ratePerCarat },
});

const PURCHASES = [
  { ago: 58, from: 'Shree Gems', days: 30, lines: [
    certified('Round', '1.51', 'F', 'VS1', 'GIA', '2487310562', '11500', '-38'), // RI 3101
    certified('Round', '1.02', 'G', 'VS2', 'GIA', '6482117930', '7400', '-36'),
    certified('Round', '0.90', 'E', 'VVS2', 'GIA', '7461029385', '6800', '-40'),
  ] },
  { ago: 49, from: 'Navkar Diam', days: 21, lines: [
    parcel('Round (1/3)', '24.60', 72, 'HI', 'VS-SI', '38500'), // RI 3104
    parcel('Round +6.5-11', '41.35', 690, 'GH', 'VS', '27000'),
  ] },
  { ago: 41, from: 'Om Trading', days: 0, lines: [
    certified('Oval', '1.20', 'G', 'VS2', 'IGI', '618240917', '6400', '-42'), // RI 3106
    certified('Pear', '1.01', 'H', 'SI1', 'IGI', '618240933', '4800', '-44'),
    certified('Cushion', '2.01', 'I', 'VS2', 'IGI', '620175504', '9800', '-45'),
  ] },
  { ago: 30, from: 'Shree Gems', days: 45, lines: [
    certified('Round', '1.00', 'D', 'VVS1', 'GIA', '1493027758', '12800', '-34'), // RI 3109
    certified('Round', '0.70', 'F', 'VS2', 'GIA', '5503918264', '3900', '-38'),
    certified('Emerald', '1.71', 'G', 'VS1', 'GIA', '2508836471', '10200', '-43'),
  ] },
  { ago: 20, from: 'Scheldt Diamonds', days: 30, usd: true, lines: [
    certified('Round', '3.01', 'J', 'VS2', 'GIA', '6512094437', '14500', '-40'), // RI 3112
  ] },
  { ago: 12, from: 'Navkar Diam', days: 15, lines: [
    { kind: 'NON_CERT_SINGLE', shape: 'Round', carats: '1.35', color: 'K', clarity: 'SI1', pricing: { mode: 'FLAT_INR', ratePerCarat: '185000' } }, // RI 3113
    parcel('Princess', '8.75', 35, 'GH', 'VS', '52000'),
    parcel('Emerald (1/4)', '11.20', 45, 'FG', 'VS', '61000'),
  ] },
  { ago: 5, from: 'Om Trading', days: 7, lines: [
    certified('Oval', '1.05', 'E', 'VS1', 'GIA', '7518264093', '8700', '-39'), // RI 3116
    certified('Radiant', '1.50', 'F', 'VS2', 'GIA', '2519973046', '10400', '-44'),
    certified('Heart', '0.91', 'F', 'VS1', 'IGI', '631508829', '5600', '-46'),
  ] },
  { ago: 1, from: 'Shree Gems', days: 15, lines: [
    certified('Round', '2.02', 'G', 'SI1', 'GIA', '1527740816', '14800', '-41'), // RI 3119
    certified('Marquise', '1.23', 'F', 'VS2', 'GIA', '6529013372', '7200', '-42'),
  ] },
];

const rap = (stockId: string, ct: string, price: string, discountPct: string) => ({ stockId, carats: ct, pricing: { mode: 'RAP', rap: price, discountPct } });
const flat = (stockId: string, ct: string, ratePerCarat: string) => ({ stockId, carats: ct, pricing: { mode: 'FLAT_INR', ratePerCarat } });

interface SampleSale {
  ago: number;
  to: string;
  days: number;
  lines: ReturnType<typeof rap | typeof flat>[];
  brokerage?: string;
  shippingUsd?: string;
  /** How long ago it was paid, and how much if not all of it. */
  paid?: { ago: number; mode: string; amount?: string };
}

const SALES: SampleSale[] = [
  { ago: 44, to: 'Riddhi Jewels', days: 15, brokerage: '1', paid: { ago: 29, mode: 'RTGS' }, lines: [rap('RI 3103', '0.90', '6800', '-34')] },
  { ago: 34, to: 'Mehta & Sons', days: 15, paid: { ago: 18, mode: 'NEFT' }, lines: [flat('RI 3104', '10.20', '42800')] },
  { ago: 27, to: 'Riddhi Jewels', days: 15, brokerage: '1', paid: { ago: 11, mode: 'RTGS' }, lines: [rap('RI 3101', '1.51', '11500', '-31')] },
  { ago: 22, to: 'Golden Lotus HK', days: 10, shippingUsd: '85', paid: { ago: 12, mode: 'Wire' }, lines: [rap('RI 3108', '2.01', '9800', '-38')] },
  { ago: 16, to: 'Padmavati Jewellers', days: 12, paid: { ago: 6, mode: 'NEFT', amount: '200000' }, lines: [rap('RI 3106', '1.20', '6400', '-35')] },
  { ago: 10, to: 'Mehta & Sons', days: 15, lines: [flat('RI 3104', '6.00', '43500'), flat('RI 3105', '12.00', '30200')] },
  { ago: 6, to: 'Riddhi Jewels', days: 15, brokerage: '1', lines: [rap('RI 3110', '0.70', '3900', '-31')] },
  { ago: 3, to: 'Golden Lotus HK', days: 20, shippingUsd: '90', lines: [rap('RI 3111', '1.71', '10200', '-36')] },
  { ago: 2, to: 'Padmavati Jewellers', days: 0, paid: { ago: 2, mode: 'Cash' }, lines: [rap('RI 3107', '1.01', '4800', '-44.5')] },
];

const BUY_RATE = '90';
const SALE_RATE = '90.2';
const CONVERSION_RATE = '90.4';

/** Fill empty books with the sample. Refuses if anything is in them. */
export async function loadSample(db: Db, today: string): Promise<void> {
  const used = (await db.query<{ n: number }>('SELECT ((SELECT count(*) FROM party) + (SELECT count(*) FROM purchase))::int AS n')).rows[0]!.n;
  if (used > 0) throw conflict('The sample can only be loaded into empty books');
  const day = (ago: number) => shiftDate(today, -ago);

  const party: Record<string, number> = {};
  for (const p of [
    { name: 'Shree Gems', isSupplier: true },
    { name: 'Navkar Diam', isSupplier: true },
    { name: 'Om Trading', isSupplier: true },
    { name: 'Scheldt Diamonds', isSupplier: true, region: 'OVERSEAS', defaultCurrency: 'USD' },
    { name: 'Riddhi Jewels', isBuyer: true },
    { name: 'Mehta & Sons', isBuyer: true },
    { name: 'Padmavati Jewellers', isBuyer: true },
    { name: 'Golden Lotus HK', isBuyer: true, region: 'OVERSEAS', defaultCurrency: 'USD' },
    { name: 'Jignesh (broker)', isBroker: true },
  ]) party[p.name] = (await createParty(db, p)).id;

  const cash = await createAccount(db, { name: 'Cash in hand', kind: 'CASH', currency: 'INR', openingBalance: '2500000', openingDate: day(60) });
  const bank = await createAccount(db, { name: 'Bank', kind: 'BANK', currency: 'INR', openingBalance: '6000000', openingDate: day(60) });
  const dollars = await createAccount(db, { name: 'USD account', kind: 'BANK', currency: 'USD', openingDate: day(60) });

  await setStockIdCounter(db, { prefix: 'RI', next: 3101 });
  const purchaseIds: number[] = [];
  for (const p of PURCHASES) {
    const saved = await createPurchase(db, {
      purchaseDate: day(p.ago), supplierId: party[p.from], settlementCurrency: p.usd ? 'USD' : 'INR',
      bankRate: p.usd ? null : BUY_RATE, defaultTermsPct: '-2', dueDays: p.days, lines: p.lines,
    });
    purchaseIds.push(saved.id);
  }

  /** Settle bills in full, or up to an amount. */
  async function settle(pick: { purchaseId?: number; saleId?: number }, ago: number, mode: string, amount?: string) {
    for (const d of await listDues(db, { openOnly: true })) {
      if (pick.purchaseId ? d.purchaseId !== pick.purchaseId : d.saleId !== pick.saleId) continue;
      const pay = amount && d.source === 'SALE' ? amount : d.pending;
      const how = d.source === 'BROKERAGE' ? 'Cash' : mode;
      await createPayment(db, {
        paymentDate: day(ago), partyId: d.partyId, direction: d.direction === 'PAYABLE' ? 'OUT' : 'IN',
        accountId: d.currency === 'USD' ? dollars : how === 'Cash' ? cash : bank, amount: pay, mode: how, allocations: [{ dueId: d.id, amount: pay }],
      });
    }
  }
  // The first three purchases are paid; the rest are still owed.
  await settle({ purchaseId: purchaseIds[0]! }, 28, 'RTGS');
  await settle({ purchaseId: purchaseIds[1]! }, 28, 'RTGS');
  await settle({ purchaseId: purchaseIds[2]! }, 41, 'Cash');

  for (const s of SALES) {
    const usd = s.shippingUsd !== undefined;
    const saleId = await createSale(db, {
      saleDate: day(s.ago), buyerId: party[s.to], currency: usd ? 'USD' : 'INR', bankRate: usd ? null : SALE_RATE, defaultTermsPct: '-1', dueDays: s.days, lines: s.lines,
      expenses: [
        ...(s.brokerage ? [{ kind: 'BROKERAGE', partyId: party['Jignesh (broker)'], pct: s.brokerage }] : []),
        ...(usd ? [{ kind: 'SHIPPING', amount: s.shippingUsd, currency: 'USD' }] : []),
      ],
    });
    if (!s.paid) continue;
    await settle({ saleId }, s.paid.ago, s.paid.mode, s.paid.amount);
    if (usd) {
      const total = (await listDues(db)).find((d) => d.saleId === saleId)!.amount;
      await createConversion(db, { date: day(s.paid.ago), fromAccountId: dollars, toAccountId: bank, usd: total, rate: CONVERSION_RATE, saleId });
    }
  }

  await createMemo(db, { partyId: party['Mehta & Sons'], dateOut: day(4), expectedReturn: day(-3), lines: [{ stockId: 'RI 3102', carats: '1.02' }, { stockId: 'RI 3109', carats: '1.00' }] });
  await createBookEntry(db, { date: day(25), accountId: cash, direction: 'OUT', amount: '35000', category: 'EXPENSE', description: 'Office rent' });
  await createBookEntry(db, { date: day(14), accountId: bank, direction: 'OUT', amount: '100000', category: 'TRANSFER', toAccountId: cash });
  await createBookEntry(db, { date: day(8), accountId: cash, direction: 'OUT', amount: '50000', category: 'DRAWINGS' });
}
