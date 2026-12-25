import { PGlite } from '@electric-sql/pglite';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pgliteDb, type Db } from '@diamond/services';
import { migrateFromDisk as migrate } from '../src/migrate.js';

// Drives the real HTTP routes against a real Postgres engine (PGlite, in
// memory). Expected money values were worked out by hand.

let db: Db;
let app: FastifyInstance;
let supplierId: number;

async function call(method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) {
  const response = await app.inject({ method, url, payload: body as never });
  return { status: response.statusCode, body: response.json() as any };
}
const get = (url: string) => call('GET', url);
const post = (url: string, body: unknown) => call('POST', url, body);
const put = (url: string, body: unknown) => call('PUT', url, body);

const count = async (table: string) =>
  Number((await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`)).rows[0]!.n);

const certifiedStone = {
  kind: 'CERTIFIED',
  carats: '1.02',
  shape: 'Round',
  color: 'F',
  clarity: 'VS1',
  lab: 'GIA',
  reportNo: '2141438169',
  pricing: { mode: 'RAP', rap: '5400', discountPct: '-35', termsPct: '-2' },
};

const localDeal = (overrides: Record<string, unknown> = {}) => ({
  purchaseDate: '2026-12-25',
  supplierId,
  settlementCurrency: 'INR',
  bankRate: '83.25',
  dueDays: 7,
  lines: [certifiedStone],
  ...overrides,
});

beforeAll(async () => {
  db = pgliteDb(new PGlite());
  expect(await migrate(db)).toEqual(['001_init.sql', '002_returns_and_rates.sql']);
  app = buildApp(db);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await db.close();
});

describe('setup', () => {
  it('refuses other hosts and other sites', async () => {
    const status = async (headers: Record<string, string>) => (await app.inject({ method: 'GET', url: '/api/stock', headers })).statusCode;
    expect(await status({ host: 'evil.example:3000' })).toBe(403);
    expect(await status({ host: 'localhost.evil.example' })).toBe(403);
    expect(await status({ host: 'localhost:3000', origin: 'https://evil.example' })).toBe(403);
    expect(await status({ host: 'localhost:3000', origin: 'null' })).toBe(403);
    expect(await status({ host: '127.0.0.1:3000', origin: 'http://localhost:5173' })).toBe(200);
  });

  it('answers the health check and applies migrations only once', async () => {
    expect((await get('/api/health')).body).toEqual({ ok: true });
    expect(await migrate(db)).toEqual([]);
  });

  it('creates parties and refuses a duplicate name', async () => {
    const created = await post('/api/parties', { name: 'Shree Gems' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: 'Shree Gems', isSupplier: false, region: 'LOCAL', defaultCurrency: 'INR' });
    supplierId = created.body.id;

    const again = await post('/api/parties', { name: '  shree gems ' });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('A party with that name already exists');

    expect((await post('/api/parties', { name: '' })).status).toBe(400);
    expect((await get('/api/parties?role=pirate')).status).toBe(400);
  });

  it('needs the Stock ID counter before the first purchase', async () => {
    const early = await post('/api/purchases', localDeal());
    expect(early.status).toBe(409);
    expect(await count('purchase')).toBe(0);

    expect((await get('/api/settings/stock-id')).body).toEqual({ prefix: null, next: null });
    expect((await put('/api/settings/stock-id', { prefix: 'RI', next: 3122 })).body).toEqual({ prefix: 'RI', next: 3122 });
    expect((await put('/api/settings/stock-id', { prefix: 'RI', next: 0 })).status).toBe(400);
  });
});

describe('saving a purchase', () => {
  it('prices a certified stone, adds it to stock and creates the payable', async () => {
    const saved = await post('/api/purchases', localDeal());
    expect(saved.status).toBe(201);

    // 5400 x 0.65 x 0.98 = 3439.80/ct; x 1.02 = 3508.60 USD; x 83.25 = 292,090.95 -> 292,091 INR
    expect(saved.body).toMatchObject({
      purchaseDate: '2026-12-25',
      supplierName: 'Shree Gems',
      settlementCurrency: 'INR',
      bankRate: '83.2500',
      dueDays: 7,
      dueDate: '2027-01-01',
      totals: { usd: '3508.60', inr: '292091.00', inrPending: false },
      due: { currency: 'INR', amount: '292091.00', pending: '292091.00', status: 'UNPAID', dueDate: '2027-01-01', overdue: false },
    });
    expect(saved.body.lots).toHaveLength(1);
    expect(saved.body.lots[0]).toMatchObject({
      stockId: 'RI 3122',
      kind: 'CERTIFIED',
      status: 'AVAILABLE',
      carats: '1.02',
      lab: 'GIA',
      reportNo: '2141438169',
      pricing: { mode: 'RAP', priceCurrency: 'USD', rap: '5400.00', discountPct: '-35.00', termsPct: '-2.00', pricePerCarat: '3439.80' },
      costUsd: '3508.60',
      costInr: '292091.00',
      costFxRate: '83.2500',
    });

    // the counter moved on, the supplier is flagged, and the save was logged
    expect((await get('/api/settings/stock-id')).body).toEqual({ prefix: 'RI', next: 3123 });
    expect((await get('/api/parties?role=supplier')).body.map((p: any) => p.name)).toEqual(['Shree Gems']);
    expect(await count('audit_log')).toBe(2); // the party, then the purchase

    // reading it back gives the same record
    expect((await get(`/api/purchases/${saved.body.id}`)).body).toEqual(saved.body);
  });

  it('saves a deal with several lines, default terms and a CASH due date', async () => {
    const saved = await post(
      '/api/purchases',
      localDeal({
        dueDays: 'CASH',
        defaultTermsPct: '-4',
        lines: [
          // 4700 x 0.585 x 0.96 = 2639.52/ct; x 0.73 = 1926.85 USD; x 83.25 = 160,410.26 -> 160,410 INR
          { kind: 'NON_CERT_SINGLE', carats: '0.73', pricing: { mode: 'RAP', rap: '4700', discountPct: '-41.5' } },
          // 48,500 x 0.96 = 46,560/ct; x 12.35 = 575,016 INR
          { kind: 'PARCEL', carats: '12.35', pcs: 40, shape: 'EM (1/3)', color: 'HI', pricing: { mode: 'FLAT_INR', ratePerCarat: '48500' } },
        ],
      }),
    );
    expect(saved.status).toBe(201);
    expect(saved.body.dueDate).toBe('2026-12-25');
    expect(saved.body.lots.map((l: any) => l.stockId)).toEqual(['RI 3123', 'RI 3124']);
    expect(saved.body.lots[0]).toMatchObject({ costUsd: '1926.85', costInr: '160410.00', pricing: { pricePerCarat: '2639.52', termsPct: '-4.00' } });
    expect(saved.body.lots[1]).toMatchObject({ costUsd: null, costInr: '575016.00', pcs: 40, pricing: { priceCurrency: 'INR', pricePerCarat: '46560.00' } });
    // 160,410 + 575,016 = 735,426
    expect(saved.body.totals).toEqual({ usd: '1926.85', inr: '735426.00', inrPending: false });
    expect(saved.body.due).toMatchObject({ currency: 'INR', amount: '735426.00' });
  });

  it('keeps the INR cost pending on an overseas USD purchase', async () => {
    const saved = await post('/api/purchases', localDeal({ settlementCurrency: 'USD', bankRate: null, dueDays: 30 }));
    expect(saved.status).toBe(201);
    expect(saved.body.dueDate).toBe('2027-01-24');
    expect(saved.body.totals).toEqual({ usd: '3508.60', inr: null, inrPending: true });
    expect(saved.body.due).toMatchObject({ currency: 'USD', amount: '3508.60' });
    expect(saved.body.lots[0]).toMatchObject({ stockId: 'RI 3125', costUsd: '3508.60', costInr: null, costFxRate: null });
  });

  it('accepts a typed Stock ID without moving the counter', async () => {
    const before = (await get('/api/settings/stock-id')).body;
    const saved = await post('/api/purchases', localDeal({ lines: [{ ...certifiedStone, stockId: 'OLD 77' }] }));
    expect(saved.status).toBe(201);
    expect(saved.body.lots[0].stockId).toBe('OLD 77');
    expect((await get('/api/settings/stock-id')).body).toEqual(before);
  });
});

describe('refusing a bad purchase', () => {
  it('reports every problem at once', async () => {
    const bad = await post(
      '/api/purchases',
      localDeal({
        bankRate: null,
        lines: [
          { ...certifiedStone, carats: '1.023', reportNo: null },
          { kind: 'PARCEL', carats: '2', pricing: { mode: 'RAP', rap: 'abc', discountPct: '-10' } },
        ],
      }),
    );
    expect(bad.status).toBe(400);
    expect(bad.body.details).toEqual(
      expect.arrayContaining([
        expect.stringContaining('bankRate: Needed to convert'),
        expect.stringContaining('lines.0.carats'),
        expect.stringContaining('lines.0: A certified stone needs a lab and a report number'),
        expect.stringContaining('lines.1.pricing.rap'),
      ]),
    );
  });

  it('refuses an INR-priced stone on a USD settlement', async () => {
    const bad = await post(
      '/api/purchases',
      localDeal({ settlementCurrency: 'USD', lines: [{ kind: 'PARCEL', carats: '2', pricing: { mode: 'FLAT_INR', ratePerCarat: '100' } }] }),
    );
    expect(bad.status).toBe(400);
    expect(bad.body.details.join(' ')).toContain('cannot be settled in USD');
  });

  it('refuses missing lines, an unknown supplier and a bad date', async () => {
    expect((await post('/api/purchases', localDeal({ lines: [] }))).status).toBe(400);
    const unknown = await post('/api/purchases', localDeal({ supplierId: 9999 }));
    expect(unknown.status).toBe(400);
    expect(unknown.body.details).toEqual(['supplierId: no such party']);
    expect((await post('/api/purchases', localDeal({ purchaseDate: '25-12-2026' }))).status).toBe(400);
    expect((await post('/api/purchases', localDeal({ purchaseDate: '2026-02-30' }))).status).toBe(400);
    expect((await post('/api/purchases', localDeal({ dueDays: 'soon' }))).status).toBe(400);
  });

  it('saves nothing when one line fails, and gives the Stock IDs back', async () => {
    const purchases = await count('purchase');
    const lots = await count('lot');
    const dues = await count('due');
    const counter = (await get('/api/settings/stock-id')).body;

    const clash = await post(
      '/api/purchases',
      localDeal({ lines: [certifiedStone, { ...certifiedStone, stockId: 'RI 3122' }] }),
    );
    expect(clash.status).toBe(409);
    expect(clash.body.error).toBe('That Stock ID is already in use');

    expect(await count('purchase')).toBe(purchases);
    expect(await count('lot')).toBe(lots);
    expect(await count('due')).toBe(dues);
    expect((await get('/api/settings/stock-id')).body).toEqual(counter);
  });
});

describe('stock', () => {
  it('lists stock with status and balances, and filters it', async () => {
    const all = await get('/api/stock');
    expect(all.body.map((l: any) => l.stockId)).toEqual(['RI 3122', 'RI 3123', 'RI 3124', 'RI 3125', 'OLD 77']);
    expect(all.body[2]).toMatchObject({ stockId: 'RI 3124', status: 'AVAILABLE', unsoldCarats: '12.35', onMemoCarats: '0.00', onHandCarats: '12.35' });

    expect((await get('/api/stock?status=available')).body).toHaveLength(5);
    expect((await get('/api/stock?status=sold')).body).toHaveLength(0);
    expect((await get('/api/stock?status=lost')).status).toBe(400);
    expect((await get('/api/stock?search=3124')).body.map((l: any) => l.stockId)).toEqual(['RI 3124']);
    // by report number: three of the stones share the sample report
    expect((await get('/api/stock?search=2141438169')).body).toHaveLength(3);
  });

  it('finds one stone by Stock ID, whatever the letter case', async () => {
    const found = await get('/api/stock/ri%203122');
    expect(found.status).toBe(200);
    expect(found.body).toMatchObject({ stockId: 'RI 3122', costInr: '292091.00' });
    expect((await get('/api/stock/NOPE%201')).status).toBe(404);
    expect((await get('/api/purchases/9999')).status).toBe(404);
  });
});
