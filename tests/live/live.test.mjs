// Against the real test project (bbbgbb-test): what only real Supabase can show. Run by hand: npm run test:live.
// Needs the internet, the test project set up as in docs/ARCHITECTURE.md (with supabase/test-only/test_claim.sql and
// anonymous sign-ins on), and the players named below in it. It signs in with throwaway test logins and takes over
// those players with test_claim, never NEVER (the person's own login), and puts everything back afterwards.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { SUPABASE } from '../../js/config.js';
import { startServer, launch, go, recordGame } from '../helpers/site.mjs';

const PLAYERS = { recorder: 'Ernesto', watcher: 'Inger', invitee: 'Angel' };
const NEVER = 'Emil'; // the test project's real login: left alone
const TOURNAMENT = 'Christmas 2026';
const GAME = 'Azul';
const EVERYONE_IN_TOURNAMENT = ['Emil', 'Ida', 'Ken-Jøran', 'Ernesto', 'Inger', 'Angel'];

const { url, key } = SUPABASE.test;
const rpc = async (fn, body = {}) =>
  (await fetch(`${url}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();

/** Who's who on the test project. Visitors see nothing, so a throwaway login asks test_overview (test project only). */
let overviewToken = null;
async function overview() {
  if (!overviewToken) {
    const res = await fetch(`${url}/auth/v1/signup`, { method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: '{"data":{}}' });
    overviewToken = (await res.json()).access_token;
    assert.ok(overviewToken, 'anonymous sign-ins are on');
  }
  const res = await fetch(`${url}/rest/v1/rpc/test_overview`, {
    method: 'POST', headers: { apikey: key, Authorization: `Bearer ${overviewToken}`, 'Content-Type': 'application/json' }, body: '{}',
  });
  const body = await res.json();
  assert.ok(res.ok, `test_overview is installed: ${JSON.stringify(body)}`);
  return body;
}

let server, browser, ids, startClaimed, startPlays;
const pages = [];
before(async () => {
  const all = await overview();
  ids = Object.fromEntries(all.people.map((p) => [p.name, p.id]));
  for (const name of [...Object.values(PLAYERS), NEVER]) assert.ok(ids[name], `the test project has a player called ${name}`);
  startClaimed = all.people.filter((p) => p.claimed).map((p) => p.name).sort();
  startPlays = all.plays;
  assert.deepEqual((await rpc('load_all')).people, [], 'a visitor sees nobody');
  server = await startServer();
  browser = await launch();
});
after(async () => {
  for (const page of pages) await unlinkSelf(page).catch(() => {});
  await browser?.close();
  await server?.close();
  const end = await overview();
  assert.deepEqual(end.people.filter((p) => p.claimed).map((p) => p.name).sort(), startClaimed, 'logins back as they were');
  assert.equal(end.plays, startPlays, 'recorded games back as they were');
});

/** In the page, with the site's own copy of supabase-js and the same storage as the site. */
const inPage = (page, fn, args) =>
  page.evaluate(
    async ({ url, key, fn, args }) => {
      const { createClient } = await import('/js/vendor/supabase-2.121.0.js');
      const c = createClient(url, key, { auth: { storageKey: 'bbbgbb-test-auth', persistSession: true } });
      return new Function('c', 'args', `return (${fn})(c, args)`)(c, args);
    },
    { url, key, fn: fn.toString(), args }
  );
/** A page signed in with a fresh test login; as the given player, if any (test_claim). */
async function signedIn(player) {
  const context = await browser.newContext({ viewport: { width: 345, height: 700 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('dialog', (d) => d.accept());
  await page.goto(`${server.url}?db=test#home`);
  await page.waitForSelector('.view-head');
  const result = await inPage(page, async (c, { person }) => {
    const { error } = await c.auth.signInAnonymously();
    if (error) return error.message;
    if (!person) return 'ok';
    const r = await c.rpc('test_claim', { person });
    return r.error ? r.error.message : 'ok';
  }, { person: player ? ids[player] : null });
  assert.equal(result, 'ok', 'anonymous sign-ins are on and test_claim is installed');
  page.player = player;
  await page.reload();
  await page.waitForSelector('.view-head');
  pages.push(page);
  return page;
}
const unlinkSelf = (page) =>
  page.player ? inPage(page, async (c, { person }) => (await c.rpc('unlink_player', { person })).error?.message ?? 'ok', { person: ids[page.player] }) : 'ok';
async function waitFor(fn, ms = 8000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await new Promise((r) => setTimeout(r, 250))) if (await fn()) return true;
  return false;
}
const others = (...playing) => EVERYONE_IN_TOURNAMENT.filter((n) => !playing.includes(n));

test('live updates: when one player saves, another’s screen follows without reloading', async () => {
  const recorder = await signedIn(PLAYERS.recorder);
  const watcher = await signedIn(PLAYERS.watcher);
  await go(watcher, '#history');
  await watcher.selectOption('[data-role="board-filter"]', { label: TOURNAMENT });
  const cards = () => watcher.locator('.game-card').count();
  const before = await cards();

  await recordGame(recorder, { tournament: TOURNAMENT, game: GAME, places: { [PLAYERS.recorder]: 1, [PLAYERS.watcher]: 2 }, others: others(PLAYERS.recorder, PLAYERS.watcher) });
  assert.ok(await waitFor(async () => (await cards()) === before + 1), 'the watcher’s History shows the new game');
  assert.match(await watcher.locator('#toast').textContent(), /Someone just saved a change/);

  // With a dialog open, the next change waits until it's closed.
  await go(watcher, '#players');
  const own = watcher.locator('.player-card', { has: watcher.locator('.lib-name', { hasText: new RegExp(`^${PLAYERS.watcher}$`) }) });
  await own.locator('summary').click();
  await own.locator('[data-action="edit-player"]').click();
  await go(recorder, '#history');
  await recorder.selectOption('[data-role="board-filter"]', { label: TOURNAMENT });
  await recorder.locator('.game-card', { hasText: GAME }).first().locator('[data-action="delete-result"]').click();
  await recorder.waitForTimeout(2500);
  assert.equal(await watcher.locator('#player-dialog[open]').count(), 1, 'the dialog is left alone');
  await watcher.click('#player-dialog [data-action="close-dialog"]');
  await go(watcher, '#history');
  assert.ok(await waitFor(async () => (await cards()) === before), 'caught up after the dialog closed');
  assert.deepEqual([...recorder.errors, ...watcher.errors], []);
});

test('invites: a player invites another, a new login claims them, the link is used up', async () => {
  const inviter = await signedIn(PLAYERS.recorder);
  await go(inviter, '#players');
  const card = inviter.locator('.player-card', { has: inviter.locator('.lib-name', { hasText: new RegExp(`^${PLAYERS.invitee}$`) }) });
  await card.locator('summary').click();
  await card.locator('[data-action="invite-player"]').click();
  await inviter.waitForSelector('#invite-dialog[open]');
  const token = new URL(await inviter.inputValue('#invite-link')).searchParams.get('invite');
  assert.equal((await rpc('invite_info', { token })).status, 'open');

  const newcomer = await signedIn(null);
  await newcomer.goto(`${server.url}?db=test&invite=${token}`);
  await newcomer.waitForSelector('[data-action="claim-invite"]', { timeout: 15000 });
  await newcomer.click('[data-action="claim-invite"]');
  await newcomer.waitForTimeout(2000);
  newcomer.player = PLAYERS.invitee; // so it's unlinked afterwards
  assert.match(await newcomer.locator('#toast').textContent(), new RegExp(`Welcome, ${PLAYERS.invitee}`));
  assert.equal((await rpc('invite_info', { token })).status, 'used');
  assert.deepEqual([...inviter.errors, ...newcomer.errors], []);
});

test('the test player the person uses (NEVER) was not touched', async () => {
  const all = await overview();
  assert.equal(all.people.find((p) => p.name === NEVER).claimed, startClaimed.includes(NEVER));
});
