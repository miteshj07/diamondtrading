import { z } from 'zod';
import { audit } from './common.js';
import type { Db, Queryable } from './db.js';
import { notFound, parseBody } from './errors.js';

const partyInput = z.object({
  name: z.string().trim().min(1),
  isSupplier: z.boolean().optional(),
  isBuyer: z.boolean().optional(),
  isBroker: z.boolean().optional(),
  isStaff: z.boolean().optional(),
  region: z.enum(['LOCAL', 'OVERSEAS']).optional(),
  defaultCurrency: z.enum(['INR', 'USD']).optional(),
  phone: z.string().trim().min(1).nullish(),
  notes: z.string().trim().min(1).nullish(),
});

export interface Party {
  id: number;
  name: string;
  isSupplier: boolean;
  isBuyer: boolean;
  isBroker: boolean;
  isStaff: boolean;
  region: 'LOCAL' | 'OVERSEAS';
  defaultCurrency: 'INR' | 'USD';
  phone: string | null;
  notes: string | null;
}

const PARTY_COLUMNS = `
  id::int AS id, name,
  is_supplier AS "isSupplier", is_buyer AS "isBuyer", is_broker AS "isBroker", is_staff AS "isStaff",
  region, default_currency AS "defaultCurrency", phone, notes`;

export async function createParty(db: Db, body: unknown): Promise<Party> {
  const input = parseBody(partyInput, body);
  return db.transaction(async (tx) => {
    const result = await tx.query<Party>(
      `INSERT INTO party (name, is_supplier, is_buyer, is_broker, is_staff, region, default_currency, phone, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING ${PARTY_COLUMNS}`,
      [
        input.name,
        input.isSupplier ?? false,
        input.isBuyer ?? false,
        input.isBroker ?? false,
        input.isStaff ?? false,
        input.region ?? 'LOCAL',
        input.defaultCurrency ?? 'INR',
        input.phone ?? null,
        input.notes ?? null,
      ],
    );
    await audit(tx, 'party', result.rows[0]!.id, 'CREATE', { after: result.rows[0] });
    return result.rows[0]!;
  });
}

export async function updateParty(db: Db, id: number, body: unknown): Promise<Party> {
  const p = parseBody(partyInput, body);
  return db.transaction(async (tx) => {
    const before = (await tx.query<Party>(`SELECT ${PARTY_COLUMNS} FROM party WHERE id = $1 AND voided_at IS NULL`, [id])).rows[0];
    if (!before) throw notFound('That party was not found');
    const result = await tx.query<Party>(
      `UPDATE party SET name = $2, is_supplier = $3, is_buyer = $4, is_broker = $5, is_staff = $6, region = $7, default_currency = $8, phone = $9, notes = $10, updated_at = now()
        WHERE id = $1 AND voided_at IS NULL RETURNING ${PARTY_COLUMNS}`,
      [id, p.name, p.isSupplier ?? false, p.isBuyer ?? false, p.isBroker ?? false, p.isStaff ?? false, p.region ?? 'LOCAL', p.defaultCurrency ?? 'INR', p.phone ?? null, p.notes ?? null],
    );
    await audit(tx, 'party', id, 'UPDATE', { before, after: result.rows[0] });
    return result.rows[0]!;
  });
}

const ROLE_COLUMN = { supplier: 'is_supplier', buyer: 'is_buyer', broker: 'is_broker', staff: 'is_staff' } as const;
export type PartyRole = keyof typeof ROLE_COLUMN;
export const isPartyRole = (value: string): value is PartyRole => Object.hasOwn(ROLE_COLUMN, value);

export async function listParties(db: Queryable, role?: PartyRole): Promise<Party[]> {
  const filter = role ? `AND ${ROLE_COLUMN[role]}` : '';
  const result = await db.query<Party>(
    `SELECT ${PARTY_COLUMNS} FROM party WHERE voided_at IS NULL ${filter} ORDER BY lower(name)`,
  );
  return result.rows;
}
