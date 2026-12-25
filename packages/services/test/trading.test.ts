import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { money } from '@diamond/core';
import { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  adjustWeight, brokerStockList, createAccount, createBookEntry, createConversion, createMemo, createParty, createPayment, createPurchase, createSale,
  exportBackup, exportExcel, EXPORT_FILES, getBook, getHome, getPartyLedger, getPurchase, getStock, getStoneCard, listAccounts, listDues, listOpenMemos,
  listPayments, listSoldLines, listStock, loadSample, migrate, partyBalances, pgliteDb, restoreBackup, returnMemoLine, returnSaleLine, returnToSupplier,
  setClosedUntil, setDealRate, setStockIdCounter, unlinkPayment, updatePurchase, useAdvance, voidBookItem, voidPayment, voidPurchase, voidSale, type Db,
} from '../src/index.js';

const dir = fileURLToPath(new URL('../../../db/migrations/', import.meta.url));
const MIGRATIONS = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((name) => ({ name, sql: readFileSync(dir + name, 'utf8') }));

let db: Db;
let supplier: number;
let buyer: number;
let broker: number;
let cash: number;
let dollars: number;

async function empty(): Promise<Db> {
  const fresh = pgliteDb(new PGlite());
  await migrate(fresh, MIGRATIONS);
  return fresh;
}

beforeEach(async () => {
  db = await empty();
  await setStockIdCounter(db, { prefix: 'T', next: 1 });
  supplier = (await createParty(db, { name: 'Supplier' })).id;
  buyer = (await createParty(db, { name: 'Buyer' })).id;
  broker = (await createParty(db, { name: 'Broker' })).id;
  cash = await createAccount(db, { name: 'Cash', kind: 'CASH', currency: 'INR', openingBalance: '100000', openingDate: '2026-01-01' });
  dollars = await createAccount(db, { name: 'Dollars', kind: 'BANK', currency: 'USD', openingDate: '2026-01-01' });
});

/** 10 ct at 1,000 a carat: T 1, costing 10,000. */
const buyParcel = (more: object = {}) =>
  createPurchase(db, {
    purchaseDate: '2026-06-01', supplierId: supplier, settlementCurrency: 'INR', dueDays: 10,
    lines: [{ kind: 'PARCEL', carats: '10', pricing: { mode: 'FLAT_INR', ratePerCarat: '1000' } }], ...more,
  });
const buyUsdParcel = () => buyParcel({ settlementCurrency: 'USD', lines: [{ kind: 'PARCEL', carats: '10', pricing: { mode: 'FLAT_USD', ratePerCarat: '100' } }] });
const buyStone = () =>
  buyParcel({ lines: [{ kind: 'CERTIFIED', carats: '1.02', lab: 'GIA', reportNo: '1', pricing: { mode: 'FLAT_INR', ratePerCarat: '100000' } }] });
const sell = (carats: string, ratePerCarat: string, more: object = {}) =>
  createSale(db, {
    saleDate: '2026-06-05', buyerId: buyer, currency: 'INR', dueDays: 15, lines: [{ stockId: 'T 1', carats, pricing: { mode: 'FLAT_INR', ratePerCarat } }], ...more,
  });
const pay = (partyId: number, direction: 'IN' | 'OUT', amount: string, more: object = {}) =>
  createPayment(db, { paymentDate: '2026-06-10', partyId, direction, accountId: cash, amount, mode: 'Cash', ...more });
const pendingOf = async (partyId: number) => (await listDues(db, { partyId })).map((d) => d.pending);

describe('sales', () => {
  it('shows profit after brokerage and leaves the right cost behind', async () => {
    await buyParcel();
    // 6 ct x 1,500 = 9,000; cost 6,000; brokerage 1% = 90; profit 2,910 = 48.5%
    await sell('6', '1500', { expenses: [{ kind: 'BROKERAGE', partyId: broker, pct: '1' }] });
    expect((await listSoldLines(db))[0]).toMatchObject({ amountInr: '9000.00', costInr: '6000.00', profitInr: '2910.00', profitPct: '48.50' });
    expect(await getStock(db, 'T 1')).toMatchObject({ status: 'PARTIAL_LEFT', onHandCarats: '4.00' });
    expect((await getHome(db, '2026-06-06')).stock.costInr).toBe('4000.00');
    expect(await pendingOf(buyer)).toEqual(['9000.00']);
    expect(await pendingOf(broker)).toEqual(['90.00']);
  });

  it('shares brokerage, shipping and commission over the stones by amount', async () => {
    await buyParcel({ lines: [1, 2].map(() => ({ kind: 'PARCEL', carats: '10', pricing: { mode: 'FLAT_INR', ratePerCarat: '1000' } })) });
    // 3,000 + 1,000 = 4,000. Commission 2% = 80, shipping 120: 200 shared 150 / 50.
    await sell('2', '1500', {
      lines: [{ stockId: 'T 1', carats: '2', pricing: { mode: 'FLAT_INR', ratePerCarat: '1500' } }, { stockId: 'T 2', carats: '1', pricing: { mode: 'FLAT_INR', ratePerCarat: '1000' } }],
      expenses: [{ kind: 'STAFF_COMMISSION', partyId: broker, pct: '2' }, { kind: 'SHIPPING', amount: '120' }],
    });
    expect((await listSoldLines(db)).map((l) => [l.stockId, l.profitInr])).toEqual([['T 2', '-50.00'], ['T 1', '850.00']]);
  });

  it('refuses what cannot be sold', async () => {
    await buyStone();
    await expect(sell('1', '1')).rejects.toThrow('moves whole');
    await expect(sell('1.03', '1')).rejects.toThrow('1.02 ct in hand');
    await expect(sell('1.02', '1', { saleDate: '2026-05-01' })).rejects.toThrow('was bought on');
    await expect(sell('1.02', '1', { currency: 'USD' })).rejects.toThrow('missing or invalid');
    await sell('1.02', '120000');
    await expect(sell('1.02', '1')).rejects.toThrow('0.00 ct in hand');
    expect(await listDues(db, { partyId: buyer })).toHaveLength(1);
  });

  it('takes a returned part-lot back, with the money and the brokerage', async () => {
    await buyParcel();
    await sell('6', '1500', { expenses: [{ kind: 'BROKERAGE', partyId: broker, pct: '1' }] });
    await pay(buyer, 'IN', '9000');
    const line = (await listSoldLines(db))[0]!;
    // 2 of 6 ct back: sale 6,000, cost 4,000, brokerage 60, profit 1,940; 3,000 becomes an advance
    await returnSaleLine(db, line.id, { date: '2026-06-12', carats: '2' });
    expect((await listSoldLines(db))[0]).toMatchObject({ carats: '4.00', amountInr: '6000.00', costInr: '4000.00', profitInr: '1940.00' });
    expect((await getStock(db, 'T 1')).onHandCarats).toBe('6.00');
    expect((await listPayments(db))[0]!.advance).toBe('3000.00');
    expect(await pendingOf(broker)).toEqual(['60.00']);
    // and the rest
    await returnSaleLine(db, line.id, { date: '2026-06-13', carats: '4' });
    expect(await listSoldLines(db)).toEqual([]);
    expect((await getStock(db, 'T 1')).status).toBe('AVAILABLE');
    expect((await getHome(db, '2026-06-14')).stock.costInr).toBe('10000.00');
    expect((await listPayments(db))[0]!.advance).toBe('9000.00');
    expect(await listDues(db, { partyId: broker })).toEqual([]);
  });

  it('voids a sale only once its payment is unlinked', async () => {
    await buyParcel();
    const sale = await sell('6', '1500');
    const payment = await pay(buyer, 'IN', '9000');
    await expect(voidSale(db, sale, 'typed twice')).rejects.toThrow('payment is linked');
    await unlinkPayment(db, payment, 'typed twice');
    await expect(voidSale(db, sale, ' ')).rejects.toThrow();
    await voidSale(db, sale, 'typed twice');
    expect((await getStock(db, 'T 1')).status).toBe('AVAILABLE');
    expect((await listPayments(db))[0]!.advance).toBe('9000.00');
  });
});

describe('memo', () => {
  it('goes out, comes back, and can be sold from the memo', async () => {
    await buyParcel();
    await createMemo(db, { partyId: broker, dateOut: '2026-06-02', expectedReturn: '2026-06-09', lines: [{ stockId: 'T 1', carats: '4' }] });
    await createMemo(db, { partyId: buyer, dateOut: '2026-06-02', lines: [{ stockId: 'T 1', carats: '5' }] });
    expect(await getStock(db, 'T 1')).toMatchObject({ status: 'ON_MEMO', onHandCarats: '1.00', onMemoCarats: '9.00' });
    await expect(sell('2', '1500')).rejects.toThrow('9.00 ct is out on memo');
    const [first, second] = await listOpenMemos(db);
    expect((await getHome(db, '2026-06-10')).lateMemos).toHaveLength(1);
    await returnMemoLine(db, first!.id, '2026-06-08');
    await expect(returnMemoLine(db, first!.id, '2026-06-08')).rejects.toThrow('already closed');
    // sells 3 of the 5 ct that were out; the other 2 are back in hand
    await sell('3', '1500', { lines: [{ stockId: 'T 1', carats: '3', memoLineId: second!.id, pricing: { mode: 'FLAT_INR', ratePerCarat: '1500' } }] });
    expect(await getStock(db, 'T 1')).toMatchObject({ status: 'PARTIAL_LEFT', onHandCarats: '7.00', onMemoCarats: '0.00' });
    expect(await listOpenMemos(db)).toEqual([]);
  });
});

describe('dollars', () => {
  it('stays pending until settled, then uses the average rate', async () => {
    await buyUsdParcel(); // $1,000
    await createPayment(db, { paymentDate: '2026-06-03', partyId: supplier, direction: 'OUT', accountId: cash, amount: '90000', mode: 'RTGS', dueCurrency: 'USD', rate: '90' });
    expect((await getStock(db, 'T 1')).costInr).toBe('90000.00');
    await createSale(db, {
      saleDate: '2026-06-05', buyerId: buyer, currency: 'USD', dueDays: 0, lines: [{ stockId: 'T 1', carats: '5', pricing: { mode: 'FLAT_USD', ratePerCarat: '150' } }],
      expenses: [{ kind: 'SHIPPING', amount: '10', currency: 'USD' }],
    });
    // $750 sale, $500 cost, $10 shipping
    expect((await listSoldLines(db))[0]).toMatchObject({ amount: '750.00', amountInr: null, profitInr: null, profitUsd: '240.00', costInr: '45000.00' });
    await pay(buyer, 'IN', '250', { accountId: dollars, rate: '90' });
    expect((await listSoldLines(db))[0]!.amountInr).toBeNull();
    const second = await pay(buyer, 'IN', '500', { accountId: dollars, rate: '91.5' });
    // (250 x 90 + 500 x 91.5) / 750 = 91: 68,250 - 45,000 - 910 = 22,340
    expect((await listSoldLines(db))[0]).toMatchObject({ amountInr: '68250.00', profitInr: '22340.00' });
    await voidPayment(db, second, 'bounced');
    expect((await listSoldLines(db))[0]!.amountInr).toBeNull();
  });

  it('takes the rate from a conversion, or from the owner', async () => {
    await buyUsdParcel();
    const sale = await createSale(db, { saleDate: '2026-06-05', buyerId: buyer, currency: 'USD', dueDays: 0, lines: [{ stockId: 'T 1', carats: '5', pricing: { mode: 'FLAT_USD', ratePerCarat: '150' } }] });
    await pay(buyer, 'IN', '750', { accountId: dollars });
    expect((await listSoldLines(db))[0]!.amountInr).toBeNull();
    await createConversion(db, { date: '2026-06-11', fromAccountId: dollars, toAccountId: cash, usd: '750', rate: '92', saleId: sale });
    expect((await listSoldLines(db))[0]).toMatchObject({ amountInr: '69000.00', profitInr: null });
    expect((await listAccounts(db)).map((a) => a.balance)).toEqual(['169000.00', '0.00']);
    const deal = (await getStoneCard(db, 'T 1')).purchase.id;
    await setDealRate(db, 'purchase', deal, { rate: '88' });
    expect((await listSoldLines(db))[0]!.profitInr).toBe('25000.00'); // 69,000 - 500 x 88
    await expect(setDealRate(db, 'purchase', deal, { rate: '89' })).rejects.toThrow('reason');
    await setDealRate(db, 'purchase', deal, { rate: '89', reason: 'bank slip' });
    expect((await listSoldLines(db))[0]!.costInr).toBe('44500.00');
  });
});

describe('payments and the ledger', () => {
  it('pays the oldest bill first and keeps the rest as an advance', async () => {
    await buyParcel({ dueDays: 30 });
    await buyParcel({ dueDays: 5 });
    await pay(supplier, 'OUT', '12000');
    expect(await pendingOf(supplier)).toEqual(['0.00', '8000.00']);
    const extra = await pay(supplier, 'OUT', '10000');
    expect((await partyBalances(db)).get(supplier)).toEqual({ INR: '2000.00', USD: '0.00' });
    expect((await getPartyLedger(db, supplier)).balance.INR).toBe('2000.00');
    await buyParcel();
    await useAdvance(db, extra);
    expect(await pendingOf(supplier)).toContain('8000.00');
    await expect(pay(supplier, 'OUT', '5', { allocations: [{ dueId: 1, amount: '6' }] })).rejects.toThrow('more than the payment');
    await expect(pay(buyer, 'IN', '5', { allocations: [{ dueId: 1, amount: '5' }] })).rejects.toThrow('not open for this party');
    await expect(pay(buyer, 'IN', '-5')).rejects.toThrow('greater than zero');
  });

  it('keeps each book, with transfers on both sides', async () => {
    const bank = await createAccount(db, { name: 'Bank', kind: 'BANK', currency: 'INR', openingBalance: '500', openingDate: '2026-01-01' });
    await createBookEntry(db, { date: '2026-06-01', accountId: cash, direction: 'OUT', amount: '1000', category: 'EXPENSE', description: 'Rent' });
    const move = await createBookEntry(db, { date: '2026-06-02', accountId: cash, direction: 'OUT', amount: '2000', category: 'TRANSFER', toAccountId: bank });
    expect(await getBook(db, cash, '2026-06-02', '2026-06-30')).toMatchObject({ opening: '99000.00', totalOut: '2000.00', closing: '97000.00' });
    expect((await getBook(db, bank, '2026-06-01', '2026-06-30')).lines[0]).toMatchObject({ text: 'Transfer from Cash', change: '2000.00', balance: '2500.00' });
    await voidBookItem(db, 'BOOK_ENTRY', move, 'wrong book');
    expect((await getBook(db, bank, '2026-06-01', '2026-06-30')).closing).toBe('500.00');
    await expect(createBookEntry(db, { date: '2025-06-01', accountId: cash, direction: 'OUT', amount: '1', category: 'OTHER' })).rejects.toThrow('starts on');
  });
});

describe('corrections', () => {
  const asEdit = async (id: number, line: object, more: object = {}) => {
    const p = await getPurchase(db, id);
    return { purchaseDate: p.purchaseDate, supplierId: p.supplierId, settlementCurrency: 'INR', dueDays: 10, lines: [{ id: p.lots[0]!.id, kind: 'PARCEL', carats: '10', pricing: { mode: 'FLAT_INR', ratePerCarat: '1000' }, ...line }], ...more };
  };

  it('recalculates profit when a sold purchase is corrected, with a reason', async () => {
    const { id } = await buyParcel();
    await updatePurchase(db, id, await asEdit(id, { color: 'G' }));
    await sell('6', '1500');
    const edit = await asEdit(id, { pricing: { mode: 'FLAT_INR', ratePerCarat: '1100' } });
    await expect(updatePurchase(db, id, edit)).rejects.toThrow('Type a reason');
    await updatePurchase(db, id, { ...edit, reason: 'wrong rate' });
    expect((await listSoldLines(db))[0]).toMatchObject({ costInr: '6600.00', profitInr: '2400.00' });
    expect(await pendingOf(supplier)).toEqual(['11000.00']);
    await expect(updatePurchase(db, id, { ...(await asEdit(id, { carats: '5' })), reason: 'x' })).rejects.toThrow('does not have that many');
    const log = await db.query<{ action: string; reason: string }>(`SELECT action, reason FROM audit_log WHERE table_name = 'purchase' ORDER BY id`);
    expect(log.rows.at(-1)).toEqual({ action: 'UNLOCK', reason: 'wrong rate' });
  });

  it('voids an untouched purchase but never reuses its Stock ID', async () => {
    const { id } = await buyParcel();
    await voidPurchase(db, id, 'typed twice');
    expect(await listStock(db)).toEqual([]);
    expect((await buyParcel()).lots[0]!.stockId).toBe('T 2');
    await sell('1', '1500', { lines: [{ stockId: 'T 2', carats: '1', pricing: { mode: 'FLAT_INR', ratePerCarat: '1' } }] });
    await expect(voidPurchase(db, id + 1, 'no')).rejects.toThrow('Undo those first');
  });

  it('returns stones to the supplier and owes less', async () => {
    await buyParcel();
    await pay(supplier, 'OUT', '10000');
    await returnToSupplier(db, 'T 1', { date: '2026-06-12', carats: '4' });
    expect((await listDues(db))[0]!.amount).toBe('6000.00');
    expect((await listPayments(db))[0]!.advance).toBe('4000.00');
    await sell('6', '1500', { saleDate: '2026-06-13' });
    expect((await listSoldLines(db))[0]!.costInr).toBe('6000.00');
  });

  it('keeps the whole cost on a parcel that weighs less', async () => {
    await buyParcel();
    await adjustWeight(db, 'T 1', { date: '2026-06-02', carats: '9.50', reason: 'weighed again' });
    await sell('9.50', '1500');
    expect((await listSoldLines(db))[0]!.costInr).toBe('10000.00');
  });

  it('keeps a closed year read-only', async () => {
    const { id } = await buyParcel();
    await setClosedUntil(db, '2026-06-03', 'year end');
    await expect(voidPurchase(db, id, 'x')).rejects.toThrow('closed');
    await expect(buyParcel()).rejects.toThrow('closed');
    await sell('1', '1500');
    await setClosedUntil(db, null, 'correction');
    await buyParcel();
  });
});

describe('exports and the sample', () => {
  it('prices a sample stone the way it works out by hand', async () => {
    const sample = await empty();
    await loadSample(sample, '2026-12-26');
    // Cost: 11,500 x 0.62 x 0.98 = 6,987.40 x 1.51 = $10,550.97 x 90 = 9,49,587
    // Sale: 11,500 x 0.69 x 0.99 = 7,855.65 x 1.51 = $11,862.03 x 90.2 = 10,69,955
    // Brokerage 1% = 10,699.55, so profit = 1,09,668.45, which is 11.55% of cost
    expect((await listSoldLines(sample)).find((s) => s.stockId === 'RI 3101')).toMatchObject({
      costInr: '949587.00', amountInr: '1069955.00', profitInr: '109668.45', profitPct: '11.55',
    });
    for (const file of EXPORT_FILES) expect((await exportExcel(sample, file, '2026-12-26')).length).toBeGreaterThan(1000);
    const list = await brokerStockList(sample, true);
    expect(list.rows).toHaveLength(13);
    expect(JSON.stringify(list)).not.toMatch(/cost|Shree|profit|₹/i);
    await expect(loadSample(sample, '2026-12-26')).rejects.toThrow('empty books');
  });

  it.each(['2026-12-26', '2027-01-01', '2028-02-29'])('looks alive on %s', async (today) => {
    const sample = await empty();
    await loadSample(sample, today);
    const home = await getHome(sample, today);
    expect(new Set((await listStock(sample)).map((l) => l.status))).toEqual(new Set(['AVAILABLE', 'ON_MEMO', 'PARTIAL_LEFT', 'SOLD']));
    expect(home.stock).toMatchObject({ lots: 13, onMemo: 2 });
    expect(home.profit).toMatchObject({ count: 7, waitingForRate: 1 });
    expect(money(home.profit.profit)).toBeGreaterThan(0n);
    expect(money(home.toCollect.late.INR)).toBeGreaterThan(0n);
    expect(home.toPay.late.INR).toBe('0.00');
    expect((await listAccounts(sample)).every((a) => !a.balance.startsWith('-'))).toBe(true);
  });
});

describe('storage', () => {
  it('stores a save before saying it is done, and says so if it cannot', async () => {
    const lite = new PGlite();
    const books = pgliteDb(lite);
    await migrate(books, MIGRATIONS);
    const order: string[] = [];
    let full = false;
    lite.syncToFs = async () => {
      if (full && order.includes('work')) throw new Error('QuotaExceededError');
      order.push('stored');
    };
    const save = () => books.transaction(async () => void order.push('work'));
    await save();
    expect(order.slice(order.indexOf('work'))).toEqual(['work', 'stored']);
    full = true;
    order.length = 0;
    await expect(save()).rejects.toThrow('could not store it');
  });
});

describe('hostile input', () => {
  it('keeps odd text as text, everywhere it can go', async () => {
    const nasty = `'); DROP TABLE lot; -- <img src=x onerror=alert(1)> =HYPERLINK("http://evil","x") \u0001 %_\\`;
    const party = await createParty(db, { name: nasty, isSupplier: true });
    await createPurchase(db, {
      purchaseDate: '2026-06-01', supplierId: party.id, settlementCurrency: 'INR', dueDays: 0, comments: nasty,
      lines: [{ kind: 'PARCEL', carats: '1', shape: '=1+1', remarks: nasty, pricing: { mode: 'FLAT_INR', ratePerCarat: '1' } }],
    });
    expect((await getStoneCard(db, 'T 1')).purchase.supplier).toBe(party.name);
    expect(await listStock(db, { search: `' OR 1=1 --` })).toEqual([]);
    expect(await listStock(db, { search: '%' })).toEqual([]);
    expect(await listStock(db, { search: '=1+1' })).toHaveLength(1);
    const xml = new TextDecoder().decode(await exportExcel(db, 'Purchases', '2026-06-01'));
    expect(xml).toContain('t="inlineStr"><is><t xml:space="preserve">=1+1</t>');
    expect(xml).not.toContain('<f>');
    expect(xml).not.toContain('<img');
    expect(xml).not.toContain('\u0001 %_');
  });

  it.each(['1e5', '0x10', 'NaN', 'Infinity', '-1', '1.234', '1,00,0', '1,5', '1 02', '99999999999999999999', '', ' '])('refuses %j as carats', async (carats) => {
    await expect(buyParcel({ lines: [{ kind: 'PARCEL', carats, pricing: { mode: 'FLAT_INR', ratePerCarat: '1000' } }] })).rejects.toThrow();
    expect(await listStock(db)).toEqual([]);
  });

  it('refuses a backup that was damaged or edited', async () => {
    await buyParcel();
    const good = await exportBackup(db);
    const tamper = async (change: (tables: Record<string, any[]>, copy: typeof good) => void) => {
      const copy = structuredClone(good);
      const tables = Object.fromEntries(Object.entries(copy.tables).map(([k, v]) => [k, JSON.parse(v)]));
      change(tables, copy);
      copy.tables = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, JSON.stringify(v)]));
      return restoreBackup(pgliteDb(new PGlite()), copy, MIGRATIONS);
    };
    await expect(tamper((t) => t.lot!.pop())).rejects.toThrow('damaged');
    await expect(tamper((t) => { delete t.party; })).rejects.toThrow('damaged');
    await expect(tamper((t) => { t.lot![0].purchase_id = 999; })).rejects.toThrow('damaged');
    await expect(tamper((t) => { t.lot![0].carats = -5; })).rejects.toThrow();
    await expect(tamper((t, c) => { t['lot"; DROP TABLE party; --'] = []; c.counts['x'] = 0; })).rejects.toThrow('does not know');
    await tamper(() => {});
  });

  it('brings books made before this version up to date', async () => {
    const old = pgliteDb(new PGlite());
    await migrate(old, MIGRATIONS.slice(0, 1));
    await old.query(`INSERT INTO party (name, is_supplier) VALUES ('Old friend', true)`);
    const copy = pgliteDb(new PGlite());
    await restoreBackup(copy, await exportBackup(old), MIGRATIONS);
    await migrate(old, MIGRATIONS);
    for (const books of [old, copy]) {
      await createPurchase(books, { purchaseDate: '2026-06-01', supplierId: 1, settlementCurrency: 'INR', dueDays: 0, lines: [{ stockId: 'A', kind: 'PARCEL', carats: '1', pricing: { mode: 'FLAT_INR', ratePerCarat: '5' } }] });
      expect((await getHome(books, '2026-06-01')).toPay.total.INR).toBe('5.00');
    }
  });
});

/** The rules that must hold whatever was entered, in whatever order. */
async function checkBooks(books: Db): Promise<void> {
  const none = async (what: string, sql: string) => expect((await books.query(sql)).rows, what).toEqual([]);
  await none('a gone lot has given away exactly its cost', `
    SELECT l.stock_id FROM lot l JOIN v_lot_balance b ON b.lot_id = l.id
     WHERE b.unsold_carats = 0 AND l.cost_inr <> (SELECT coalesce(sum(cost_inr), 0) FROM sale_line WHERE lot_id = l.id AND voided_at IS NULL)
       + (SELECT coalesce(sum(cost_inr), 0) FROM lot_movement WHERE lot_id = l.id AND kind = 'PURCHASE_RETURN' AND voided_at IS NULL)`);
  await none('sold carats match the sale lines', `
    SELECT b.stock_id FROM v_lot_balance b WHERE b.sold_carats <> (SELECT coalesce(sum(carats), 0) FROM sale_line WHERE lot_id = b.lot_id AND voided_at IS NULL)`);
  await none('no lot is oversold', 'SELECT 1 FROM v_lot_balance WHERE on_hand_carats < 0 OR on_memo_carats < 0');
  await none('a receivable equals its sale', `
    SELECT d.id FROM due d WHERE d.sale_id IS NOT NULL AND d.voided_at IS NULL AND d.amount <> (SELECT sum(amount) FROM sale_line WHERE sale_id = d.sale_id AND voided_at IS NULL)`);
  await none('a payable equals its lots less returns', `
    SELECT d.id FROM due d WHERE d.purchase_id IS NOT NULL AND d.voided_at IS NULL AND d.currency = 'INR' AND d.amount <> (SELECT sum(cost_inr) FROM lot WHERE purchase_id = d.purchase_id)
       - (SELECT coalesce(sum(m.cost_inr), 0) FROM lot_movement m JOIN lot l ON l.id = m.lot_id WHERE l.purchase_id = d.purchase_id AND m.kind = 'PURCHASE_RETURN' AND m.voided_at IS NULL)`);
  await none('nothing is overpaid', 'SELECT 1 FROM v_due_status WHERE pending < 0 UNION ALL SELECT 1 FROM v_payment_balance WHERE unallocated < 0');
  await none('no void without a reason', `SELECT 1 FROM sale WHERE voided_at IS NOT NULL AND btrim(void_reason) = ''`);
  const balances = await partyBalances(books);
  for (const [party, owed] of balances) expect((await getPartyLedger(books, party)).balance, `ledger of party ${party}`).toEqual(owed);
  for (const a of await listAccounts(books)) expect((await getBook(books, a.id, '0001-01-01', '9999-12-31')).closing).toBe(a.balance);
}

describe('stress', () => {
  it('stays balanced through hundreds of random deals, and survives a backup', async () => {
    // A fixed seed, so a failure can be repeated.
    let seed = 20261226;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed >> 8) % n;
    };
    const pick = <T,>(list: T[]): T | undefined => list[random(list.length || 1)];
    const ct = (hundredths: number) => (hundredths / 100).toFixed(2);
    const done: Record<string, number> = {};
    const unexpected: string[] = [];

    for (let i = 0; i < 700; i++) {
      const date = `2026-0${3 + random(6)}-${String(1 + random(28)).padStart(2, '0')}`;
      const stock = (await listStock(db)).filter((l) => l.unsoldCarats !== '0.00');
      const sold = await listSoldLines(db);
      const lot = pick(stock);
      const line = pick(sold);
      const part = (max: string) => ct(1 + random(Math.round(Number(max) * 100)));
      const ops: [string, () => Promise<unknown>][] = [
        ['buy', () => createPurchase(db, {
          purchaseDate: '2026-02-01', supplierId: supplier, settlementCurrency: random(4) ? 'INR' : 'USD', bankRate: '90.1234', dueDays: random(40), defaultTermsPct: '-3.33',
          lines: Array.from({ length: 1 + random(3) }, () => ({ kind: random(3) ? 'PARCEL' : 'NON_CERT_SINGLE', carats: ct(1 + random(4000)), pricing: { mode: 'FLAT_USD', ratePerCarat: ct(100 + random(900000)) } })),
        })],
        ['sell', () => createSale(db, {
          saleDate: date, buyerId: buyer, currency: random(3) ? 'INR' : 'USD', bankRate: '91.77', dueDays: random(30), defaultTermsPct: '-1.5',
          lines: [{ stockId: lot!.stockId, carats: lot!.kind === 'PARCEL' ? part(lot!.onHandCarats) : lot!.onHandCarats, pricing: { mode: 'FLAT_USD', ratePerCarat: ct(100 + random(900000)) } }],
          expenses: random(2) ? [{ kind: 'BROKERAGE', partyId: broker, pct: '1.25' }] : [{ kind: 'SHIPPING', amount: '17.35', currency: 'USD' }],
        })],
        ['memo', () => createMemo(db, { partyId: broker, dateOut: date, lines: [{ stockId: lot!.stockId, carats: lot!.kind === 'PARCEL' ? part(lot!.onHandCarats) : lot!.onHandCarats }] })],
        ['memo back', async () => { const m = pick(await listOpenMemos(db)); if (m) await returnMemoLine(db, m.id, '2026-09-30'); }],
        ['buyer returns', async () => { if (line) await returnSaleLine(db, line.id, { date: '2026-10-01', carats: line.kind === 'PARCEL' ? part(line.carats) : line.carats }); }],
        ['return to supplier', () => returnToSupplier(db, lot!.stockId, { date, carats: lot!.kind === 'PARCEL' ? part(lot!.onHandCarats) : lot!.onHandCarats })],
        ['weigh again', () => adjustWeight(db, lot!.stockId, { date, carats: part(lot!.carats), reason: 'weighed' })],
        ['receive', () => pay(buyer, 'IN', ct(1 + random(90000000)), random(2) ? {} : { accountId: dollars, ...(random(2) ? { rate: '92.5' } : {}) })],
        ['pay', () => pay(supplier, 'OUT', ct(1 + random(90000000)), random(2) ? {} : { dueCurrency: 'USD', rate: '90.7' })],
        ['void sale', async () => { if (line) await voidSale(db, line.saleId, 'mistake'); }],
        ['unlink', async () => { const p = pick(await listPayments(db)); if (p) await (random(2) ? unlinkPayment(db, p.id, 'mistake') : voidPayment(db, p.id, 'mistake')); }],
        ['set rate', async () => { if (line?.currency === 'USD') await setDealRate(db, 'sale', line.saleId, { rate: '89.9', reason: 'slip' }); }],
      ];
      const [name, run] = i < 10 ? ops[0]! : pick(ops)!;
      if (!lot && i >= 10 && ['sell', 'memo', 'return to supplier', 'weigh again'].includes(name)) continue;
      try {
        await run();
        done[name] = (done[name] ?? 0) + 1;
      } catch (error) {
        // Refusing is fine, but it must be a refusal in plain words.
        if ((error as Error).name !== 'AppError') unexpected.push(`${name}: ${(error as Error).message}`);
      }
      if (i % 50 === 49) await checkBooks(db);
    }
    expect(unexpected).toEqual([]);
    expect(Object.keys(done).length).toBe(12);

    const copy = pgliteDb(new PGlite());
    await restoreBackup(copy, JSON.parse(JSON.stringify(await exportBackup(db))), MIGRATIONS);
    await checkBooks(copy);
    expect(await listSoldLines(copy)).toEqual(await listSoldLines(db));
    expect(await listDues(copy)).toEqual(await listDues(db));
    expect(await getHome(copy, '2026-09-01')).toEqual(await getHome(db, '2026-09-01'));
  }, 240_000);
});
