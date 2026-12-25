import { createMemo, listOpenMemos, listParties, listStock, returnMemoLine, shiftDate, type Db, type StockRow } from '@diamond/services';
import { useState, type FormEvent } from 'react';
import { dateLabel, describe, todayIso, whenDue } from '../format.js';
import { useAction, useData } from '../hooks.js';
import { href, type Go } from '../route.js';
import { Field, PartyPicker, Problems } from '../ui.js';

function SendOut({ db, lots, onDone }: { db: Db; lots: StockRow[]; onDone: () => void }) {
  const parties = useData(() => listParties(db), [db]);
  const [party, setParty] = useState('');
  const [dateOut, setDateOut] = useState(todayIso);
  const [back, setBack] = useState(() => shiftDate(todayIso(), 7));
  const [weights, setWeights] = useState<Record<string, string>>({});
  const { run, busy, error } = useAction();

  async function save(event: FormEvent) {
    event.preventDefault();
    const ok = await run(() =>
      createMemo(db, { partyId: Number(party), dateOut, expectedReturn: back || null, lines: lots.map((l) => ({ stockId: l.stockId, carats: weights[l.stockId] ?? l.onHandCarats })) }),
    );
    if (ok) onDone();
  }

  return (
    <form className="panel form-grid" onSubmit={save} noValidate>
      <h2>Send on memo</h2>
      <PartyPicker db={db} parties={parties.data ?? []} role="party" label="Going to" value={party} onChange={setParty} onAdded={parties.reload} />
      <Field label="Date out">
        <input type="date" value={dateOut} onChange={(e) => setDateOut(e.target.value)} />
      </Field>
      <Field label="Expected back">
        <input type="date" value={back} onChange={(e) => setBack(e.target.value)} />
      </Field>
      <ul className="lines field-wide">
        {lots.map((l) => (
          <li key={l.id}>
            <span>
              {l.stockId}
              <small className="quiet">{describe(l)}</small>
            </span>
            {l.kind === 'PARCEL' ? (
              <Field label={`Carats, of ${l.onHandCarats}`} className="short-field">
                <input value={weights[l.stockId] ?? l.onHandCarats} inputMode="decimal" onChange={(e) => setWeights({ ...weights, [l.stockId]: e.target.value })} />
              </Field>
            ) : (
              <strong>{l.onHandCarats} ct</strong>
            )}
          </li>
        ))}
      </ul>
      <div className="form-actions">
        <button className="button" disabled={busy || !party}>
          Send on memo
        </button>
      </div>
      <Problems error={error} />
    </form>
  );
}

export function MemoScreen({ db, go, stones }: { db: Db; go: Go; stones: string }) {
  const ids = stones ? stones.split(',') : [];
  const stock = useData(async () => (ids.length > 0 ? listStock(db) : []), [db, stones]);
  const memos = useData(() => listOpenMemos(db), [db]);
  const { run, busy, error } = useAction();
  const chosen = (stock.data ?? []).filter((l) => ids.includes(l.stockId) && l.onHandCarats !== '0.00');
  const today = todayIso();

  return (
    <section className="screen">
      <div className="screen-head">
        <h1>Out on memo</h1>
        <a className="button-quiet" href={href('stock')}>
          Back to stock
        </a>
      </div>
      {chosen.length > 0 && <SendOut db={db} lots={chosen} onDone={() => (go('memo'), memos.reload())} />}
      <Problems error={error ?? memos.error ?? stock.error} />
      {memos.data?.length === 0 && chosen.length === 0 && <p className="empty">Nothing is out on memo. Choose stones on the Stock screen to send them out.</p>}
      {memos.data && memos.data.length > 0 && (
        <div className="table-wrap">
          <table className="ledger">
            <thead>
              <tr>
                <th>Stock ID</th>
                <th className="num">Carats</th>
                <th>Description</th>
                <th>With</th>
                <th>Out since</th>
                <th>Expected back</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {memos.data.map((m) => (
                <tr key={m.id}>
                  <td>
                    <a href={href('stock', m.stockId)}>{m.stockId}</a>
                  </td>
                  <td className="num">{m.carats}</td>
                  <td className="wrap">{describe(m)}</td>
                  <td>{m.party}</td>
                  <td>{dateLabel(m.dateOut)}</td>
                  <td className={m.expectedReturn && m.expectedReturn < today ? 'warning' : undefined}>{m.expectedReturn ? whenDue(m.expectedReturn, today) : ''}</td>
                  <td>
                    <span className="inline">
                      <button type="button" className="button-quiet" disabled={busy} onClick={() => void run(() => returnMemoLine(db, m.id, today)).then((ok) => ok && memos.reload())}>
                        Came back
                      </button>
                      <button type="button" className="button-quiet" onClick={() => go('sale', `memo-${m.id}`)}>
                        Sold
                      </button>
                    </span>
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
