import { formatMoney, money, rate, usdToInr, weekRange } from '@diamond/core';
import { aprilYear, createAccount, createBookEntry, createConversion, getBook, getFinancialYear, listAccounts, listSoldLines, voidBookItem, type AccountView, type Db } from '@diamond/services';
import { useState, type FormEvent } from 'react';
import { attempt, dateLabel, inr, moneyIn, todayIso } from '../format.js';
import { useAction, useData } from '../hooks.js';
import { AskFirst, Field, Problems, Tabs } from '../ui.js';

export function AccountForm({ db, title, onDone, onCancel }: { db: Db; title: string; onDone: () => void; onCancel?: () => void }) {
  const [form, setForm] = useState({ name: '', type: 'CASH-INR', openingBalance: '', openingDate: todayIso() });
  const { run, busy, error } = useAction();
  async function save(event: FormEvent) {
    event.preventDefault();
    const [kind, currency] = form.type.split('-');
    if (await run(() => createAccount(db, { name: form.name, kind, currency, openingBalance: form.openingBalance.trim() || null, openingDate: form.openingDate }))) onDone();
  }
  return (
    <form className="panel form-grid" onSubmit={save} noValidate>
      <h2>{title}</h2>
      <Field label="Name">
        <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Cash in hand" />
      </Field>
      <Field label="Type">
        <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
          <option value="CASH-INR">Cash, INR</option>
          <option value="BANK-INR">Bank, INR</option>
          <option value="BANK-USD">Bank, USD</option>
          <option value="CASH-USD">Cash, USD</option>
        </select>
      </Field>
      <Field label="Balance to start with">
        <input value={form.openingBalance} onChange={(e) => setForm({ ...form, openingBalance: e.target.value })} inputMode="decimal" placeholder="0" />
      </Field>
      <Field label="From" hint="Entries before this date are refused">
        <input type="date" value={form.openingDate} onChange={(e) => setForm({ ...form, openingDate: e.target.value })} />
      </Field>
      <div className="form-actions">
        <button className="button" disabled={busy}>
          Add book
        </button>
        {onCancel && (
          <button type="button" className="button-quiet" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      <Problems error={error} />
    </form>
  );
}

const KINDS = { EXPENSE: 'Office expense', DRAWINGS: 'Personal drawing', TRANSFER: 'Transfer to another book', OTHER_OUT: 'Other money out', OTHER_IN: 'Other money in' } as const;

function EntryForm({ db, account, accounts, onDone, onCancel }: { db: Db; account: AccountView; accounts: AccountView[]; onDone: () => void; onCancel: () => void }) {
  const [form, setForm] = useState({ kind: 'EXPENSE' as keyof typeof KINDS, amount: '', date: todayIso(), to: '', description: '' });
  const { run, busy, error } = useAction();
  const others = accounts.filter((a) => a.id !== account.id && a.currency === account.currency);
  async function save(event: FormEvent) {
    event.preventDefault();
    const other = form.kind.startsWith('OTHER');
    const ok = await run(() =>
      createBookEntry(db, {
        date: form.date, accountId: account.id, direction: form.kind === 'OTHER_IN' ? 'IN' : 'OUT', amount: form.amount, category: other ? 'OTHER' : form.kind,
        toAccountId: form.kind === 'TRANSFER' ? Number(form.to || others[0]?.id) || null : null, description: form.description.trim() || null,
      }),
    );
    if (ok) onDone();
  }
  return (
    <form className="panel form-grid" onSubmit={save} noValidate>
      <h2>Add an entry to {account.name}</h2>
      <Field label="What for">
        <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as keyof typeof KINDS })}>
          {Object.entries(KINDS).map(([k, label]) => (
            <option key={k} value={k} disabled={k === 'TRANSFER' && others.length === 0}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      {form.kind === 'TRANSFER' && (
        <Field label="To book">
          <select value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })}>
            {others.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label={`Amount, ${account.currency}`}>
        <input value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} inputMode="decimal" />
      </Field>
      <Field label="Date">
        <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
      </Field>
      <Field label="Details" className="span-2">
        <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Office rent" />
      </Field>
      <div className="form-actions">
        <button className="button" disabled={busy}>
          Save entry
        </button>
        <button type="button" className="button-quiet" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <Problems error={error} />
    </form>
  );
}

function ConvertForm({ db, accounts, onDone, onCancel }: { db: Db; accounts: AccountView[]; onDone: () => void; onCancel: () => void }) {
  const usdBooks = accounts.filter((a) => a.currency === 'USD');
  const inrBooks = accounts.filter((a) => a.currency === 'INR');
  const waiting = useData(async () => (await listSoldLines(db)).filter((l) => l.currency === 'USD' && l.amountInr === null), [db]);
  const [form, setForm] = useState({ from: String(usdBooks[0]?.id ?? ''), to: String(inrBooks.find((a) => a.kind === 'BANK')?.id ?? inrBooks[0]?.id ?? ''), usd: '', rate: '', date: todayIso(), saleId: '' });
  const { run, busy, error } = useAction();
  const gives = attempt(() => usdToInr(money(form.usd.trim()), rate(form.rate.trim())));
  const sales = new Map((waiting.data ?? []).map((l) => [l.saleId, `${l.buyer}, ${l.stockId}`]));
  async function save(event: FormEvent) {
    event.preventDefault();
    if (await run(() => createConversion(db, { date: form.date, fromAccountId: Number(form.from), toAccountId: Number(form.to), usd: form.usd, rate: form.rate, saleId: Number(form.saleId) || null }))) onDone();
  }
  const books = (list: AccountView[]) =>
    list.map((a) => (
      <option key={a.id} value={a.id}>
        {a.name}
      </option>
    ));
  return (
    <form className="panel form-grid" onSubmit={save} noValidate>
      <h2>Convert dollars to rupees</h2>
      <Field label="From">
        <select value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })}>{books(usdBooks)}</select>
      </Field>
      <Field label="To">
        <select value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })}>{books(inrBooks)}</select>
      </Field>
      <Field label="Dollars">
        <input value={form.usd} onChange={(e) => setForm({ ...form, usd: e.target.value })} inputMode="decimal" />
      </Field>
      <Field label="Bank rate, INR per USD" hint={gives !== null ? `Gives ${inr(formatMoney(gives))}` : undefined}>
        <input value={form.rate} onChange={(e) => setForm({ ...form, rate: e.target.value })} inputMode="decimal" />
      </Field>
      <Field label="Date">
        <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
      </Field>
      {sales.size > 0 && (
        <Field label="From which sale" hint="Its rupee profit uses this rate once it is paid">
          <select value={form.saleId} onChange={(e) => setForm({ ...form, saleId: e.target.value })}>
            <option value="">Not from one sale</option>
            {[...sales].map(([id, text]) => (
              <option key={id} value={id}>
                {text}
              </option>
            ))}
          </select>
        </Field>
      )}
      <div className="form-actions">
        <button className="button" disabled={busy}>
          Convert
        </button>
        <button type="button" className="button-quiet" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <Problems error={error} />
    </form>
  );
}

type Period = 'today' | 'week' | 'month' | 'year' | 'all';

export function BooksScreen({ db }: { db: Db }) {
  const today = todayIso();
  const base = useData(async () => ({ accounts: await listAccounts(db), year: (await getFinancialYear(db)) ?? aprilYear(today) }), [db]);
  const [chosen, setChosen] = useState<number | null>(null);
  const [period, setPeriod] = useState<Period>('month');
  const [form, setForm] = useState<'entry' | 'convert' | 'account' | null>(null);
  const accounts = base.data?.accounts ?? [];
  const account = accounts.find((a) => a.id === chosen) ?? accounts[0];
  const year = base.data?.year;
  const range: Record<Period, [string, string]> = {
    today: [today, today],
    week: [weekRange(today).from, weekRange(today).to],
    month: [`${today.slice(0, 8)}01`, `${today.slice(0, 8)}31`],
    year: [year?.from ?? today, year?.to ?? today],
    all: ['0001-01-01', '9999-12-31'],
  };
  const [from, to] = range[period];
  const book = useData(async () => (account ? getBook(db, account.id, from, to) : null), [db, account?.id, account?.balance, from, to, base.data]);

  if (!base.data) return <Problems error={base.error} />;
  const done = () => {
    setForm(null);
    base.reload();
  };
  if (!account) {
    return (
      <section className="screen">
        <h1>Cash and bank</h1>
        <AccountForm db={db} title="Add your first cash or bank book" onDone={done} />
      </section>
    );
  }
  const b = book.data;

  return (
    <section className="screen">
      <div className="screen-head">
        <h1>Cash and bank</h1>
        <div className="form-actions">
          <button type="button" className="button" onClick={() => setForm('entry')}>
            Add entry
          </button>
          {accounts.some((a) => a.currency === 'USD') && accounts.some((a) => a.currency === 'INR') && (
            <button type="button" className="button-outline" onClick={() => setForm('convert')}>
              Convert dollars
            </button>
          )}
          <button type="button" className="button-quiet" onClick={() => setForm('account')}>
            Add a book
          </button>
        </div>
      </div>
      <Problems error={book.error} />

      <div className="tiles" role="group" aria-label="Books">
        {accounts.map((a) => (
          <button key={a.id} type="button" aria-pressed={a.id === account.id} onClick={() => (setChosen(a.id), setForm(null))}>
            <span>{a.name}</span>
            <strong className={a.balance.startsWith('-') ? 'loss' : undefined}>{moneyIn(a.currency, a.balance)}</strong>
          </button>
        ))}
      </div>

      {form === 'entry' && <EntryForm key={account.id} db={db} account={account} accounts={accounts} onDone={done} onCancel={() => setForm(null)} />}
      {form === 'convert' && <ConvertForm db={db} accounts={accounts} onDone={done} onCancel={() => setForm(null)} />}
      {form === 'account' && <AccountForm db={db} title="Add a book" onDone={done} onCancel={() => setForm(null)} />}

      <Tabs label="Period" value={period} options={[['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['year', 'Financial year'], ['all', 'All']]} onChange={setPeriod} />
      {b && (
        <div className="table-wrap">
          <table className="ledger">
            <thead>
              <tr>
                <th>Date</th>
                <th>Details</th>
                <th className="num">In</th>
                <th className="num">Out</th>
                <th className="num">Balance</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td />
                <td className="quiet">Opening balance</td>
                <td />
                <td />
                <td className="num">{moneyIn(b.account.currency, b.opening)}</td>
                <td />
              </tr>
              {b.lines.map((l) => (
                <tr key={`${l.source}-${l.sourceId}`}>
                  <td>{dateLabel(l.date)}</td>
                  <td className="wrap">{l.text}</td>
                  <td className="num gain">{!l.change.startsWith('-') && moneyIn(b.account.currency, l.change)}</td>
                  <td className="num">{l.change.startsWith('-') && moneyIn(b.account.currency, l.change.slice(1))}</td>
                  <td className="num">{moneyIn(b.account.currency, l.balance)}</td>
                  <td>
                    {l.source !== 'PAYMENT' && (
                      <AskFirst
                        label="Void"
                        confirm="Void entry"
                        question="Why is it being voided?"
                        onConfirm={async (reason) => {
                          await voidBookItem(db, l.source as 'BOOK_ENTRY' | 'FX_CONVERSION', l.sourceId, reason);
                          base.reload();
                        }}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {b && (
        <footer className="deal-bar">
          <dl>
            {([['Opening', b.opening], ['In', b.totalIn], ['Out', b.totalOut], ['Closing', b.closing]] as const).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{moneyIn(b.account.currency, value)}</dd>
              </div>
            ))}
          </dl>
        </footer>
      )}
    </section>
  );
}
