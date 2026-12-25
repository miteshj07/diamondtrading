import { z } from 'zod';
import type { Db } from './db.js';
import { parseBody } from './errors.js';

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
  const result = await db.query<Party>(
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
  return result.rows[0]!;
}

const ROLE_COLUMN = { supplier: 'is_supplier', buyer: 'is_buyer', broker: 'is_broker', staff: 'is_staff' } as const;
export type PartyRole = keyof typeof ROLE_COLUMN;
export const isPartyRole = (value: string): value is PartyRole => Object.hasOwn(ROLE_COLUMN, value);

export async function listParties(db: Db, role?: PartyRole): Promise<Party[]> {
  const filter = role ? `AND ${ROLE_COLUMN[role]}` : '';
  const result = await db.query<Party>(
    `SELECT ${PARTY_COLUMNS} FROM party WHERE voided_at IS NULL ${filter} ORDER BY lower(name)`,
  );
  return result.rows;
}
