// The site in a real browser (Playwright, phone-sized), served from this repo by a small local web server.
// In database mode (?db=test) the test project's API is answered by a local database (helpers/database.mjs), so the
// real SQL and rules run without touching Supabase; the live-update connection is intercepted and goes nowhere.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';
import { REPO } from './database.mjs';
import { SUPABASE } from '../../js/config.js';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

/** Serve the repo on a free port. */
export async function startServer() {
  const server = http.createServer(async (req, res) => {
    const asked = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    const path = asked.endsWith('/') ? `${asked}index.html` : asked;
    try {
      const body = await readFile(join(REPO, path));
      res.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  await new Promise((resolve) => server.listen(0, 'localhost', resolve));
  return { url: `http://localhost:${server.address().port}/`, close: () => new Promise((resolve) => server.close(resolve)) };
}

export const launch = () => chromium.launch();

const TEST_HOST = new URL(SUPABASE.test.url).host;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** A stand-in sign-in token: the local database only reads who it's for. */
const token = (id, email) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: id, email, role: 'authenticated', aud: 'authenticated', exp: 4102444800 })}.test`;
const loginOf = (authorization = '') => {
  try {
    return JSON.parse(Buffer.from(authorization.replace(/^Bearer /, '').split('.')[1], 'base64url').toString()).sub ?? null;
  } catch {
    return null;
  }
};

/** Answer the test project's API from the local database: every rpc (load_all, apply_changes, invites…), sign-out,
 * which sign-ins are on (google: Google too), and the start of a Google sign-in (a stand-in page). */
async function routeSupabase(context, db, { google = false } = {}) {
  await context.route((url) => url.host === TEST_HOST, async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    const fn = /^\/rest\/v1\/rpc\/(\w+)$/.exec(pathname)?.[1];
    if (fn) {
      const body = req.postData() ? JSON.parse(req.postData()) : {};
      const names = Object.keys(body);
      const args = names.map((k, i) => `${k} => $${i + 1}`).join(', ');
      const params = names.map((k) => (body[k] !== null && typeof body[k] === 'object' ? JSON.stringify(body[k]) : body[k]));
      try {
        const value = await db.value(loginOf(req.headers().authorization), `select public.${fn}(${args})`, params);
        return value === undefined || value === null || value === '' ? route.fulfill({ status: 204, body: '' }) : route.fulfill({ json: value });
      } catch (e) {
        const [message, details] = e.message.split(' — ');
        return route.fulfill({ status: e.code === '42501' ? 403 : 400, json: { code: e.code, message, details: details ?? null, hint: null } });
      }
    }
    if (pathname === '/auth/v1/logout') return route.fulfill({ status: 204, body: '' });
    if (pathname === '/auth/v1/settings') return route.fulfill({ json: { external: { email: true, google } } });
    if (pathname === '/auth/v1/authorize') return route.fulfill({ contentType: 'text/html', body: '<h1>Google</h1>' });
    return route.fulfill({ status: 400, json: { message: `not answered in tests: ${pathname}` } });
  });
  await context.routeWebSocket((url) => url.host === TEST_HOST, () => {}); // no live updates in these tests
}

/**
 * A phone-sized page on the site. db: answer ?db=test from this database. login: { id, email } to be signed in as
 * (stored the way the site's sign-in library stores it). google: Google sign-in is switched on. Collects page errors in page.errors and confirm() texts
 * in page.dialogs (accepted unless page.answer is false; a text is typed in).
 */
export async function openPage(browser, site, { db, login, google, path = '?db=test#home', viewport = { width: 345, height: 700 } } = {}) {
  const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true });
  if (db) await routeSupabase(context, db, { google });
  if (login) {
    const session = { access_token: token(login.id, login.email), token_type: 'bearer', expires_in: 3600, expires_at: 4102444800, refresh_token: 'r',
      user: { id: login.id, aud: 'authenticated', role: 'authenticated', email: login.email, app_metadata: {}, user_metadata: {}, created_at: '2026-12-01T00:00:00Z' } };
    // Only on the first load, so signing out sticks.
    await context.addInitScript((s) => {
      if (!sessionStorage.getItem('signed-in')) {
        sessionStorage.setItem('signed-in', '1');
        localStorage.setItem('bbbgbb-test-auth', JSON.stringify(s));
      }
    }, session);
  }
  const page = await context.newPage();
  page.errors = [];
  page.dialogs = [];
  page.answer = true;
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('Failed to load resource') && page.errors.push(m.text()));
  page.on('dialog', (d) => {
    page.dialogs.push(d.message());
    page.answer ? d.accept(typeof page.answer === 'string' ? page.answer : undefined) : d.dismiss();
  });
  await page.goto(site + path);
  await page.waitForSelector('.view-head, .board-section, .empty, .claim');
  return page;
}

/** Go to a view (#history…) and let it render. */
export async function go(page, hash) {
  // The site draws a page as soon as the address changes: wait for that, not a fixed time.
  await page.evaluate(
    (h) =>
      new Promise((resolve) => {
        if (location.hash === h) return resolve();
        addEventListener('hashchange', () => setTimeout(resolve, 0), { once: true });
        location.hash = h;
      }),
    hash
  );
}

/** Wider than the phone screen? */
export const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

/** The text of the last toast. */
export const toast = (page) => page.locator('#toast').textContent();

/** Record a game: put someone in it with + Add player (open by itself while nobody else is in it). */
export async function addPlayer(page, name) {
  if (!(await page.locator('#add-player .tp-add').count())) await page.click('[data-action="add-player-open"]');
  await page.locator('#add-player .tp-add-opt', { hasText: name }).first().click();
}

/** Record a game in the open form: pick the tournament and game, take out who didn't play (others), set places, save. */
export async function recordGame(page, { tournament, game, places, others = [] }) {
  await go(page, '#record');
  while (await page.locator('[data-role="tournament"]:checked').count()) {
    await page.locator('[data-role="tournament"]:checked').first().click();
    await page.waitForTimeout(100);
  }
  await page.locator('#tournament-picker label.owner-opt', { hasText: tournament }).locator('input').click();
  await page.selectOption('#record-game', { label: game });
  for (const name of others) await page.locator('#place-grid .place-row', { hasText: name }).locator('.row-x').click();
  for (const [name, place] of Object.entries(places)) {
    await page.locator('#place-grid .place-row', { hasText: name }).locator(`label.place-opt:has(input[value="${place}"])`).click();
  }
  const asked = page.dialogs.length;
  await page.click('#record-form button[type=submit]');
  // Saved (the page moves on), refused (an error), or a question answered no: then it's done.
  for (const t0 = Date.now(); Date.now() - t0 < 5000; await page.waitForTimeout(50)) {
    if (!new URL(page.url()).hash.startsWith('#record')) break;
    if (await page.locator('#toast.show.error').count()) break;
    if (page.dialogs.length > asked && !page.answer) break;
  }
  await page.waitForTimeout(50);
}

/** Your friends' names (sorted): the ones who joined, on your page, and the ones who haven't, on Not joined yet. Ends
 * back on your page. */
export async function friendNames(page) {
  await go(page, '#home');
  await page.waitForSelector('.pf-head');
  const names = (await page.locator('.pf-friend > span:last-child').allTextContents()).map((t) => t.trim());
  if (await page.locator('.pf-notjoined').count()) {
    await go(page, '#notjoined');
    names.push(...(await page.locator('.nj-name').evaluateAll((els) => els.map((el) => el.firstChild.textContent.trim()))));
    await go(page, '#home');
  }
  return names.sort();
}
