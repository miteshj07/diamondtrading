import Fastify, { type FastifyInstance } from 'fastify';
import {
  AppError,
  badRequest,
  createParty,
  createPurchase,
  getPurchase,
  getStock,
  getStockIdCounter,
  isPartyRole,
  listParties,
  listStock,
  setStockIdCounter,
  type Db,
} from '@diamond/services';

/** Postgres error codes that mean "the request was wrong", not "the server broke". */
const DB_ERRORS: Record<string, { status: number; message: string }> = {
  '23505': { status: 409, message: 'That value is already in use' },
  '23503': { status: 400, message: 'A linked record does not exist' },
  '23514': { status: 400, message: 'The data breaks a business rule' },
  '23502': { status: 400, message: 'A required value is missing' },
};

function dbErrorMessage(error: { code?: string; constraint?: string; message?: string }): string | null {
  if (error.code === '23505' && error.constraint === 'lot_stock_id_key') return 'That Stock ID is already in use';
  if (error.code === '23505' && error.constraint === 'party_name_uq') return 'A party with that name already exists';
  // Guards written in the migration raise check_violation with a readable message.
  if (error.code === '23514' && error.message && !error.message.includes('violates check constraint')) return error.message;
  return null;
}

/**
 * The HTTP API. There is no login yet, so this must only ever listen on
 * localhost or behind something that authenticates.
 */
export function buildApp(db: Db): FastifyInstance {
  const app = Fastify({ logger: false });

  // With no login, "local only" is the lock. Checking the names stops a web
  // page from reaching this server through DNS rebinding or a cross-site post.
  app.addHook('onRequest', async (request, reply) => {
    const local = (address: string) => {
      try {
        return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(address).hostname);
      } catch {
        return false;
      }
    };
    const { host, origin } = request.headers;
    if (!host || !local(`http://${host}`) || (origin !== undefined && !local(origin))) {
      return reply.code(403).send({ error: 'This server only answers this computer', details: [] });
    }
  });

  app.setErrorHandler((error: Error & { code?: string; statusCode?: number; constraint?: string }, _request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.status).send({ error: error.message, details: error.details });
    }
    const known = error.code ? DB_ERRORS[error.code] : undefined;
    if (known) {
      return reply.code(known.status).send({ error: dbErrorMessage(error) ?? known.message, details: [] });
    }
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: error.message, details: [] });
    }
    app.log.error(error);
    return reply.code(500).send({ error: 'Something went wrong on the server', details: [] });
  });

  app.get('/api/health', async () => {
    await db.query('SELECT 1');
    return { ok: true };
  });

  // Parties
  app.get('/api/parties', async (request) => {
    const { role } = request.query as { role?: string };
    if (role !== undefined && !isPartyRole(role)) throw badRequest('role must be supplier, buyer, broker or staff');
    return listParties(db, role);
  });
  app.post('/api/parties', async (request, reply) => {
    const party = await createParty(db, request.body);
    return reply.code(201).send(party);
  });

  // Stock ID prefix and next number
  app.get('/api/settings/stock-id', async () => (await getStockIdCounter(db)) ?? { prefix: null, next: null });
  app.put('/api/settings/stock-id', async (request) => setStockIdCounter(db, request.body));

  // Purchases
  app.post('/api/purchases', async (request, reply) => {
    const purchase = await createPurchase(db, request.body);
    return reply.code(201).send(purchase);
  });
  app.get('/api/purchases/:id', async (request) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id) || id < 1) throw badRequest('Purchase id must be a whole number');
    return getPurchase(db, id);
  });

  // Stock
  app.get('/api/stock', async (request) => {
    const { status, search } = request.query as { status?: string; search?: string };
    return listStock(db, { status, search });
  });
  app.get('/api/stock/:stockId', async (request) => getStock(db, (request.params as { stockId: string }).stockId));

  return app;
}
