import type { Queryable } from './db.js';
import { getBook, getPartyLedger, listAccounts, listDues, listPayments } from './money.js';
import { listSaleExpenses, listSoldLines } from './sales.js';
import { listStock } from './stock.js';
import { type Cell, type Sheet, toXlsx } from './xlsx.js';

const n = (v: string | number | null): Cell => (v === null ? null : { n: String(v) });
const joined = (parts: (string | null)[], by = ' / ') => (parts.some(Boolean) ? parts.map((p) => p ?? '-').join(by) : null);

export const EXPORT_FILES = ['Purchases', 'Sales', 'Payments', 'Stock_List', 'Cash_Bank_Flow'] as const;
export type ExportFile = (typeof EXPORT_FILES)[number];

/**
 * The stock list that is safe to send to brokers: no cost, supplier or
 * profit. Only stones in hand, unless memo stones are asked for too.
 */
export async function brokerStockList(db: Queryable, withMemo: boolean): Promise<Sheet> {
  const lots = (await listStock(db)).filter((l) => (withMemo ? l.unsoldCarats : l.onHandCarats) !== '0.00');
  return {
    name: 'Stock list',
    columns: ['Stock ID', 'Shape', 'Size', 'Color', 'Clarity', 'Cut / Polish / Symm', 'Fluorescence', 'Measurements', 'Table / Depth', 'Lab', 'Report no.'],
    rows: lots.map((l) => [
      l.stockId, l.shape, n(withMemo ? l.unsoldCarats : l.onHandCarats), l.color, l.clarity, joined([l.cut, l.polish, l.symmetry]), l.fluorescence, l.measurements,
      joined([l.tablePct, l.depthPct]), l.lab, l.reportNo,
    ]),
  };
}

export async function partyStatement(db: Queryable, partyId: number): Promise<Sheet> {
  const { entries } = await getPartyLedger(db, partyId);
  return {
    name: 'Statement',
    columns: ['Date', 'Details', 'Currency', 'Amount', 'Balance'],
    rows: entries.map((e) => [e.date, e.text, e.currency, n(e.change), n(e.balance)]),
  };
}

async function purchases(db: Queryable): Promise<Sheet[]> {
  const deals = new Map(
    (
      await db.query<{ lotId: number; date: string; supplier: string; broker: string | null; ref: string | null; currency: string; due: string }>(
        `SELECT l.id::int AS "lotId", p.purchase_date::text AS date, s.name AS supplier, b.name AS broker, p.invoice_ref AS ref, p.settlement_currency AS currency, p.due_date::text AS due
           FROM lot l JOIN purchase p ON p.id = l.purchase_id JOIN party s ON s.id = p.supplier_id LEFT JOIN party b ON b.id = p.broker_id WHERE l.voided_at IS NULL`,
      )
    ).rows.map((d) => [d.lotId, d]),
  );
  return [{
    name: 'Purchases',
    columns: ['Date', 'Stock ID', 'Supplier', 'Broker', 'Invoice ref', 'Type', 'Shape', 'Carats', 'Pcs', 'Color', 'Clarity', 'Cut', 'Polish', 'Symmetry', 'Fluorescence', 'Lab', 'Report no.',
      'Rap USD', 'Discount %', 'Terms %', 'Price per carat', 'Price currency', 'Cost USD', 'Bank rate', 'Cost INR', 'Settled in', 'Due date', 'Status'],
    rows: (await listStock(db)).map((l) => {
      const d = deals.get(l.id)!;
      return [d.date, l.stockId, d.supplier, d.broker, d.ref, l.kind, l.shape, n(l.carats), n(l.pcs), l.color, l.clarity, l.cut, l.polish, l.symmetry, l.fluorescence, l.lab, l.reportNo,
        n(l.pricing.rap), n(l.pricing.discountPct), n(l.pricing.termsPct), n(l.pricing.pricePerCarat), l.pricing.priceCurrency, n(l.costUsd), n(l.costFxRate), n(l.costInr), d.currency, d.due, l.status];
    }),
  }];
}

async function sales(db: Queryable): Promise<Sheet[]> {
  const lines = await listSoldLines(db);
  const expenses = await listSaleExpenses(db);
  const sheet = (name: string, currency: 'INR' | 'USD'): Sheet => ({
    name,
    columns: ['Date', 'Stock ID', 'Buyer', 'Carats', 'Shape', 'Color', 'Clarity', 'Lab', `Amount ${currency}`, ...(currency === 'USD' ? ['Amount INR'] : []), 'Cost INR', 'Net profit INR', 'Net profit %',
      ...(currency === 'USD' ? ['Net profit USD'] : []), 'Expenses on the sale'],
    rows: lines.filter((l) => l.currency === currency).map((l) => [
      l.saleDate, l.stockId, l.buyer, n(l.carats), l.shape, l.color, l.clarity, l.lab, n(l.amount), ...(currency === 'USD' ? [l.amountInr === null ? 'Pending' : n(l.amountInr)] : []), n(l.costInr),
      l.profitInr === null ? 'Pending' : n(l.profitInr), n(l.profitPct), ...(currency === 'USD' ? [n(l.profitUsd)] : []),
      expenses.filter((e) => e.saleId === l.saleId).map((e) => `${e.label}${e.party ? ` ${e.party}` : ''} ${e.currency} ${e.amount}`).join('; ') || null,
    ]),
  });
  return [sheet('Local', 'INR'), sheet('Overseas', 'USD')];
}

async function payments(db: Queryable): Promise<Sheet[]> {
  const dues = await listDues(db);
  const owed = (name: string, direction: string, brokerage: boolean): Sheet => ({
    name,
    columns: ['Deal date', 'Party', 'Stock IDs', 'Currency', 'Amount', 'Pending', 'Status', 'Due date'],
    rows: dues.filter((d) => d.direction === direction && (d.source !== 'PURCHASE' && d.source !== 'SALE') === brokerage)
      .map((d) => [d.dealDate, d.party, d.stockIds.join(', '), d.currency, n(d.amount), n(d.pending), d.status, d.dueDate]),
  });
  return [
    owed('Payables', 'PAYABLE', false), owed('Receivables', 'RECEIVABLE', false), owed('Brokerage and commission', 'PAYABLE', true),
    {
      name: 'Payments',
      columns: ['Date', 'Party', 'In or out', 'Book', 'Currency', 'Amount', 'Unused (advance)', 'Mode', 'Reference', 'Bank rate', 'Stock IDs', 'Remarks'],
      rows: (await listPayments(db)).map((p) => [p.date, p.party, p.direction === 'IN' ? 'In' : 'Out', p.account, p.currency, n(p.amount), n(p.advance), p.mode, p.reference, n(p.rate), p.stockIds.join(', '), p.remarks]),
    },
  ];
}

async function books(db: Queryable, today: string): Promise<Sheet[]> {
  const sheets: Sheet[] = [];
  const used = new Set<string>();
  for (const a of await listAccounts(db)) {
    const book = await getBook(db, a.id, '0001-01-01', today);
    // Excel refuses two sheets with one name, and cuts names at 31 letters.
    let name = a.name.slice(0, 27);
    if (used.has(name.toLowerCase())) name = `${name} ${a.id}`;
    used.add(name.toLowerCase());
    sheets.push({
      name,
      columns: ['Date', 'Details', `In ${a.currency}`, `Out ${a.currency}`, 'Balance'],
      rows: [[null, 'Opening balance', null, null, n(book.opening)],
        ...book.lines.map((l): Cell[] => [l.date, l.text, l.change.startsWith('-') ? null : n(l.change), l.change.startsWith('-') ? n(l.change.slice(1)) : null, n(l.balance)])],
    });
  }
  return sheets.length > 0 ? sheets : [{ name: 'No books yet', columns: ['Date', 'Details', 'In', 'Out', 'Balance'], rows: [] }];
}

export async function exportExcel(db: Queryable, file: ExportFile, today: string): Promise<Uint8Array<ArrayBuffer>> {
  switch (file) {
    case 'Purchases':
      return toXlsx(await purchases(db));
    case 'Sales':
      return toXlsx(await sales(db));
    case 'Payments':
      return toXlsx(await payments(db));
    case 'Stock_List':
      return toXlsx([await brokerStockList(db, false)]);
    case 'Cash_Bank_Flow':
      return toXlsx(await books(db, today));
  }
}
