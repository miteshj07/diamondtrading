// End-to-end check in a real browser. Builds nothing: run `npm run build`
// first. Needs Chrome; set CHROME_PATH if it is not in one of the usual places.
//
//   node apps/web/e2e/smoke.mjs [screenshot-dir]
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const webDir = fileURLToPath(new URL('..', import.meta.url));
const shots = process.argv[2] ?? join(webDir, 'e2e', 'screenshots');
mkdirSync(shots, { recursive: true });
const PORT = 4173;
const URL_ = `http://localhost:${PORT}/`;

const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

// Serve the built site in this process, so nothing is left running afterwards.
const server = await preview({ root: webDir, logLevel: 'silent', preview: { port: PORT, strictPort: true } });

const chromePath = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find((candidate) => candidate && existsSync(candidate));
if (!chromePath) {
  console.error('Chrome was not found. Set CHROME_PATH to its executable.');
  process.exit(1);
}

const browser = await chromium.launch({ executablePath: chromePath, args: ['--no-sandbox'] });

try {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));

  // --- first run -----------------------------------------------------------
  await page.goto(URL_);
  await page.getByText('No stock yet').waitFor({ timeout: 60_000 });
  check(true, 'opens with empty books');
  await page.screenshot({ path: join(shots, '01-empty.png') });

  await page.getByRole('button', { name: 'Enter a purchase' }).click();
  await page.getByText('how are your Stock IDs numbered').waitFor();
  await page.getByLabel('Letters before the number').fill('RI');
  await page.getByLabel('Next number').fill('3122');
  await page.getByRole('button', { name: 'Save numbering' }).click();
  await page.getByLabel('Purchase date').waitFor();

  // saving an empty form lists what is missing, in plain words
  await page.getByRole('button', { name: 'Save purchase' }).click();
  const problems = await page.getByRole('alert').innerText();
  check(problems.includes('Supplier: choose who you bought from') && problems.includes('Stone 1, carats: type the weight'), 'empty form lists what is missing');

  // --- a two-line deal -----------------------------------------------------
  await page.getByLabel('Supplier').selectOption('new');
  await page.getByLabel("New supplier's name").fill('Shree Gems');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByLabel('Bank rate').fill('83.25');
  await page.getByLabel('Payment').selectOption('credit');
  await page.getByLabel('Credit days').fill('7');

  const s1 = page.locator('fieldset.stone').nth(0);
  await s1.getByLabel('Carats').fill('1.02');
  await s1.getByLabel('Shape').fill('Round');
  await s1.getByLabel('Color').fill('F');
  await s1.getByLabel('Clarity').fill('VS1');
  await s1.getByLabel('Cut').fill('EX');
  await s1.getByLabel('Polish').fill('EX');
  await s1.getByLabel('Symmetry').fill('EX');
  await s1.getByLabel('Fluorescence').fill('NON');
  await s1.getByLabel('Lab').fill('GIA');
  await s1.getByLabel('Report no.').fill('2141438169');
  await s1.getByLabel('Rap, USD').fill('5400');
  await s1.getByLabel('Discount %').fill('-35');
  await s1.getByLabel('Terms %').fill('-2');
  const sums1 = await s1.locator('.stone-sums').innerText();
  check(sums1.includes('$3,439.80') && sums1.includes('$3,508.60') && sums1.includes('₹2,92,091'), `stone 1 live pricing (${sums1.replace(/\s+/g, ' ')})`);

  await page.getByRole('button', { name: 'Add another stone' }).click();
  const s2 = page.locator('fieldset.stone').nth(1);
  await s2.getByLabel('Type').selectOption('PARCEL');
  await s2.getByLabel('Carats').fill('12.35');
  await s2.getByLabel('Pieces').fill('40');
  await s2.getByLabel('Shape').fill('EM (1/3)');
  await s2.getByLabel('Color').fill('HI');
  await s2.getByLabel('Priced by').selectOption('FLAT_INR');
  await s2.getByLabel('Rate per carat, INR').fill('48500');
  await s2.getByLabel('Terms %').fill('-4');
  const sums2 = await s2.locator('.stone-sums').innerText();
  check(sums2.includes('₹46,560') && sums2.includes('₹5,75,016'), `stone 2 live pricing (${sums2.replace(/\s+/g, ' ')})`);

  const bar = await page.locator('.deal-bar').innerText();
  check(bar.includes('13.37 ct') && bar.includes('₹8,67,107'), `deal total (${bar.replace(/\s+/g, ' ')})`);

  // a discount typed without its minus sign is flagged, then corrected
  await s1.getByLabel('Discount %').fill('35');
  check((await s1.innerText()).includes('Above Rap'), 'a positive discount is flagged as above Rap');
  await s1.getByLabel('Discount %').fill('-35');
  check(!(await s1.innerText()).includes('Above Rap'), 'the flag clears when the minus sign is typed');
  check((await s2.locator('legend').innerText()).includes('RI 3123'), 'second stone shows its Stock ID before saving');
  await page.screenshot({ path: join(shots, '02-purchase.png'), fullPage: true });

  await page.getByRole('button', { name: 'Save purchase' }).click();
  await page.getByRole('heading', { name: 'Purchase saved' }).waitFor();
  const saved = await page.locator('main').innerText();
  check(saved.includes('RI 3122') && saved.includes('RI 3123') && saved.includes('₹8,67,107') && saved.includes('Shree Gems'), 'saved view shows Stock IDs and the payable');
  await page.screenshot({ path: join(shots, '03-saved.png'), fullPage: true });

  // --- stock ---------------------------------------------------------------
  await page.getByRole('button', { name: 'View stock' }).click();
  await page.locator('table.ledger tbody tr').nth(1).waitFor();
  check((await page.locator('table.ledger tbody tr').count()) === 2, 'stock lists both lots');
  check(!(await page.locator('table.ledger tbody tr').nth(1).innerText()).includes('GIA'), 'a parcel is saved without a lab');
  check(await page.getByText('never been backed up').isVisible(), 'backup reminder appears once there is data');
  await page.getByRole('button', { name: 'RI 3122' }).click();
  await page.locator('.detail').waitFor();
  check((await page.locator('.detail').innerText()).includes('Rap $5,400.00 −35%, terms −2%'), 'stone detail shows how it was bought');
  await page.screenshot({ path: join(shots, '04-stock.png'), fullPage: true });

  await page.getByLabel('Search by Stock ID or report number').fill('2141438169');
  await page.waitForFunction(() => document.querySelectorAll('table.ledger tbody tr').length === 1);
  check(true, 'search by report number narrows the list');

  // --- data survives a reload ---------------------------------------------
  await page.reload();
  await page.locator('table.ledger tbody tr').nth(1).waitFor({ timeout: 60_000 });
  check((await page.locator('table.ledger tbody tr').count()) === 2, 'data is still there after a reload');

  // --- one tab at a time ---------------------------------------------------
  const second = await context.newPage();
  await second.goto(URL_);
  await second.getByRole('heading', { name: 'Already open in another tab' }).waitFor({ timeout: 60_000 });
  check(true, 'a second tab is refused');
  await second.close();

  // --- parties and settings ------------------------------------------------
  await page.goto(`${URL_}#/parties`);
  await page.getByRole('cell', { name: 'Shree Gems' }).waitFor();
  await page.screenshot({ path: join(shots, '05-parties.png'), fullPage: true });

  await page.goto(`${URL_}#/settings`);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download backup' }).first().click();
  const download = await downloadPromise;
  const backupPath = join(shots, 'backup.json');
  await download.saveAs(backupPath);
  const backup = JSON.parse(readFileSync(backupPath, 'utf8'));
  check(backup.format === 'diamond-books-backup' && backup.counts.lot === 2 && backup.counts.purchase === 1, `backup file downloaded (${download.suggestedFilename()})`);
  await page.getByText('Last backup:').waitFor();
  check(!(await page.getByText('never been backed up').isVisible()), 'reminder clears after a backup');
  await page.screenshot({ path: join(shots, '06-settings.png'), fullPage: true });
  check(errors.length === 0, `no browser errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
  await context.close();

  // --- restore on a "new computer" (fresh browser profile) -----------------
  const fresh = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const p2 = await fresh.newPage();
  const errors2 = [];
  p2.on('pageerror', (e) => errors2.push(e.message));
  await p2.goto(URL_);
  await p2.getByText('No stock yet').waitFor({ timeout: 60_000 });
  await p2.goto(`${URL_}#/settings`);
  await p2.getByLabel('Backup file').setInputFiles(backupPath);
  await p2.getByText('It holds 1 purchase, 2 stones and lots and 1 party.').waitFor();
  await p2.screenshot({ path: join(shots, '07-restore.png'), fullPage: true });
  await p2.getByRole('button', { name: 'Replace the books with this backup' }).click();
  await p2.waitForEvent('load', { timeout: 120_000 });
  await p2.goto(`${URL_}#/stock`);
  await p2.locator('table.ledger tbody tr').nth(1).waitFor({ timeout: 60_000 });
  check((await p2.locator('table.ledger tbody tr').count()) === 2, 'restore brings the stock back on a fresh browser');
  const databases = await p2.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  check(databases.filter((n) => n?.startsWith('/pglite/')).length === 1, `one browser database after restore (${databases.join(', ')})`);

  // the restored books keep numbering where they left off
  await p2.goto(`${URL_}#/purchase`);
  await p2.locator('fieldset.stone legend').waitFor();
  check((await p2.locator('fieldset.stone legend').innerText()).includes('RI 3124'), 'numbering continues after restore');
  check(errors2.length === 0, `no browser errors after restore${errors2.length ? ': ' + errors2.join(' | ') : ''}`);

  // --- phone size ----------------------------------------------------------
  await p2.setViewportSize({ width: 390, height: 844 });
  await p2.goto(`${URL_}#/stock`);
  await p2.locator('table.ledger tbody tr').nth(1).waitFor();
  await p2.screenshot({ path: join(shots, '08-phone-stock.png'), fullPage: true });
  const stockOverflow = await p2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(stockOverflow <= 0, `stock table scrolls inside its box on a phone (${stockOverflow}px)`);
  await p2.goto(`${URL_}#/purchase`);
  await p2.locator('fieldset.stone').waitFor();
  await p2.screenshot({ path: join(shots, '09-phone-purchase.png'), fullPage: true });
  const overflow = await p2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, `purchase entry fits a phone (${overflow}px)`);
  await fresh.close();
} catch (error) {
  failures.push(`crashed: ${error.message}`);
  console.error(error);
} finally {
  await browser.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}

console.log(failures.length === 0 ? '\nAll browser checks passed.' : `\n${failures.length} check(s) failed.`);
process.exit(failures.length === 0 ? 0 : 1);
