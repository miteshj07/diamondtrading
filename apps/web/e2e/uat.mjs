// Acceptance test: a trader's two weeks, screen by screen, through every "In v1"
// item of the PRD. Expected amounts were worked out by hand.
//
//   node apps/web/e2e/uat.mjs [screenshot-dir]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, run, shots, watch } from './browser.mjs';

await run(async (browser, site) => {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = watch(page);
  const outside = [];
  page.on('request', (r) => !r.url().startsWith(new URL(site).origin) && !/^(data|blob):/.test(r.url()) && outside.push(r.url()));
  const main = page.locator('main');
  const has = async (text, what) => {
    const found = await main.getByText(text).first().waitFor({ timeout: 8000 }).then(() => true, () => false);
    check(found, what);
    if (!found) console.log((await main.innerText()).slice(0, 1500));
  };
  const open = async (route) => {
    await page.goto(`${site}#/${route}`);
    await page.locator('main h1').first().waitFor();
  };
  const press = (name, where = page) => where.getByRole('button', { name, exact: true }).first().click();
  const shot = (name) => page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
  const download = async (name, where = page) => {
    const waiting = page.waitForEvent('download');
    await press(name, where);
    const file = await waiting;
    const path = join(shots, file.suggestedFilename());
    await file.saveAs(path);
    return { name: file.suggestedFilename(), text: readFileSync(path).toString('utf8') };
  };

  // --- the sample books ----------------------------------------------------
  await page.goto(site);
  await page.getByRole('heading', { name: 'Every stone, from purchase to payment' }).waitFor({ timeout: 60_000 });
  await shot('10-welcome');
  await press('See it with sample books');
  await page.getByRole('heading', { name: 'Profit in the last 30 days' }).waitFor({ timeout: 60_000 });
  const home = await main.innerText();
  check(/7 stones and lots sold for/.test(home) && /1 more waiting for a dollar rate/.test(home), 'sample home shows profit and what waits for a rate');
  check(!/backed up/.test(home), 'sample books never ask for a backup');
  await shot('11-sample-home');
  await open('stock/RI%203101');
  await has('₹1,09,668.45', 'sample stone shows its hand-worked profit');
  await shot('12-sample-stone');
  for (const [i, route] of ['deals', 'deals/purchases', 'payments', 'books', 'parties', 'memo', 'parties/6', 'settings', 'payments/pay'].entries()) {
    await open(route);
    await page.waitForTimeout(250);
    await shot(`2${i}-sample-${route.replace('/', '-')}`);
  }
  check(!(await page.locator('main').innerText()).includes('Download backup'), 'sample books offer no backup');
  await press('Go to my own books', page.locator('.sample-bar'));
  await page.getByRole('heading', { name: 'Every stone, from purchase to payment' }).waitFor({ timeout: 60_000 });
  check(true, 'my own books are still empty after the sample');
  await press('Start my own books');
  await has('Add your first purchase', 'own books start with one clear step');

  // --- books, then a local purchase ----------------------------------------
  await open('books');
  await page.getByLabel('Name', { exact: true }).fill('Cash');
  await page.getByLabel('Balance to start with').fill('1000000');
  await page.getByLabel(/^From/).fill('2026-01-01');
  await press('Add book');
  for (const [name, type] of [['HDFC', 'BANK-INR'], ['Dollar account', 'BANK-USD']]) {
    await press('Add a book');
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('Type').selectOption(type);
    await page.getByLabel(/^From/).fill('2026-01-01');
    await press('Add book');
    await page.locator('.tiles').getByText(name).waitFor();
  }
  check((await page.locator('.tiles button').count()) === 3, 'cash, bank and dollar books');

  const numbering = async () => {
    await page.getByLabel('Letters before the number').fill('U');
    await page.getByLabel('Next number').fill('1');
    await press('Save numbering');
  };
  const newParty = async (label, role, name) => {
    await page.getByLabel(new RegExp(`^${label}`)).first().selectOption('new');
    await page.getByLabel(`New ${role}'s name`).fill(name);
    await press('Add');
    await page.getByLabel(new RegExp(`^${label}`)).first().waitFor();
  };
  const party = (label, name) => page.getByLabel(new RegExp(`^${label}`)).first().selectOption({ label: name });
  const stone = (n) => page.locator('fieldset.stone').nth(n);

  await open('purchase');
  await numbering();
  await newParty('Supplier', 'supplier', 'Asha <b>Gems</b>');
  await stone(0).getByLabel('Type').selectOption('PARCEL');
  await stone(0).getByLabel('Carats').fill('10');
  await stone(0).getByLabel('Shape').fill('Round');
  await stone(0).getByLabel('Priced by').selectOption('FLAT_INR');
  await stone(0).getByLabel('Rate per carat, INR').fill('1000');
  await press('Add another stone');
  await stone(1).getByLabel('Type').selectOption('CERTIFIED');
  await stone(1).getByLabel('Carats').fill('1.00');
  await stone(1).getByLabel('Shape').fill('Oval');
  await press('Fill EX EX EX NON', stone(1));
  await stone(1).getByLabel('Lab').fill('IGI');
  await stone(1).getByLabel('Report no.').fill('555');
  await stone(1).getByLabel('Priced by').selectOption('FLAT_INR');
  await stone(1).getByLabel('Rate per carat, INR').fill('50000');
  // a half-typed deal survives a look elsewhere
  await open('stock');
  await open('purchase');
  check((await stone(1).getByLabel('Report no.').inputValue()) === '555', 'a half-typed purchase is still there after visiting Stock');
  await press('Save purchase');
  await has('Purchase saved', 'local purchase of a parcel and a certified stone');
  await shot('30-purchase-saved');

  // --- memo ----------------------------------------------------------------
  await open('stock');
  await page.getByLabel('Choose U 1').check();
  await page.getByLabel('Choose U 2').check();
  await press('Send on memo');
  await page.getByRole('heading', { name: 'Send on memo' }).waitFor();
  await newParty('Going to', 'party', 'Kiran Traders');
  await page.getByLabel('Carats, of 10.00').fill('4');
  await press('Send on memo', page.locator('form'));
  await page.locator('table.ledger tbody tr').nth(1).waitFor();
  check((await page.locator('table.ledger tbody tr').count()) === 2, 'two stones out on memo');
  await press('Came back', page.locator('tr', { hasText: 'U 1' }));
  await page.waitForFunction(() => document.querySelectorAll('table.ledger tbody tr').length === 1);
  check(true, 'one memo stone came back');
  await press('Sold', page.locator('tr', { hasText: 'U 2' }));

  // --- sale from the memo, with brokerage ----------------------------------
  await stone(0).waitFor();
  check((await stone(0).innerText()).includes('Sold from memo'), 'the memo line is filled in on the sale');
  await newParty('Buyer', 'buyer', 'Kiran Buyer');
  await newParty('Broker', 'broker', 'Mahesh');
  await page.getByLabel(/^Brokerage/).first().fill('1');
  await page.getByLabel('Payment').selectOption('credit');
  await page.getByLabel('Credit days').fill('10');
  await stone(0).getByLabel('Rate per carat, INR').fill('60000');
  check((await stone(0).locator('.stone-sums').innerText()).includes('₹10,000'), 'the sale shows ₹10,000 over cost while typing');
  await shot('31-sale');
  await press('Save sale');
  // 60,000 - 50,000 - 1% of 60,000
  await has('₹9,400 profit', 'profit after brokerage is ₹9,400');

  // --- part-sale of the parcel ---------------------------------------------
  await open('stock/U%201');
  await press('Sell', page.locator('.detail'));
  await party('Buyer', 'Kiran Buyer');
  await stone(0).getByLabel('Carats, of 10.00').fill('4');
  await stone(0).getByLabel('Rate per carat, INR').fill('1500');
  await press('Save sale');
  await has('₹2,000 profit', 'part-sale of 4 ct makes ₹2,000');
  await open('stock/U%201');
  await page.locator('.detail').getByText('Partial left').waitFor();
  check(true, 'the parcel shows Partial left');

  // --- one payment over two bills, with an advance --------------------------
  await open('payments');
  await press('Record payment');
  await party('From', 'Kiran Buyer');
  await page.getByLabel('Amount, INR').fill('70000');
  await has('₹4,000 is kept as an advance', '₹70,000 covers both bills and leaves ₹4,000');
  await shot('32-payment');
  await press('Save payment');
  await page.getByRole('heading', { name: 'Money received' }).waitFor({ state: 'detached' });
  await press('All payments');
  await has('₹4,000 advance', 'the advance stays on the payment');
  await open('parties');
  await press('Add party');
  await page.getByLabel('Name', { exact: true }).fill('Kiran Buyer');
  await press('Add party');
  await has('already in your list', 'a repeated party name is explained in plain words');
  await press('Cancel');
  await page.getByRole('link', { name: 'Kiran Buyer' }).click();
  await has('You owe ₹4,000', 'the ledger shows the advance as owed back');
  const statement = await download('Download statement');
  check(statement.name.startsWith('Statement-Kiran-Buyer') && statement.text.includes('<v>-4000.00</v>'), `party statement (${statement.name})`);

  // --- lookup card, return, correction, void -------------------------------
  await open('stock/U%202');
  const card = page.locator('.detail');
  await card.getByText('Brokerage').waitFor();
  const cardText = await card.innerText();
  check(cardText.includes('You owe for the purchase') && cardText.includes('Owed to you for the sale') && /₹60,000 by Cash/.test(cardText), 'the stone card shows payable, receivable, brokerage and payments');
  await shot('33-stone-card');
  await open('deals');
  await page.locator('tr', { hasText: 'U 1' }).first().click();
  await press('Buyer returned it');
  await page.getByLabel('Carats coming back, of 4.00').fill('1');
  await press('Take it back');
  await has('₹4,500', 'a returned carat brings the sale down to ₹4,500');
  await press('Void this sale');
  await page.getByLabel('Why is it being voided?').fill('test');
  await press('Void sale');
  await has('payment is linked', 'a paid sale cannot be voided until its payment is unlinked');
  await shot('34-deals');

  await open('deals/purchases');
  await page.locator('tbody tr').first().click();
  await press('Correct this purchase');
  await page.getByRole('heading', { name: 'Correct purchase' }).waitFor();
  await stone(0).getByLabel('Rate per carat, INR').fill('1200');
  await press('Save changes');
  await has('Reason: type why', 'a sold purchase needs a reason to be corrected');
  await page.getByLabel('Why is this being changed?').fill('Rate typed wrong');
  await press('Save changes');
  await page.getByRole('heading', { name: 'Deals' }).waitFor();
  await has('₹62,000', 'the payable follows the correction');
  await open('deals');
  // 3 ct x (1,500 - 1,200)
  await has('₹900', 'the linked profit is worked out again');

  // --- dollars ---------------------------------------------------------------
  await open('purchase');
  await newParty('Supplier', 'supplier', 'Antwerp Co');
  await page.getByLabel('Settled in').selectOption('USD');
  await stone(0).getByLabel('Carats').fill('2');
  await stone(0).getByLabel('Lab').fill('GIA');
  await stone(0).getByLabel('Report no.').fill('777');
  await stone(0).getByLabel('Priced by').selectOption('FLAT_USD');
  await stone(0).getByLabel('Rate per carat, USD').fill('1000');
  await press('Save purchase');
  await has('Purchase saved', 'overseas purchase in dollars');
  await open('sale/U%203');
  await page.getByLabel('Sold in').selectOption('USD');
  await newParty('Buyer', 'buyer', 'HK Buyer');
  await stone(0).getByLabel('Rate per carat, USD').fill('1200');
  await press('Terms, shipping, commission, comments');
  await page.getByLabel(/^Shipping/).first().fill('50');
  await page.getByLabel('Shipping currency').selectOption('USD');
  await press('Save sale');
  await has('$350.00 profit', 'the dollar profit shows at once');
  await open('payments');
  await press('Record payment');
  await party('From', 'HK Buyer');
  await page.getByLabel('Into').selectOption({ label: 'Dollar account (USD)' });
  await page.getByLabel('Amount, USD').fill('2400');
  await press('Save payment');
  await page.getByRole('heading', { name: 'Money received' }).waitFor({ state: 'detached' });
  await open('books');
  await press('Convert dollars');
  await page.getByLabel('Dollars').fill('2400');
  await page.getByLabel('Bank rate, INR per USD').fill('90');
  await page.getByLabel('From which sale').selectOption({ index: 1 });
  await has('Gives ₹2,16,000', 'the conversion shows its rupees');
  await press('Convert');
  await page.locator('.tiles').getByText('₹2,16,000').waitFor();
  check(true, 'the bank book received the converted rupees');
  await open('deals/purchases');
  await page.locator('tr', { hasText: 'Antwerp Co' }).click();
  await press('Set the dollar rate');
  await page.getByLabel('Rupees per dollar').fill('88');
  await press('Save rate');
  await page.getByRole('button', { name: 'Change the dollar rate' }).waitFor();
  await open('deals');
  // 2,400 x 90 - 2,000 x 88 - 50 x 90
  await has('₹35,500', 'rupee profit appears once both sides have a rate');
  await shot('35-deals-usd');

  // --- cash book -------------------------------------------------------------
  await open('books');
  await press('Add entry');
  await page.getByLabel('Amount, INR').fill('5000');
  await page.getByLabel('Details').fill('Office rent');
  await press('Save entry');
  // 10,00,000 + 70,000 - 5,000
  await page.locator('.deal-bar').getByText('₹10,65,000').waitFor();
  check(true, 'the cash book closes at ₹10,65,000');
  await shot('36-books');

  // --- exports, the log and closing the year ----------------------------------
  await open('stock');
  const list = await download('Stock list for brokers');
  check(list.text.includes('U 1') && !/Asha|cost|profit|supplier/i.test(list.text), 'the broker list has stones and no cost, party or profit');
  await open('settings');
  const zip = await download('Download all');
  check(['Purchases', 'Sales', 'Payments', 'Stock_List', 'Cash_Bank_Flow'].every((n) => zip.text.includes(`${n}.xlsx`)), 'all five Excel files in one download');
  await press('Show more');
  await has('Rate typed wrong', 'the change log shows the reason');
  await press('Close the books up to 31 Mar 2026');
  await page.getByLabel('Type a note').fill('test close');
  await press('Close the books');
  await has('The books are closed up to', 'the year can be closed');
  await shot('37-settings');
  await open('purchase');
  await party('Supplier', 'Antwerp Co');
  await page.getByLabel('Purchase date').fill('2026-03-31');
  await stone(0).getByLabel('Type').selectOption('PARCEL');
  await stone(0).getByLabel('Carats').fill('1');
  await stone(0).getByLabel('Priced by').selectOption('FLAT_INR');
  await stone(0).getByLabel('Rate per carat, INR').fill('1');
  await press('Save purchase');
  await has('The books are closed', 'a closed year refuses a new purchase');

  // --- security --------------------------------------------------------------
  check(outside.length === 0, `nothing was requested from another site${outside.length ? ': ' + outside[0] : ''}`);
  await open('parties');
  check((await page.locator('main b').count()) === 0 && (await main.innerText()).includes('Asha <b>Gems</b>'), 'a party name with HTML in it is shown as plain text');
  check(errors.length === 0, `no browser errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
  const blocked = await page.evaluate(async () => {
    const sent = await fetch('https://example.com/').then(() => true, () => false);
    window.ran = false;
    const script = document.createElement('script');
    script.textContent = 'window.ran = true';
    document.body.append(script);
    return !sent && !window.ran;
  });
  check(blocked, 'the page can neither send data out nor run an injected script');

  // --- phone -----------------------------------------------------------------
  await page.setViewportSize({ width: 390, height: 844 });
  for (const route of ['home', 'stock', 'stock/U%201', 'memo', 'deals', 'deals/purchases', 'purchase', 'sale/U%201', 'payments', 'books', 'parties', 'parties/1', 'settings']) {
    await open(route);
    await page.waitForTimeout(200);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(over <= 0, `${route} fits a phone (${over}px)`);
    await shot(`40-phone-${route.replace(/\W/g, '-')}`);
  }

  // --- misuse ----------------------------------------------------------------
  await page.setViewportSize({ width: 1360, height: 900 });
  for (const junk of ['stock/%E0%A4%A', "stock/' OR 1=1--", 'sale/NOPE', 'parties/999999', 'deals/sale-999999', 'payments/due-999999', 'purchase/999999', 'no-such-screen', '<img src=x onerror=alert(1)>']) {
    await page.goto(`${site}#/${junk}`);
    await page.waitForTimeout(150);
    check((await page.locator('header nav a').count()) === 7 && (await page.locator('img').count()) === 0, `a made-up address does no harm: ${junk}`);
  }

  // two quick clicks save once, and a crash straight after a save loses nothing
  await open('purchase');
  await party('Supplier', 'Antwerp Co');
  await page.getByLabel('Purchase date').fill('2026-12-01');
  await page.getByRole('button', { name: 'Save purchase' }).dblclick();
  await has('Purchase saved', 'saving in an open month works');
  await page.close();
  const again = await context.newPage();
  await again.goto(`${site}#/deals/purchases`);
  await again.locator('table.ledger tbody tr').first().waitFor({ timeout: 60_000 });
  check((await again.locator('tr', { hasText: '1 Dec 2026' }).count()) === 1, 'two quick clicks saved one purchase, and it survived closing the tab at once');

  // files that are not backups, or were tampered with, never replace the books
  await again.goto(`${site}#/settings`);
  const saved = again.waitForEvent('download');
  await again.getByRole('button', { name: 'Download backup' }).first().click();
  const backup = JSON.parse(readFileSync(await (await saved).path(), 'utf8'));
  const pick = async (text) => {
    await again.getByLabel('Backup file').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(text) });
    const replace = again.getByRole('button', { name: 'Replace the books with this backup' });
    if (await replace.waitFor({ timeout: 1500 }).then(() => true, () => false)) await replace.click();
    return again.locator('main [role=alert]').innerText({ timeout: 60_000 });
  };
  check((await pick('hello')).includes('not a backup'), 'a random file is refused');
  check((await pick('{"format":"diamond-books-backup"}')).includes('not a Diamond Books backup'), 'a half-written backup is refused');
  const lots = JSON.parse(backup.tables.lot);
  lots[0].purchase_id = 999;
  check((await pick(JSON.stringify({ ...backup, tables: { ...backup.tables, lot: JSON.stringify(lots) } }))).includes('damaged'), 'a tampered backup is refused');
  await again.goto(`${site}#/deals/purchases`);
  await again.reload();
  await again.locator('table.ledger tbody tr').first().waitFor({ timeout: 60_000 });
  check((await again.locator('tr', { hasText: '1 Dec 2026' }).count()) === 1, 'the books are untouched after the bad files');
  await context.close();
});
