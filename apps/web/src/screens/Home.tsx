import { getHome, type Db } from '@diamond/services';
import { describe, moneyIn, percent, rupees, todayIso, whenDue } from '../format.js';
import { useData } from '../hooks.js';
import { href, type Go } from '../route.js';
import { BothMoney, Problems } from '../ui.js';

const nonZero = (v: { INR: string; USD: string }) => Number(v.INR) !== 0 || Number(v.USD) !== 0;

/** The first thing on a new computer: look around, or begin. */
export function Welcome({ onSample, onOwn, onRestore }: { onSample: () => void; onOwn: () => void; onRestore: () => void }) {
  return (
    <section className="welcome">
      <h1>Every stone, from purchase to payment</h1>
      <p className="lead">
        Diamond Books keeps your stock, sales, dues and cash in one place. Everything stays on this computer. Nothing is sent
        anywhere.
      </p>
      <div className="form-actions">
        <button type="button" className="button button-large" onClick={onSample}>
          See it with sample books
        </button>
        <button type="button" className="button-outline button-large" onClick={onOwn}>
          Start my own books
        </button>
      </div>
      <p className="quiet">
        The sample is two months of made-up trading. It is separate from your own books, so try anything.{' '}
        <button type="button" className="button-quiet" onClick={onRestore}>
          I have a backup file
        </button>
      </p>
    </section>
  );
}

export function HomeScreen({ db, go }: { db: Db; go: Go }) {
  const today = todayIso();
  const { data: home, error } = useData(() => getHome(db, today), [db]);
  if (!home) return <Problems error={error} />;

  if (!home.hasPurchases) {
    return (
      <section className="welcome">
        <h1>Add your first purchase</h1>
        <p className="lead">Its stones go into stock with their own Stock IDs, and what you owe the supplier appears here.</p>
        <div className="form-actions">
          <button type="button" className="button button-large" onClick={() => go('purchase')}>
            Add purchase
          </button>
        </div>
      </section>
    );
  }

  const p = home.profit;
  const loss = Number(p.profit) < 0;
  return (
    <section className="screen">
      {home.hasSales && (
        <div className="headline">
          <h1>{loss ? 'Loss' : 'Profit'} in the last {p.days} days</h1>
          <p className={loss ? 'figure loss' : 'figure gain'}>{rupees(p.profit.replace('-', ''))}</p>
          <p className="quiet">
            {p.count === 0 ? 'No sales with a final rupee value yet.' : `${p.count} ${p.count === 1 ? 'stone or lot' : 'stones and lots'} sold for ${rupees(p.sold)}`}
            {p.percent && p.count > 0 ? `, ${percent(p.percent)} on cost.` : ''}
            {p.waitingForRate > 0 && ` ${p.waitingForRate} more waiting for a dollar rate.`}
          </p>
        </div>
      )}

      <dl className="tiles">
        <a href={href('stock')}>
          <dt>Stock at cost</dt>
          <dd>{rupees(home.stock.costInr)}</dd>
          <dd className="quiet">
            {home.stock.lots} {home.stock.lots === 1 ? 'stone or lot' : 'stones and lots'}
            {home.stock.onMemo > 0 && `, ${home.stock.onMemo} on memo`}
            {Number(home.stock.pendingUsd) > 0 && `, plus ${moneyIn('USD', home.stock.pendingUsd)} waiting for a rate`}
          </dd>
        </a>
        <a href={href('payments', 'collect')}>
          <dt>To collect</dt>
          <dd>
            <BothMoney value={home.toCollect.total} />
          </dd>
          {nonZero(home.toCollect.late) ? (
            <dd className="warning">
              <BothMoney value={home.toCollect.late} /> is late
            </dd>
          ) : (
            <dd className="quiet">Nothing is late</dd>
          )}
        </a>
        <a href={href('payments', 'pay')}>
          <dt>To pay</dt>
          <dd>
            <BothMoney value={home.toPay.total} />
          </dd>
          {nonZero(home.toPay.late) ? (
            <dd className="warning">
              <BothMoney value={home.toPay.late} /> is late
            </dd>
          ) : (
            <dd className="quiet">
              <BothMoney value={home.toPay.thisWeek} empty="Nothing" /> due this week
            </dd>
          )}
        </a>
      </dl>

      <div className="columns">
        <section>
          <h2>Due next</h2>
          {home.dues.length === 0 && <p className="quiet">Nothing is owed either way.</p>}
          <ul className="lines">
            {home.dues.slice(0, 6).map((d) => (
              <li key={d.id}>
                <a href={href('payments', `due-${d.id}`)}>
                  <span>
                    {d.direction === 'RECEIVABLE' ? 'Collect from' : 'Pay'} {d.party}
                    <small className={d.dueDate < today ? 'warning' : 'quiet'}>{whenDue(d.dueDate, today)}</small>
                  </span>
                  <strong>{moneyIn(d.currency, d.pending)}</strong>
                </a>
              </li>
            ))}
          </ul>
        </section>

        {home.lateMemos.length > 0 && (
          <section>
            <h2>Memo stones to call back</h2>
            <ul className="lines">
              {home.lateMemos.slice(0, 5).map((m) => (
                <li key={m.id}>
                  <a href={href('memo')}>
                    <span>
                      {m.stockId} with {m.party}
                      <small className="warning">{whenDue(m.expectedReturn!, today)}</small>
                    </span>
                    <strong>{m.carats} ct</strong>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}

        {home.bestSales.length > 0 && (
          <section>
            <h2>Best sales in the last {p.days} days</h2>
            <ul className="lines">
              {home.bestSales.map((s) => (
                <li key={s.id}>
                  <a href={href('stock', s.stockId)}>
                    <span>
                      {s.stockId} to {s.buyer}
                      <small className="quiet">
                        {s.carats} ct {describe(s)}
                      </small>
                    </span>
                    <strong className="gain">
                      +{rupees(s.profitInr!)}
                      {s.profitPct && <small>{percent(s.profitPct)}</small>}
                    </strong>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </section>
  );
}
