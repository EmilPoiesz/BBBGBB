// The site on the shared database (?db=test), answered by a local database. Leagues: starting one, its running
// season, ending a season (its champion, final standings and game champions), the next season, the league's past
// seasons and all-time standings, reopening a season ended too soon, and who may do what.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, ada, ben, as } from '../helpers/site-db.mjs';
import { go, overflow, recordGame } from '../helpers/site.mjs';

const texts = async (locator) => (await locator.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());

test('a league: its season’s games, ending it crowns the champion, and the next game starts Season 2', async () => {
  const page = await as(ada, '?db=test#tournaments');
  await page.fill('input[name="tourney-name"]', 'Thursdays');
  await page.click('.new-tourney label:has-text("League")');
  for (const id of ['p-ada', 'p-ben', 'p-cleo']) await page.check(`[data-role="new-player"][value="${id}"]`);
  await page.click('#new-tournament-form button.primary');
  await page.waitForTimeout(300);
  await page.locator('.tourney-row', { hasText: 'Thursdays' }).click();
  await page.waitForTimeout(300);
  const league = decodeURIComponent((await page.evaluate(() => location.hash)).replace('#tournament/', ''));
  assert.match(league, /^l-/);
  assert.equal((await page.locator('h1').textContent()).trim(), 'Thursdays');
  assert.equal(await page.locator('.lg-season').textContent(), 'Season 1');
  assert.match(await page.locator('.board-empty').textContent(), /No games yet\. Playing: Ada, Ben & Cleo\./);
  assert.equal(await page.locator('.finish-row').count(), 0, 'nothing to end before its first game');

  // Games count for its season, and you land back on the league.
  await recordGame(page, { tournament: 'Thursdays', game: 'Azul', places: { Ada: 1, Ben: 2, Cleo: 3 } });
  assert.equal(await page.evaluate(() => location.hash), `#tournament/${league}`);
  await recordGame(page, { tournament: 'Thursdays', game: 'Root', places: { Ben: 1, Ada: 2 }, others: ['Cleo'] });
  assert.equal(await page.locator('.standings tbody tr').count(), 3);
  assert.equal(await page.locator('.finish-row button').textContent(), 'End Season 1 & crown the champion');
  assert.match(await page.locator('.finish-row').innerText(), /The next game you record starts Season 2\./);

  // End it: the season's own page, with its champion first and who won each game.
  await page.click('.finish-row button');
  await page.waitForTimeout(500);
  assert.match(page.dialogs.at(-1), /^End Season 1 of Thursdays\? Ben is the champion after 2 games\. The next game you record starts Season 2\.$/);
  const season1 = decodeURIComponent((await page.evaluate(() => location.hash)).replace('#tournament/', ''));
  assert.notEqual(season1, league);
  assert.equal((await page.locator('h1').textContent()).trim(), 'Season 1');
  assert.equal(await page.title(), 'Thursdays · Season 1 · BBBGBB');
  assert.equal(await page.locator('.back-link').textContent(), '‹ Thursdays');
  assert.equal(await page.locator('.standings:not(.champs) tbody tr.is-leader .player-cell').innerText(), 'B\nBen');
  assert.deepEqual(await texts(page.locator('.champs tbody tr')), ['Azul A Ada 1 of 1', 'Root B Ben 1 of 1']);
  assert.equal(await page.locator('.finish-row, [data-action="record-for-tournament"]').count(), 0, 'finished');
  assert.equal(await overflow(page), 0);

  // The league: Season 2 running, Season 1 under Past seasons, Ben's title and the standings over both.
  await page.click('.back-link');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.lg-season').textContent(), 'Season 2');
  assert.match(await page.locator('.board-empty').textContent(), /No games yet/);
  const [row] = await texts(page.locator('.lg-seasons .pf-row'));
  assert.match(row, /^Season 1 Won by Ben · 2 games · .+ ›$/);
  assert.deepEqual(await texts(page.locator('.lg-titles .player-chip')), ['B Ben']);
  assert.equal(await page.locator('.lg-alltime .standings tbody tr').count(), 3);
  await page.click('[data-action="record-for-tournament"]');
  await page.waitForSelector('#record-form');
  const ticked = page.locator('#tournament-picker label.owner-opt:has(input:checked)');
  assert.equal((await texts(ticked))[0].toLowerCase(), 'thursdays season 2', 'a new game counts for Season 2');

  // Season 2: Cleo wins. Ended, its page says how each did against Season 1.
  await recordGame(page, { tournament: 'Thursdays', game: 'Azul', places: { Cleo: 1, Ada: 2, Ben: 3 } });
  await page.click('.finish-row button');
  await page.waitForTimeout(500);
  assert.equal((await page.locator('h1').textContent()).trim(), 'Season 2');
  const cleo = page.locator('.standings:not(.champs) tbody tr', { hasText: 'Cleo' });
  assert.equal(await cleo.locator('.move').textContent(), '▲2', '3rd in Season 1, 1st now');
  assert.equal(await cleo.locator('.move').getAttribute('title'), 'Up 2 since Season 1');
  assert.equal(await cleo.locator('.pts-was').textContent(), 'was 4.00');

  // Ended too soon: Season 3 has no games, so Season 2 can be reopened, and Season 3 goes.
  assert.deepEqual(await page.locator('.tp-manage button').allTextContents(), ['Reopen Season 2', 'Delete Season 2']);
  await page.click('[data-action="reopen-tournament"]');
  await page.waitForTimeout(500);
  assert.match(page.dialogs.at(-1), /^Reopen Season 2\? Season 3 has no games yet, so it goes, and new games count for Season 2 again\.$/);
  assert.equal(await page.evaluate(() => location.hash), `#tournament/${league}`);
  assert.equal(await page.locator('.lg-season').textContent(), 'Season 2');
  assert.equal(await page.locator('.lg-seasons .pf-row').count(), 1);

  // Your page: the league, with your place in its running season.
  await go(page, '#home');
  const rows = await texts(page.locator('.pf-list:visible .pf-row'));
  assert.ok(rows.some((r) => /^Thursdays League · Season 2 · 2nd of 3 · avg 2\.50 ›$/.test(r)), rows.join(' | '));
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('a league’s players see it; only whoever started it, or an admin, ends a season', async () => {
  // The fixture's old season is a league now, from before anyone was noted as starting it: its admin's.
  const mine = await as(ada, '?db=test#tournament/s-season');
  await mine.waitForSelector('.lg-season');
  assert.equal(await mine.locator('.finish-row button').textContent(), 'End Season 1 & crown the champion');
  const theirs = await as(ben, '?db=test#tournament/s-season');
  await theirs.waitForSelector('.lg-season');
  assert.equal(await theirs.locator('.standings tbody tr').count(), 4);
  assert.equal(await theirs.locator('.finish-row').count(), 0, 'not his to end');
  assert.equal(await theirs.locator('[data-action="delete-tournament"]').count(), 0);
  assert.equal(await theirs.locator('[data-action="record-for-tournament"]').count(), 1, 'he records games for it');
  // An old link to its running season opens the league.
  await go(theirs, '#tournament/s-season-s1');
  await theirs.waitForTimeout(200);
  assert.equal((await theirs.locator('h1').textContent()).trim(), 'Season');
  assert.deepEqual([...mine.errors, ...theirs.errors], []);
});

test('a league lists only its players; whoever started it (or an admin) adds, takes out and renames with the pencil', async () => {
  const page = await as(ada, '?db=test#tournament/s-season');
  await page.waitForSelector('.lg-season');
  const players = () => texts(page.locator('.tp-player > span:not(.avatar)'));
  assert.deepEqual(await players(), ['Ada', 'Ben', 'Cleo', 'Dev'], 'only the league’s players');
  assert.equal(await page.locator('.tp-players input[type="checkbox"]').count(), 0);

  // + Add player: one of yours, or someone new.
  await page.click('[data-action="players-add-open"]');
  assert.deepEqual(await texts(page.locator('.tp-add-opt')), ['E Eli +', 'F Fay +']);
  await page.click('.tp-add-opt:has-text("Eli")');
  await page.waitForTimeout(400);
  assert.deepEqual(await players(), ['Ada', 'Ben', 'Cleo', 'Dev', 'Eli']);
  assert.equal(Number((await db.query(`select count(*) n from public.roster where tournament_id = 's-season' and person_id = 'p-eli'`)).rows[0].n), 1);
  await page.fill('#tp-new-player', 'Gus');
  await page.press('#tp-new-player', 'Enter');
  await page.waitForTimeout(500);
  assert.deepEqual(await players(), ['Ada', 'Ben', 'Cleo', 'Dev', 'Eli', 'Gus'], 'someone new, in the league in the same save');
  assert.match((await db.query('select summary from public.changes order by id desc limit 1')).rows[0].summary, /^Add player Gus to Season$/);
  // × takes someone out (asked first).
  await page.click('.tp-player:has-text("Gus") .chip-x');
  await page.waitForTimeout(400);
  assert.equal(page.dialogs.at(-1), 'Take Gus out of Season?');
  assert.deepEqual(await players(), ['Ada', 'Ben', 'Cleo', 'Dev', 'Eli']);
  assert.equal(await overflow(page), 0);

  // The pencil by its name: change it; Escape leaves it as it was.
  await page.click('h1 [data-action="rename-tournament"]');
  await page.fill('#tp-rename input', 'Weekend');
  await page.click('#tp-rename button.primary');
  await page.waitForTimeout(300);
  assert.match(await page.locator('#toast').textContent(), /There’s already one called Weekend\./);
  assert.equal(await page.locator('#tp-rename').count(), 1, 'still open, to fix it');
  await page.fill('#tp-rename input', 'Thursdays');
  await page.click('#tp-rename button.primary');
  await page.waitForTimeout(400);
  assert.equal((await page.locator('h1').textContent()).trim(), 'Thursdays');
  assert.equal((await db.query(`select name from public.tournaments where id = 's-season'`)).rows[0].name, 'Thursdays');
  await page.click('h1 [data-action="rename-tournament"]');
  await page.fill('#tp-rename input', 'Something else');
  await page.press('#tp-rename input', 'Escape');
  await page.waitForTimeout(200);
  assert.equal((await page.locator('h1').textContent()).trim(), 'Thursdays');
  assert.equal(await page.locator('.tp-manage input').count(), 0, 'no name box at the bottom any more');

  // Ben plays in it: he sees its players, but adds, takes out and renames nothing.
  const theirs = await as(ben, '?db=test#tournament/s-season');
  await theirs.waitForSelector('.lg-season');
  assert.equal(await theirs.locator('.tp-player').count(), 5);
  assert.equal(await theirs.locator('[data-action="players-add-open"], .chip-x, h1 [data-action="rename-tournament"]').count(), 0);
  assert.deepEqual([...page.errors, ...theirs.errors], []);
});

test('whoever started a league deletes its games, a season (the next ones move up) and the league', async () => {
  // Ben (not an admin) started a league; Ada recorded its games: two in Season 1 (one also for Weekend), one in Season 2.
  await db.as(ben.id, `insert into public.tournaments (id, group_id, name, kind) values ('l-ben', 'grp-bbbgbb', 'Ben’s league', 'league')`);
  await db.as(ben.id, `insert into public.roster (tournament_id, person_id) values ('l-ben', 'p-ben'), ('l-ben', 'p-ada'), ('l-ben', 'p-cleo')`);
  await db.as(ben.id, `insert into public.tournaments (id, group_id, name, kind, league_id, open) values ('l-ben-1', 'grp-bbbgbb', 'Season 1', 'season', 'l-ben', false)`);
  await db.as(ben.id, `insert into public.tournaments (id, group_id, name, kind, league_id) values ('l-ben-2', 'grp-bbbgbb', 'Season 2', 'season', 'l-ben')`);
  const play = async (id, date, tournaments) => {
    await db.as(ada.id, `insert into public.plays (id, group_id, game_id, date, recorded_by) values ($1, 'grp-bbbgbb', 'g-azul', $2, $3)`, [id, date, ada.id]);
    await db.as(ada.id, `insert into public.results (play_id, person_id, rank) values ($1, 'p-ada', 1), ($1, 'p-ben', 2)`, [id]);
    for (const t of tournaments) await db.as(ada.id, `insert into public.play_tournaments (play_id, tournament_id) values ($1, $2)`, [id, t]);
  };
  await play('r-s1a', '2026-12-01', ['l-ben-1']);
  await play('r-s1b', '2026-12-02', ['l-ben-1', 't-weekend']);
  await play('r-s1c', '2026-12-03', ['l-ben-1']);
  await play('r-s2a', '2026-12-10', ['l-ben-2']);
  const plays = async () => (await db.query(`select id from public.plays where id like 'r-s%' order by id`)).rows.map((r) => r.id);

  const page = await as(ben, '?db=test#tournament/l-ben-1');
  await page.waitForSelector('.tp-games');
  // A game that counts only for his league is his to delete (and edit); one also in Weekend isn't.
  const card = (day) => page.locator('.tp-game', { hasText: new RegExp(`\\b${day} Dec · game`) });
  assert.equal(await card(3).locator('[data-action="delete-result"]').count(), 1);
  assert.equal(await card(2).locator('[data-action="delete-result"]').count(), 0, 'it also counts for Weekend');
  await card(3).locator(':scope > details > summary').click();
  await card(3).locator('[data-action="delete-result"]').click();
  await page.waitForTimeout(400);
  assert.deepEqual(await plays(), ['r-s1a', 'r-s1b', 'r-s2a']);

  // Delete Season 1: its own game goes, the Weekend one stays there, and Season 2 becomes Season 1.
  assert.deepEqual(await page.locator('.tp-manage button').allTextContents(), ['Delete Season 1']);
  await page.click('.tp-manage button');
  await page.waitForTimeout(500);
  assert.equal(
    page.dialogs.at(-1),
    'Delete Season 1 of Ben’s league?\n\n1 game that counts only for Season 1 will be deleted. 1 game that also counts for something else will stay there. The seasons after it move up a number.'
  );
  assert.equal(await page.evaluate(() => location.hash), '#tournament/l-ben');
  assert.deepEqual(await plays(), ['r-s1b', 'r-s2a']);
  assert.deepEqual((await db.query(`select tournament_id from public.play_tournaments where play_id = 'r-s1b'`)).rows, [{ tournament_id: 't-weekend' }]);
  assert.equal(await page.locator('.lg-season').textContent(), 'Season 1');
  assert.equal((await db.query(`select name from public.tournaments where id = 'l-ben-2'`)).rows[0].name, 'Season 1');
  assert.equal(await page.locator('.lg-seasons').count(), 0, 'no past seasons left');

  // The running season can go too: the league goes on with a new, empty one.
  assert.deepEqual(await page.locator('.tp-manage button').allTextContents(), ['Delete Season 1', 'Delete league']);
  await page.click('.tp-manage button:has-text("Delete Season 1")');
  await page.waitForTimeout(500);
  assert.match(page.dialogs.at(-1), /Ben’s league goes on with a new, empty Season 1\.$/);
  assert.deepEqual(await plays(), ['r-s1b']);
  assert.equal(await page.locator('.lg-season').textContent(), 'Season 1');
  assert.match(await page.locator('.board-empty').textContent(), /No games yet/);

  // And the league.
  await page.click('.tp-manage button:has-text("Delete league")');
  await page.waitForTimeout(500);
  assert.equal(page.dialogs.at(-1), 'Delete Ben’s league?');
  assert.equal(await page.evaluate(() => location.hash), '#home');
  assert.equal(Number((await db.query(`select count(*) n from public.tournaments where id like 'l-ben%'`)).rows[0].n), 0);
  assert.deepEqual(page.errors, []);
});
