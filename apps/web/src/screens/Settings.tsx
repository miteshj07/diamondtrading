import { formatStockId } from '@diamond/core';
import {
  aprilYear, exportExcel, EXPORT_FILES, getClosedUntil, getFinancialYear, getStockIdCounter, listLog, setClosedUntil, setFinancialYear, setStockIdCounter, shiftDate, zip,
  type BackupFile, type Db, type ExportFile,
} from '@diamond/services';
import { useEffect, useState, type FormEvent } from 'react';
import {
  downloadBackup,
  readBackupFile,
  requestPersistentStorage,
  restoreBooks,
  showSample,
  storageIsPersistent,
} from '../books.js';
import { dateLabel, saveFile, todayIso, XLSX } from '../format.js';
import { useAction, useData, useLastBackup } from '../hooks.js';
import { AskFirst, Field, Problems } from '../ui.js';

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const when = (date: Date) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date);

function Numbering({ db }: { db: Db }) {
  const [prefix, setPrefix] = useState('');
  const [next, setNext] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    getStockIdCounter(db).then((c) => {
      if (c) {
        setPrefix(c.prefix);
        setNext(String(c.next));
      }
    }, setError);
  }, [db]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setNote('');
    try {
      const saved = await setStockIdCounter(db, { prefix, next: Number(next) });
      setError(null);
      setNote(`Saved. The next stone will be ${formatStockId(saved.prefix, saved.next)}.`);
    } catch (problem) {
      setError(problem);
    }
  }

  return (
    <form className="panel form-grid" onSubmit={save}>
      <h2>Stock ID numbering</h2>
      <Field label="Letters before the number">
        <input value={prefix} onChange={(e) => setPrefix(e.target.value)} maxLength={10} placeholder="RI" />
      </Field>
      <Field label="Next number">
        <input value={next} onChange={(e) => setNext(e.target.value)} inputMode="numeric" required />
      </Field>
      <div className="form-actions">
        <button className="button">Save numbering</button>
        {note && <span className="note" role="status">{note}</span>}
      </div>
      <Problems error={error} />
    </form>
  );
}

function Backup() {
  const last = useLastBackup();
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [candidate, setCandidate] = useState<BackupFile | null>(null);
  const [restoring, setRestoring] = useState(false);

  async function download() {
    setError(null);
    try {
      const name = await downloadBackup();
      setNote(`Saved ${name} to your downloads. Copy it to a pen drive or cloud folder.`);
    } catch (problem) {
      setError(problem);
    }
  }

  async function choose(file: File | undefined) {
    setCandidate(null);
    setError(null);
    if (!file) return;
    try {
      setCandidate(await readBackupFile(file));
    } catch (problem) {
      setError(problem);
    }
  }

  async function restore() {
    if (!candidate) return;
    setRestoring(true);
    try {
      await restoreBooks(candidate);
      window.location.reload();
    } catch (problem) {
      setError(problem);
      setRestoring(false);
    }
  }

  return (
    <div className="panel">
      <h2>Backup</h2>
      <p className="lead">
        Your books are stored in this browser on this computer, and nowhere else. A backup file is the only copy outside
        it. Download one at the end of every working day.
      </p>
      <p>{last ? `Last backup: ${when(last)}.` : 'No backup has been made on this device yet.'}</p>
      <div className="form-actions">
        <button type="button" className="button" onClick={download}>
          Download backup
        </button>
        {note && <span className="note" role="status">{note}</span>}
      </div>

      <h3>Restore from a backup</h3>
      <p>Use this on a new computer, or after the browser's data was cleared.</p>
      <input type="file" accept="application/json,.json" aria-label="Backup file" onChange={(e) => void choose(e.target.files?.[0])} />
      {candidate && (
        <div className="restore">
          <p>
            This backup was made on {when(new Date(candidate.createdAt))}. It holds{' '}
            {counted(candidate.counts.purchase ?? 0, 'purchase', 'purchases')},{' '}
            {counted(candidate.counts.lot ?? 0, 'stone or lot', 'stones and lots')} and{' '}
            {counted(candidate.counts.party ?? 0, 'party', 'parties')}.
          </p>
          <p className="warning">Restoring replaces everything in the books on this device.</p>
          <button type="button" className="button danger" onClick={restore} disabled={restoring}>
            {restoring ? 'Restoring…' : 'Replace the books with this backup'}
          </button>
        </div>
      )}
      <Problems error={error} />
    </div>
  );
}

function Storage() {
  const [persistent, setPersistent] = useState<boolean | null | undefined>(undefined);
  useEffect(() => {
    void storageIsPersistent().then(setPersistent);
  }, []);

  return (
    <div className="panel">
      <h2>Keeping the data safe in this browser</h2>
      {persistent === true && <p>This browser has agreed to keep the books until you remove them yourself.</p>}
      {persistent === false && (
        <>
          <p className="warning">
            This browser may clear the books if the computer runs low on space. Clearing browsing data or site data
            also removes them.
          </p>
          <button type="button" className="button-outline" onClick={() => void requestPersistentStorage().then(setPersistent)}>
            Ask the browser to keep the books
          </button>
        </>
      )}
      {persistent === null && <p>This browser cannot say whether it will keep the books. Back up daily.</p>}
      <p className="quiet">
        Always open the books in the same browser on the same computer. A different browser, a private window or
        another device starts with empty books.
      </p>
    </div>
  );
}

const FILE_LABEL: Record<ExportFile, string> = { Purchases: 'Purchases', Sales: 'Sales', Payments: 'Payments and dues', Stock_List: 'Stock list', Cash_Bank_Flow: 'Cash and bank' };

function Excel({ db }: { db: Db }) {
  const { run, busy, error } = useAction();
  const one = (file: ExportFile) => run(async () => saveFile(`${file}.xlsx`, await exportExcel(db, file, todayIso()), XLSX));
  const all = () =>
    run(async () => {
      const files = [];
      for (const file of EXPORT_FILES) files.push({ name: `${file}.xlsx`, data: await exportExcel(db, file, todayIso()) });
      saveFile(`Diamond-Books-Excel-${todayIso()}.zip`, zip(files), 'application/zip');
    });
  return (
    <div className="panel">
      <h2>Excel files</h2>
      <p>For reading and sharing. They cannot be loaded back in, so they do not replace a backup.</p>
      <div className="form-actions">
        <button type="button" className="button" disabled={busy} onClick={() => void all()}>
          Download all
        </button>
        {EXPORT_FILES.map((file) => (
          <button key={file} type="button" className="button-quiet" disabled={busy} onClick={() => void one(file)}>
            {FILE_LABEL[file]}
          </button>
        ))}
      </div>
      <Problems error={error} />
    </div>
  );
}

function Year({ db }: { db: Db }) {
  const { data, error, reload } = useData(async () => ({ year: await getFinancialYear(db), closed: await getClosedUntil(db) }), [db]);
  const [draft, setDraft] = useState<{ from: string; to: string } | null>(null);
  const saving = useAction();
  if (!data) return <Problems error={error} />;
  const year = draft ?? data.year ?? aprilYear(todayIso());
  async function save(event: FormEvent) {
    event.preventDefault();
    if (await saving.run(() => setFinancialYear(db, year))) {
      setDraft(null);
      reload();
    }
  }
  // Only a year that is over can be closed, or today's entries would lock.
  const finished = year.to < todayIso() ? year.to : shiftDate(year.from, -1);
  const close = async (date: string | null, reason: string) => {
    await setClosedUntil(db, date, reason);
    reload();
  };
  return (
    <form className="panel form-grid" onSubmit={save}>
      <h2>Financial year</h2>
      <p className="field-wide">April to March is filled in. For a Diwali year, type its first and last day.</p>
      <Field label="First day">
        <input type="date" value={year.from} onChange={(e) => setDraft({ ...year, from: e.target.value })} />
      </Field>
      <Field label="Last day">
        <input type="date" value={year.to} onChange={(e) => setDraft({ ...year, to: e.target.value })} />
      </Field>
      <div className="form-actions">
        <button className="button" disabled={saving.busy}>
          Save year
        </button>
      </div>
      <Problems error={saving.error} />
      <div className="field-wide">
        <p>{data.closed ? `The books are closed up to ${dateLabel(data.closed)}. Nothing dated up to then can change.` : 'Close a finished year so nothing in it can change. Balances carry forward by themselves.'}</p>
        {data.closed ? (
          <AskFirst label="Reopen the books" confirm="Reopen" question="Why are they being reopened?" onConfirm={(reason) => close(null, reason)} />
        ) : (
          <AskFirst label={`Close the books up to ${dateLabel(finished)}`} confirm="Close the books" question="Type a note, for example: accounts finalised" onConfirm={(reason) => close(finished, reason)} />
        )}
      </div>
    </form>
  );
}

const ACTION = { CREATE: 'Entered', UPDATE: 'Changed', VOID: 'Voided', UNLOCK: 'Corrected' } as const;

function ChangeLog({ db }: { db: Db }) {
  const [limit, setLimit] = useState(10);
  const { data, error } = useData(() => listLog(db, limit), [db, limit]);
  if (!data) return <Problems error={error} />;
  return (
    <div className="panel">
      <h2>What was changed</h2>
      {data.length === 0 && <p>Every entry, correction and void is listed here.</p>}
      <ul className="lines">
        {data.map((e) => (
          <li key={e.id}>
            <span>
              {ACTION[e.action]}: {e.what}
              {e.reason && <small>{e.reason}</small>}
              {(e.before || e.after) && (
                <details>
                  <summary>Full record</summary>
                  {e.before && <pre>Before: {e.before}</pre>}
                  {e.after && <pre>After: {e.after}</pre>}
                </details>
              )}
            </span>
            <small className="quiet">{new Date(e.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</small>
          </li>
        ))}
      </ul>
      {data.length === limit && (
        <button type="button" className="button-quiet" onClick={() => setLimit(limit * 5)}>
          Show more
        </button>
      )}
    </div>
  );
}

function Sample({ sample }: { sample: boolean }) {
  return (
    <div className="panel">
      <h2>Sample books</h2>
      <p>
        {sample
          ? 'You are in the sample books. Backup and restore are only for your own books.'
          : 'Look around two months of made-up trading. Your own books stay as they are.'}
      </p>
      <button type="button" className="button-outline" onClick={() => showSample(!sample)}>
        {sample ? 'Go to my own books' : 'Open the sample books'}
      </button>
    </div>
  );
}

export function SettingsScreen({ db, sample }: { db: Db; sample: boolean }) {
  return (
    <section className="screen">
      <div className="screen-head">
        <h1>Settings</h1>
      </div>
      {!sample && <Backup />}
      <Excel db={db} />
      <Numbering db={db} />
      <Year db={db} />
      {!sample && <Storage />}
      <Sample sample={sample} />
      <ChangeLog db={db} />
    </section>
  );
}
