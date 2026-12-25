import {
  carats as toCarats,
  dueDate,
  formatCarats,
  formatMoney,
  formatStockId,
  money,
  pct,
  priceLine,
  rate,
  usdToInr,
} from '@diamond/core';
import {
  AppError,
  createPurchase,
  getPurchase,
  getStockIdCounter,
  listParties,
  setStockIdCounter,
  updatePurchase,
  type Db,
  type Party,
  type PurchaseView,
  type StockIdCounter,
} from '@diamond/services';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { attempt, dateLabel, inr, moneyIn, todayIso, usd } from '../format.js';
import type { Go } from '../route.js';
import { Field, PartyPicker, Problems, StonePaper } from '../ui.js';

type Mode = 'RAP' | 'FLAT_USD' | 'FLAT_INR';
type Kind = 'CERTIFIED' | 'NON_CERT_SINGLE' | 'PARCEL';
type Currency = 'INR' | 'USD';

interface LineDraft {
  key: number;
  /** Set when correcting a saved stone. */
  id: number | null;
  stockId: string;
  kind: Kind;
  carats: string;
  pcs: string;
  shape: string;
  color: string;
  clarity: string;
  cut: string;
  polish: string;
  symmetry: string;
  fluorescence: string;
  lab: string;
  reportNo: string;
  measurements: string;
  tablePct: string;
  depthPct: string;
  remarks: string;
  mode: Mode;
  rap: string;
  discountPct: string;
  termsPct: string;
  ratePerCarat: string;
  more: boolean;
}

interface DealDraft {
  purchaseDate: string;
  supplierId: string;
  brokerId: string;
  settlementCurrency: Currency;
  bankRate: string;
  defaultTermsPct: string;
  cash: boolean;
  dueDays: string;
  invoiceRef: string;
  comments: string;
  lines: LineDraft[];
}

let nextKey = 1;
const newLine = (like?: LineDraft): LineDraft => ({
  key: nextKey++,
  id: null,
  stockId: '',
  kind: like?.kind ?? 'CERTIFIED',
  carats: '',
  pcs: '',
  shape: '',
  color: '',
  clarity: '',
  cut: '',
  polish: '',
  symmetry: '',
  fluorescence: '',
  lab: like?.lab ?? '',
  reportNo: '',
  measurements: '',
  tablePct: '',
  depthPct: '',
  remarks: '',
  mode: like?.mode ?? 'RAP',
  rap: '',
  discountPct: '',
  termsPct: '',
  ratePerCarat: '',
  more: false,
});

const newDeal = (): DealDraft => ({
  purchaseDate: todayIso(),
  supplierId: '',
  brokerId: '',
  settlementCurrency: 'INR',
  bankRate: '',
  defaultTermsPct: '',
  cash: true,
  dueDays: '',
  invoiceRef: '',
  comments: '',
  lines: [newLine()],
});

/** A saved purchase, back in the form to be corrected. */
const draftOf = (p: PurchaseView): DealDraft => ({
  purchaseDate: p.purchaseDate,
  supplierId: String(p.supplierId),
  brokerId: p.brokerId ? String(p.brokerId) : '',
  settlementCurrency: p.settlementCurrency,
  bankRate: p.bankRate ? String(Number(p.bankRate)) : '',
  defaultTermsPct: '',
  cash: p.dueDays === 0,
  dueDays: p.dueDays === 0 ? '' : String(p.dueDays),
  invoiceRef: p.invoiceRef ?? '',
  comments: p.comments ?? '',
  lines: p.lots.map((l) => ({
    ...newLine(),
    id: l.id,
    stockId: l.stockId,
    kind: l.kind as Kind,
    carats: l.carats,
    pcs: l.pcs === null ? '' : String(l.pcs),
    shape: l.shape ?? '',
    color: l.color ?? '',
    clarity: l.clarity ?? '',
    cut: l.cut ?? '',
    polish: l.polish ?? '',
    symmetry: l.symmetry ?? '',
    fluorescence: l.fluorescence ?? '',
    lab: l.lab ?? '',
    reportNo: l.reportNo ?? '',
    measurements: l.measurements ?? '',
    tablePct: l.tablePct ?? '',
    depthPct: l.depthPct ?? '',
    remarks: l.remarks ?? '',
    mode: l.pricing.mode,
    rap: l.pricing.rap ?? '',
    discountPct: l.pricing.discountPct ?? '',
    termsPct: l.pricing.termsPct,
    ratePerCarat: l.pricing.ratePerCarat ?? '',
  })),
});

// A half-typed purchase survives a look at another screen.
let unsaved: DealDraft | null = null;

// ---------------------------------------------------------------------------
// Live pricing, using the same calculation module that saves the deal
// ---------------------------------------------------------------------------

interface Preview {
  currency: Currency;
  perCarat: string | null;
  total: bigint | null;
  totalInr: bigint | null;
  weight: bigint | null;
}

function preview(line: LineDraft, deal: DealDraft): Preview {
  const currency: Currency = line.mode === 'FLAT_INR' ? 'INR' : 'USD';
  const weight = attempt(() => toCarats(line.carats.trim()));
  const priced = attempt(() => {
    const termsBps = pct((line.termsPct.trim() || deal.defaultTermsPct.trim() || '0'));
    const weightNow = toCarats(line.carats.trim());
    return line.mode === 'RAP'
      ? priceLine({ mode: 'RAP', rap: money(line.rap.trim()), discountBps: pct(line.discountPct.trim()), termsBps }, weightNow)
      : priceLine({ mode: 'FLAT', ratePerCarat: money(line.ratePerCarat.trim()), termsBps }, weightNow);
  });
  if (!priced) return { currency, perCarat: null, total: null, totalInr: null, weight };
  let totalInr: bigint | null = null;
  if (currency === 'INR') totalInr = priced.total;
  else if (deal.settlementCurrency === 'INR') totalInr = attempt(() => usdToInr(priced.total, rate(deal.bankRate.trim())));
  return { currency, perCarat: formatMoney(priced.pricePerCarat), total: priced.total, totalInr, weight };
}

// ---------------------------------------------------------------------------
// Turning the form into a request, with plain-language checks first
// ---------------------------------------------------------------------------

const optional = (value: string): string | null => (value.trim() === '' ? null : value.trim());

function checkBeforeSave(deal: DealDraft): string[] {
  const problems: string[] = [];
  if (!deal.supplierId) problems.push('Supplier: choose who you bought from');
  if (!deal.cash && deal.dueDays.trim() === '') problems.push('Due days: type the number of credit days, or choose Cash');
  deal.lines.forEach((line, i) => {
    const stone = `Stone ${i + 1}`;
    if (line.carats.trim() === '') problems.push(`${stone}, carats: type the weight`);
    if (line.mode === 'RAP') {
      if (line.rap.trim() === '') problems.push(`${stone}, Rap: type the Rap price`);
      if (line.discountPct.trim() === '') problems.push(`${stone}, discount %: type the discount, for example -35`);
    } else if (line.ratePerCarat.trim() === '') {
      problems.push(`${stone}, rate per carat: type the rate`);
    }
    if (line.pcs.trim() !== '' && !/^\d+$/.test(line.pcs.trim())) problems.push(`${stone}, pieces: type a whole number`);
  });
  return problems;
}

function toRequest(deal: DealDraft) {
  return {
    purchaseDate: deal.purchaseDate,
    invoiceRef: optional(deal.invoiceRef),
    supplierId: Number(deal.supplierId),
    brokerId: deal.brokerId ? Number(deal.brokerId) : null,
    settlementCurrency: deal.settlementCurrency,
    bankRate: optional(deal.bankRate),
    defaultTermsPct: optional(deal.defaultTermsPct),
    dueDays: deal.cash ? 'CASH' : deal.dueDays.trim(),
    comments: optional(deal.comments),
    // Only what is on screen for that type of stone is saved: a parcel has
    // no cut grade, and only a certified stone has a lab and report.
    lines: deal.lines.map((l) => ({
      ...(l.id !== null ? { id: l.id } : {}),
      stockId: optional(l.stockId),
      kind: l.kind,
      carats: l.carats.trim(),
      pcs: l.kind === 'PARCEL' && l.pcs.trim() ? Number(l.pcs) : null,
      shape: optional(l.shape),
      color: optional(l.color),
      clarity: optional(l.clarity),
      cut: l.kind === 'PARCEL' ? null : optional(l.cut),
      polish: l.kind === 'PARCEL' ? null : optional(l.polish),
      symmetry: l.kind === 'PARCEL' ? null : optional(l.symmetry),
      fluorescence: l.kind === 'PARCEL' ? null : optional(l.fluorescence),
      lab: l.kind === 'CERTIFIED' ? optional(l.lab) : null,
      reportNo: l.kind === 'CERTIFIED' ? optional(l.reportNo) : null,
      measurements: optional(l.measurements),
      tablePct: optional(l.tablePct),
      depthPct: optional(l.depthPct),
      remarks: optional(l.remarks),
      pricing:
        l.mode === 'RAP'
          ? { mode: 'RAP', rap: l.rap.trim(), discountPct: l.discountPct.trim(), termsPct: optional(l.termsPct) }
          : { mode: l.mode, ratePerCarat: l.ratePerCarat.trim(), termsPct: optional(l.termsPct) },
    })),
  };
}

// ---------------------------------------------------------------------------
// Pieces of the screen
// ---------------------------------------------------------------------------

function Suggestions() {
  const lists: Record<string, string[]> = {
    shapes: ['Round', 'Princess', 'Emerald', 'Oval', 'Pear', 'Marquise', 'Cushion', 'Heart', 'Radiant', 'Asscher'],
    colors: ['D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M'],
    clarities: ['IF', 'VVS1', 'VVS2', 'VS1', 'VS2', 'SI1', 'SI2', 'SI3', 'I1', 'I2', 'I3'],
    grades: ['EX', 'VG', 'G', 'F', 'P'],
    fluors: ['NON', 'FNT', 'MED', 'STG', 'VST'],
    labs: ['GIA', 'IGI', 'HRD'],
  };
  return (
    <>
      {Object.entries(lists).map(([id, values]) => (
        <datalist key={id} id={id}>
          {values.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
      ))}
    </>
  );
}

function StockIdSetup({ db, onDone }: { db: Db; onDone: (counter: StockIdCounter) => void }) {
  const [prefix, setPrefix] = useState('');
  const [next, setNext] = useState('1');
  const [error, setError] = useState<unknown>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    try {
      onDone(await setStockIdCounter(db, { prefix, next: Number(next) }));
    } catch (problem) {
      setError(problem);
    }
  }

  return (
    <form className="panel form-grid" onSubmit={save}>
      <h2>First, how are your Stock IDs numbered?</h2>
      <p className="field-wide lead">
        Each stone or lot gets the next number automatically. If your last stone on paper was RI 3121, type RI and 3122.
      </p>
      <Field label="Letters before the number">
        <input value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="RI" maxLength={10} />
      </Field>
      <Field label="Next number">
        <input value={next} onChange={(e) => setNext(e.target.value)} inputMode="numeric" required />
      </Field>
      <div className="form-actions">
        <button className="button">Save numbering</button>
      </div>
      <Problems error={error} />
    </form>
  );
}

function Saved({ purchase, onAnother, go }: { purchase: PurchaseView; onAnother: () => void; go: Go }) {
  const due = purchase.due!;
  return (
    <section className="screen">
      <div className="screen-head">
        <h1>Purchase saved</h1>
      </div>
      <p className="lead">
        {purchase.lots.length === 1 ? 'This stone is' : `These ${purchase.lots.length} stones and lots are`} now in stock. You owe{' '}
        {purchase.supplierName} <strong>{moneyIn(due.currency, due.amount)}</strong>, due {dateLabel(due.dueDate)}.
      </p>
      <div className="papers">
        {purchase.lots.map((lot) => (
          <StonePaper key={lot.id} lot={lot} />
        ))}
      </div>
      <div className="form-actions">
        <button type="button" className="button" onClick={onAnother}>
          Add another purchase
        </button>
        <button type="button" className="button-quiet" onClick={() => go('stock')}>
          View stock
        </button>
      </div>
    </section>
  );
}

function LineEditor({
  line,
  index,
  deal,
  autoId,
  canRemove,
  onChange,
  onRemove,
}: {
  line: LineDraft;
  index: number;
  deal: DealDraft;
  autoId: string;
  canRemove: boolean;
  onChange: (patch: Partial<LineDraft>) => void;
  onRemove: () => void;
}) {
  const p = preview(line, deal);
  const set = (key: keyof LineDraft) => (e: { target: { value: string } }) => onChange({ [key]: e.target.value } as Partial<LineDraft>);
  const n = index + 1;
  const inrSettled = deal.settlementCurrency === 'INR';
  // A discount typed without its minus sign prices the stone above Rap.
  const aboveRap = line.mode === 'RAP' && (attempt(() => pct(line.discountPct.trim())) ?? 0n) > 0n;

  return (
    <fieldset className="stone">
      <legend>
        Stone {n} <span className="stone-id">{line.stockId.trim() || autoId}</span>
      </legend>

      <div className="stone-grid">
        <Field label="Type">
          <select value={line.kind} onChange={(e) => onChange({ kind: e.target.value as Kind })}>
            <option value="CERTIFIED">Certified</option>
            <option value="NON_CERT_SINGLE">Single, no cert</option>
            <option value="PARCEL">Loose parcel</option>
          </select>
        </Field>
        <Field label="Carats">
          <input value={line.carats} onChange={set('carats')} inputMode="decimal" placeholder="1.02" />
        </Field>
        {line.kind === 'PARCEL' && (
          <Field label="Pieces">
            <input value={line.pcs} onChange={set('pcs')} inputMode="numeric" />
          </Field>
        )}
        <Field label="Shape">
          <input value={line.shape} onChange={set('shape')} list="shapes" />
        </Field>
        <Field label="Color">
          <input value={line.color} onChange={set('color')} list="colors" />
        </Field>
        <Field label="Clarity">
          <input value={line.clarity} onChange={set('clarity')} list="clarities" />
        </Field>
        {line.kind === 'CERTIFIED' && (
          <>
            <Field label="Lab">
              <input value={line.lab} onChange={set('lab')} list="labs" />
            </Field>
            <Field label="Report no.">
              <input value={line.reportNo} onChange={set('reportNo')} inputMode="numeric" />
            </Field>
          </>
        )}
      </div>

      <div className="stone-grid stone-price">
        <Field label="Priced by" className="span-2">
          <select value={line.mode} onChange={(e) => onChange({ mode: e.target.value as Mode })}>
            <option value="RAP">Rap and discount</option>
            <option value="FLAT_USD">USD per carat</option>
            <option value="FLAT_INR" disabled={!inrSettled}>
              INR per carat
            </option>
          </select>
        </Field>
        {line.mode === 'RAP' ? (
          <>
            <Field label="Rap, USD">
              <input value={line.rap} onChange={set('rap')} inputMode="decimal" placeholder="5400" />
            </Field>
            <Field label="Discount %" hint={aboveRap ? 'Above Rap. For 35% below, type -35.' : undefined} caution={aboveRap}>
              <input value={line.discountPct} onChange={set('discountPct')} inputMode="text" placeholder="-35" />
            </Field>
          </>
        ) : (
          <Field label={line.mode === 'FLAT_INR' ? 'Rate per carat, INR' : 'Rate per carat, USD'}>
            <input value={line.ratePerCarat} onChange={set('ratePerCarat')} inputMode="decimal" />
          </Field>
        )}
        <Field label="Terms %">
          <input value={line.termsPct} onChange={set('termsPct')} inputMode="text" placeholder={deal.defaultTermsPct.trim() || '0'} />
        </Field>

        <dl className="stone-sums" aria-live="polite">
          <div>
            <dt>Per carat</dt>
            <dd>{p.perCarat ? moneyIn(p.currency, p.perCarat) : '–'}</dd>
          </div>
          {p.currency === 'USD' && (
            <div>
              <dt>Total, USD</dt>
              <dd>{p.total !== null ? usd(formatMoney(p.total)) : '–'}</dd>
            </div>
          )}
          {inrSettled && (
            <div>
              <dt>Total, INR</dt>
              <dd>{p.totalInr !== null ? inr(formatMoney(p.totalInr)) : p.total !== null ? <span className="pending">needs bank rate</span> : '–'}</dd>
            </div>
          )}
        </dl>
      </div>

      {line.kind !== 'PARCEL' && (
        <div className="stone-grid">
          <Field label="Cut">
            <input value={line.cut} onChange={set('cut')} list="grades" />
          </Field>
          <Field label="Polish">
            <input value={line.polish} onChange={set('polish')} list="grades" />
          </Field>
          <Field label="Symmetry">
            <input value={line.symmetry} onChange={set('symmetry')} list="grades" />
          </Field>
          <Field label="Fluorescence">
            <input value={line.fluorescence} onChange={set('fluorescence')} list="fluors" />
          </Field>
          {!(line.cut || line.polish || line.symmetry) && (
            <button type="button" className="button-quiet fill" onClick={() => onChange({ cut: 'EX', polish: 'EX', symmetry: 'EX', fluorescence: line.fluorescence || 'NON' })}>
              Fill EX EX EX NON
            </button>
          )}
        </div>
      )}

      {line.more && (
        <div className="stone-grid">
          {line.id === null && (
            <Field label="Stock ID" hint={`Leave blank for ${autoId}`}>
              <input value={line.stockId} onChange={set('stockId')} placeholder={autoId} />
            </Field>
          )}
          <Field label="Measurements">
            <input value={line.measurements} onChange={set('measurements')} placeholder="6.45 x 6.48 x 3.99" />
          </Field>
          <Field label="Table %">
            <input value={line.tablePct} onChange={set('tablePct')} inputMode="decimal" />
          </Field>
          <Field label="Depth %">
            <input value={line.depthPct} onChange={set('depthPct')} inputMode="decimal" />
          </Field>
          <Field label="Remarks" wide>
            <input value={line.remarks} onChange={set('remarks')} />
          </Field>
        </div>
      )}

      <div className="stone-actions">
        <button type="button" className="button-quiet" onClick={() => onChange({ more: !line.more })} aria-expanded={line.more}>
          {line.more ? 'Hide extra details' : line.id === null ? 'Stock ID, measurements, remarks' : 'Measurements, remarks'}
        </button>
        {canRemove && (
          <button type="button" className="button-quiet danger" onClick={onRemove}>
            Remove stone {n}
          </button>
        )}
      </div>
    </fieldset>
  );
}

// ---------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------

export function PurchaseScreen({ db, go, editId }: { db: Db; go: Go; editId: number | null }) {
  const [counter, setCounter] = useState<StockIdCounter | null | undefined>(undefined);
  const [parties, setParties] = useState<Party[]>([]);
  const [deal, setDeal] = useState<DealDraft>(() => (editId === null && unsaved) || newDeal());
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<PurchaseView | null>(null);
  const [original, setOriginal] = useState<PurchaseView | null>(null);
  const [reason, setReason] = useState('');
  const [more, setMore] = useState(false);
  const readParties = () => listParties(db).then(setParties, setError);

  useEffect(() => {
    getStockIdCounter(db).then(setCounter, setError);
    void readParties();
    if (editId !== null) {
      getPurchase(db, editId).then((p) => {
        setOriginal(p);
        setDeal(draftOf(p));
        setMore(Boolean(p.brokerId || p.invoiceRef || p.comments));
      }, setError);
    }
  }, [db, editId]);
  useEffect(() => {
    if (editId === null) unsaved = deal;
  }, [deal, editId]);

  const patch = (change: Partial<DealDraft>) => setDeal((d) => ({ ...d, ...change }));
  const patchLine = (key: number, change: Partial<LineDraft>) =>
    setDeal((d) => ({ ...d, lines: d.lines.map((l) => (l.key === key ? { ...l, ...change } : l)) }));

  // Stock IDs the lines will get, counting only lines without a typed one.
  const autoIds = useMemo(() => {
    let offset = 0;
    return deal.lines.map((l) => (counter ? formatStockId(counter.prefix, counter.next + (l.stockId.trim() ? 0 : offset++)) : ''));
  }, [deal.lines, counter]);

  const totals = useMemo(() => {
    const previews = deal.lines.map((l) => preview(l, deal));
    const weight = previews.reduce((sum, p) => sum + (p.weight ?? 0n), 0n);
    const usdLines = previews.filter((p) => p.currency === 'USD');
    const usdTotal = usdLines.every((p) => p.total !== null) ? usdLines.reduce((s, p) => s + p.total!, 0n) : null;
    const inrTotal = previews.every((p) => p.totalInr !== null) ? previews.reduce((s, p) => s + p.totalInr!, 0n) : null;
    return { weight, usdTotal: usdLines.length > 0 ? usdTotal : null, hasUsd: usdLines.length > 0, inrTotal };
  }, [deal]);

  const dueOn = useMemo(
    () => attempt(() => dueDate(deal.purchaseDate, deal.cash ? 0 : Number(deal.dueDays.trim() || 'x'))),
    [deal.purchaseDate, deal.cash, deal.dueDays],
  );

  async function save(event: FormEvent) {
    event.preventDefault();
    const problems = checkBeforeSave(deal);
    if (original?.locked && !reason.trim()) problems.push('Reason: type why this purchase is being changed');
    if (problems.length > 0) {
      setError(new AppError(400, 'Some fields are missing', problems));
      window.scrollTo({ top: 0 });
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (editId !== null) {
        await updatePurchase(db, editId, { ...toRequest(deal), reason: optional(reason) });
        go('deals', 'purchases');
        return;
      }
      setSaved(await createPurchase(db, toRequest(deal)));
      setDeal(newDeal());
      setCounter(await getStockIdCounter(db));
      window.scrollTo({ top: 0 });
    } catch (problem) {
      setError(problem);
      window.scrollTo({ top: 0 });
    } finally {
      setSaving(false);
    }
  }

  if (saved) {
    return (
      <Saved
        purchase={saved}
        go={go}
        onAnother={() => {
          setSaved(null);
        }}
      />
    );
  }

  if (counter === undefined || (editId !== null && !original)) return <section className="screen"><Problems error={error} /></section>;

  if (counter === null && editId === null) {
    return (
      <section className="screen">
        <div className="screen-head">
          <h1>Add purchase</h1>
        </div>
        <StockIdSetup db={db} onDone={setCounter} />
      </section>
    );
  }

  const usdToInrDeal = deal.settlementCurrency === 'INR' && deal.lines.some((l) => l.mode !== 'FLAT_INR');

  return (
    <form className="screen has-footer" onSubmit={save} noValidate>
      <Suggestions />
      <div className="screen-head">
        <h1>{editId === null ? 'Add purchase' : 'Correct purchase'}</h1>
      </div>

      <Problems error={error} />

      {original?.locked && (
        <div className="panel">
          <Field label="Why is this being changed?" hint="A stone here was already sold, lent, returned or paid for. What you owe and the profit are worked out again.">
            <input value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </div>
      )}

      <div className="panel form-grid">
        <PartyPicker db={db} parties={parties} role="supplier" label="Supplier" value={deal.supplierId} onChange={(supplierId) => patch({ supplierId })} onAdded={readParties} />

        <Field label="Purchase date">
          <input type="date" value={deal.purchaseDate} onChange={(e) => patch({ purchaseDate: e.target.value })} required />
        </Field>

        <Field label="Payment" hint={dueOn ? `Due ${dateLabel(dueOn)}` : undefined}>
          <span className="inline">
            <select value={deal.cash ? 'cash' : 'credit'} onChange={(e) => patch({ cash: e.target.value === 'cash' })}>
              <option value="cash">Cash</option>
              <option value="credit">Credit</option>
            </select>
            {!deal.cash && (
              <input
                value={deal.dueDays}
                onChange={(e) => patch({ dueDays: e.target.value })}
                inputMode="numeric"
                placeholder="days"
                aria-label="Credit days"
                className="short"
              />
            )}
          </span>
        </Field>

        <Field label="Settled in">
          <select
            value={deal.settlementCurrency}
            onChange={(e) => {
              const currency = e.target.value as Currency;
              setDeal((d) => ({
                ...d,
                settlementCurrency: currency,
                // an INR price cannot be settled in USD
                lines: currency === 'USD' ? d.lines.map((l) => (l.mode === 'FLAT_INR' ? { ...l, mode: 'FLAT_USD' } : l)) : d.lines,
              }));
            }}
          >
            <option value="INR">INR, local</option>
            <option value="USD">USD, overseas</option>
          </select>
        </Field>

        {(usdToInrDeal || more) && (
          <Field label="Bank rate, INR per USD" hint={usdToInrDeal ? 'Turns dollar prices into rupees' : 'For your records only'}>
            <input value={deal.bankRate} onChange={(e) => patch({ bankRate: e.target.value })} inputMode="decimal" placeholder="90.25" />
          </Field>
        )}

        {more && (
          <>
            <Field label="Default terms %" hint="Used by stones with no terms of their own">
              <input value={deal.defaultTermsPct} onChange={(e) => patch({ defaultTermsPct: e.target.value })} placeholder="-2" />
            </Field>
            <PartyPicker db={db} parties={parties} role="broker" label="Broker" none="None" hint="For your records only" value={deal.brokerId} onChange={(brokerId) => patch({ brokerId })} onAdded={readParties} />
            <Field label="Invoice ref">
              <input value={deal.invoiceRef} onChange={(e) => patch({ invoiceRef: e.target.value })} />
            </Field>
            <Field label="Comments" wide>
              <input value={deal.comments} onChange={(e) => patch({ comments: e.target.value })} />
            </Field>
          </>
        )}
        <div className="form-actions">
          <button type="button" className="button-quiet" onClick={() => setMore(!more)} aria-expanded={more}>
            {more ? 'Fewer details' : 'Terms, broker, invoice ref, comments'}
          </button>
        </div>
      </div>

      <div className="stones">
        {deal.lines.map((line, i) => (
          <LineEditor
            key={line.key}
            line={line}
            index={i}
            deal={deal}
            autoId={autoIds[i] ?? ''}
            canRemove={editId === null && deal.lines.length > 1}
            onChange={(change) => patchLine(line.key, change)}
            onRemove={() => setDeal((d) => ({ ...d, lines: d.lines.filter((l) => l.key !== line.key) }))}
          />
        ))}
        {editId === null && (
        <button
          type="button"
          className="button-outline"
          onClick={() => setDeal((d) => ({ ...d, lines: [...d.lines, newLine(d.lines.at(-1))] }))}
        >
          Add another stone
        </button>
        )}
      </div>

      <footer className="deal-bar">
        <dl>
          <div>
            <dt>{deal.lines.length === 1 ? '1 stone' : `${deal.lines.length} stones`}</dt>
            <dd>{formatCarats(totals.weight)} ct</dd>
          </div>
          {totals.hasUsd && deal.settlementCurrency === 'INR' && (
            <div className="extra">
              <dt>Total, USD</dt>
              <dd>{totals.usdTotal !== null ? usd(formatMoney(totals.usdTotal)) : '–'}</dd>
            </div>
          )}
          {deal.settlementCurrency === 'INR' && (
            <div>
              <dt>You will owe</dt>
              <dd>{totals.inrTotal !== null ? inr(formatMoney(totals.inrTotal)) : '–'}</dd>
            </div>
          )}
          {deal.settlementCurrency === 'USD' && (
            <div>
              <dt>You will owe</dt>
              <dd>{totals.usdTotal !== null ? usd(formatMoney(totals.usdTotal)) : '–'}</dd>
            </div>
          )}
        </dl>
        <button className="button" disabled={saving}>
          {saving ? 'Saving…' : editId === null ? 'Save purchase' : 'Save changes'}
        </button>
      </footer>
    </form>
  );
}
