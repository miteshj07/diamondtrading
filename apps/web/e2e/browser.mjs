// Shared by the browser checks: serve the built site, start Chrome, count checks.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const webDir = fileURLToPath(new URL('..', import.meta.url));
export const shots = process.argv[2] ?? join(webDir, 'e2e', 'screenshots');
mkdirSync(shots, { recursive: true });

const failures = [];
export const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

/** Collect anything the browser complains about. */
export function watch(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  return errors;
}

/** Run checks against SITE_URL if set, else against the built site served here. */
export async function run(checks) {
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
  // Served in this process, so nothing is left running afterwards.
  const server = process.env.SITE_URL ? null : await preview({ root: webDir, logLevel: 'silent', preview: { port: 4173, strictPort: true } });
  const browser = await chromium.launch({ executablePath: chromePath, args: ['--no-sandbox'] });
  try {
    await checks(browser, process.env.SITE_URL ?? 'http://localhost:4173/');
  } catch (error) {
    failures.push(`crashed: ${error.message}`);
    console.error(error);
  } finally {
    await browser.close();
    if (server) await new Promise((resolve) => server.httpServer.close(resolve));
  }
  console.log(failures.length === 0 ? '\nAll browser checks passed.' : `\n${failures.length} check(s) failed.`);
  process.exit(failures.length === 0 ? 0 : 1);
}
