import { carats as toCarats, divRound, dueDate, formatMoney, money, pct, priceLine, rate, usdToInr } from '@diamond/core';
import { AppError, createSale, listOpenMemos, listParties, listSoldLines, listStock, type Db, type SoldLine, type StockRow } from '@diamond/services';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { attempt, dateLabel, describe, inr, moneyIn, percent, todayIso } from '../format.js';
import { useAction, useData } from '../hooks.js';
import type { Go } from '../route.js';
import { Field, PartyPicker, Problems } from '../ui.js';

type Mode = 'RAP' | 'FLAT_USD' | 'FLAT_INR';
interface Line {
  lot: StockRow;
  /** Set when it is sold from a memo; `max` is then what went out. */
  memoLineId: number | null;
  max: string;
  carats: string;
  mode: Mode;
  rap: string;
  discountPct: string;
  termsPct: string;
  ratePerCarat: string;
}

const lineFor = (lot: StockRow, memo?: { id: number; carats: string }): Line => ({
  lot,
  memoLineId: memo?.id ?? null,
  max: memo?.carats ?? lot.onHandCarats,
  carats: memo?.carats ?? lot.onHandCarats,
  // Start from how it was bought; only the discount or rate is new.
  mode: lot.pricing.mode,
  rap: lot.pricing.rap ? String(Number(lot.pricing.rap)) : '',
  discountPct: '',
  termsPct: '',
  ratePerCarat: '',
});

interface Totals {
  price: bigint | null;
  amount: bigint | null;
  /** Sale less what the stone cost, before expenses. Null when not known yet. */
  margin: bigint | null;
}

function work(l: Line, currency: 'INR' | 'USD', bankRate: string, terms: string): Totals {
  const weight = attempt(() => toCarats(l.carats.trim()));
  const priced = attempt(() => {
    const termsBps = pct(l.termsPct.trim() || terms.trim() || '0');
    return l.mode === 'RAP'
      ? priceLine({ mode: 'RAP', rap: money(l.rap.trim()), discountBps: pct(l.discountPct.trim()), termsBps }, weight!)
      : priceLine({ mode: 'FLAT', ratePerCarat: money(l.ratePerCarat.trim()), termsBps }, weight!);
  });
  if (!priced || !weight) return { price: null, amount: null, margin: null };
  const converts = currency === 'INR' && l.mode !== 'FLAT_INR';
  const amount = converts ? attempt(() => usdToInr(priced.total, rate(bankRate.trim()))) : priced.total;
  const cost = currency === 'INR' ? l.lot.costInr : l.lot.costUsd;
  const margin = amount !== null && cost !== null ? amount - divRound(money(cost) * weight, toCarats(l.lot.carats)) : null;
  return { price: priced.pricePerCarat, amount, margin };
}

function LineEditor({ line, totals, currency, terms, onChange, onRemove }: {
  line: Line;
  totals: Totals;
  currency: 'INR' | 'USD';
  terms: string;
  onChange: (patch: Partial<Line>) => void;
  onRemove: () => void;
}) {
  const { lot } = line;
  const aboveRap = line.mode === 'RAP' && (attempt(() => pct(line.discountPct.trim())) ?? 0n) > 0n;
  return (
    <fieldset className="stone">
      <legend>{lot.stockId}</legend>
      <p className="quiet">
        {describe(lot)}. {line.memoLineId !== null && 'Sold from memo. '}
        {lot.costInr ? `Cost ${inr(lot.costInr)}` : lot.costUsd ? `Cost ${moneyIn('USD', lot.costUsd)}` : ''}
        {lot.kind === 'PARCEL' && ` for ${lot.carats} ct`}
      </p>
      <div className="stone-grid">
        <Field label={lot.kind === 'PARCEL' ? `Carats, of ${line.max}` : 'Carats'}>
          <input value={line.carats} readOnly={lot.kind !== 'PARCEL'} onChange={(e) => onChange({ carats: e.target.value })} inputMode="decimal" />
        </Field>
        <Field label="Priced by" className="span-2">
          <select value={line.mode} onChange={(e) => onChange({ mode: e.target.value as Mode })}>
            <option value="RAP">Rap and discount</option>
            <option value="FLAT_USD">USD per carat</option>
            <option value="FLAT_INR" disabled={currency === 'USD'}>
              INR per carat
            </option>
          </select>
        </Field>
        {line.mode === 'RAP' ? (
          <>
            <Field label="Rap, USD">
              <input value={line.rap} onChange={(e) => onChange({ rap: e.target.value })} inputMode="decimal" />
            </Field>
            <Field label="Discount %" hint={aboveRap ? 'Above Rap. For 30% below, type -30.' : undefined} caution={aboveRap}>
              <input value={line.discountPct} onChange={(e) => onChange({ discountPct: e.target.value })} placeholder="-30" />
            </Field>
          </>
        ) : (
          <Field label={line.mode === 'FLAT_INR' ? 'Rate per carat, INR' : 'Rate per carat, USD'}>
            <input value={line.ratePerCarat} onChange={(e) => onChange({ ratePerCarat: e.target.value })} inputMode="decimal" />
          </Field>
        )}
        <Field label="Terms %">
          <input value={line.termsPct} onChange={(e) => onChange({ termsPct: e.target.value })} placeholder={terms.trim() || '0'} />
        </Field>
        <dl className="stone-sums" aria-live="polite">
          <div>
            <dt>Sells for</dt>
            <dd>{totals.amount !== null ? moneyIn(currency, formatMoney(totals.amount)) : totals.price !== null ? <span className="pending">needs bank rate</span> : '–'}</dd>
          </div>
          <div>
            <dt>Over cost</dt>
            <dd className={totals.margin !== null && totals.margin < 0n ? 'loss' : 'gain'}>{totals.margin !== null ? moneyIn(currency, formatMoney(totals.margin)) : '–'}</dd>
          </div>
        </dl>
      </div>
      <div className="stone-actions">
        <button type="button" className="button-quiet danger" onClick={onRemove}>
          Remove {lot.stockId}
        </button>
      </div>
    </fieldset>
  );
}

function Saved({ lines, go }: { lines: SoldLine[]; go: Go }) {
  const total = (pick: (l: SoldLine) => string | null) => (lines.every((l) => pick(l) !== null) ? lines.reduce((a, l) => a + money(pick(l)!), 0n) : null);
  const profit = total((l) => l.profitInr);
  const dollars = total((l) => l.profitUsd);
  const first = lines[0]!;
  return (
    <section className="screen">
      <div className="headline">
        <h1>Sale saved</h1>
        {profit !== null ? (
          <p className={profit < 0n ? 'figure loss' : 'figure gain'}>{inr(formatMoney(profit))} {profit < 0n ? 'loss' : 'profit'}</p>
        ) : dollars !== null ? (
          <p className={dollars < 0n ? 'figure loss' : 'figure gain'}>{moneyIn('USD', formatMoney(dollars))} {dollars < 0n ? 'loss' : 'profit'}</p>
        ) : (
          <p className="lead">The rupee profit appears once the dollars have a bank rate.</p>
        )}
        <p className="quiet">
          {first.buyer} owes you {moneyIn(first.currency, formatMoney(total((l) => l.amount)!))}.
          {first.profitPct && lines.length === 1 && ` That is ${percent(first.profitPct)} on cost, after expenses.`}
        </p>
      </div>
      <div className="form-actions">
        <button type="button" className="button" onClick={() => go('stock')}>
          View stock
        </button>
        <button type="button" className="button-quiet" onClick={() => go('deals', `sale-${first.saleId}`)}>
          View this sale
        </button>
      </div>
    </section>
  );
}

export function SaleScreen({ db, go, start }: { db: Db; go: Go; start: string }) {
  const parties = useData(() => listParties(db), [db]);
  const stock = useData(async () => ({ lots: await listStock(db), memos: await listOpenMemos(db) }), [db]);
  const [lines, setLines] = useState<Line[]>([]);
  const [find, setFind] = useState('');
  const [deal, setDeal] = useState({ saleDate: todayIso(), buyerId: '', currency: 'INR' as 'INR' | 'USD', bankRate: '', terms: '', cash: true, dueDays: '', comments: '' });
  const [broker, setBroker] = useState({ partyId: '', value: '', flat: false });
  const [staff, setStaff] = useState({ partyId: '', value: '', flat: false });
  const [shipping, setShipping] = useState({ amount: '', currency: 'INR' });
  const [more, setMore] = useState(false);
  const [saved, setSaved] = useState<SoldLine[] | null>(null);
  const { run, busy, error, setError } = useAction();
  const begun = useRef(false);

  useEffect(() => {
    if (!stock.data || begun.current) return;
    begun.current = true;
    const { lots, memos } = stock.data;
    const memo = memos.find((m) => `memo-${m.id}` === start);
    if (memo) setLines([lineFor(lots.find((l) => l.stockId === memo.stockId)!, memo)]);
    else setLines(start.split(',').flatMap((id) => lots.filter((l) => l.stockId === id && l.onHandCarats !== '0.00').map((l) => lineFor(l))));
  }, [stock.data, start]);

  const patch = (change: Partial<typeof deal>) => setDeal((d) => ({ ...d, ...change }));
  const totals = lines.map((l) => work(l, deal.currency, deal.bankRate, deal.terms));
  const sum = (key: 'amount' | 'margin') => (totals.length > 0 && totals.every((t) => t[key] !== null) ? totals.reduce((a, t) => a + t[key]!, 0n) : null);
  const needsRate = deal.currency === 'INR' && (lines.some((l) => l.mode !== 'FLAT_INR') || (shipping.amount.trim() !== '' && shipping.currency === 'USD'));
  const dueOn = attempt(() => dueDate(deal.saleDate, deal.cash ? 0 : Number(deal.dueDays.trim() || 'x')));
  const available = (stock.data?.lots ?? []).filter((l) => l.onHandCarats !== '0.00' && !lines.some((x) => x.lot.id === l.id));

  function pick(text: string) {
    const lot = available.find((l) => l.stockId.toLowerCase() === text.trim().toLowerCase());
    if (!lot) return setFind(text);
    setLines((list) => [...list, lineFor(deal.currency === 'USD' && lot.pricing.mode === 'FLAT_INR' ? { ...lot, pricing: { ...lot.pricing, mode: 'FLAT_USD' } } : lot)]);
    setFind('');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const problems: string[] = [];
    if (!deal.buyerId) problems.push('Buyer: choose who bought it');
    if (lines.length === 0) problems.push('Stones: add at least one stone');
    if (!deal.cash && !deal.dueDays.trim()) problems.push('Due days: type the number of credit days, or choose Cash');
    lines.forEach((l, i) => {
      if (l.mode === 'RAP' ? !l.rap.trim() || !l.discountPct.trim() : !l.ratePerCarat.trim()) problems.push(`${l.lot.stockId}: type the ${l.mode === 'RAP' ? 'Rap and discount' : 'rate per carat'}`);
      else if (totals[i]!.price === null) problems.push(`${l.lot.stockId}: check the carats, price and terms`);
    });
    if (broker.value.trim() && !broker.partyId) problems.push('Broker: choose who gets the brokerage');
    if (broker.partyId && !broker.value.trim()) problems.push('Brokerage: type the % or amount');
    if (staff.value.trim() && !staff.partyId) problems.push('Commission: choose who gets it');
    if (staff.partyId && !staff.value.trim()) problems.push('Commission: type the % or amount');
    if (problems.length > 0) {
      setError(new AppError(400, 'Some fields are missing', problems));
      window.scrollTo({ top: 0 });
      return;
    }
    const share = (kind: string, e: typeof broker) => (e.partyId ? [{ kind, partyId: Number(e.partyId), ...(e.flat ? { amount: e.value.trim() } : { pct: e.value.trim() }) }] : []);
    const ok = await run(async () => {
      const id = await createSale(db, {
        saleDate: deal.saleDate, buyerId: Number(deal.buyerId), currency: deal.currency, bankRate: deal.bankRate.trim() || null, defaultTermsPct: deal.terms.trim() || null,
        dueDays: deal.cash ? 'CASH' : deal.dueDays.trim(), comments: deal.comments.trim() || null,
        lines: lines.map((l) => ({
          stockId: l.lot.stockId, carats: l.carats.trim(), memoLineId: l.memoLineId,
          pricing: l.mode === 'RAP'
            ? { mode: 'RAP', rap: l.rap.trim(), discountPct: l.discountPct.trim(), termsPct: l.termsPct.trim() || null }
            : { mode: l.mode, ratePerCarat: l.ratePerCarat.trim(), termsPct: l.termsPct.trim() || null },
        })),
        expenses: [...share('BROKERAGE', broker), ...share('STAFF_COMMISSION', staff), ...(shipping.amount.trim() ? [{ kind: 'SHIPPING', amount: shipping.amount.trim(), currency: shipping.currency }] : [])],
      });
      setSaved((await listSoldLines(db)).filter((l) => l.saleId === id));
    });
    window.scrollTo({ top: 0 });
    if (!ok) stock.reload();
  }

  if (saved) return <Saved lines={saved} go={go} />;
  if (!stock.data) return <Problems error={stock.error} />;

  const expenseFields = (label: string, value: typeof broker, set: (v: typeof broker) => void) => (
    <Field label={label}>
      <span className="inline">
        <input value={value.value} onChange={(e) => set({ ...value, value: e.target.value })} inputMode="decimal" placeholder={value.flat ? '5000' : '1'} />
        <select className="short" value={value.flat ? 'flat' : 'pct'} onChange={(e) => set({ ...value, flat: e.target.value === 'flat' })} aria-label={`${label} as`}>
          <option value="pct">%</option>
          <option value="flat">{deal.currency}</option>
        </select>
      </span>
    </Field>
  );

  return (
    <form className="screen has-footer" onSubmit={save} noValidate>
      <div className="screen-head">
        <h1>Record sale</h1>
      </div>
      <Problems error={error} />

      <div className="panel form-grid">
        <PartyPicker db={db} parties={parties.data ?? []} role="buyer" label="Buyer" value={deal.buyerId} onChange={(buyerId) => patch({ buyerId })} onAdded={parties.reload} />
        <Field label="Sale date">
          <input type="date" value={deal.saleDate} onChange={(e) => patch({ saleDate: e.target.value })} />
        </Field>
        <Field label="Payment" hint={dueOn ? `Due ${dateLabel(dueOn)}` : undefined}>
          <span className="inline">
            <select value={deal.cash ? 'cash' : 'credit'} onChange={(e) => patch({ cash: e.target.value === 'cash' })}>
              <option value="cash">Cash</option>
              <option value="credit">Credit</option>
            </select>
            {!deal.cash && <input value={deal.dueDays} onChange={(e) => patch({ dueDays: e.target.value })} inputMode="numeric" placeholder="days" aria-label="Credit days" className="short" />}
          </span>
        </Field>
        <Field label="Sold in">
          <select
            value={deal.currency}
            onChange={(e) => {
              const currency = e.target.value as 'INR' | 'USD';
              patch({ currency });
              if (currency === 'USD') setLines((list) => list.map((l) => (l.mode === 'FLAT_INR' ? { ...l, mode: 'FLAT_USD' } : l)));
            }}
          >
            <option value="INR">INR, local</option>
            <option value="USD">USD, overseas</option>
          </select>
        </Field>
        {needsRate && (
          <Field label="Bank rate, INR per USD" hint="Turns dollar prices into rupees">
            <input value={deal.bankRate} onChange={(e) => patch({ bankRate: e.target.value })} inputMode="decimal" />
          </Field>
        )}
        <PartyPicker db={db} parties={parties.data ?? []} role="broker" label="Broker" none="No broker" value={broker.partyId} onChange={(partyId) => setBroker({ ...broker, partyId })} onAdded={parties.reload} />
        {broker.partyId && expenseFields('Brokerage', broker, setBroker)}

        {more && (
          <>
            <Field label="Terms % for every stone">
              <input value={deal.terms} onChange={(e) => patch({ terms: e.target.value })} placeholder="-1" />
            </Field>
            <Field label="Shipping">
              <span className="inline">
                <input value={shipping.amount} onChange={(e) => setShipping({ ...shipping, amount: e.target.value })} inputMode="decimal" />
                <select className="short" value={shipping.currency} onChange={(e) => setShipping({ ...shipping, currency: e.target.value })} aria-label="Shipping currency">
                  <option>INR</option>
                  <option>USD</option>
                </select>
              </span>
            </Field>
            <PartyPicker db={db} parties={parties.data ?? []} role="party" label="Staff on commission" none="Nobody" value={staff.partyId} onChange={(partyId) => setStaff({ ...staff, partyId })} onAdded={parties.reload} />
            {staff.partyId && expenseFields('Commission', staff, setStaff)}
            <Field label="Comments" wide>
              <input value={deal.comments} onChange={(e) => patch({ comments: e.target.value })} />
            </Field>
          </>
        )}
        <div className="form-actions">
          <button type="button" className="button-quiet" onClick={() => setMore(!more)} aria-expanded={more}>
            {more ? 'Fewer details' : 'Terms, shipping, commission, comments'}
          </button>
        </div>
      </div>

      <div className="stones">
        {lines.map((l, i) => (
          <LineEditor
            key={l.lot.id}
            line={l}
            totals={totals[i]!}
            currency={deal.currency}
            terms={deal.terms}
            onChange={(change) => setLines((list) => list.map((x) => (x.lot.id === l.lot.id ? { ...x, ...change } : x)))}
            onRemove={() => setLines((list) => list.filter((x) => x.lot.id !== l.lot.id))}
          />
        ))}
        <div className="add-stone">
          <Field label={lines.length === 0 ? 'Which stone did you sell?' : 'Add another stone'} hint={available.length === 0 ? 'There is nothing else in hand' : 'Type or choose a Stock ID'}>
            <input value={find} onChange={(e) => pick(e.target.value)} list="in-hand" />
          </Field>
          <datalist id="in-hand">
            {available.map((l) => (
              <option key={l.id} value={l.stockId}>
                {l.onHandCarats} ct {describe(l)}
              </option>
            ))}
          </datalist>
        </div>
      </div>

      <footer className="deal-bar">
        <dl>
          <div>
            <dt>Buyer will owe</dt>
            <dd>{sum('amount') !== null ? moneyIn(deal.currency, formatMoney(sum('amount')!)) : '–'}</dd>
          </div>
          <div>
            <dt>Over cost, before expenses</dt>
            <dd className={(sum('margin') ?? 0n) < 0n ? 'loss' : 'gain'}>{sum('margin') !== null ? moneyIn(deal.currency, formatMoney(sum('margin')!)) : '–'}</dd>
          </div>
        </dl>
        <button className="button" disabled={busy}>
          {busy ? 'Saving…' : 'Save sale'}
        </button>
      </footer>
    </form>
  );
}
