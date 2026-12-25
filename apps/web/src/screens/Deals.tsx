import { listPurchases, listSaleExpenses, listSoldLines, returnSaleLine, setDealRate, voidPurchase, voidSale, type Db, type SaleExpenseView, type SoldLine } from '@diamond/services';
import { Fragment, useState } from 'react';
import { dateLabel, describe, inr, moneyIn, percent, todayIso } from '../format.js';
import { useData } from '../hooks.js';
import { href, type Go } from '../route.js';
import { AskFirst, Problems, Tabs } from '../ui.js';

const PAGE = 100;

/** A first rate needs no reason. A change is asked for as "90.25, bank slip". */
function RateAction({ known, onSave }: { known: boolean; onSave: (rate: string, reason: string | null) => Promise<unknown> }) {
  return (
    <AskFirst
      label={known ? 'Change the dollar rate' : 'Set the dollar rate'}
      confirm="Save rate"
      danger={false}
      question={known ? 'New rate and why, for example: 90.25, bank slip' : 'Rupees per dollar'}
      onConfirm={(answer) => {
        const [, rate = answer, reason = ''] = /^\s*([\d.]+)\s*,?\s*(.*)$/.exec(answer) ?? [];
        return onSave(rate, reason || null);
      }}
    />
  );
}

function SaleDetail({ db, lines, expenses, onChanged }: { db: Db; lines: SoldLine[]; expenses: SaleExpenseView[]; onChanged: () => void }) {
  const sale = lines[0]!;
  const after = async (change: Promise<unknown>) => {
    await change;
    onChanged();
  };
  return (
    <div className="row-detail">
      <ul className="lines">
        {lines.map((l) => (
          <li key={l.id}>
            <span>
              <a href={href('stock', l.stockId)}>{l.stockId}</a>
              <small className="quiet">
                {l.carats} ct {describe(l)}
              </small>
            </span>
            <AskFirst
              label="Buyer returned it"
              confirm="Take it back"
              question={l.kind === 'PARCEL' ? `Carats coming back, of ${l.carats}` : `Type ${l.carats} to take the whole stone back`}
              onConfirm={(carats) => after(returnSaleLine(db, l.id, { date: todayIso(), carats }))}
            />
            <strong>
              {moneyIn(l.currency, l.amount)}
              {l.costInr && <small className="quiet">cost {inr(l.costInr)}</small>}
            </strong>
          </li>
        ))}
        {expenses.map((e, i) => (
          <li key={i}>
            <span>
              {e.label}
              {e.party && <small className="quiet">{e.party}</small>}
            </span>
            <strong>−{moneyIn(e.currency, e.amount)}</strong>
          </li>
        ))}
      </ul>
      <div className="form-actions">
        {sale.currency === 'USD' && <RateAction known={sale.amountInr !== null} onSave={(rate, reason) => after(setDealRate(db, 'sale', sale.saleId, { rate, reason }))} />}
        <AskFirst label="Void this sale" confirm="Void sale" question="Why is it being voided?" onConfirm={(reason) => after(voidSale(db, sale.saleId, reason))} />
      </div>
    </div>
  );
}

function Sales({ db, openId }: { db: Db; openId: number | null }) {
  const { data, error, reload } = useData(async () => ({ lines: await listSoldLines(db), expenses: await listSaleExpenses(db) }), [db]);
  const [open, setOpen] = useState(openId);
  const [shown, setShown] = useState(PAGE);
  if (!data) return <Problems error={error} />;
  const sales = new Map<number, SoldLine[]>();
  for (const l of data.lines) {
    const list = sales.get(l.saleId);
    if (list) list.push(l);
    else sales.set(l.saleId, [l]);
  }
  if (sales.size === 0) return <p className="empty">No sales yet. Choose a stone on the Stock screen and press Sell.</p>;
  const add = (lines: SoldLine[], key: 'amount' | 'profitInr') => (lines.every((l) => l[key] !== null) ? lines.reduce((a, l) => a + Math.round(Number(l[key]) * 100), 0) / 100 : null);
  // The sale opened from a link is always on the page.
  const listed = [...sales].filter(([id], i) => i < shown || id === openId);

  return (
    <div className="table-wrap">
      <table className="ledger">
        <thead>
          <tr>
            <th>Date</th>
            <th>Buyer</th>
            <th>Stones</th>
            <th className="num">Sold for</th>
            <th className="num">Net profit</th>
          </tr>
        </thead>
        <tbody>
          {listed.map(([id, lines]) => {
            const profit = add(lines, 'profitInr');
            return (
              <Fragment key={id}>
                <tr className={open === id ? 'is-selected' : undefined} onClick={() => setOpen(open === id ? null : id)}>
                  <td>
                    <button type="button" className="row-link" aria-expanded={open === id}>
                      {dateLabel(lines[0]!.saleDate)}
                    </button>
                  </td>
                  <td>{lines[0]!.buyer}</td>
                  <td className="wrap">{lines.map((l) => l.stockId).join(', ')}</td>
                  <td className="num">{moneyIn(lines[0]!.currency, add(lines, 'amount')!)}</td>
                  <td className={`num ${profit !== null && profit < 0 ? 'loss' : 'gain'}`}>
                    {profit === null ? <span className="pending">Rate pending</span> : inr(profit)}
                    {lines.length === 1 && lines[0]!.profitPct && <span className="quiet"> {percent(lines[0]!.profitPct)}</span>}
                  </td>
                </tr>
                {open === id && (
                  <tr className="is-open">
                    <td colSpan={5}>
                      <SaleDetail db={db} lines={lines} expenses={data.expenses.filter((e) => e.saleId === id)} onChanged={reload} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {sales.size > shown && (
        <p className="table-foot">
          <button type="button" className="button-quiet" onClick={() => setShown(shown + 500)}>
            Show more of {sales.size} sales
          </button>
        </p>
      )}
    </div>
  );
}

function Purchases({ db, go }: { db: Db; go: Go }) {
  const { data, error, reload } = useData(() => listPurchases(db), [db]);
  const [open, setOpen] = useState<number | null>(null);
  const [shown, setShown] = useState(PAGE);
  if (!data) return <Problems error={error} />;
  if (data.length === 0) return <p className="empty">No purchases yet.</p>;
  const after = async (change: Promise<unknown>) => {
    await change;
    reload();
  };
  return (
    <div className="table-wrap">
      <table className="ledger">
        <thead>
          <tr>
            <th>Date</th>
            <th>Supplier</th>
            <th>Stones</th>
            <th className="num">Carats</th>
            <th className="num">Total</th>
            <th className="num">Still to pay</th>
          </tr>
        </thead>
        <tbody>
          {data.slice(0, shown).map((p) => (
            <Fragment key={p.id}>
              <tr className={open === p.id ? 'is-selected' : undefined} onClick={() => setOpen(open === p.id ? null : p.id)}>
                <td>
                  <button type="button" className="row-link" aria-expanded={open === p.id}>
                    {dateLabel(p.date)}
                  </button>
                </td>
                <td>{p.supplier}</td>
                <td className="wrap">{p.stockIds.join(', ')}</td>
                <td className="num">{p.carats}</td>
                <td className="num">{p.amount ? moneyIn(p.currency, p.amount) : 'Returned'}</td>
                <td className="num">{p.pending && Number(p.pending) > 0 ? moneyIn(p.currency, p.pending) : <span className="gain">Paid</span>}</td>
              </tr>
              {open === p.id && (
                <tr className="is-open">
                  <td colSpan={6}>
                    <div className="row-detail form-actions">
                      <button type="button" className="button-outline" onClick={() => go('purchase', String(p.id))}>
                        Correct this purchase
                      </button>
                      {p.currency === 'USD' && <RateAction known={p.rateKnown} onSave={(rate, reason) => after(setDealRate(db, 'purchase', p.id, { rate, reason }))} />}
                      <AskFirst label="Void this purchase" confirm="Void purchase" question="Why is it being voided?" onConfirm={(reason) => after(voidPurchase(db, p.id, reason))} />
                    </div>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      {data.length > shown && (
        <p className="table-foot">
          <button type="button" className="button-quiet" onClick={() => setShown(shown + 500)}>
            Show more of {data.length} purchases
          </button>
        </p>
      )}
    </div>
  );
}

export function DealsScreen({ db, go, tab }: { db: Db; go: Go; tab: string }) {
  const current = tab === 'purchases' ? 'purchases' : 'sales';
  return (
    <section className="screen">
      <div className="screen-head">
        <h1>Deals</h1>
        <Tabs label="Kind of deal" value={current} options={[['sales', 'Sales'], ['purchases', 'Purchases']]} onChange={(t) => go('deals', t)} />
      </div>
      {current === 'sales' ? <Sales db={db} openId={Number(/^sale-(\d+)$/.exec(tab)?.[1]) || null} /> : <Purchases db={db} go={go} />}
    </section>
  );
}
