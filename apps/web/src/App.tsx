import type { Db } from '@diamond/services';
import { useEffect, useState } from 'react';
import { BooksBusyError, downloadBackup, openBooks } from './books.js';
import { useLastBackup } from './hooks.js';
import { useRoute, type Route } from './route.js';
import { PartiesScreen } from './screens/Parties.js';
import { PurchaseScreen } from './screens/Purchase.js';
import { SettingsScreen } from './screens/Settings.js';
import { StockScreen } from './screens/Stock.js';

type Books = { state: 'opening' } | { state: 'ready'; db: Db } | { state: 'busy' } | { state: 'failed'; message: string };

const NAV: [Route, string][] = [
  ['stock', 'Stock'],
  ['purchase', 'New purchase'],
  ['parties', 'Parties'],
  ['settings', 'Settings'],
];

const DAY_MS = 86_400_000;

/** Shown when there is something to lose and no recent backup. */
function BackupReminder({ db, route }: { db: Db; route: Route }) {
  const [hasData, setHasData] = useState(false);
  const last = useLastBackup();

  // Re-check on every screen change, so it appears after the first purchase.
  useEffect(() => {
    db.query<{ n: number }>('SELECT count(*)::int AS n FROM purchase').then((r) => setHasData((r.rows[0]?.n ?? 0) > 0), () => {});
  }, [db, route]);

  if (!hasData) return null;
  const days = last ? Math.floor((Date.now() - last.getTime()) / DAY_MS) : null;
  if (days !== null && days < 2) return null;

  return (
    <div className="reminder" role="status">
      <p>{days === null ? 'These books have never been backed up.' : `The last backup was ${days} days ago.`}</p>
      <button type="button" className="button" onClick={() => void downloadBackup()}>
        Download backup
      </button>
    </div>
  );
}

export function App() {
  const [books, setBooks] = useState<Books>({ state: 'opening' });
  const [route, go] = useRoute();

  useEffect(() => {
    openBooks().then(
      (db) => setBooks({ state: 'ready', db }),
      (error) =>
        setBooks(error instanceof BooksBusyError ? { state: 'busy' } : { state: 'failed', message: error instanceof Error ? error.message : String(error) }),
    );
  }, []);

  return (
    <>
      <header className="masthead">
        <a className="brand" href="#/stock">
          Diamond Books
        </a>
        <nav aria-label="Main">
          {NAV.map(([name, label]) => (
            <a key={name} href={`#/${name}`} aria-current={route === name ? 'page' : undefined}>
              {label}
            </a>
          ))}
        </nav>
      </header>

      <main>
        {books.state === 'opening' && <p className="standby">Opening your books…</p>}
        {books.state === 'busy' && (
          <div className="standby">
            <h1>Already open in another tab</h1>
            <p>Diamond Books can only be open in one tab at a time, so two tabs never overwrite each other. Close this tab and use the other one.</p>
          </div>
        )}
        {books.state === 'failed' && (
          <div className="standby">
            <h1>The books could not be opened</h1>
            <p>{books.message}</p>
            <p>Reload the page. If it still fails, do not clear the browser's data: restore from your last backup on the Settings screen instead.</p>
          </div>
        )}
        {books.state === 'ready' && (
          <>
            <BackupReminder db={books.db} route={route} />
            {route === 'stock' && <StockScreen db={books.db} go={go} />}
            {route === 'purchase' && <PurchaseScreen db={books.db} go={go} />}
            {route === 'parties' && <PartiesScreen db={books.db} />}
            {route === 'settings' && <SettingsScreen db={books.db} />}
          </>
        )}
      </main>
    </>
  );
}
