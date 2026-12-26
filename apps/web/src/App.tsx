import type { Db } from '@diamond/services';
import { useEffect, useState } from 'react';
import { BooksBusyError, downloadBackup, isSample, isUntouched, openBooks, showSample } from './books.js';
import { failureDetails } from './db.js';
import { useAction, useLastBackup } from './hooks.js';
import { href, useRoute, type Route, type RouteName } from './route.js';
import { BooksScreen } from './screens/Books.js';
import { DealsScreen } from './screens/Deals.js';
import { HomeScreen, Welcome } from './screens/Home.js';
import { MemoScreen } from './screens/Memo.js';
import { PartiesScreen } from './screens/Parties.js';
import { PaymentsScreen } from './screens/Payments.js';
import { PurchaseScreen } from './screens/Purchase.js';
import { SaleScreen } from './screens/Sale.js';
import { SettingsScreen } from './screens/Settings.js';
import { StockScreen } from './screens/Stock.js';
import { Problems } from './ui.js';

type Books = { state: 'opening' } | { state: 'welcome'; db: Db } | { state: 'ready'; db: Db } | { state: 'busy' } | { state: 'failed'; message: string };

const NAV: [RouteName, string][] = [
  ['home', 'Home'],
  ['stock', 'Stock'],
  ['deals', 'Deals'],
  ['payments', 'Payments'],
  ['books', 'Cash and bank'],
  ['parties', 'Parties'],
  ['settings', 'Settings'],
];

const DAY_MS = 86_400_000;

/** Shown when there is something to lose and no recent backup. */
function BackupReminder({ db, route }: { db: Db; route: Route }) {
  const [hasData, setHasData] = useState(false);
  const last = useLastBackup();
  const { run, error } = useAction();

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
      <button type="button" className="button" onClick={() => void run(downloadBackup)}>
        Download backup
      </button>
      <Problems error={error} />
    </div>
  );
}

export function App() {
  const [books, setBooks] = useState<Books>({ state: 'opening' });
  const [route, go] = useRoute();
  const sample = isSample();

  useEffect(() => {
    openBooks()
      .then(async (db) => setBooks({ state: !isSample() && (await isUntouched(db)) ? 'welcome' : 'ready', db }))
      .catch((error) =>
        setBooks(error instanceof BooksBusyError ? { state: 'busy' } : { state: 'failed', message: error instanceof Error ? error.message : String(error) }),
      );
  }, []);

  const db = books.state === 'ready' ? books.db : null;
  // Opening another stone or party starts that screen afresh.
  const key = `${route.name}/${route.arg}`;

  return (
    <>
      <header className="masthead">
        <a className="brand" href={href('home')}>
          Diamond Books
        </a>
        {db && (
          <>
            <nav aria-label="Main">
              {NAV.map(([name, label]) => (
                <a key={name} href={href(name)} aria-current={route.name === name || (name === 'stock' && route.name === 'memo') ? 'page' : undefined}>
                  {label}
                </a>
              ))}
            </nav>
            <div className="masthead-actions">
              <a className="button-outline" href={href('purchase')}>
                Add purchase
              </a>
              <a className="button" href={href('sale')}>
                Record sale
              </a>
            </div>
          </>
        )}
      </header>

      {sample && db && (
        <div className="sample-bar" role="status">
          <p>You are looking at sample books. Try anything: it resets when you reload, and never touches your own books.</p>
          <button type="button" className="button-quiet" onClick={() => showSample(false)}>
            Go to my own books
          </button>
        </div>
      )}

      <main>
        {books.state === 'opening' && <p className="standby">{sample ? 'Preparing the sample books…' : 'Opening your books…'}</p>}
        {books.state === 'welcome' && (
          <Welcome
            onSample={() => showSample(true)}
            onOwn={() => {
              setBooks({ state: 'ready', db: books.db });
              go('home');
            }}
            onRestore={() => {
              setBooks({ state: 'ready', db: books.db });
              go('settings');
            }}
          />
        )}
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
            <p>Close other tabs and programs, then reload the page. If it still fails, do not clear the browser's data: your books may still be there.</p>
            <FailureDetails message={books.message} />
          </div>
        )}
        {db && (
          <>
            {!sample && <BackupReminder db={db} route={route} />}
            {route.name === 'home' && <HomeScreen db={db} go={go} />}
            {route.name === 'stock' && <StockScreen db={db} go={go} open={route.arg} />}
            {route.name === 'memo' && <MemoScreen key={key} db={db} go={go} stones={route.arg} />}
            {route.name === 'deals' && <DealsScreen key={key} db={db} go={go} tab={route.arg} />}
            {route.name === 'purchase' && <PurchaseScreen key={key} db={db} go={go} editId={Number(route.arg) || null} />}
            {route.name === 'sale' && <SaleScreen key={key} db={db} go={go} start={route.arg} />}
            {route.name === 'payments' && <PaymentsScreen key={key} db={db} open={route.arg} />}
            {route.name === 'books' && <BooksScreen db={db} />}
            {route.name === 'parties' && <PartiesScreen key={key} db={db} go={go} partyId={Number(route.arg) || null} />}
            {route.name === 'settings' && <SettingsScreen db={db} sample={sample} />}
          </>
        )}
      </main>
    </>
  );
}

/** Text he can paste into a message, since nothing is ever sent from here. */
function FailureDetails({ message }: { message: string }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const show = async () => {
    setBusy(true);
    const details = await failureDetails(message);
    setText(details);
    setBusy(false);
    await navigator.clipboard?.writeText(details).catch(() => {});
  };
  if (!text) {
    return (
      <button type="button" onClick={() => void show()} disabled={busy}>
        {busy ? 'Checking…' : 'Copy details'}
      </button>
    );
  }
  return (
    <>
      <p>Copied. Paste it into a message to whoever set this up, or send a photo of it. It holds nothing from your books.</p>
      <pre className="details">{text}</pre>
    </>
  );
}
