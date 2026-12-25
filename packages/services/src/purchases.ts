import {
  carats,
  dueDate,
  formatCarats,
  formatMoney,
  formatPct,
  formatRate,
  money,
  parseDueDays,
  pct,
  priceLine,
  rate,
  usdToInr,
  type Bps,
  type Minor,
  type Rate,
} from '@diamond/core';
import { z } from 'zod';
import type { Db, Queryable } from './db.js';
import { badRequest, FieldErrors, notFound, parseBody } from './errors.js';
import { reserveStockIds } from './settings.js';

// ---------------------------------------------------------------------------
// Request shape. Numbers travel as decimal strings ("3508.60", "-35", "1.02")
// so nothing is lost to floating point on the way in or out.
// ---------------------------------------------------------------------------

const text = z.string().trim().min(1);
const decimal = z.string().trim().min(1);

const pricingInput = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('RAP'), rap: decimal, discountPct: decimal, termsPct: decimal.nullish() }),
  z.object({ mode: z.literal('FLAT_USD'), ratePerCarat: decimal, termsPct: decimal.nullish() }),
  z.object({ mode: z.literal('FLAT_INR'), ratePerCarat: decimal, termsPct: decimal.nullish() }),
]);

const lineInput = z.object({
  /** Leave out to take the next Stock ID in sequence. */
  stockId: text.nullish(),
  sellerRef: text.nullish(),
  kind: z.enum(['CERTIFIED', 'NON_CERT_SINGLE', 'PARCEL']),
  carats: decimal,
  pcs: z.number().int().positive().nullish(),
  shape: text.nullish(),
  color: text.nullish(),
  clarity: text.nullish(),
  cut: text.nullish(),
  polish: text.nullish(),
  symmetry: text.nullish(),
  fluorescence: text.nullish(),
  lab: text.nullish(),
  reportNo: text.nullish(),
  measurements: text.nullish(),
  tablePct: decimal.nullish(),
  depthPct: decimal.nullish(),
  culet: text.nullish(),
  girdle: text.nullish(),
  brown: text.nullish(),
  milky: text.nullish(),
  natts: text.nullish(),
  remarks: text.nullish(),
  pricing: pricingInput,
});

const purchaseInput = z.object({
  purchaseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
  invoiceRef: text.nullish(),
  supplierId: z.number().int().positive(),
  /** Reference only. A purchase broker never creates a due. */
  brokerId: z.number().int().positive().nullish(),
  settlementCurrency: z.enum(['INR', 'USD']),
  /** INR per USD. Needed when USD-priced stones are settled in INR. */
  bankRate: decimal.nullish(),
  /** Used by any line that does not set its own terms. */
  defaultTermsPct: decimal.nullish(),
  /** "CASH" or a number of credit days. */
  dueDays: z.union([z.number().int().min(0), z.string().trim().min(1)]),
  comments: text.nullish(),
  lines: z.array(lineInput).min(1, 'Add at least one stone or lot'),
});

type LineInput = z.infer<typeof lineInput>;

// ---------------------------------------------------------------------------
// Pricing a line
// ---------------------------------------------------------------------------

interface PricedLine {
  weight: bigint;
  rap: Minor | null;
  discountBps: Bps | null;
  termsBps: Bps;
  ratePerCarat: Minor | null;
  pricePerCarat: Minor;
  costUsd: Minor | null;
  /** Null while the INR value is pending conversion. */
  costInr: Minor | null;
  costFxRate: Rate | null;
  tablePct: string | null;
  depthPct: string | null;
}

interface DealTerms {
  settlement: 'INR' | 'USD';
  bankRate: Rate | null;
  defaultTermsBps: Bps;
}

function priceOneLine(line: LineInput, label: string, deal: DealTerms, errors: FieldErrors): PricedLine | undefined {
  const p = line.pricing;
  const weight = errors.read(`${label}.carats`, () => carats(line.carats));
  const termsBps = p.termsPct != null ? errors.read(`${label}.pricing.termsPct`, () => pct(p.termsPct!)) : deal.defaultTermsBps;
  const tablePct = line.tablePct != null ? errors.read(`${label}.tablePct`, () => formatPct(pct(line.tablePct!))) : null;
  const depthPct = line.depthPct != null ? errors.read(`${label}.depthPct`, () => formatPct(pct(line.depthPct!))) : null;

  let rap: Minor | null | undefined = null;
  let discountBps: Bps | null | undefined = null;
  let ratePerCarat: Minor | null | undefined = null;
  if (p.mode === 'RAP') {
    rap = errors.read(`${label}.pricing.rap`, () => money(p.rap));
    discountBps = errors.read(`${label}.pricing.discountPct`, () => pct(p.discountPct));
  } else {
    ratePerCarat = errors.read(`${label}.pricing.ratePerCarat`, () => money(p.ratePerCarat));
  }

  if (line.kind === 'CERTIFIED' && (!line.lab || !line.reportNo)) {
    errors.add(label, 'A certified stone needs a lab and a report number');
  }
  if (p.mode === 'FLAT_INR' && deal.settlement === 'USD') {
    errors.add(`${label}.pricing.mode`, 'A stone priced in INR cannot be settled in USD');
  }

  if (
    weight === undefined || termsBps === undefined || tablePct === undefined || depthPct === undefined ||
    rap === undefined || discountBps === undefined || ratePerCarat === undefined
  ) {
    return undefined;
  }

  const priced = errors.read(label, () =>
    p.mode === 'RAP'
      ? priceLine({ mode: 'RAP', rap: rap!, discountBps: discountBps!, termsBps }, weight)
      : priceLine({ mode: 'FLAT', ratePerCarat: ratePerCarat!, termsBps }, weight),
  );
  if (!priced) return undefined;

  const base = { weight, rap, discountBps, termsBps, ratePerCarat, pricePerCarat: priced.pricePerCarat, tablePct, depthPct };

  if (p.mode === 'FLAT_INR') {
    return { ...base, costUsd: null, costInr: priced.total, costFxRate: null };
  }
  // Priced in USD.
  if (deal.settlement === 'USD') {
    // Overseas: the INR cost stays pending until the payment carries a rate.
    return { ...base, costUsd: priced.total, costInr: null, costFxRate: null };
  }
  if (deal.bankRate === null) return undefined; // reported once, at deal level
  return { ...base, costUsd: priced.total, costInr: usdToInr(priced.total, deal.bankRate), costFxRate: deal.bankRate };
}

// ---------------------------------------------------------------------------
// Reading a purchase back
// ---------------------------------------------------------------------------

interface PurchaseRow {
  id: number;
  purchaseDate: string;
  invoiceRef: string | null;
  supplierId: number;
  supplierName: string;
  brokerId: number | null;
  settlementCurrency: 'INR' | 'USD';
  bankRate: number | null;
  defaultTermsBps: number;
  dueDays: number;
  dueDate: string;
  comments: string | null;
}

interface LotRow {
  id: number;
  stock_id: string;
  seller_ref: string | null;
  kind: string;
  carats: number;
  pcs: number | null;
  shape: string | null;
  color: string | null;
  clarity: string | null;
  cut: string | null;
  polish: string | null;
  symmetry: string | null;
  fluorescence: string | null;
  lab: string | null;
  report_no: string | null;
  measurements: string | null;
  table_pct: string | null;
  depth_pct: string | null;
  culet: string | null;
  girdle: string | null;
  brown: string | null;
  milky: string | null;
  natts: string | null;
  remarks: string | null;
  pricing_mode: 'RAP' | 'FLAT_USD' | 'FLAT_INR';
  rap: string | null;
  discount_bps: number | null;
  terms_bps: number;
  rate_per_carat: string | null;
  price_per_carat: string;
  cost_usd: string | null;
  cost_inr: string | null;
  cost_fx_rate: number | null;
  status: string;
}

const moneyOrNull = (v: string | null) => (v === null ? null : formatMoney(BigInt(v)));
const pctOrNull = (v: number | null) => (v === null ? null : formatPct(BigInt(v)));
const rateOrNull = (v: number | null) => (v === null ? null : formatRate(BigInt(v)));

function lotView(r: LotRow) {
  return {
    id: r.id,
    stockId: r.stock_id,
    sellerRef: r.seller_ref,
    kind: r.kind,
    status: r.status,
    carats: formatCarats(BigInt(r.carats)),
    pcs: r.pcs,
    shape: r.shape,
    color: r.color,
    clarity: r.clarity,
    cut: r.cut,
    polish: r.polish,
    symmetry: r.symmetry,
    fluorescence: r.fluorescence,
    lab: r.lab,
    reportNo: r.report_no,
    measurements: r.measurements,
    tablePct: r.table_pct,
    depthPct: r.depth_pct,
    culet: r.culet,
    girdle: r.girdle,
    brown: r.brown,
    milky: r.milky,
    natts: r.natts,
    remarks: r.remarks,
    pricing: {
      mode: r.pricing_mode,
      priceCurrency: r.pricing_mode === 'FLAT_INR' ? 'INR' : 'USD',
      rap: moneyOrNull(r.rap),
      discountPct: pctOrNull(r.discount_bps),
      termsPct: formatPct(BigInt(r.terms_bps)),
      ratePerCarat: moneyOrNull(r.rate_per_carat),
      pricePerCarat: formatMoney(BigInt(r.price_per_carat)),
    },
    costUsd: moneyOrNull(r.cost_usd),
    /** Null means pending conversion. */
    costInr: moneyOrNull(r.cost_inr),
    costFxRate: rateOrNull(r.cost_fx_rate),
  };
}

export const LOT_COLUMNS = `
  l.id::int AS id, l.stock_id, l.seller_ref, l.kind, l.carats, l.pcs, l.shape, l.color, l.clarity, l.cut,
  l.polish, l.symmetry, l.fluorescence, l.lab, l.report_no, l.measurements,
  l.table_pct::text AS table_pct, l.depth_pct::text AS depth_pct, l.culet, l.girdle, l.brown, l.milky,
  l.natts, l.remarks, l.pricing_mode, l.rap::text AS rap, l.discount_bps, l.terms_bps,
  l.rate_per_carat::text AS rate_per_carat, l.price_per_carat::text AS price_per_carat,
  l.cost_usd::text AS cost_usd, l.cost_inr::text AS cost_inr, l.cost_fx_rate, b.status`;

export type LotView = ReturnType<typeof lotView>;
export const toLotView = (row: unknown): LotView => lotView(row as LotRow);

const sum = (values: (string | null)[]): bigint => values.reduce((a, v) => a + (v === null ? 0n : BigInt(v)), 0n);

export async function getPurchase(db: Queryable, id: number) {
  const header = (
    await db.query<PurchaseRow>(
      `SELECT p.id::int AS id, p.purchase_date::text AS "purchaseDate", p.invoice_ref AS "invoiceRef",
              p.supplier_id::int AS "supplierId", s.name AS "supplierName", p.broker_id::int AS "brokerId",
              p.settlement_currency AS "settlementCurrency", p.bank_rate AS "bankRate",
              p.default_terms_bps AS "defaultTermsBps", p.due_days AS "dueDays",
              p.due_date::text AS "dueDate", p.comments
         FROM purchase p JOIN party s ON s.id = p.supplier_id
        WHERE p.id = $1 AND p.voided_at IS NULL`,
      [id],
    )
  ).rows[0];
  if (!header) throw notFound(`Purchase ${id} not found`);

  const lots = (
    await db.query<LotRow>(
      `SELECT ${LOT_COLUMNS}
         FROM lot l JOIN v_lot_balance b ON b.lot_id = l.id
        WHERE l.purchase_id = $1 AND l.voided_at IS NULL
        ORDER BY l.id`,
      [id],
    )
  ).rows;

  const due = (
    await db.query<{ id: number; currency: string; amount: string; pending: string; status: string; dueDate: string; overdue: boolean }>(
      `SELECT due_id::int AS id, currency, amount::text AS amount, pending::text AS pending, status,
              due_date::text AS "dueDate", overdue
         FROM v_due_status WHERE purchase_id = $1`,
      [id],
    )
  ).rows[0];

  const inrPending = lots.some((l) => l.cost_inr === null);
  const anyUsd = lots.some((l) => l.cost_usd !== null);
  return {
    id: header.id,
    purchaseDate: header.purchaseDate,
    invoiceRef: header.invoiceRef,
    supplierId: header.supplierId,
    supplierName: header.supplierName,
    brokerId: header.brokerId,
    settlementCurrency: header.settlementCurrency,
    bankRate: rateOrNull(header.bankRate),
    defaultTermsPct: formatPct(BigInt(header.defaultTermsBps)),
    dueDays: header.dueDays,
    dueDate: header.dueDate,
    comments: header.comments,
    totals: {
      usd: anyUsd ? formatMoney(sum(lots.map((l) => l.cost_usd))) : null,
      /** Null while any stone is pending conversion. */
      inr: inrPending ? null : formatMoney(sum(lots.map((l) => l.cost_inr))),
      inrPending,
    },
    due: due
      ? { ...due, amount: formatMoney(BigInt(due.amount)), pending: formatMoney(BigInt(due.pending)) }
      : null,
    lots: lots.map(lotView),
  };
}

export type PurchaseView = Awaited<ReturnType<typeof getPurchase>>;

// ---------------------------------------------------------------------------
// Saving a purchase
// ---------------------------------------------------------------------------

async function requireParty(tx: Queryable, id: number, field: string): Promise<void> {
  const found = await tx.query('SELECT 1 FROM party WHERE id = $1 AND voided_at IS NULL', [id]);
  if (found.rows.length === 0) throw badRequest('Some fields are missing or invalid', [`${field}: no such party`]);
}

/**
 * Save a purchase deal. In one transaction this:
 *   - prices every stone or lot with the shared calculation module;
 *   - gives each line the next Stock ID unless one was typed;
 *   - adds each lot to stock as Available (the database writes the
 *     PURCHASE_IN movement);
 *   - creates one payable for the deal total, with its due date;
 *   - writes the audit log.
 */
export async function createPurchase(db: Db, body: unknown, userId: number | null = null): Promise<PurchaseView> {
  const input = parseBody(purchaseInput, body);
  const errors = new FieldErrors();

  const bankRate = input.bankRate != null ? errors.read('bankRate', () => rate(input.bankRate!)) : null;
  const defaultTermsBps = input.defaultTermsPct != null ? errors.read('defaultTermsPct', () => pct(input.defaultTermsPct!)) : 0n;
  const dueDays = errors.read('dueDays', () => parseDueDays(input.dueDays));
  const due = dueDays === undefined ? undefined : errors.read('purchaseDate', () => dueDate(input.purchaseDate, dueDays));
  if (bankRate !== undefined && bankRate !== null && bankRate <= 0n) errors.add('bankRate', 'Must be greater than zero');

  const usdPricedLocal = input.settlementCurrency === 'INR' && input.lines.some((l) => l.pricing.mode !== 'FLAT_INR');
  if (usdPricedLocal && bankRate === null) {
    errors.add('bankRate', 'Needed to convert USD-priced stones for an INR settlement');
  }

  const deal: DealTerms = {
    settlement: input.settlementCurrency,
    bankRate: bankRate && bankRate > 0n ? bankRate : null,
    defaultTermsBps: defaultTermsBps ?? 0n,
  };
  const priced = input.lines.map((line, i) => priceOneLine(line, `lines.${i}`, deal, errors));
  errors.throwIfAny();

  const lines = priced as PricedLine[];
  const total = lines.reduce((a, l) => a + (input.settlementCurrency === 'INR' ? l.costInr! : l.costUsd!), 0n);
  if (total <= 0n) throw badRequest('The deal total must be greater than zero');

  return db.transaction(async (tx) => {
    await requireParty(tx, input.supplierId, 'supplierId');
    if (input.brokerId != null) await requireParty(tx, input.brokerId, 'brokerId');
    await tx.query('UPDATE party SET is_supplier = true, updated_at = now() WHERE id = $1 AND NOT is_supplier', [input.supplierId]);
    if (input.brokerId != null) {
      await tx.query('UPDATE party SET is_broker = true, updated_at = now() WHERE id = $1 AND NOT is_broker', [input.brokerId]);
    }

    const reserved = await reserveStockIds(tx, input.lines.filter((l) => !l.stockId).length);

    const purchaseId = (
      await tx.query<{ id: number }>(
        `INSERT INTO purchase (purchase_date, invoice_ref, supplier_id, broker_id, settlement_currency, bank_rate,
                               default_terms_bps, due_days, due_date, comments, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id::int AS id`,
        [
          input.purchaseDate,
          input.invoiceRef ?? null,
          input.supplierId,
          input.brokerId ?? null,
          input.settlementCurrency,
          deal.bankRate === null ? null : Number(deal.bankRate),
          Number(deal.defaultTermsBps),
          dueDays!,
          due!,
          input.comments ?? null,
          userId,
        ],
      )
    ).rows[0]!.id;

    for (const [i, line] of input.lines.entries()) {
      const p = lines[i]!;
      await tx.query(
        `INSERT INTO lot (stock_id, purchase_id, seller_ref, kind, shape, carats, pcs, color, clarity, cut, polish,
                          symmetry, fluorescence, lab, report_no, measurements, table_pct, depth_pct, culet, girdle,
                          brown, milky, natts, remarks, pricing_mode, rap, discount_bps, terms_bps, rate_per_carat,
                          price_per_carat, cost_usd, cost_inr, cost_fx_rate, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::numeric, $18::numeric,
                 $19, $20, $21, $22, $23, $24, $25, $26::bigint, $27, $28, $29::bigint, $30::bigint, $31::bigint,
                 $32::bigint, $33, $34)`,
        [
          line.stockId ?? reserved.shift()!,
          purchaseId,
          line.sellerRef ?? null,
          line.kind,
          line.shape ?? null,
          Number(p.weight),
          line.pcs ?? null,
          line.color ?? null,
          line.clarity ?? null,
          line.cut ?? null,
          line.polish ?? null,
          line.symmetry ?? null,
          line.fluorescence ?? null,
          line.lab ?? null,
          line.reportNo ?? null,
          line.measurements ?? null,
          p.tablePct,
          p.depthPct,
          line.culet ?? null,
          line.girdle ?? null,
          line.brown ?? null,
          line.milky ?? null,
          line.natts ?? null,
          line.remarks ?? null,
          line.pricing.mode,
          p.rap === null ? null : p.rap.toString(),
          p.discountBps === null ? null : Number(p.discountBps),
          Number(p.termsBps),
          p.ratePerCarat === null ? null : p.ratePerCarat.toString(),
          p.pricePerCarat.toString(),
          p.costUsd === null ? null : p.costUsd.toString(),
          p.costInr === null ? null : p.costInr.toString(),
          p.costFxRate === null ? null : Number(p.costFxRate),
          userId,
        ],
      );
    }

    await tx.query(
      `INSERT INTO due (direction, party_id, purchase_id, currency, amount, due_date)
       VALUES ('PAYABLE', $1, $2, $3, $4::bigint, $5)`,
      [input.supplierId, purchaseId, input.settlementCurrency, total.toString(), due!],
    );

    const saved = await getPurchase(tx, purchaseId);
    await tx.query(
      `INSERT INTO audit_log (user_id, table_name, record_id, action, after)
       VALUES ($1, 'purchase', $2, 'CREATE', $3::jsonb)`,
      [userId, purchaseId, JSON.stringify(saved)],
    );
    return saved;
  });
}
