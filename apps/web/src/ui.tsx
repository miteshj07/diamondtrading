import { AppError, type LotView } from '@diamond/services';
import type { ReactNode } from 'react';
import { friendlyProblem, inr, statusLabel, usd } from './format.js';

/** What went wrong, in one place, with every problem listed. */
export function Problems({ error }: { error: unknown }) {
  if (!error) return null;
  const isApp = error instanceof AppError;
  const message = isApp ? error.message : error instanceof Error ? error.message : String(error);
  const details = isApp ? error.details : [];
  return (
    <div className="problems" role="alert">
      <p>{details.length > 0 ? 'Fix these and save again:' : message}</p>
      {details.length > 0 && (
        <ul>
          {details.map((d) => (
            <li key={d}>{friendlyProblem(d)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function StatusMark({ status }: { status: string }) {
  return <span className={`status status-${status.toLowerCase().replace('_', '-')}`}>{statusLabel(status)}</span>;
}

interface FieldProps {
  label: string;
  hint?: string;
  children: ReactNode;
  wide?: boolean;
  className?: string;
  /** Show the hint as a caution, for a value that is allowed but unusual. */
  caution?: boolean;
}

export function Field({ label, hint, children, wide, className, caution }: FieldProps) {
  const classes = ['field', wide && 'field-wide', className].filter(Boolean).join(' ');
  return (
    <label className={classes}>
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className={caution ? 'field-hint caution' : 'field-hint'}>{hint}</span>}
    </label>
  );
}

const joined = (parts: (string | null | undefined)[], separator = ' ') => parts.filter(Boolean).join(separator);

/** Cost as the trader thinks of it: rupees once known, dollars while pending. */
export function CostText({ lot }: { lot: Pick<LotView, 'costInr' | 'costUsd'> }) {
  if (lot.costInr !== null) {
    return (
      <>
        {inr(lot.costInr)}
        {lot.costUsd !== null && <span className="quiet"> ({usd(lot.costUsd)})</span>}
      </>
    );
  }
  return (
    <>
      {lot.costUsd !== null ? usd(lot.costUsd) : ''} <span className="pending">rupee value pending</span>
    </>
  );
}

/**
 * One stone or lot, drawn like the folded paper it is kept in: Stock ID in
 * the corner, the grading written the way it is written on the parcel.
 */
export function StonePaper({ lot, children }: { lot: LotView; children?: ReactNode }) {
  const grading = joined([lot.cut, lot.polish, lot.symmetry]);
  return (
    <article className="paper">
      <header className="paper-head">
        <span className="paper-id">{lot.stockId}</span>
        <StatusMark status={lot.status} />
      </header>
      <p className="paper-specs">
        <span>{joined([`${lot.carats} ct`, lot.shape, lot.color, lot.clarity], '  ')}</span>
        {(grading || lot.fluorescence) && <span>{joined([grading, lot.fluorescence], '  ')}</span>}
        {lot.pcs !== null && <span>{lot.pcs} pcs</span>}
        {(lot.lab || lot.reportNo) && <span>{joined([lot.lab, lot.reportNo])}</span>}
      </p>
      <p className="paper-cost">
        <CostText lot={lot} />
      </p>
      {children}
    </article>
  );
}
