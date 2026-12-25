import { carats as toCarats, formatCarats } from '@diamond/core';
import { listStock, type Db, type StockRow } from '@diamond/services';
import { useEffect, useState } from 'react';
import { kindLabel, moneyIn, percent } from '../format.js';
import type { Go } from '../route.js';
import { CostText, Problems, StatusMark, StonePaper } from '../ui.js';

const STATUS_OPTIONS = [
  ['', 'All stock'],
  ['AVAILABLE', 'Available'],
  ['ON_MEMO', 'On memo'],
  ['PARTIAL_LEFT', 'Partial left'],
  ['SOLD', 'Sold'],
  ['RETURNED', 'Returned'],
] as const;

const grading = (lot: StockRow) => [lot.cut, lot.polish, lot.symmetry].filter(Boolean).join(' ');

function caratsCell(lot: StockRow) {
  if (lot.kind === 'PARCEL' && lot.onHandCarats !== lot.carats) {
    return (
      <>
        {lot.onHandCarats} <span className="quiet">of {lot.carats}</span>
      </>
    );
  }
  return lot.carats;
}

function Detail({ lot, onClose }: { lot: StockRow; onClose: () => void }) {
  const p = lot.pricing;
  const rows: [string, string | null][] = [
    ['Type', kindLabel(lot.kind)],
    ['On hand', `${lot.onHandCarats} ct`],
    ['On memo', lot.onMemoCarats === '0.00' ? null : `${lot.onMemoCarats} ct`],
    ['Bought at', p.mode === 'RAP'
      ? `Rap ${moneyIn('USD', p.rap!)} ${percent(p.discountPct!)}, terms ${percent(p.termsPct)}`
      : `${moneyIn(p.priceCurrency, p.ratePerCarat!)} per carat, terms ${percent(p.termsPct)}`],
    ['Price per carat', moneyIn(p.priceCurrency, p.pricePerCarat)],
    ['Bank rate', lot.costFxRate],
    ['Measurements', lot.measurements],
    ['Table', lot.tablePct ? `${Number(lot.tablePct)}%` : null],
    ['Depth', lot.depthPct ? `${Number(lot.depthPct)}%` : null],
    ['Seller ref', lot.sellerRef],
    ['Remarks', lot.remarks],
  ];
  return (
    <aside className="detail" aria-label={`Details for ${lot.stockId}`}>
      <StonePaper lot={lot}>
        <dl className="paper-facts">
          {rows.filter(([, value]) => value).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </StonePaper>
      <button type="button" className="button-quiet" onClick={onClose}>
        Close
      </button>
    </aside>
  );
}

export function StockScreen({ db, go }: { db: Db; go: Go }) {
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<StockRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    listStock(db, { status: status || undefined, search }).then(
      (found) => live && (setRows(found), setError(null)),
      (problem) => live && setError(problem),
    );
    return () => {
      live = false;
    };
  }, [db, status, search]);

  const selected = rows?.find((r) => r.stockId === selectedId) ?? null;
  const filtering = status !== '' || search.trim() !== '';
  const onHand = rows ? rows.reduce((sum, r) => sum + toCarats(r.onHandCarats), 0n) : 0n;

  return (
    <section className="screen">
      <div className="screen-head">
        <h1>Stock</h1>
        <div className="filters">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Stock ID or report no."
            aria-label="Search by Stock ID or report number"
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

      <Problems error={error} />

      {rows && rows.length === 0 && !filtering && (
        <div className="empty">
          <p>No stock yet. Enter a purchase and its stones appear here.</p>
          <button type="button" className="button" onClick={() => go('purchase')}>
            Enter a purchase
          </button>
        </div>
      )}
      {rows && rows.length === 0 && filtering && <p className="empty">Nothing matches that search.</p>}

      {rows && rows.length > 0 && (
        <div className={selected ? 'split' : undefined}>
          <div className="table-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Stock ID</th>
                  <th className="num">Carats</th>
                  <th>Shape</th>
                  <th>Color</th>
                  <th>Clarity</th>
                  <th>Cut Pol Sym</th>
                  <th>Fluor</th>
                  <th>Lab</th>
                  <th>Report no.</th>
                  <th>Status</th>
                  <th className="num">Cost</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((lot) => (
                  <tr
                    key={lot.id}
                    className={lot.stockId === selectedId ? 'is-selected' : undefined}
                    onClick={() => setSelectedId(lot.stockId === selectedId ? null : lot.stockId)}
                  >
                    <td>
                      <button type="button" className="row-link" aria-expanded={lot.stockId === selectedId}>
                        {lot.stockId}
                      </button>
                    </td>
                    <td className="num">{caratsCell(lot)}</td>
                    <td>{lot.shape}</td>
                    <td>{lot.color}</td>
                    <td>{lot.clarity}</td>
                    <td>{grading(lot)}</td>
                    <td>{lot.fluorescence}</td>
                    <td>{lot.lab}</td>
                    <td>{lot.reportNo}</td>
                    <td>
                      <StatusMark status={lot.status} />
                    </td>
                    <td className="num">
                      <CostText lot={lot} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="table-foot">
              {rows.length} {rows.length === 1 ? 'stone or lot' : 'stones and lots'}, {formatCarats(onHand)} ct on hand
            </p>
          </div>
          {selected && <Detail lot={selected} onClose={() => setSelectedId(null)} />}
        </div>
      )}
    </section>
  );
}
