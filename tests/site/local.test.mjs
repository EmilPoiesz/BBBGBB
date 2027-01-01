// The site in local test mode (no database), with tests/fixtures/sample.json loaded through ?test=.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { answer, boxesThere, gamePage, go, haveBox, launch, newGame, openCopy, openPage, overflow, recordGame, saveCopy, startServer, toast, toList } from '../helpers/site.mjs';
import { FIXTURE } from '../helpers/database.mjs';
import { computeStandings } from '../../js/scoring.js';

const data = JSON.parse(readFileSync(FIXTURE, 'utf8'));
let server, browser;
before(async () => {
  server = await startServer();
  browser = await launch();
});
after(async () => {
  await browser.close();
  await server.close();
});
const open = () => openPage(browser, server.url, { path: '?db=off&test=tests/fixtures/sample.json#home' });
const table = (page) => page.locator('.standings tbody tr').evaluateAll((rows) => rows.map((r) => `${r.querySelector('.player-cell > span:last-child').textContent} ${r.querySelector('.pts-big').textContent}`));
/** What scoring.js says a tournament's table is. */
function expected(tournamentId, games = data.games) {
  const counted = games.filter((g) => g.tournaments.includes(tournamentId) && !g.coop);
  return computeStandings(counted, data.players).map((r) => `${r.name} ${r.avg.toFixed(2)}`);
}

test('every page loads on a phone without errors or sideways scrolling', async () => {
  const page = await open();
  for (const view of ['#home', '#record', '#history', '#tournaments', '#library', '#tonight', '#players']) {
    await go(page, view);
    assert.equal(await overflow(page), 0, `${view} fits`);
  }
  assert.deepEqual(page.errors, []);
});

test('the footer links to the privacy page, which reads on a phone and leads back', async () => {
  const page = await open();
  await page.click('.site-footer a[href="privacy.html"]');
  await page.waitForSelector('.privacy');
  assert.equal(await page.title(), 'Privacy · BBBGBB');
  assert.deepEqual(await page.locator('.privacy h2').allTextContents(), ['What it keeps', 'Who sees it', 'Pictures', 'Where it’s kept', 'Removing your data']);
  assert.equal(await overflow(page), 0);
  await page.click('text=‹ Back to BBBGBB');
  await page.waitForSelector('.site-footer a[href="privacy.html"]');
  assert.deepEqual(page.errors, []);
});

test('local test mode keeps its tabs (no page of your own there), plus + New', async () => {
  const page = await open();
  assert.deepEqual(await page.locator('.tabs .tab').allTextContents(), ['History', 'Tournaments', 'Library', 'Players']);
  assert.equal(await page.locator('.new-btn').isVisible(), true);
});

test('the leaderboard shows what the scoring rules work out', async () => {
  const page = await open();
  assert.equal(await page.locator('[data-role="board-filter"] option:checked').textContent(), 'Weekend');
  assert.deepEqual(await table(page), expected('t-weekend'));
  await page.selectOption('[data-role="board-filter"]', { label: 'Season · Season 1' });
  await page.waitForTimeout(200);
  assert.deepEqual(await table(page), expected('s-season'));
});

test('“Most played”: only once a game is played twice; up to three games, the most recent first, fewer if they don’t fit, then “and X more”', async () => {
  // Each played once: no Most played yet.
  const once = await open();
  assert.equal(await once.locator('.stat', { hasText: 'Most played' }).count(), 0, 'every game once: nothing to say yet');
  await once.context().close();
  // Each played twice: Weekend's five games, most recent first.
  const twice = { ...data, games: [...data.games, ...data.games.filter((g) => g.id !== 'r-7').map((g) => ({ ...g, id: `${g.id}-again` }))] };
  const all = ['Al Cabohne', 'Pairs Game', 'Skibbo', 'Bomb Busters', 'Azul'];
  for (const viewport of [{ width: 345, height: 700 }, { width: 1280, height: 900 }]) {
    const page = await openPage(browser, server.url, { path: '?db=off&test=tests/fixtures/sample.json#home', viewport });
    await page.route('**/tests/fixtures/sample.json*', (route) => route.fulfill({ json: twice }));
    await page.goto(`${server.url}?db=off&test=tests/fixtures/sample.json#home`); // loaded again, with every game twice
    await page.waitForSelector('.stat');
    const tile = page.locator('.stat', { hasText: 'Most played' }).locator('.stat-value');
    assert.match(await page.locator('.stat', { hasText: 'Most played' }).innerText(), /2 times/);
    await page.evaluate(() => document.fonts.ready); // measured with the real font, as people see it
    await page.waitForTimeout(100);
    const text = await tile.textContent();
    const shown = 5 - Number(/ and (\d) more$/.exec(text)?.[1] ?? 0);
    assert.ok(shown >= 1 && shown <= 3, `${viewport.width}px: “${text}”`);
    assert.equal(text, `${all.slice(0, shown).join(', ')} and ${5 - shown} more`, 'the most recent first, the rest counted');
    const lines = await tile.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
    assert.ok(lines <= 2, `${viewport.width}px: fits in two lines`);
    assert.equal(await tile.evaluate((el) => el.scrollWidth <= el.clientWidth), true, `${viewport.width}px: not cut off`);
    assert.equal(await tile.getAttribute('title'), 'Al Cabohne, Pairs Game, Skibbo, Bomb Busters & Azul');
    // Season: two games (twice each), both shown, no tooltip needed.
    await page.selectOption('[data-role="board-filter"]', { label: 'Season · Season 1' });
    await page.waitForTimeout(200);
    assert.equal(await tile.textContent(), 'Root & Azul');
    assert.equal(await tile.getAttribute('title'), null);
    assert.equal(await overflow(page), 0);
    await page.context().close();
  }
});

test('recording a game updates the leaderboard and History', async () => {
  const page = await open();
  await recordGame(page, { tournament: 'Weekend', game: 'Azul', places: { Cleo: 1, Dev: 2 }, others: ['Ada', 'Ben', 'Eli', 'Fay'] });
  assert.match(await toast(page), /Saved! Cleo wins Azul/);
  const added = { id: 'x', date: '2026-12-31', gameId: 'g-azul', tournaments: ['t-weekend'], results: [{ playerId: 'p-cleo', rank: 1 }, { playerId: 'p-dev', rank: 2 }] };
  assert.deepEqual(await table(page), expected('t-weekend', [...data.games, added]));
  await go(page, '#history');
  assert.equal(await page.locator('.game-card .game-title').first().textContent(), 'Azul');
  assert.deepEqual(page.errors, []);
});

test('the library: copies, families and card games', async () => {
  const page = await open();
  page.setDefaultTimeout(5000);
  await go(page, '#library');
  const entry = (name) => page.locator('.lib-entry', { has: page.locator('.lib-name', { hasText: name }) });
  const names = () => page.locator('.lib-card .lib-name').allTextContents();
  const azul = await gamePage(page, 'g-azul');
  assert.match(await azul.locator('.owners').innerText(), /Co-owned by Ada & Ben/);
  assert.equal(await azul.locator('.game-board').count(), 1, 'played: its leaderboard');
  const wing = await gamePage(page, 'g-wing');
  assert.equal(await wing.locator('.copies-label').textContent(), '2 copies');
  assert.equal(await wing.locator('.game-board').count(), 0, 'not played yet: no leaderboard');
  assert.deepEqual(await wing.locator('.copy-list li > span:last-child').allTextContents(), ['Dev', 'Ada'], 'a line for each copy, faces by names');
  // Everyone's copies, on their own page: who has it, and who shares one. Which expansions there are is on the game's.
  await openCopy(page, 'g-wing');
  assert.equal(await page.locator('#copy-title').textContent(), 'Copies of Wingspan');
  await page.locator('#owner-options label', { hasText: 'Ben' }).click();
  await page.locator('[data-copy-owner="p-ben"]').selectOption({ label: 'Shares with Ada' });
  await page.fill('#copy-form [name="notes"]', 'With the birds');
  await saveCopy(page);
  assert.equal(await toast(page), 'Wingspan updated.');
  assert.deepEqual((await wing.locator('.copy-list li > span:last-child').allTextContents()).sort(), ['Ada & Ben', 'Dev']);
  assert.match(await wing.innerText(), /With the birds/);
  await page.click('.lib-boxes .add-tile');
  await page.keyboard.type('Oceania');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#toast.show:has-text("Oceania is in the library now.")');
  assert.deepEqual(await boxesThere(page), { Expansions: ['Oceania'] });
  await haveBox(page, 'g-wing', 'Oceania', false);
  assert.equal(await toast(page), 'Oceania is off the library.');
  assert.deepEqual(await boxesThere(page), { Expansions: ['+ Oceania'] }, 'the game still has it');
  assert.equal(await page.locator('h1:visible').textContent(), 'Wingspan');
  // A family is one card, called after it once it has more than one game here.
  await toList(page);
  assert.match(await entry('Al Cabohne').innerText(), /1–2 players · ~60 min/);
  await page.click('[data-action="add-game"]');
  await newGame(page, 'Ladybohn');
  assert.equal(await page.locator('#family-section').getAttribute('open'), null, 'the family starts folded');
  await page.click('#family-section summary');
  await page.fill('#game-form [name="family"]', 'bohnanza'); // joins Bohnanza, whatever the capitals
  assert.equal(await page.locator('#family-section .sum-count').textContent(), ' · bohnanza', 'its heading says what’s in it');
  await page.click('#game-form button[type="submit"]');
  await page.waitForSelector('.lib-page');
  assert.equal(await page.locator('h1:visible').textContent(), 'Bohnanza');
  assert.deepEqual(await names(), ['Al Cabohne', 'Ladybohn']);
  assert.equal(await page.locator('.lib-card [data-action="edit-game"]').count(), 2, 'each game keeps its own buttons');
  await toList(page);
  assert.match(await entry('Bohnanza').innerText(), /2 games/);
  // A–Z: under the family's name (B), not its first game's (A); looking for one game in it says it's in there.
  await page.selectOption('#lib-sort', 'name');
  assert.deepEqual(await names(), ['Azul', 'Bohnanza', 'Bomb Busters', 'Pairs Game', 'Root', 'Skibbo', 'Wingspan']);
  await page.fill('#lib-search', 'lady');
  await page.locator('#lib-search').dispatchEvent('input');
  assert.deepEqual(await names(), ['Bohnanza']);
  assert.match(await entry('Bohnanza').innerText(), /Bohnanza\s+Ladybohn/);
  assert.equal(await overflow(page), 0);
  await page.locator('input[name="lib-kind"][value="cards"]').check({ force: true });
  await page.waitForTimeout(200);
  await page.fill('#lib-search', '');
  await page.locator('#lib-search').dispatchEvent('input');
  assert.match(await entry('Amerikaner').innerText(), /2 decks/);
  assert.deepEqual(page.errors, []);
});

test('Game night: what fits who’s coming, and Play this', async () => {
  const page = await open();
  await go(page, '#tonight');
  assert.equal(await page.locator('.tn-n').textContent(), '6', 'starts with the Weekend players');
  const names = () => page.locator('.tn-card .tn-name').allTextContents();
  // Six players: only owned games that take six (Bomb Busters stops at 5; the card game is for 3–4).
  assert.deepEqual((await names()).sort(), ['Pairs Game', 'Skibbo']);
  await page.click('[data-action="tonight-none"]');
  for (const who of ['Ada', 'Ben', 'Cleo']) await page.locator('.tn-who label.owner-opt', { hasText: who }).locator('input').check();
  await page.waitForTimeout(200);
  assert.deepEqual((await names()).sort(), ['Amerikaner', 'Azul', 'Root', 'Wingspan']);
  const azul = page.locator('.tn-card', { hasText: 'Azul' });
  assert.match(await azul.innerText(), /Brought by\s+Ada & Ben/i);
  await azul.locator('[data-action="play-tonight"]').click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#record-game option:checked').textContent(), 'Azul');
  const playing = await page.locator('#place-grid .place-row .player-cell > span:last-child').allTextContents();
  assert.deepEqual(playing, ['Ada', 'Ben', 'Cleo']);
  assert.equal(await page.locator('#when-for-now').textContent(), 'Today · counts for no tournament');
  assert.deepEqual(page.errors, []);
});

test('winners and losers: on the card; with places instead, an old game can be given them', async () => {
  const page = await open();
  await go(page, '#library');
  const card = await gamePage(page, 'g-skib');
  assert.match(await card.innerText(), /Winners and losers/);
  await card.locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-page:not([hidden])');
  assert.equal(await page.locator('[name="ends"][value="winner"]').isChecked(), true);
  await answer(page, '1st, 2nd, 3rd…');
  await page.click('#game-form button[type="submit"]');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  await go(page, '#history');
  await page.selectOption('[data-role="board-filter"]', { label: 'Weekend' });
  await page.locator('.game-card', { hasText: 'Skibbo' }).locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  assert.equal(await page.locator('#place-grid [data-role="winner"]').count(), 0, 'no “Won” ticks any more');
  assert.equal(await page.locator('#place-grid .place-row', { hasText: 'Ada' }).locator('label.place-opt').count(), 3, 'a place for each of the three');
  assert.deepEqual(page.errors, []);
});
