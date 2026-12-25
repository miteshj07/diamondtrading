import { autoAllocate, divRound, formatMoney, money, rate, usdToInr, weekRange } from '@diamond/core';
import { createPayment, listAccounts, listDues, listParties, listPayments, shiftDate, unlinkPayment, useAdvance as applyAdvance, voidPayment, type Db, type DueView } from '@diamond/services';
import { useState, type FormEvent } from 'react';
import { attempt, dateLabel, moneyIn, todayIso, whenDue } from '../format.js';
import { useAction, useData } from '../hooks.js';
import { AskFirst, BothMoney, Field, PartyPicker, Problems, Tabs } from '../ui.js';
import { AccountForm } from './Books.js';

type Currency = 'INR' | 'USD';
const MODES = ['Cash', 'RTGS', 'NEFT', 'Bank transfer', 'Cheque', 'UPI', 'Wire'];
const FOR = { PURCHASE: 'Purchase of', SALE: 'Sale of', BROKERAGE: 'Brokerage on', STAFF_COMMISSION: 'Commission on' } as const;

const billText = (d: DueView) => `${FOR[d.source]} ${d.stockIds.slice(0, 3).join(', ')}${d.stockIds.length > 3 ? ` and ${d.stockIds.length - 3} more` : ''}`;

function RecordPayment({ db, due, direction: startDirection, onDone, onCancel }: { db: Db; due: DueView | null; direction: 'IN' | 'OUT'; onDone: () => void; onCancel: () => void }) {
  const base = useData(async () => ({ parties: await listParties(db), accounts: await listAccounts(db), dues: await listDues(db, { openOnly: true }) }), [db]);
  const [direction, setDirection] = useState<'IN' | 'OUT'>(due ? (due.direction === 'PAYABLE' ? 'OUT' : 'IN') : startDirection);
  const [partyId, setPartyId] = useState(due ? String(due.partyId) : '');
  const [amount, setAmount] = useState(due ? due.pending : '');
  const [accountId, setAccountId] = useState('');
  const [date, setDate] = useState(todayIso);
  const [mode, setMode] = useState('');
  const [reference, setReference] = useState('');
  const [fx, setFx] = useState('');
  /** Typed amounts per bill. Null: worked out, this bill then the oldest first. */
  const [split, setSplit] = useState<Record<number, string> | null>(null);
  const { run, busy, error } = useAction();

  if (!base.data) return <Problems error={base.error} />;
  const { parties, accounts, dues } = base.data;
  if (accounts.length === 0) return <AccountForm db={db} title="First, add the cash or bank book the money moves through" onDone={base.reload} />;

  const account = accounts.find((a) => String(a.id) === accountId) ?? accounts.find((a) => a.currency === (due?.currency ?? 'INR')) ?? accounts[0]!;
  const mine = dues.filter((d) => String(d.partyId) === partyId && (d.direction === 'PAYABLE') === (direction === 'OUT'));
  // Bills in the book's own currency, unless the party only has the other kind.
  const billCurrency: Currency = due?.currency ?? (mine.some((d) => d.currency === account.currency) || mine.length === 0 ? account.currency : mine[0]!.currency);
  const cross = billCurrency !== account.currency;
  const bills = mine.filter((d) => d.currency === billCurrency).sort((a, b) => Number(b.id === due?.id) - Number(a.id === due?.id));
  const budget = attempt(() => {
    const paid = money(amount.trim());
    if (!cross) return paid;
    return account.currency === 'INR' ? divRound(paid * 10_000n, rate(fx.trim())) : usdToInr(paid, rate(fx.trim()));
  });

  const plan = new Map<number, string>();
  let left = budget ?? 0n;
  if (split) {
    for (const d of bills) if (split[d.id]?.trim()) plan.set(d.id, split[d.id]!.trim());
    left -= [...plan.values()].reduce((a, v) => a + (attempt(() => money(v)) ?? 0n), 0n);
  } else if (left > 0n) {
    const [first, ...rest] = due ? bills : [];
    if (first) {
      const take = left < money(first.pending) ? left : money(first.pending);
      plan.set(first.id, formatMoney(take));
      left -= take;
    }
    if (left > 0n) {
      const auto = autoAllocate(left, (due ? rest : bills).map((d) => ({ id: d.id, pending: money(d.pending), dueDate: d.dueDate })));
      for (const a of auto.allocations) plan.set(a.dueId, formatMoney(a.amount));
      left = auto.unallocated;
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const ok = await run(() =>
      createPayment(db, {
        paymentDate: date, partyId: Number(partyId), direction, accountId: account.id, amount: amount.trim(), mode: mode || (account.kind === 'CASH' ? 'Cash' : 'Bank transfer'), reference: reference.trim() || null,
        dueCurrency: billCurrency, rate: (cross || account.currency === 'USD') && fx.trim() ? fx.trim() : null, allocations: [...plan].map(([dueId, value]) => ({ dueId, amount: value })),
      }),
    );
    if (ok) onDone();
  }

  return (
    <form className="panel form-grid" onSubmit={save} noValidate>
      <h2>{direction === 'IN' ? 'Money received' : 'Money paid'}</h2>
      {!due && (
        <div className="field-wide">
          <Tabs label="Direction" value={direction} options={[['IN', 'Received'], ['OUT', 'Paid']]} onChange={(d) => (setDirection(d), setSplit(null))} />
        </div>
      )}
      <PartyPicker db={db} parties={parties} role="party" label={direction === 'IN' ? 'From' : 'To'} value={partyId} onChange={(id) => (setPartyId(id), setSplit(null))} onAdded={base.reload} />
      <Field label={`Amount, ${account.currency}`}>
        <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
      </Field>
      <Field label={direction === 'IN' ? 'Into' : 'From book'}>
        <select value={account.id} onChange={(e) => setAccountId(e.target.value)}>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} ({a.currency})
            </option>
          ))}
        </select>
      </Field>
      {(cross || account.currency === 'USD') && (
        <Field label="Bank rate, INR per USD" hint={cross ? `Needed: the bill is in ${billCurrency}` : 'If the bank already converted it'}>
          <input value={fx} onChange={(e) => setFx(e.target.value)} inputMode="decimal" />
        </Field>
      )}
      <Field label="Date">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <Field label="Paid by">
        <select value={mode || (account.kind === 'CASH' ? 'Cash' : 'Bank transfer')} onChange={(e) => setMode(e.target.value)}>
          {MODES.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      </Field>
      <Field label="Reference">
        <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="UTR or cheque no." />
      </Field>

      {partyId && (
        <div className="field-wide">
          <h3>Settles</h3>
          {bills.length === 0 && <p className="quiet">No open bills. This is kept as an advance.</p>}
          <ul className="lines">
            {bills.slice(0, 50).map((d) => (
              <li key={d.id}>
                <span>
                  {billText(d)}
                  <small className="quiet">
                    {moneyIn(d.currency, d.pending)} pending, {whenDue(d.dueDate)}
                  </small>
                </span>
                {split ? (
                  <input className="short" aria-label={`Amount for ${billText(d)}`} value={split[d.id] ?? ''} onChange={(e) => setSplit({ ...split, [d.id]: e.target.value })} inputMode="decimal" />
                ) : (
                  <strong>{plan.has(d.id) ? moneyIn(d.currency, plan.get(d.id)!) : <span className="quiet">Not yet</span>}</strong>
                )}
              </li>
            ))}
          </ul>
          <p className="form-actions">
            {left > 0n && bills.length > 0 && <span>{moneyIn(billCurrency, formatMoney(left))} is kept as an advance.</span>}
            {left < 0n && <span className="warning">The bills add up to more than the payment.</span>}
            {bills.length > 0 && (
              <button type="button" className="button-quiet" onClick={() => setSplit(split ? null : Object.fromEntries(plan))}>
                {split ? 'Work it out for me' : 'Change the split'}
              </button>
            )}
          </p>
        </div>
      )}
      <div className="form-actions">
        <button className="button" disabled={busy || !partyId || !amount.trim()}>
          {busy ? 'Saving…' : 'Save payment'}
        </button>
        <button type="button" className="button-quiet" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <Problems error={error} />
    </form>
  );
}

function Dues({ dues, onPay }: { dues: DueView[]; onPay: (due: DueView) => void }) {
  const today = todayIso();
  const [range, setRange] = useState<'week' | 'late' | 'next' | 'all'>('all');
  const week = weekRange(today);
  const inRange = (d: DueView) => {
    if (range === 'late') return d.dueDate < today;
    if (range === 'week') return d.dueDate >= week.from && d.dueDate <= week.to;
    if (range === 'next') return d.dueDate >= shiftDate(week.from, 7) && d.dueDate <= shiftDate(week.to, 7);
    return true;
  };
  const listed = dues.filter(inRange);
  const sum = (c: Currency) => formatMoney(listed.filter((d) => d.currency === c).reduce((a, d) => a + money(d.pending), 0n));
  const days = [...new Set(listed.map((d) => d.dueDate))];
  return (
    <>
      <div className="toolbar">
        <Tabs label="When" value={range} options={[['all', 'All'], ['late', 'Overdue'], ['week', 'This week'], ['next', 'Next week']]} onChange={setRange} />
        <strong>
          <BothMoney value={{ INR: sum('INR'), USD: sum('USD') }} empty="Nothing" />
        </strong>
      </div>
      {listed.length === 0 && <p className="empty">Nothing here.</p>}
      {days.map((day) => (
        <section key={day}>
          <h3 className={day < today ? 'warning' : undefined}>
            {whenDue(day, today)} {whenDue(day, today) !== dateLabel(day) && <span className="quiet">{dateLabel(day)}</span>}
          </h3>
          <ul className="lines">
            {listed.filter((d) => d.dueDate === day).map((d) => (
              <li key={d.id}>
                <span>
                  {d.party}
                  <small className="quiet">
                    {billText(d)}
                    {d.status === 'PARTIAL' && `, part paid of ${moneyIn(d.currency, d.amount)}`}
                  </small>
                </span>
                <strong>{moneyIn(d.currency, d.pending)}</strong>
                <button type="button" className="button-outline" onClick={() => onPay(d)}>
                  Record payment
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function History({ db, onChanged }: { db: Db; onChanged: () => void }) {
  const { data, error, reload } = useData(() => listPayments(db), [db]);
  const [shown, setShown] = useState(100);
  if (!data) return <Problems error={error} />;
  if (data.length === 0) return <p className="empty">No payments yet.</p>;
  const after = async (change: Promise<unknown>) => {
    await change;
    reload();
    onChanged();
  };
  return (
    <div className="table-wrap">
      <table className="ledger">
        <thead>
          <tr>
            <th>Date</th>
            <th>Party</th>
            <th>For</th>
            <th>How</th>
            <th className="num">Amount</th>
            <th>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {data.slice(0, shown).map((p) => (
            <tr key={p.id}>
              <td>{dateLabel(p.date)}</td>
              <td>{p.party}</td>
              <td className="wrap">
                {p.stockIds.join(', ')}
                {Number(p.advance) > 0 && <span className="pending"> {moneyIn(p.currency, p.advance)} advance</span>}
              </td>
              <td>
                {p.mode}, {p.account}
                {p.reference && <span className="quiet"> {p.reference}</span>}
                {p.rate && <span className="quiet"> at {Number(p.rate)}</span>}
              </td>
              <td className={`num ${p.direction === 'IN' ? 'gain' : ''}`}>
                {p.direction === 'IN' ? '+' : '−'}
                {moneyIn(p.currency, p.amount)}
              </td>
              <td>
                {Number(p.advance) > 0 && <UseAdvance onUse={() => after(applyAdvance(db, p.id))} />}
                {p.stockIds.length > 0 && <AskFirst label="Unlink" confirm="Unlink from its bills" question="Why?" onConfirm={(r) => after(unlinkPayment(db, p.id, r))} />}{' '}
                <AskFirst label="Void" confirm="Void payment" question="Why is it being voided?" onConfirm={(r) => after(voidPayment(db, p.id, r))} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {data.length > shown && (
        <p className="table-foot">
          <button type="button" className="button-quiet" onClick={() => setShown(shown + 500)}>
            Show more of {data.length} payments
          </button>
        </p>
      )}
    </div>
  );
}

function UseAdvance({ onUse }: { onUse: () => Promise<void> }) {
  const { run, busy, error } = useAction();
  return (
    <>
      <button type="button" className="button-quiet" disabled={busy} onClick={() => void run(onUse)}>
        Use advance
      </button>{' '}
      <Problems error={error} />
    </>
  );
}

export function PaymentsScreen({ db, open }: { db: Db; open: string }) {
  const { data: dues, error, reload } = useData(() => listDues(db, { openOnly: true }), [db]);
  const dueId = Number(/^due-(\d+)$/.exec(open)?.[1]) || null;
  const [paying, setPaying] = useState<DueView | 'any' | null>(null);
  const [handled, setHandled] = useState(false);
  const linked = dueId && !handled ? dues?.find((d) => d.id === dueId) : undefined;
  const current = paying ?? linked ?? null;
  const [tab, setTab] = useState<'collect' | 'pay' | 'history'>(open === 'pay' ? 'pay' : 'collect');
  const shownTab = linked?.direction === 'PAYABLE' && tab === 'collect' ? 'pay' : tab;
  const close = () => {
    if (current && current !== 'any') setTab(current.direction === 'PAYABLE' ? 'pay' : 'collect');
    setHandled(true);
    setPaying(null);
  };

  return (
    <section className="screen">
      <div className="screen-head">
        <h1>Payments</h1>
        {!current && (
          <button type="button" className="button" onClick={() => setPaying('any')}>
            Record payment
          </button>
        )}
      </div>
      <Problems error={error} />
      {current && (
        <RecordPayment key={current === 'any' ? 'any' : current.id} db={db} due={current === 'any' ? null : current} direction={shownTab === 'pay' ? 'OUT' : 'IN'} onDone={() => (close(), reload())} onCancel={close} />
      )}
      {!current && (
        <>
          <Tabs label="Show" value={shownTab} options={[['collect', 'To collect'], ['pay', 'To pay'], ['history', 'All payments']]} onChange={(t) => (setHandled(true), setTab(t))} />
          {shownTab === 'history' ? <History db={db} onChanged={reload} /> : dues && <Dues key={shownTab} dues={dues.filter((d) => (d.direction === 'PAYABLE') === (shownTab === 'pay'))} onPay={setPaying} />}
        </>
      )}
    </section>
  );
}
