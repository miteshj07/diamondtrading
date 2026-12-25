import { formatStockId } from '@diamond/core';
import { getStockIdCounter, setStockIdCounter, type BackupFile, type Db } from '@diamond/services';
import { useEffect, useState, type FormEvent } from 'react';
import {
  downloadBackup,
  readBackupFile,
  requestPersistentStorage,
  restoreBooks,
  storageIsPersistent,
} from '../books.js';
import { useLastBackup } from '../hooks.js';
import { Field, Problems } from '../ui.js';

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

export function SettingsScreen({ db }: { db: Db }) {
  return (
    <section className="screen">
      <div className="screen-head">
        <h1>Settings</h1>
      </div>
      <Backup />
      <Numbering db={db} />
      <Storage />
    </section>
  );
}
