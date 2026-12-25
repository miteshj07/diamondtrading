import { AppError, createParty, type Db, type LotView, type Party } from '@diamond/services';
import { useState, type ReactNode } from 'react';
import { friendlyProblem, inr, statusLabel, usd } from './format.js';
import { useAction } from './hooks.js';

/** Database guards speak in plain words; constraint errors do not. */
function plainMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('party_name_uq')) return 'A party with that name is already in your list';
  if (message.includes('account_name_uq')) return 'You already have a book with that name';
  if (message.includes('lot_stock_id_key')) return 'That Stock ID was already used. Stock IDs are never used twice.';
  if (message.includes('out of range')) return 'One of the numbers is too large';
  if (/violates|syntax for type/.test(message)) return 'Something in this entry is not allowed. Check the numbers and dates.';
  return message;
}

/** What went wrong, in one place, with every problem listed. */
export function Problems({ error }: { error: unknown }) {
  if (!error) return null;
  const isApp = error instanceof AppError;
  const message = plainMessage(error);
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

/** Choose a party, or add a new one without leaving the form. */
export function PartyPicker({ db, parties, role, label, value, onChange, onAdded, hint, none }: {
  db: Db;
  parties: Party[];
  role: 'supplier' | 'buyer' | 'broker' | 'party';
  label: string;
  value: string;
  onChange: (id: string) => void;
  onAdded: () => void;
  hint?: string;
  /** Text for choosing nobody, when that is allowed. */
  none?: string;
}) {
  const [name, setName] = useState<string | null>(null);
  const { run, error, setError } = useAction();
  const fits = (p: Party) => (role === 'supplier' ? p.isSupplier : role === 'buyer' ? p.isBuyer : role === 'broker' ? p.isBroker : true);
  // The usual ones first; anybody can still be chosen.
  const ordered = [...parties.filter(fits), ...parties.filter((p) => !fits(p))];

  async function add() {
    if (!name?.trim()) return;
    await run(async () => {
      const party = await createParty(db, { name, isSupplier: role === 'supplier', isBuyer: role === 'buyer', isBroker: role === 'broker' });
      onAdded();
      onChange(String(party.id));
      setName(null);
    });
  }

  if (name !== null) {
    return (
      <div className="field">
        <Field label={`New ${role}'s name`}>
          <span className="inline">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                void add();
              }}
              autoFocus
            />
            <button type="button" className="button" onClick={add}>
              Add
            </button>
            <button type="button" className="button-quiet" onClick={() => (setName(null), setError(null))}>
              Cancel
            </button>
          </span>
        </Field>
        <Problems error={error} />
      </div>
    );
  }
  return (
    <Field label={label} hint={hint}>
      <select value={value} onChange={(e) => (e.target.value === 'new' ? setName('') : onChange(e.target.value))}>
        <option value="">{none ?? 'Choose…'}</option>
        {ordered.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        <option value="new">Add a new {role}…</option>
      </select>
    </Field>
  );
}

/** A change that needs a few words first, such as a void. */
export function AskFirst({ label, confirm, question = 'Why?', danger = true, onConfirm }: {
  label: string;
  confirm: string;
  question?: string;
  danger?: boolean;
  onConfirm: (answer: string) => Promise<unknown>;
}) {
  const [answer, setAnswer] = useState<string | null>(null);
  const { run, busy, error } = useAction();
  const go = async () => {
    if (answer?.trim() && (await run(() => onConfirm(answer.trim())))) setAnswer(null);
  };
  if (answer === null) {
    return (
      <button type="button" className={danger ? 'button-quiet danger' : 'button-quiet'} onClick={() => setAnswer('')}>
        {label}
      </button>
    );
  }
  return (
    <div className="ask">
      <Field label={question}>
        <input value={answer} onChange={(e) => setAnswer(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void go())} autoFocus />
      </Field>
      <div className="form-actions">
        <button type="button" className={danger ? 'button danger' : 'button'} disabled={busy || !answer.trim()} onClick={go}>
          {confirm}
        </button>
        <button type="button" className="button-quiet" onClick={() => setAnswer(null)}>
          Cancel
        </button>
      </div>
      <Problems error={error} />
    </div>
  );
}

export function Tabs<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void }) {
  return (
    <div className="tabs" role="group" aria-label={label}>
      {options.map(([key, text]) => (
        <button key={key} type="button" aria-pressed={key === value} onClick={() => onChange(key)}>
          {text}
        </button>
      ))}
    </div>
  );
}

/** Rupees and dollars side by side, never added together. */
export function BothMoney({ value, empty = '₹0' }: { value: { INR: string; USD: string }; empty?: string }) {
  const parts = [Number(value.INR) !== 0 && inr(value.INR), Number(value.USD) !== 0 && usd(value.USD)].filter(Boolean);
  return <>{parts.length > 0 ? parts.join(' + ') : empty}</>;
}
