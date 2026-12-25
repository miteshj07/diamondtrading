import { carats as toCarats, formatCarats } from '@diamond/core';
import { adjustWeight, brokerStockList, getStoneCard, listStock, returnToSupplier, toXlsx, type Db, type StockRow, type StoneCard } from '@diamond/services';
import { useEffect, useRef, useState } from 'react';
import { dateLabel, describe, inr, kindLabel, moneyIn, percent, saveFile, todayIso, whenDue, XLSX } from '../format.js';
import { useAction, useData } from '../hooks.js';
import { href, type Go } from '../route.js';
import { AskFirst, CostText, Problems, StatusMark, StonePaper } from '../ui.js';

const STATUS_OPTIONS = [
  ['', 'All stock'],
  ['AVAILABLE', 'Available'],
  ['ON_MEMO', 'On memo'],
  ['PARTIAL_LEFT', 'Partial left'],
  ['SOLD', 'Sold'],
  ['RETURNED', 'Returned'],
] as const;

const PAGE = 100;

const MOVE: Record<string, string> = {
  PURCHASE_IN: 'Bought from',
  SALE_OUT: 'Sold to',
  MEMO_OUT: 'On memo to',
  MEMO_RETURN: 'Back from memo with',
  SALE_RETURN: 'Returned by',
  PURCHASE_RETURN: 'Returned to',
  ADJUSTMENT: 'Weighed again',
};
const DUE_TITLE = { PURCHASE: 'You owe for the purchase', SALE: 'Owed to you for the sale', BROKERAGE: 'Brokerage', STAFF_COMMISSION: 'Staff commission' } as const;

function caratsCell(lot: StockRow) {
  if (lot.kind === 'PARCEL' && lot.unsoldCarats !== lot.carats) {
    return (
      <>
        {lot.unsoldCarats} <span className="quiet">of {lot.carats}</span>
      </>
    );
  }
  return lot.carats;
}

function Money({ card }: { card: StoneCard }) {
  if (card.dues.length === 0) return null;
  return (
    <section>
      <h3>Payments</h3>
      <ul className="lines">
        {card.dues.map((d) => (
          <li key={d.id}>
            <a href={href('payments', `due-${d.id}`)}>
              <span>
                {DUE_TITLE[d.source]}
                <small className="quiet">
                  {d.party}, {moneyIn(d.currency, d.amount)}
                  {d.stockIds.length > 1 && ` for ${d.stockIds.length} stones`}
                </small>
                {d.payments.map((p, i) => (
                  <small key={i} className="quiet">
                    {moneyIn(d.currency, p.amount)} by {p.mode}, {dateLabel(p.date)}
                  </small>
                ))}
              </span>
              <strong>{Number(d.pending) === 0 ? <span className="gain">Paid</span> : <>{moneyIn(d.currency, d.pending)}<small>{whenDue(d.dueDate)}</small></>}</strong>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Detail({ db, stockId, go, onChanged }: { db: Db; stockId: string; go: Go; onChanged: () => void }) {
  const { data: card, error, reload } = useData(() => getStoneCard(db, stockId), [db, stockId]);
  const box = useRef<HTMLElement>(null);
  const loaded = card?.lot.stockId;
  useEffect(() => {
    // On a narrow screen the card sits above the list, so bring it into view.
    if (loaded) box.current?.scrollIntoView({ block: 'nearest' });
  }, [loaded]);

  if (!card) return <Problems error={error} />;
  const { lot } = card;
  const p = lot.pricing;
  const inHand = lot.onHandCarats !== '0.00';
  const changed = async (change: Promise<unknown>) => {
    await change;
    reload();
    onChanged();
  };
  const facts: [string, string | null][] = [
    ['Type', kindLabel(lot.kind)],
    ['In hand', `${lot.onHandCarats} ct`],
    ['On memo', lot.onMemoCarats === '0.00' ? null : `${lot.onMemoCarats} ct`],
    ['Bought at', p.mode === 'RAP'
      ? `Rap ${moneyIn('USD', p.rap!)} ${percent(p.discountPct!)}, terms ${percent(p.termsPct)}`
      : `${moneyIn(p.priceCurrency, p.ratePerCarat!)} per carat, terms ${percent(p.termsPct)}`],
    ['Price per carat', moneyIn(p.priceCurrency, p.pricePerCarat)],
    ['Bank rate', lot.costFxRate],
    ['Measurements', lot.measurements],
    ['Table', lot.tablePct ? `${Number(lot.tablePct)}%` : null],
    ['Depth', lot.depthPct ? `${Number(lot.depthPct)}%` : null],
    ['Remarks', lot.remarks],
  ];

  return (
    <aside className="detail" aria-label={`Details for ${lot.stockId}`} ref={box}>
      <StonePaper lot={lot}>
        <dl className="paper-facts">
          {facts.filter(([, value]) => value).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </StonePaper>

      <div className="form-actions">
        {inHand && (
          <>
            <button type="button" className="button" onClick={() => go('sale', lot.stockId)}>
              Sell
            </button>
            <button type="button" className="button-outline" onClick={() => go('memo', lot.stockId)}>
              Send on memo
            </button>
          </>
        )}
        <button type="button" className="button-quiet" onClick={() => go('stock')}>
          Close
        </button>
      </div>

      {card.sales.length > 0 && (
        <section>
          <h3>Sold</h3>
          <ul className="lines">
            {card.sales.map((s) => (
              <li key={s.id}>
                <a href={href('deals', `sale-${s.saleId}`)}>
                  <span>
                    {s.buyer}
                    <small className="quiet">
                      {s.carats} ct for {moneyIn(s.currency, s.amount)}, {dateLabel(s.saleDate)}
                    </small>
                  </span>
                  <strong className={s.profitInr?.startsWith('-') ? 'loss' : 'gain'}>
                    {s.profitInr ? inr(s.profitInr) : s.profitUsd ? moneyIn('USD', s.profitUsd) : <span className="pending">Rate pending</span>}
                    {s.profitPct && <small>{percent(s.profitPct)}</small>}
                  </strong>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Money card={card} />

      <section>
        <h3>History</h3>
        <ul className="history">
          {card.history.map((h, i) => (
            <li key={i}>
              <span className="quiet">{dateLabel(h.date)}</span> {MOVE[h.kind]} {h.kind === 'ADJUSTMENT' ? `${h.carats} ct, ${h.note}` : `${h.party}, ${h.carats} ct`}
            </li>
          ))}
        </ul>
      </section>

      <div className="form-actions">
        <a className="button-quiet" href={href('purchase', String(card.purchase.id))}>
          Correct the purchase
        </a>
        {inHand && lot.kind === 'PARCEL' && (
          <>
            <AskFirst key="weigh" label="Weigh again" confirm="Save new weight" question="Carats in hand now" danger={false}
              onConfirm={(carats) => changed(adjustWeight(db, lot.stockId, { date: todayIso(), carats, reason: 'Weighed again' }))} />
            <AskFirst key="back" label="Return to supplier" confirm="Return to supplier" question={`Carats going back, of ${lot.onHandCarats}`}
              onConfirm={(carats) => changed(returnToSupplier(db, lot.stockId, { date: todayIso(), carats }))} />
          </>
        )}
        {inHand && lot.kind !== 'PARCEL' && <ReturnWhole onReturn={() => changed(returnToSupplier(db, lot.stockId, { date: todayIso(), carats: lot.onHandCarats }))} />}
      </div>
    </aside>
  );
}

function ReturnWhole({ onReturn }: { onReturn: () => Promise<void> }) {
  const [sure, setSure] = useState(false);
  const { run, busy, error } = useAction();
  if (!sure) {
    return (
      <button type="button" className="button-quiet danger" onClick={() => setSure(true)}>
        Return to supplier
      </button>
    );
  }
  return (
    <div className="ask">
      <p>This takes the stone out of stock and lowers what you owe.</p>
      <div className="form-actions">
        <button type="button" className="button danger" disabled={busy} onClick={() => void run(onReturn).then((ok) => ok && setSure(false))}>
          Return to supplier
        </button>
        <button type="button" className="button-quiet" onClick={() => setSure(false)}>
          Cancel
        </button>
      </div>
      <Problems error={error} />
    </div>
  );
}

export function StockScreen({ db, go, open }: { db: Db; go: Go; open: string }) {
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [shown, setShown] = useState(PAGE);
  const { data: rows, error, reload } = useData(() => listStock(db, { status: status || undefined, search }), [db, status, search]);
  const sending = useAction();

  const filtering = status !== '' || search.trim() !== '';
  const left = rows ? rows.reduce((sum, r) => sum + toCarats(r.unsoldCarats), 0n) : 0n;

  const sendList = (withMemo: boolean) =>
    sending.run(async () => saveFile(`Stock-list-${todayIso()}.xlsx`, toXlsx([await brokerStockList(db, withMemo)]), XLSX));

  return (
    <section className="screen">
      <div className="screen-head">
        <h1>Stock</h1>
        <div className="filters">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="RI 3104, report no. or round f vs1"
            aria-label="Search by Stock ID, report number or specs"
          />
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
            {STATUS_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <Problems error={error ?? sending.error} />

      {rows && rows.length === 0 && !filtering && (
        <div className="empty">
          <p>No stock yet. Add a purchase and its stones appear here.</p>
          <button type="button" className="button" onClick={() => go('purchase')}>
            Add purchase
          </button>
        </div>
      )}
      {rows && rows.length === 0 && filtering && <p className="empty">Nothing matches that search.</p>}

      {rows && (rows.length > 0 || open) && (
        <div className={open ? 'split' : undefined}>
          <div>
            <div className="toolbar">
              {picked.length > 0 ? (
                <>
                  <strong>{picked.length} chosen</strong>
                  <button type="button" className="button" onClick={() => go('sale', picked.join(','))}>
                    Sell
                  </button>
                  <button type="button" className="button-outline" onClick={() => go('memo', picked.join(','))}>
                    Send on memo
                  </button>
                  <button type="button" className="button-quiet" onClick={() => setPicked([])}>
                    Clear
                  </button>
                </>
              ) : (
                <>
                  <a className="button-quiet" href={href('memo')}>
                    Stones out on memo
                  </a>
                  <button type="button" className="button-quiet" onClick={() => void sendList(false)}>
                    Stock list for brokers
                  </button>
                  <button type="button" className="button-quiet" onClick={() => void sendList(true)}>
                    Broker list with memo stones
                  </button>
                </>
              )}
            </div>
            <div className="table-wrap">
              <table className="ledger">
                <thead>
                  <tr>
                    <th>
                      <span className="sr-only">Choose</span>
                    </th>
                    <th>Stock ID</th>
                    <th className="num">Carats</th>
                    <th>Description</th>
                    <th>Status</th>
                    <th className="num">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, shown).map((lot) => (
                    <tr key={lot.id} className={lot.stockId === open ? 'is-selected' : undefined} onClick={() => go('stock', lot.stockId === open ? '' : lot.stockId)}>
                      <td onClick={(e) => e.stopPropagation()}>
                        {lot.onHandCarats !== '0.00' && (
                          <input
                            type="checkbox"
                            aria-label={`Choose ${lot.stockId}`}
                            checked={picked.includes(lot.stockId)}
                            onChange={(e) => setPicked((list) => (e.target.checked ? [...list, lot.stockId] : list.filter((id) => id !== lot.stockId)))}
                          />
                        )}
                      </td>
                      <td>
                        <button type="button" className="row-link" aria-expanded={lot.stockId === open}>
                          {lot.stockId}
                        </button>
                      </td>
                      <td className="num">{caratsCell(lot)}</td>
                      <td className="wrap">{describe(lot)}</td>
                      <td>
                        <StatusMark status={lot.status} />
                      </td>
                      <td className="num">
                        <CostText lot={open ? { costInr: lot.costInr, costUsd: lot.costInr === null ? lot.costUsd : null } : lot} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="table-foot">
                {rows.length} {rows.length === 1 ? 'stone or lot' : 'stones and lots'}, {formatCarats(left)} ct unsold{' '}
                {rows.length > shown && (
                  <button type="button" className="button-quiet" onClick={() => setShown(shown + 500)}>
                    Show more
                  </button>
                )}
              </p>
            </div>
          </div>
          {open && <Detail key={open} db={db} stockId={open} go={go} onChanged={reload} />}
        </div>
      )}
    </section>
  );
}
