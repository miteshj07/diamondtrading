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
import { assertOpen, audit, dateInput, decimalInput, idInput, insert, reasonInput, requireParty, textInput } from './common.js';
import type { Db, Queryable } from './db.js';
import { badRequest, conflict, FieldErrors, notFound, parseBody } from './errors.js';
import { recostLot, refreshPurchaseDue, refreshRate } from './ripple.js';
import { checkWeight, lotForUse, parseCarats } from './sales.js';
import { reserveStockIds } from './settings.js';

// ---------------------------------------------------------------------------
// Request shape. Numbers travel as decimal strings ("3508.60", "-35", "1.02")
// so nothing is lost to floating point on the way in or out.
// ---------------------------------------------------------------------------

const text = textInput;
const decimal = decimalInput;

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
  purchaseDate: dateInput,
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
    /** True once a stone was sold, lent, returned or paid for: edits then need a reason. */
    locked: await isLocked(db, id),
  };
}

async function isLocked(db: Queryable, id: number): Promise<boolean> {
  const used = await db.query(
    `SELECT 1 FROM lot_movement m JOIN lot l ON l.id = m.lot_id WHERE l.purchase_id = $1 AND m.voided_at IS NULL AND m.kind <> 'PURCHASE_IN'
     UNION ALL
     SELECT 1 FROM payment_allocation pa JOIN due d ON d.id = pa.due_id WHERE d.purchase_id = $1 AND pa.voided_at IS NULL
     LIMIT 1`,
    [id],
  );
  return used.rows.length > 0;
}

export type PurchaseView = Awaited<ReturnType<typeof getPurchase>>;

// ---------------------------------------------------------------------------
// Saving a purchase
// ---------------------------------------------------------------------------

/** Read the numbers and price every line, or list everything that is wrong. */
function priceDeal(input: z.infer<typeof purchaseInput>) {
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
  return { deal, lines, total, dueDays: dueDays!, due: due! };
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
  const { deal, lines, total, dueDays, due } = priceDeal(input);

  return db.transaction(async (tx) => {
    await assertOpen(tx, input.purchaseDate);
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
          dueDays,
          due,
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
      [input.supplierId, purchaseId, input.settlementCurrency, total.toString(), due],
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

// ---------------------------------------------------------------------------
// Changing a purchase
// ---------------------------------------------------------------------------

const purchaseEdit = purchaseInput.extend({
  /** Every stone of the deal, by id. Stones cannot be added or dropped here. */
  lines: z.array(lineInput.extend({ id: idInput })).min(1),
  reason: text.nullish(),
});

/**
 * Correct a purchase. Once a stone was sold, lent or paid for, a reason is
 * needed, and the payable and every linked profit are worked out again.
 */
export async function updatePurchase(db: Db, id: number, body: unknown): Promise<PurchaseView> {
  const input = parseBody(purchaseEdit, body);
  const { deal, lines, dueDays, due } = priceDeal(input);
  return db.transaction(async (tx) => {
    const before = await getPurchase(tx, id);
    await assertOpen(tx, before.purchaseDate, input.purchaseDate);
    if (before.locked && !input.reason) throw conflict('This purchase already has a sale, memo, return or payment. Type a reason to change it.');
    if (input.lines.length !== before.lots.length || input.lines.some((l) => !before.lots.some((b) => b.id === l.id))) {
      throw badRequest('Stones cannot be added or removed here. Void the purchase and enter it again.');
    }
    await requireParty(tx, input.supplierId, 'supplierId');
    if (input.brokerId != null) await requireParty(tx, input.brokerId, 'brokerId');
    const paid = await tx.query('SELECT 1 FROM payment_allocation pa JOIN due d ON d.id = pa.due_id WHERE d.purchase_id = $1 AND pa.voided_at IS NULL', [id]);
    if (paid.rows.length > 0 && (input.supplierId !== before.supplierId || input.settlementCurrency !== before.settlementCurrency)) {
      throw conflict('A payment is linked to this purchase, so its supplier and currency cannot change. Unlink the payment first.');
    }
    const moved = (
      await tx.query<{ lotId: number; first: string }>(
        `SELECT m.lot_id::int AS "lotId", min(m.movement_date)::text AS first FROM lot_movement m JOIN lot l ON l.id = m.lot_id
          WHERE l.purchase_id = $1 AND m.voided_at IS NULL AND m.kind <> 'PURCHASE_IN' GROUP BY m.lot_id`,
        [id],
      )
    ).rows;
    if (moved.some((m) => m.first < input.purchaseDate)) throw badRequest('A stone of this deal was already moved before that date');

    await tx.query('UPDATE party SET is_supplier = true, updated_at = now() WHERE id = $1 AND NOT is_supplier', [input.supplierId]);
    await tx.query(
      `UPDATE purchase SET purchase_date = $2, invoice_ref = $3, supplier_id = $4, broker_id = $5, settlement_currency = $6, bank_rate = $7,
              default_terms_bps = $8, due_days = $9, due_date = $10, comments = $11, updated_at = now() WHERE id = $1`,
      [id, input.purchaseDate, input.invoiceRef ?? null, input.supplierId, input.brokerId ?? null, input.settlementCurrency,
        deal.bankRate === null ? null : Number(deal.bankRate), Number(deal.defaultTermsBps), dueDays, due, input.comments ?? null],
    );
    const byHand = (await tx.query<{ v: boolean }>('SELECT rate_by_hand AS v FROM purchase WHERE id = $1', [id])).rows[0]!.v;

    for (const [i, line] of input.lines.entries()) {
      const p = lines[i]!;
      const old = before.lots.find((l) => l.id === line.id)!;
      const hasMoved = moved.some((m) => m.lotId === line.id);
      if (hasMoved && old.kind !== line.kind) throw badRequest(`${old.stockId} was already moved, so its type cannot change`);
      if (hasMoved && old.kind !== 'PARCEL' && formatCarats(p.weight) !== old.carats) throw badRequest(`${old.stockId} was already moved, so its weight cannot change`);
      // A dollar cost whose rate the owner typed keeps that rate.
      const keptRate = input.settlementCurrency === 'USD' && byHand && old.costFxRate !== null ? rate(old.costFxRate) : null;
      const costInr = keptRate !== null ? usdToInr(p.costUsd!, keptRate) : p.costInr;
      const costRate = keptRate ?? p.costFxRate;
      await tx.query(
        `UPDATE lot SET kind = $2, shape = $3, carats = $4, pcs = $5, color = $6, clarity = $7, cut = $8, polish = $9, symmetry = $10, fluorescence = $11,
                lab = $12, report_no = $13, measurements = $14, table_pct = $15::numeric, depth_pct = $16::numeric, remarks = $17, pricing_mode = $18,
                rap = $19::bigint, discount_bps = $20, terms_bps = $21, rate_per_carat = $22::bigint, price_per_carat = $23::bigint,
                cost_usd = $24::bigint, cost_inr = $25::bigint, cost_fx_rate = $26, updated_at = now() WHERE id = $1`,
        [line.id, line.kind, line.shape ?? null, Number(p.weight), line.pcs ?? null, line.color ?? null, line.clarity ?? null, line.cut ?? null,
          line.polish ?? null, line.symmetry ?? null, line.fluorescence ?? null, line.lab ?? null, line.reportNo ?? null, line.measurements ?? null,
          p.tablePct, p.depthPct, line.remarks ?? null, line.pricing.mode, p.rap?.toString() ?? null, p.discountBps === null ? null : Number(p.discountBps),
          Number(p.termsBps), p.ratePerCarat?.toString() ?? null, p.pricePerCarat.toString(), p.costUsd?.toString() ?? null, costInr?.toString() ?? null,
          costRate === null ? null : Number(costRate)],
      );
      await tx.query(`UPDATE lot_movement SET movement_date = $2, party_id = $3 WHERE lot_id = $1 AND kind = 'PURCHASE_IN' AND voided_at IS NULL`, [line.id, input.purchaseDate, input.supplierId]);
      await recostLot(tx, line.id);
    }
    await tx.query('UPDATE due SET party_id = $2, currency = $3, due_date = $4, updated_at = now() WHERE purchase_id = $1 AND voided_at IS NULL', [id, input.supplierId, input.settlementCurrency, due]);
    await refreshPurchaseDue(tx, id, 'Purchase corrected');
    await refreshPurchaseRate(tx, id);

    const after = await getPurchase(tx, id);
    await audit(tx, 'purchase', id, before.locked ? 'UNLOCK' : 'UPDATE', { reason: input.reason, before, after });
    return after;
  });
}

async function refreshPurchaseRate(tx: Queryable, purchaseId: number): Promise<void> {
  const d = (await tx.query<{ id: number }>('SELECT id::int AS id FROM due WHERE purchase_id = $1 AND voided_at IS NULL', [purchaseId])).rows[0];
  if (d) await refreshRate(tx, d.id);
}

/** Cancel a purchase nothing has happened to yet. Its Stock IDs stay used. */
export async function voidPurchase(db: Db, id: number, reason: string): Promise<void> {
  const why = parseBody(reasonInput, reason);
  await db.transaction(async (tx) => {
    const before = await getPurchase(tx, id);
    await assertOpen(tx, before.purchaseDate);
    if (before.locked) throw conflict('This purchase already has a sale, memo, return or payment. Undo those first.');
    await tx.query('UPDATE lot SET voided_at = now(), void_reason = $2 WHERE purchase_id = $1', [id, why]);
    await tx.query('UPDATE lot_movement SET voided_at = now(), void_reason = $2 WHERE voided_at IS NULL AND lot_id IN (SELECT id FROM lot WHERE purchase_id = $1)', [id, why]);
    await tx.query('UPDATE due SET voided_at = now(), void_reason = $2 WHERE purchase_id = $1 AND voided_at IS NULL', [id, why]);
    await tx.query('UPDATE purchase SET voided_at = now(), void_reason = $2 WHERE id = $1', [id, why]);
    await audit(tx, 'purchase', id, 'VOID', { reason: why, before });
  });
}

const moveInput = z.object({ date: dateInput, carats: decimal });

/** Send a stone, or part of a parcel, back to the supplier. */
export async function returnToSupplier(db: Db, stockId: string, body: unknown): Promise<void> {
  const input = parseBody(moveInput, body);
  const weight = parseCarats(input.carats);
  await db.transaction(async (tx) => {
    await assertOpen(tx, input.date);
    const lot = await lotForUse(tx, stockId);
    checkWeight(lot, weight, input.date);
    const deal = (await tx.query<{ id: number; supplier: number }>('SELECT p.id::int AS id, p.supplier_id::int AS supplier FROM purchase p JOIN lot l ON l.purchase_id = p.id WHERE l.id = $1', [lot.id])).rows[0]!;
    await insert(tx, 'lot_movement', { lot_id: lot.id, movement_date: input.date, kind: 'PURCHASE_RETURN', carats: Number(weight), party_id: deal.supplier });
    await recostLot(tx, lot.id);
    await refreshPurchaseDue(tx, deal.id, 'Returned to the supplier');
    await refreshPurchaseRate(tx, deal.id);
    await audit(tx, 'lot', lot.id, 'UPDATE', { after: { returnedToSupplier: input.carats, date: input.date } });
  });
}

/** Correct what a parcel weighs now. The cost stays on what is left. */
export async function adjustWeight(db: Db, stockId: string, body: unknown): Promise<void> {
  const input = parseBody(moveInput.extend({ reason: reasonInput }), body);
  const weight = parseCarats(input.carats);
  await db.transaction(async (tx) => {
    await assertOpen(tx, input.date);
    const lot = await lotForUse(tx, stockId);
    if (lot.kind !== 'PARCEL') throw badRequest('Only a parcel can be weighed again. Correct a single stone on its purchase.');
    if (lot.unsold === 0) throw badRequest(`${lot.stockId} has nothing left to weigh`);
    if (input.date < lot.purchaseDate) throw badRequest(`${lot.stockId} was bought on ${lot.purchaseDate}, after this date`);
    const change = weight - BigInt(lot.onHand);
    if (change === 0n) throw badRequest('That is the weight already in the books');
    await insert(tx, 'lot_movement', { lot_id: lot.id, movement_date: input.date, kind: 'ADJUSTMENT', carats: Number(change), note: input.reason });
    await audit(tx, 'lot', lot.id, 'UPDATE', { reason: input.reason, before: { carats: formatCarats(BigInt(lot.onHand)) }, after: { carats: formatCarats(weight) } });
  });
}

export interface PurchaseSummary {
  id: number;
  date: string;
  supplier: string;
  stockIds: string[];
  carats: string;
  currency: 'INR' | 'USD';
  /** Null when everything in it went back to the supplier. */
  amount: string | null;
  pending: string | null;
  dueDate: string;
  /** False while a dollar purchase has no rupee cost yet. */
  rateKnown: boolean;
}

export async function listPurchases(db: Queryable): Promise<PurchaseSummary[]> {
  const rows = (
    await db.query<Omit<PurchaseSummary, 'stockIds' | 'carats'> & { ids: string; carats: number }>(
      `SELECT p.id::int AS id, p.purchase_date::text AS date, s.name AS supplier, l.ids, l.carats, p.settlement_currency AS currency,
              v.amount::text AS amount, v.pending::text AS pending, p.due_date::text AS "dueDate", l.known AS "rateKnown"
         FROM purchase p JOIN party s ON s.id = p.supplier_id
         JOIN (SELECT purchase_id, string_agg(stock_id, '|' ORDER BY id) AS ids, sum(carats)::int AS carats, bool_and(cost_inr IS NOT NULL) AS known FROM lot WHERE voided_at IS NULL GROUP BY purchase_id) l ON l.purchase_id = p.id
         LEFT JOIN v_due_status v ON v.purchase_id = p.id
        WHERE p.voided_at IS NULL ORDER BY p.purchase_date DESC, p.id DESC`,
    )
  ).rows;
  return rows.map(({ ids, ...r }) => ({ ...r, stockIds: ids.split('|'), carats: formatCarats(BigInt(r.carats)), amount: moneyOrNull(r.amount), pending: moneyOrNull(r.pending) }));
}
