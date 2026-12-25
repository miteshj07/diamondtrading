import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Db } from '@diamond/services';
import { pgDb } from '../src/db.js';
import { migrateFromDisk as migrate } from '../src/migrate.js';

// The other API tests talk to PGlite directly. This one goes through the
// node-postgres driver over a real TCP connection, the way a hosted
// Postgres is reached, to prove that adapter returns the same shapes.

let lite: PGlite;
let server: PGLiteSocketServer;
let db: Db;
let app: FastifyInstance;

beforeAll(async () => {
  lite = await PGlite.create();
  server = new PGLiteSocketServer({ db: lite, port: 0, host: '127.0.0.1' });
  await server.start();
  db = pgDb(`postgres://postgres:postgres@${server.getServerConn()}/postgres`);
  expect(await migrate(db)).toEqual(['001_init.sql', '002_returns_and_rates.sql']);
  app = buildApp(db);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await db.close();
  await server.stop();
  await lite.close();
});

describe('node-postgres adapter', () => {
  it('saves and reads a purchase with the same values as the in-memory adapter', async () => {
    const send = async (method: 'POST' | 'PUT' | 'GET', url: string, payload?: unknown) => {
      const response = await app.inject({ method, url, payload: payload as never });
      return { status: response.statusCode, body: response.json() as any };
    };

    await send('PUT', '/api/settings/stock-id', { prefix: 'RI', next: 3122 });
    const supplier = await send('POST', '/api/parties', { name: 'Shree Gems' });
    expect(supplier.status).toBe(201);

    const deal = {
      purchaseDate: '2026-12-25',
      supplierId: supplier.body.id,
      settlementCurrency: 'INR',
      bankRate: '83.25',
      dueDays: 7,
      lines: [
        {
          kind: 'CERTIFIED',
          carats: '1.02',
          lab: 'GIA',
          reportNo: '2141438169',
          tablePct: '57',
          depthPct: '61.8',
          pricing: { mode: 'RAP', rap: '5400', discountPct: '-35', termsPct: '-2' },
        },
      ],
    };
    const saved = await send('POST', '/api/purchases', deal);
    expect(saved.status).toBe(201);
    expect(saved.body).toMatchObject({
      purchaseDate: '2026-12-25',
      dueDate: '2027-01-01',
      bankRate: '83.2500',
      totals: { usd: '3508.60', inr: '292091.00', inrPending: false },
      due: { currency: 'INR', amount: '292091.00', status: 'UNPAID', dueDate: '2027-01-01', overdue: false },
    });
    expect(saved.body.lots[0]).toMatchObject({
      stockId: 'RI 3122',
      status: 'AVAILABLE',
      carats: '1.02',
      tablePct: '57.00',
      depthPct: '61.80',
      costUsd: '3508.60',
      costInr: '292091.00',
    });
    expect(typeof saved.body.id).toBe('number');
    expect((await send('GET', `/api/purchases/${saved.body.id}`)).body).toEqual(saved.body);

    // a failed save rolls back through the driver's transaction too
    const clash = await send('POST', '/api/purchases', { ...deal, lines: [deal.lines[0], { ...deal.lines[0], stockId: 'RI 3122' }] });
    expect(clash.status).toBe(409);
    expect(clash.body.error).toBe('That Stock ID is already in use');
    expect((await send('GET', '/api/settings/stock-id')).body).toEqual({ prefix: 'RI', next: 3123 });
    expect((await send('GET', '/api/stock')).body).toHaveLength(1);
  });
});
