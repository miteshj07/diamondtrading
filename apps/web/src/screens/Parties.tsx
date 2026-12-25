import { createParty, getPartyLedger, listParties, partyBalances, partyStatement, toXlsx, updateParty, type Db, type Party } from '@diamond/services';
import { useState, type FormEvent } from 'react';
import { dateLabel, moneyIn, saveFile, todayIso, XLSX } from '../format.js';
import { useAction, useData } from '../hooks.js';
import { href, type Go } from '../route.js';
import { Field, Problems } from '../ui.js';

const roles = (p: Party) =>
  [p.isSupplier && 'Supplier', p.isBuyer && 'Buyer', p.isBroker && 'Broker', p.isStaff && 'Staff'].filter(Boolean).join(', ');

const blank = { name: '', isSupplier: false, isBuyer: false, isBroker: false, isStaff: false, region: 'LOCAL', defaultCurrency: 'INR', phone: '' };

function PartyForm({ db, party, onDone, onCancel }: { db: Db; party?: Party; onDone: () => void; onCancel: () => void }) {
  const [form, setForm] = useState(party ? { ...party, phone: party.phone ?? '' } : blank);
  const { run, busy, error } = useAction();
  async function save(event: FormEvent) {
    event.preventDefault();
    const body = { ...form, phone: form.phone.trim() || null };
    if (await run(() => (party ? updateParty(db, party.id, body) : createParty(db, body)))) onDone();
  }
  return (
    <form className="panel form-grid" onSubmit={save}>
      <h2>{party ? `Change ${party.name}` : 'Add a party'}</h2>
      <Field label="Name" className="span-2">
        <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required autoFocus />
      </Field>
      <Field label="Phone">
        <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} inputMode="tel" />
      </Field>
      <Field label="Based">
        <select value={form.region} onChange={(e) => setForm({ ...form, region: e.target.value, defaultCurrency: e.target.value === 'LOCAL' ? 'INR' : 'USD' })}>
          <option value="LOCAL">India</option>
          <option value="OVERSEAS">Overseas</option>
        </select>
      </Field>
      <fieldset className="field field-wide checks">
        <legend className="field-label">Deals with you as</legend>
        {([['isSupplier', 'Supplier'], ['isBuyer', 'Buyer'], ['isBroker', 'Broker'], ['isStaff', 'Staff']] as const).map(([key, label]) => (
          <label key={key}>
            <input type="checkbox" checked={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.checked })} /> {label}
          </label>
        ))}
      </fieldset>
      <div className="form-actions">
        <button className="button" disabled={busy}>
          {party ? 'Save changes' : 'Add party'}
        </button>
        <button type="button" className="button-quiet" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <Problems error={error} />
    </form>
  );
}

/** "They owe you" and "you owe" stay in words, so no sign has to be read. */
function Standing({ inr, usd }: { inr: string; usd: string }) {
  const parts = ([['INR', inr], ['USD', usd]] as const).filter(([, v]) => Number(v) !== 0);
  if (parts.length === 0) return <span className="quiet">Settled</span>;
  return parts.map(([currency, v]) => (
    <span key={currency} className={v.startsWith('-') ? 'standing' : 'standing gain'}>
      {v.startsWith('-') ? 'You owe ' : 'Owes you '}
      {moneyIn(currency, v.replace('-', ''))}
    </span>
  ));
}

function Ledger({ db, party, onChanged }: { db: Db; party: Party; onChanged: () => void }) {
  const { data, error } = useData(() => getPartyLedger(db, party.id), [db, party.id]);
  const [editing, setEditing] = useState(false);
  const sending = useAction();
  return (
    <section className="screen">
      <div className="screen-head">
        <h1>{party.name}</h1>
        <div className="form-actions">
          <button type="button" className="button-outline" onClick={() => void sending.run(async () => saveFile(`Statement-${party.name.replace(/[^\w-]+/g, '-')}-${todayIso()}.xlsx`, toXlsx([await partyStatement(db, party.id)]), XLSX))}>
            Download statement
          </button>
          <button type="button" className="button-quiet" onClick={() => setEditing(!editing)}>
            Change details
          </button>
          <a className="button-quiet" href={href('parties')}>
            All parties
          </a>
        </div>
      </div>
      <Problems error={error ?? sending.error} />
      {editing && <PartyForm db={db} party={party} onDone={() => (setEditing(false), onChanged())} onCancel={() => setEditing(false)} />}
      {data && (
        <>
          <p className="lead">
            <Standing inr={data.balance.INR} usd={data.balance.USD} />
          </p>
          {data.entries.length === 0 ? (
            <p className="empty">No deals or payments with {party.name} yet.</p>
          ) : (
            <div className="table-wrap">
              <table className="ledger">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Details</th>
                    <th className="num">They owe you</th>
                    <th className="num">You owe them</th>
                    <th className="num">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {data.entries.map((e, i) => (
                    <tr key={i}>
                      <td>{dateLabel(e.date)}</td>
                      <td className="wrap">{e.text}</td>
                      <td className="num">{!e.change.startsWith('-') && moneyIn(e.currency, e.change)}</td>
                      <td className="num">{e.change.startsWith('-') && moneyIn(e.currency, e.change.slice(1))}</td>
                      <td className="num">
                        <Standing inr={e.currency === 'INR' ? e.balance : '0'} usd={e.currency === 'USD' ? e.balance : '0'} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function PartiesScreen({ db, go, partyId }: { db: Db; go: Go; partyId: number | null }) {
  const { data, error, reload } = useData(async () => ({ parties: await listParties(db), balances: await partyBalances(db) }), [db]);
  const [adding, setAdding] = useState(false);
  if (!data) return <Problems error={error} />;
  const party = data.parties.find((p) => p.id === partyId);
  if (party) return <Ledger db={db} party={party} onChanged={reload} />;

  return (
    <section className="screen">
      <div className="screen-head">
        <h1>Parties</h1>
        {!adding && (
          <button type="button" className="button" onClick={() => setAdding(true)}>
            Add party
          </button>
        )}
      </div>
      {adding && <PartyForm db={db} onDone={() => (setAdding(false), reload())} onCancel={() => setAdding(false)} />}
      {data.parties.length === 0 && !adding && <p className="empty">No parties yet. Add your suppliers, buyers and brokers here, or while entering a deal.</p>}
      {data.parties.length > 0 && (
        <div className="table-wrap">
          <table className="ledger">
            <thead>
              <tr>
                <th>Name</th>
                <th>Deals with you as</th>
                <th>Phone</th>
                <th className="num">Balance</th>
              </tr>
            </thead>
            <tbody>
              {data.parties.map((p) => (
                <tr key={p.id} onClick={() => go('parties', String(p.id))}>
                  <td>
                    <a className="row-link" href={href('parties', String(p.id))}>
                      {p.name}
                    </a>
                  </td>
                  <td>{roles(p) || <span className="quiet">Not set</span>}</td>
                  <td>{p.phone}</td>
                  <td className="num">
                    <Standing inr={data.balances.get(p.id)?.INR ?? '0'} usd={data.balances.get(p.id)?.USD ?? '0'} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
