// The site in a real browser (Playwright, phone-sized), served from this repo by a small local web server.
// In database mode (?db=test) the test project's API is answered by a local database (helpers/database.mjs), so the
// real SQL and rules run without touching Supabase; the live-update connection is intercepted and goes nowhere. The
// fonts are the real ones, for how things fit, from a copy that's kept (helpers/cache.mjs).
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';
import { REPO } from './database.mjs';
import { kept } from './cache.mjs';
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

/** The site's fonts, from Google's servers the first time. Without internet: the computer's own, like the site does. */
const FONTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
const fonts = new Map();
async function routeFonts(context) {
  await context.route((url) => FONTS.includes(url.host), async (route) => {
    const url = route.request().url();
    if (!fonts.has(url)) fonts.set(url, kept(url, [url], async () => {
      const answer = await route.fetch();
      if (!answer.ok()) throw new Error(`${answer.status()} ${url}`);
      return answer.body();
    }));
    try {
      const body = await fonts.get(url);
      await route.fulfill({ body, contentType: url.includes('/css') ? 'text/css' : 'font/woff2', headers: { 'Access-Control-Allow-Origin': '*' } });
    } catch {
      fonts.delete(url);
      await route.abort().catch(() => {});
    }
  });
}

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
  await routeFonts(context);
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
  page.busy = 0; // what's being asked now (settled)
  page.on('request', () => page.busy++);
  for (const done of ['requestfinished', 'requestfailed']) page.on(done, () => page.busy--);
  page.errors = [];
  page.dialogs = [];
  page.answer = true;
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('Failed to load resource') && page.errors.push(m.text()));
  page.on('dialog', (d) => {
    page.dialogs.push(d.message());
    page.answer ? d.accept(typeof page.answer === 'string' ? page.answer : undefined) : d.dismiss();
  });
  const reload = page.reload.bind(page);
  page.reload = async (options) => {
    await reload(options);
    if (!options) await settled(page); // (options: a test that looks at it while it loads)
  };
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

/** Until what was just done is saved and drawn: nothing is being asked of the database, and hasn't been for a moment. */
export async function settled(page) {
  for (let quiet = 0, n = 0; quiet < 3 && n < 250; n++) {
    await page.waitForTimeout(20);
    quiet = page.busy > 0 ? 0 : quiet + 1;
  }
}

/** Wider than the phone screen? */
export const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

/** Types in a list's own field to add to it, tapping "+ Add …" first if that's all there is. */
export async function fillNew(input, text) {
  if (await input.isHidden()) await input.locator('xpath=ancestor::*[contains(@class, "add-row")]').locator('.add-tile').click();
  await input.fill(text);
}

/** Adding a game that isn't on the site yet, from "Which game?": its name, and on to how it's played. */
export async function newGame(page, name) {
  await page.fill('#game-form [name="name"]', name);
  await page.click('#game-found [data-action="new-game"]');
}
/** A game on its page in the library: its card there. Goes to it first when that's not where you are: in the library you're in, else yours. */
export async function gamePage(page, game) {
  const card = page.locator(`.lib-page .lib-card[data-accent="${game}"]`);
  if (!(await card.count())) {
    const at = await page.evaluate(() => (location.hash.startsWith('#library') ? `#library/${location.hash.split('/')[1] ?? 'everyone'}` : '#mylibrary'));
    await go(page, `${at}/${game}`);
    await card.waitFor();
  }
  return card;
}
/** From there back to the list it's from. */
export async function toList(page) {
  await page.click('#view .back-link');
  await page.waitForSelector('#lib-grid .shelf-game');
}
/** An expansion's tile there: tapped, unless it is already. */
const tapOpen = async (tile) => (await tile.getAttribute('aria-expanded')) === 'true' || tile.click();
/** There: an expansion is in the library now, from the list behind "+ Add an expansion" (have: false: not any more, from its own copy's page). */
export async function haveBox(page, game, name, have = true) {
  const card = await gamePage(page, game);
  const row = card.locator(`.exp-tap[aria-label="${name}"]`);
  if (have) {
    const [add, done] = ['.add-tile[data-action="box-adding"]', '.box-ask .btn'].map((button) => card.locator(button));
    if (await add.count()) await add.click();
    await card.locator(`.exp-plus[aria-label$=": ${name}"]`).click();
    await row.waitFor();
    if (await done.count()) await done.click();
    return;
  }
  await tapOpen(row);
  // (Without the database it's only noted on the game: no copy with a page of its own.)
  await card.locator('#box-panel :is([data-action="edit-copy"], [data-action="box-gone"])').click();
  if (await page.locator('#copy-page').isVisible()) await page.click('#copy-remove');
  await page.waitForSelector('.lib-page');
  await row.waitFor({ state: 'detached' });
}
/** The expansions there, by their heading: { Expansions: ['Homeland', '+ Riverfolk'] }; + for the ones to add, from the list behind
 * "+ Add an expansion" (which is shut again if it was). */
export async function boxesThere(page) {
  const add = page.locator('.lib-boxes .add-tile[data-action="box-adding"]');
  const shut = await add.count();
  if (shut) await add.click();
  const rows = await page.locator('.exp-rows').evaluateAll((all) =>
    all.map((el) => [
      el.previousElementSibling.matches('.exp-label') ? el.previousElementSibling.textContent : 'Expansions',
      [...el.querySelectorAll('.exp-row')].map((x) => `${x.matches('.none') ? '+ ' : ''}${x.querySelector('strong').textContent}`),
    ])
  );
  if (shut) await page.click('.box-ask .btn');
  const there = {};
  for (const [heading, names] of rows) there[heading] = [...(there[heading] ?? []), ...names];
  return there;
}
/** Your copy of a game (or that of whoever's library you're in), from its page; or of one of its expansions (its name). */
export async function openCopy(page, game, box = null) {
  const card = await gamePage(page, game);
  if (box) await tapOpen(card.locator(`.exp-tap[aria-label="${box}"]`));
  await card.locator(`${box ? '#box-panel' : '.lib-actions'} [data-action="edit-copy"]`).click();
  await page.waitForSelector('#copy-page:not([hidden])');
}
export async function saveCopy(page) {
  await page.click('#copy-save');
  await page.waitForSelector('#copy-page', { state: 'hidden' });
}

/** "How it's played and won" in a game's form: tap one of the answers, by what it says. */
export const answer = (page, text) => page.locator('#game-form .ask .owner-opt:visible', { hasText: text }).click();
/** There: it's won on points ("Most points" or "Fewest points"). */
export async function wonOn(page, points) {
  await page.locator('#way-list > .add-row .add-tile').click();
  await answer(page, points);
}

/** A team's card in a game's form (the first one: 0), and their names, one after the other, with more cards when there are too few. */
export const teamCard = (page, i) => page.locator('#team-list > .team-card').nth(i);
export async function nameTeams(page, ...names) {
  for (const [i, name] of names.entries()) {
    if (i >= (await page.locator('#team-list > .team-card').count())) await page.click('[data-action="team-new"]');
    await teamCard(page, i).locator('.team-name').fill(name);
  }
}

/** The text of the last toast. */
/** The games that show on a library's card, on your page or a friend's. */
export const shelf = (page) => page.locator('.pf-library .shelf-name:visible').allTextContents();
export const toast = (page) => page.locator('#toast').textContent();

/** Record a game, with a game chosen: who the form says played, in the open list or as the line it folds to. */
export const whoPlayed = (page) =>
  page.locator('#who-picker').evaluate((el) =>
    el.querySelector('.who-step') ? [...el.querySelectorAll('.who-opt[aria-pressed="true"] > span:nth-child(2)')].map((x) => x.firstChild.textContent.replace(' (you)', '')) : el.querySelector('.step-said span').textContent.split(/, | & /)
  );
/** Say who played: these and nobody else. done: go on to the next step. */
export async function playing(page, names, { done = true } = {}) {
  if (!(await page.locator('.who-step').count())) await page.click('[data-action="who-open"]');
  const opt = (name) => page.locator('.who-opt', { hasText: name }).first();
  for (const name of await whoPlayed(page)) if (!names.includes(name)) await opt(name).click();
  for (const name of names) if ((await opt(name).getAttribute('aria-pressed')) === 'false') await opt(name).click();
  if (done) await page.click('[data-action="who-done"]');
}
/** Put someone in, or take someone out. */
export const addPlayer = async (page, ...names) => playing(page, [...(await whoPlayed(page)), ...names]);
export const takeOut = async (page, ...names) => playing(page, (await whoPlayed(page)).filter((n) => !names.includes(n)));
/** Past the game's setup, to how it ended. */
export async function skipSetup(page) {
  while (await page.locator('.setup-step').count()) await page.locator('[data-action="setup-skip"], [data-action="setup-next"]').last().click();
}

/** Record a game, with a game chosen: what it counts for (a tournament by name), or nothing. */
export async function countFor(page, tournament) {
  const line = page.locator('.when-for');
  if ((await line.getAttribute('open')) === null) await line.locator('summary').click();
  while (await page.locator('[data-role="tournament"]:checked').count()) {
    await page.locator('[data-role="tournament"]:checked').first().click();
    await settled(page);
  }
  if (tournament) await page.locator('#tournament-picker label.owner-opt', { hasText: tournament }).locator('input').click();
  await line.locator('summary').click();
}

/** Record a game: the setup choice that's asked now, and what it offers; [] when there's none (left). */
export const setupAsked = (page) =>
  page.locator('.setup-step').evaluateAll(([el]) => (el ? [el.getAttribute('aria-label'), ...[...el.querySelectorAll('.owner-opt')].map((x) => x.textContent)] : []));
/** The ones before it, as they were answered: "Map: Autumn". */
export const setupSaid = (page) => page.locator('.setup-said .chip').allInnerTexts();
/** Answer (or skip) the one that's asked: by the options' names. */
export async function setupPick(page, ...names) {
  const several = await page.locator('.setup-step.several').count();
  for (const name of names) await page.locator('.setup-step .owner-opt').filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) }).click();
  if (!names.length || several) await page.click('[data-action="setup-next"]');
}

/** Record a game in the open form: pick the game and its tournament, take out who didn't play (others), set places, save. */
export async function recordGame(page, { tournament, game, places, others = [] }) {
  await go(page, '#record');
  await page.selectOption('#record-game', { label: game });
  await countFor(page, tournament);
  await playing(page, others.length ? (await whoPlayed(page)).filter((n) => !others.includes(n)) : await whoPlayed(page));
  await skipSetup(page);
  for (const [name, place] of Object.entries(places)) {
    await page.locator('#place-grid .place-row', { hasText: name }).locator(`label.place-opt:has(input[value="${place}"])`).click();
  }
  const asked = page.dialogs.length;
  await page.click('#record-form button[type=submit]');
  // Saved (the page moves on), refused (an error), or a question answered no: then it's done.
  for (const t0 = Date.now(); Date.now() - t0 < 5000; await page.waitForTimeout(20)) {
    if (!new URL(page.url()).hash.startsWith('#record')) break;
    if (await page.locator('#toast.show.error').count()) break;
    if (page.dialogs.length > asked && !page.answer) break;
  }
  await settled(page);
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
