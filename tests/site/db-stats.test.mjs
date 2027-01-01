// The site on the shared database (?db=test), answered by a local database. My statistics: every game you've played
// (yours or not), a page for each, and the line about you on the cards of My games library.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, ada, ben, server, browser, as } from '../helpers/site-db.mjs';
import { openPage, go, overflow } from '../helpers/site.mjs';

const flat = (t) => t.replace(/\s+/g, ' ').trim();
const tiles = async (page) => (await page.locator('.stat').allInnerTexts()).map(flat);
/** The games on My statistics, as you read them: name, what's said under it, played, won. */
const games = (page) =>
  page.locator('.st-games li:not(.st-labels)').evaluateAll((lis) =>
    lis.map((li) => {
      const text = (sel) => [...(li.querySelector(sel)?.childNodes ?? [])].find((n) => n.nodeType === 3)?.textContent ?? '';
      return [text('strong'), text('small'), text('.st-n'), text('.st-won')].filter(Boolean).join(' | ');
    })
  );
const table = async (page, title) =>
  (await page.locator('.st-section', { has: page.locator('h2', { hasText: title }) }).locator('tbody tr').evaluateAll((trs) =>
    trs.map((tr) => [...tr.cells].map((c) => (c.querySelector('.player-cell > span:last-child') ?? c).textContent.trim()).join(' '))
  ));
/** Record a game outside any tournament: people in finishing order (co-op: `won`, and no places). */
async function play(id, game, date, people, { won = null } = {}) {
  await db.query(`insert into public.plays (id, group_id, game_id, date, coop_won) values ($1, 'grp-bbbgbb', $2, $3, $4)`, [id, game, date, won]);
  for (const [i, p] of people.entries()) await db.query(`insert into public.results (play_id, person_id, rank) values ($1, $2, $3)`, [id, p, won === null ? i + 1 : null]);
}

test('My statistics: every game you’ve played, yours or not; how often you won, with whom and with how many', async () => {
  await play('r-s1', 'g-wing', '2026-12-24', ['p-ada'], { won: true }); // solo
  await play('r-s2', 'g-wing', '2026-12-25', ['p-ada'], { won: false });
  await play('r-c1', 'g-cards', '2026-12-26', ['p-dev', 'p-ada', 'p-cleo']);
  await play('r-not', 'g-azul', '2026-12-26', ['p-ben', 'p-cleo']); // without her: an admin sees it, but it isn't hers
  const page = await as(ada, '?db=test#home');
  assert.equal(flat(await page.locator('.pf-stats').innerText()).toLowerCase(), 'my statistics 8 played · 3 won every game you’ve played, yours or not ›');
  await page.click('.pf-stats');
  await page.waitForSelector('.st-games');
  assert.equal(await page.title(), 'My statistics · BBBGBB');
  assert.deepEqual(await tiles(page), [
    'PLAYED 8 6 different games',
    'WON 3 and 1 of 2 solo games',
    'MOST PLAYED Wingspan & Azul 2 times',
    'MOST WINS Azul 2 wins',
  ]);
  // Azul twice, Wingspan twice (solo, one won), missions with no win or loss, and games she doesn't own.
  assert.deepEqual(await games(page), [
    'Azul | 2 | 2',
    'Wingspan | 2 | 1',
    'Pairs Game | Not in your library | 1 | 1',
    'Amerikaner | Card game | 1 | 0',
    'Bomb Busters | Co-op · Not in your library | 1 | –',
    'Skibbo | Not in your library | 1 | 0',
  ]);
  await page.selectOption('#stats-sort', 'recent');
  assert.deepEqual((await games(page)).map((g) => g.split(' | ')[0]), ['Amerikaner', 'Wingspan', 'Pairs Game', 'Skibbo', 'Bomb Busters', 'Azul']);
  await page.selectOption('#stats-sort', 'name');
  assert.deepEqual((await games(page)).map((g) => g.split(' | ')[0]), ['Amerikaner', 'Azul', 'Bomb Busters', 'Pairs Game', 'Skibbo', 'Wingspan']);
  // With whom: played, you won, they won. In a team that won, both did. Solo games and missions aren't here.
  // Won together, won against, they won. Pairs Game, won in a team with Ben, isn't a game against Ben.
  assert.deepEqual(await table(page, 'Who I play with'), ['Ben 1 of 1 2 of 3 0', 'Cleo – 2 of 3 0', 'Dev – 1 of 2 1', 'Fay – 0 of 1 1']);
  assert.deepEqual(await table(page, 'By number of players'), ['2 players 1 1', '3 players 3 1', '4 players 1 1']);
  assert.match(await page.locator('.rule-note').textContent(), /Co-op and solo games aren’t in these:/);
  assert.equal(await page.getByText('%').count(), 0);
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('a game’s own statistics: from the list and from your library, back where you came from, its games to open and edit', async () => {
  for (let i = 1; i <= 5; i++) await play(`r-a${i}`, 'g-azul', `2026-12-2${i + 2}`, i % 2 ? ['p-ada', 'p-dev'] : ['p-ben', 'p-ada', 'p-cleo', 'p-dev']);
  const page = await as(ada, '?db=test#stats');
  await page.waitForSelector('.st-games');
  await page.locator('.st-row', { hasText: 'Azul' }).click();
  await page.waitForSelector('.st-game');
  assert.equal(await page.evaluate(() => location.hash), '#stats/g-azul');
  assert.equal(await page.title(), 'Azul · BBBGBB');
  assert.equal(await page.locator('.back-link:visible').textContent(), '‹ My statistics');
  assert.deepEqual(await page.locator('.st-game .chip').allTextContents(), ['2–4 players', 'In your library']);
  assert.deepEqual(await tiles(page), ['PLAYED 7 last on 27 Dec 2026', 'WON 5']);
  assert.deepEqual(await table(page, 'Who I play it with'), ['Dev 5 3 0', 'Ben 4 2 2', 'Cleo 3 1 0'], 'never in teams: played, you won, they won');
  assert.deepEqual(await table(page, 'By number of players'), ['2 players 4 4', '3 players 1 1', '4 players 2 0']);
  const heights = await page.locator('.st-table .player-cell > span:last-child').evaluateAll((els) => els.map((el) => el.getClientRects()[0].height / parseFloat(getComputedStyle(el).lineHeight)));
  assert.ok(heights.every((h) => h < 1.5), 'names on one line, not broken in the middle');
  // What used to be on the library card: by turn order (one game recorded it).
  assert.deepEqual(await page.locator('.role-stats summary').allTextContents(), ['By turn order']);
  assert.deepEqual(await page.locator('.role-stats th').allTextContents(), ['Went', 'Played', 'Wins'], 'no average');
  // Its games, newest first: the latest five, then all. Tap one for how it went.
  assert.equal(await page.locator('.pf-game').count(), 5);
  assert.equal(flat(await page.locator('.pf-game summary').first().innerText()), '1st You vs Dev 27 Dec ›', 'without its name: that’s on top');
  await page.click('[data-action="stats-all"][data-id="games"]');
  assert.equal(await page.locator('.pf-game').count(), 7);
  assert.equal(await page.locator('[data-action="stats-all"]').count(), 0);
  await page.locator('.pf-game summary').first().click();
  assert.equal(await page.locator('.pf-game').first().locator('.result-list li').count(), 2);
  assert.equal(await overflow(page), 0);
  // Edit it, and you're back on this page after.
  await page.locator('.pf-game').first().locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  await page.click('[data-action="cancel-edit"]');
  await page.waitForSelector('.st-game');
  assert.equal(await page.evaluate(() => location.hash), '#stats/g-azul');
  // From its card in the library: back to the library.
  await go(page, '#mylibrary');
  await page.locator('.lib-card', { hasText: 'Azul' }).locator('a', { hasText: 'My stats' }).click();
  await page.waitForSelector('.st-game');
  assert.equal(await page.locator('.back-link:visible').textContent(), '‹ My games library');
  await page.click('.back-link');
  await page.waitForSelector('.lib-card');
  assert.equal(await page.evaluate(() => location.hash), '#mylibrary');
  // From a game you played, wherever it's listed: My stats, in the corner across from Edit and Delete, and back to where you were.
  assert.equal(await page.locator('.pf-to-stats').count(), 0);
  for (const [at, list, label, buttons] of [
    ['#mygames', '.pf-game', 'My games history', ['My stats', 'Edit', 'Delete']],
    ['#home', '.pf-game', 'Your page', ['My stats', 'Edit', 'Delete']],
    ['#player/p-dev', '.pf-game', 'Dev’s page', ['My stats', 'Edit', 'Delete']],
    ['#tournament/s-season', '.tp-game', 'Season', ['My stats', 'Edit', 'Delete']],
  ]) {
    await go(page, at);
    const game = page.locator(list, { hasText: 'Azul' }).last();
    await game.locator(':scope > details > summary').click();
    assert.deepEqual(await game.locator('.pf-game-actions > *').allTextContents(), buttons, at);
    await game.locator('.pf-to-stats').scrollIntoViewIfNeeded();
    const y = await page.evaluate(() => scrollY);
    await game.locator('.pf-to-stats').click();
    await page.waitForSelector('.st-game');
    assert.equal(await page.evaluate(() => `${location.hash} ${scrollY}`), '#stats/g-azul 0');
    assert.equal(await page.locator('.back-link:visible').textContent(), `‹ ${label}`);
    await page.locator('.pf-game summary').first().click();
    assert.equal(await page.locator('.pf-to-stats').count(), 0, 'you’re there');
    await page.click('.back-link');
    await page.waitForSelector('.st-game', { state: 'detached' });
    assert.equal(await page.evaluate(() => location.hash), at);
    const most = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    assert.ok(Math.abs((await page.evaluate(() => scrollY)) - Math.min(y, most)) < 2, `${at}: as far down as it was`);
  }
  // Missions: completed, not won or lost. A game you haven't played, and one that isn't there.
  await go(page, '#stats/g-bomb');
  assert.deepEqual(await tiles(page), ['PLAYED 1 last on 21 Dec 2026', 'MISSIONS COMPLETED 3 of 66']);
  assert.equal(await page.locator('.st-table').count(), 0, 'nobody to win against');
  await go(page, '#stats/g-root');
  assert.match(await page.locator('.empty').innerText(), /No games of Root yet/);
  await go(page, '#stats/g-nope');
  assert.match(await page.locator('.empty').innerText(), /No such game/);
  assert.deepEqual(page.errors, []);
});

test('a co-op game and its best score; many people: the five you play with most, then all', async () => {
  await db.query(`insert into public.games (id, name, coop) values ('g-pand', 'Pandemic', true)`);
  await play('r-p1', 'g-pand', '2026-12-26', ['p-ada', 'p-ben'], { won: true });
  await play('r-p2', 'g-pand', '2026-12-27', ['p-ada', 'p-ben'], { won: false });
  await db.query(`update public.plays set coop_score = 31 where id = 'r-p1'`);
  await db.query(`insert into public.people (id, name) values ('p-gus', 'Maximiliane-Alexandra von Hohenstein')`);
  await play('r-m', 'g-azul', '2026-12-27', ['p-ada', 'p-gus', 'p-eli']);
  const page = await as(ada, '?db=test#stats/g-pand');
  await page.waitForSelector('.st-game');
  assert.deepEqual(await tiles(page), ['PLAYED 2 last on 27 Dec 2026', 'WON TOGETHER 1']);
  assert.equal(await page.locator('.pf-together').first().innerText(), 'Ben & you', 'two of you against the game: partners');
  assert.match(flat(await page.locator('.coop-board').innerText()), /50% won · 1 won, 1 lost · best score 31/);
  await go(page, '#stats');
  assert.match((await tiles(page))[1], /^WON 4 and 1 of 2 co-op games$/);
  assert.equal((await table(page, 'Who I play with')).length, 5);
  await page.click('[data-action="stats-all"][data-id="people"]');
  assert.equal((await table(page, 'Who I play with')).length, 6);
  assert.equal(await page.locator('.table-card').evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth)), true, 'a long name wraps, no column cut off');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('My stats: a button next to Edit on each game you’ve played, Remove in the corner; no switch', async () => {
  await db.query(`update public.games set family = 'Tiles' where id in ('g-azul', 'g-wing')`); // the narrowest cards: inside a family's
  const page = await as(ada, '?db=test#mylibrary');
  await page.waitForSelector('.lib-card');
  const card = (game) => page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: game }) });
  const buttons = (game) => card(game).locator('.lib-actions > *').allTextContents();
  assert.deepEqual(await buttons('Azul'), ['Edit', 'My stats', 'Remove']);
  assert.deepEqual(await buttons('Wingspan'), ['Edit', 'Remove'], 'not played yet');
  assert.equal(await page.locator('#lib-stats, .pf-switch, .game-board, .role-stats').count(), 0, 'the rest is on the game’s page');
  for (const game of ['Azul', 'Wingspan']) {
    const [row, edit, remove] = await Promise.all(['.lib-actions', '[data-action="edit-game"]', '[data-action="remove-game"]'].map((sel) => card(game).locator(sel).boundingBox()));
    assert.ok(Math.abs(remove.x + remove.width - (row.x + row.width)) < 1, `${game}: in the right corner`);
    assert.equal(remove.y, edit.y, `${game}: on one line`);
  }
  assert.equal(await overflow(page), 0);
  await card('Azul').locator('.lib-actions a').click();
  await page.waitForSelector('.st-game');
  assert.equal(await page.evaluate(() => location.hash), '#stats/g-azul');
  // A friend's library is as it was: the two of you, head to head.
  await go(page, '#library/p-ben');
  assert.equal(await page.locator('.lib-actions a').count(), 0);
  assert.equal(await card('Azul').locator('.h2h').count(), 1);
  assert.deepEqual(page.errors, []);
});

test('no statistics yet, and none without a login', async () => {
  await db.query(`delete from public.plays`);
  const page = await as(ben, '?db=test#home');
  assert.match(flat(await page.locator('.pf-stats').innerText()), /No games yet/);
  await go(page, '#stats');
  assert.match(await page.locator('.empty').innerText(), /Your statistics start with the first game you play and record/);
  const visitor = await as(null, '?db=test#stats');
  assert.equal(await visitor.locator('.st-games, .stat').count(), 0);
  const local = await openPage(browser, server.url, { path: '?db=off&test=tests/fixtures/sample.json#stats' });
  assert.match(await local.locator('.empty').innerText(), /Sign in to see your statistics/);
  assert.deepEqual([...page.errors, ...visitor.errors, ...local.errors], []);
});

test('Team games: won together and won against each other are counted apart, on the statistics and in a friend’s library', async () => {
  const play = async (id, date, results) => {
    await db.query(`insert into public.plays (id, group_id, game_id, date) values ($1, 'grp-bbbgbb', 'g-pairs', $2)`, [id, date]);
    for (const [person, rank, team] of results) await db.query(`insert into public.results (play_id, person_id, rank, team) values ($1, $2, $3, $4)`, [id, person, rank, team]);
  };
  // With the one already there (won with Ben): against Ben and won, with Ben and lost, with Ben and won.
  await play('r-t1', '2026-12-26', [['p-ada', 1, 'A'], ['p-cleo', 1, 'A'], ['p-ben', 2, 'B'], ['p-dev', 2, 'B']]);
  await play('r-t2', '2026-12-27', [['p-ada', 2, 'A'], ['p-ben', 2, 'A'], ['p-cleo', 1, 'B'], ['p-dev', 1, 'B']]);
  await play('r-t3', '2026-12-28', [['p-ada', 1, 'A'], ['p-ben', 1, 'A'], ['p-cleo', 2, 'B'], ['p-dev', 2, 'B']]);
  const page = await as(ada, '?db=test#stats/g-pairs');
  await page.waitForSelector('.st-cols');
  assert.deepEqual(await page.locator('.st-table th').allTextContents(), ['Player', 'Won together', 'Won against'], 'two teams: what they won is just the rest');
  assert.deepEqual(await table(page, 'Who I play it with'), ['Ben 2 of 3 1 of 1', 'Cleo 1 of 1 2 of 3', 'Dev – 3 of 4']);
  assert.equal(await page.getByText('By number of players').count(), 0, 'always with four: nothing to compare');
  assert.equal(await overflow(page), 0);
  await go(page, '#library/p-ben');
  const box = page.locator('.lib-card', { hasText: 'Pairs Game' }).locator('.h2h');
  await box.waitFor();
  const rows = await box.locator('li').evaluateAll((lis) => lis.map((li) => [...li.querySelectorAll('.gb-name, .gb-num')].map((x) => x.textContent.trim()).join(' ')));
  assert.deepEqual(rows, ['You 1 1', 'Ben 0 0', 'As a team 2 –']);
  assert.match(await box.locator('.gb-foot').textContent(), /^Played together 4× \(3 as a team\) · last on /);
  const name = box.locator('.gb-team .gb-name');
  assert.ok(await name.evaluate((el) => el.scrollWidth <= el.clientWidth), '“As a team” isn’t cut off on a phone');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
  if (process.env.SHOT) await page.locator('.lib-card', { hasText: 'Pairs Game' }).screenshot({ path: process.env.SHOT });
});
