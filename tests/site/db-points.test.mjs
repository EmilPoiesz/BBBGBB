// The site on the shared database: points in a game that scores them. The places follow, unless someone won another way; how
// many it takes to win; and a recorded game's turn order and edit history.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latest, places, points, record, rules, save, scoring, status, tapPlace } from '../helpers/recording.mjs';
import { answer, gamePage, go, nameTeams, overflow, settled, teamCard, wonOn } from '../helpers/site.mjs';
import { ada, as, ben, db } from '../helpers/site-db.mjs';

test('points: said once on the game; then everyone has a box for theirs, and the places follow, ties too', async () => {
  const page = await as(ada, '?db=test#home');
  await record(page, 'Azul', ['Ben', 'Cleo']);
  assert.equal(await page.locator('.points-in').count(), 0, 'the game doesn’t say so');
  await go(page, '#mylibrary/g-azul');
  await page.click('[data-action="edit-game"]');
  const ways = () => page.locator('#way-list > li:not(.add-row)').evaluateAll((els) => els.map((el) => el.querySelector('input').value));
  await wonOn(page, 'Fewest points');
  assert.deepEqual([await ways(), await page.locator('#way-taps').isVisible()], [['Fewest points'], false], 'on the list, like any other way to win');
  await page.locator('#way-list > .add-row .add-tile').click();
  assert.deepEqual(await page.locator('#way-taps button:visible').allTextContents(), ['The game beats you all'], 'it’s one or the other');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'way-new', 'most likely another way, by its name');
  await page.click('[aria-label="Remove Fewest points"]');
  await wonOn(page, 'Most points');
  assert.deepEqual(await ways(), ['Most points']);
  assert.equal(await overflow(page), 0);
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  assert.deepEqual((await db.query(`select scores_points, low_wins from public.games where id = 'g-azul'`)).rows, [{ scores_points: true, low_wins: false }]);
  await record(page, 'Azul', []); // still with Ben and Cleo
  assert.equal(await page.locator('.points-in').count(), 3);
  assert.match(await status(page), /Type the points of Ada, Ben & Cleo, or pick a place/);
  await points(page, 'Ada').fill('41');
  await points(page, 'Ben').fill('67');
  await points(page, 'Cleo').fill('41');
  assert.deepEqual(await places(page), { Ada: 2, Ben: 1, Cleo: 2 });
  assert.equal(await status(page), 'Ben takes the win!');
  assert.equal(await page.locator('[name="won-by"]').count(), 0, 'on points: nothing to explain');
  assert.equal(await overflow(page), 0);
  await save(page);
  const game = await latest();
  assert.deepEqual([game.results, game.won_by], [{ Ada: [2, 41, null], Ben: [1, 67, null], Cleo: [2, 41, null] }, null]);
  await go(page, '#stats/g-azul');
  assert.match(await page.locator('.stats').innerText(), /BEST POINTS\s+41/i);
  await page.locator('.pf-games details summary').first().click();
  assert.match(await page.locator('.pf-games .result-list').first().innerText(), /Ben\s+67 points/);
  assert.doesNotMatch(await page.locator('.pf-game-more').first().innerText(), /\bFor\b|tournament/, 'for none: nothing about it');
  assert.deepEqual(page.errors, []);
});

test('points are optional: places alone will do, with nothing to explain; a co-op game’s score is a tap away, and there once it was noted', async () => {
  await scoring('g-azul');
  const page = await as(ada, '?db=test#home');
  await record(page, 'Azul', ['Ben', 'Cleo']);
  for (const [name, place] of [['Ada', 2], ['Ben', 1], ['Cleo', 3]]) await tapPlace(page, name, place);
  assert.equal(await status(page), 'Ben takes the win!');
  assert.equal((await page.locator('#points-note').innerText()).trim(), '');
  await tapPlace(page, 'Ada', 1);
  assert.equal(await status(page), 'Ada & Ben share the win!');
  await tapPlace(page, 'Ada', 2);
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [2, null, null], Ben: [1, null, null], Cleo: [3, null, null] });
  // Noted later: the places stay as they were picked.
  await go(page, '#mygames');
  const played = page.locator('.pf-game[data-accent="g-azul"]').first();
  await played.locator('summary').first().click();
  await played.locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  await points(page, 'Ada').fill('40');
  assert.deepEqual(await places(page), { Ada: 2, Ben: 1, Cleo: 3 });
  await save(page);
  assert.deepEqual((await latest()).results.Ada, [2, 40, null]);

  await db.query(`update public.games set coop = true where id = 'g-azul'`);
  await page.reload();
  await record(page, 'Azul', ['Ben']);
  assert.equal(await page.locator('.points-in').count(), 0);
  assert.equal(await page.locator('[name="coop-won"]').count(), 2);
  const score = page.locator('[name="coop-score"]');
  assert.equal(await score.count(), 0);
  await page.click('[data-action="score-open"]');
  assert.deepEqual([await page.evaluate(() => document.activeElement.name), await page.locator('[data-action="score-open"]').count()], ['coop-score', 0]);
  await score.fill('23');
  await page.locator('.coop-seg label', { hasText: 'Won together' }).click();
  assert.equal(await overflow(page), 0);
  await save(page);
  assert.equal(Number((await latest()).coop_score), 23);
  await record(page, 'Azul', ['Ben']);
  assert.equal(await score.count(), 1, 'you note one for this game');
  assert.deepEqual(page.errors, []);
});

test('points: someone who won another way is put 1st by hand, with how; the rest go by their points, and editing keeps it', async () => {
  await scoring('g-azul');
  const page = await as(ada, '?db=test#home');
  await record(page, 'Azul', ['Ben', 'Cleo']);
  for (const [name, n] of [['Ada', '34'], ['Ben', '12'], ['Cleo', '20']]) await points(page, name).fill(n);
  await tapPlace(page, 'Ben', 1);
  assert.deepEqual(await places(page), { Ada: 2, Ben: 1, Cleo: 3 });
  assert.match(await page.locator('#points-note').innerText(), /How did Ben win\?/);
  await page.fill('[name="won-by"]', '4 mermaids');
  await points(page, 'Cleo').fill('36'); // counted again
  assert.deepEqual(await places(page), { Ada: 3, Ben: 1, Cleo: 2 });
  assert.equal(await page.inputValue('[name="won-by"]'), '4 mermaids', 'kept while the points change');
  await save(page);
  const game = await latest();
  assert.deepEqual([game.won_by, game.results], ['4 mermaids', { Ada: [3, 34, null], Ben: [1, 12, null], Cleo: [2, 36, null] }]);
  await go(page, '#stats/g-azul');
  await page.locator('.pf-games details summary').first().click();
  assert.match(await page.locator('.pf-game-more').first().innerText(), /Won by: 4 mermaids/);
  // Editing: as it was, until you go by the points.
  await page.locator('.pf-game-more [data-action="edit-result"]').first().click();
  await page.waitForSelector('#record-form');
  assert.deepEqual(await places(page), { Ada: 3, Ben: 1, Cleo: 2 });
  assert.equal(await page.inputValue('[name="won-by"]'), '4 mermaids');
  await page.click('[data-action="follow-points"]');
  assert.deepEqual(await places(page), { Ada: 2, Ben: 3, Cleo: 1 });
  assert.equal(await page.locator('[name="won-by"]').count(), 0);
  await save(page);
  assert.equal((await db.query('select won_by from public.plays where id = $1', [game.id])).rows[0].won_by, null);
  // Two share it, and one of them has no points.
  await record(page, 'Azul', ['Ben', 'Cleo']);
  await points(page, 'Ada').fill('30');
  await points(page, 'Cleo').fill('22');
  assert.match(await status(page), /Type the points of Ben, or pick a place/);
  for (const name of ['Ben', 'Ada']) await tapPlace(page, name, 1);
  assert.deepEqual(await places(page), { Ada: 1, Ben: 1, Cleo: 3 });
  assert.match(await page.locator('#points-note').innerText(), /How did Ben win\?/, 'Ada won on points');
  assert.deepEqual(page.errors, []);
});

test('a game’s edit history: folded under when it was played, with who changed what; without the database’s history, when it last changed', async () => {
  await scoring('g-azul');
  const page = await as(ada, '?db=test#home');
  await record(page, 'Azul', ['Ben', 'Cleo']);
  for (const [name, place] of [['Ada', 1], ['Ben', 2], ['Cleo', 3]]) await tapPlace(page, name, place);
  await save(page);
  const game = await latest();
  const open = async () => {
    await go(page, '#mygames');
    const card = page.locator('.pf-game', { has: page.locator(`.pl-history[data-id="${game.id}"]`) });
    await card.locator(':scope > details > summary').click();
    await card.locator('.pl-line').click();
    return card.locator('.pl-log');
  };
  let log = await open();
  assert.match(await log.innerText(), /^Recorded by you, [^\n]+$/);
  await page.locator(`[data-action="edit-result"][data-id="${game.id}"]`).click();
  await page.waitForSelector('#record-form');
  await tapPlace(page, 'Ada', 2);
  await tapPlace(page, 'Ben', 1);
  await points(page, 'Ben').fill('0');
  await page.fill('[name="notes"]', 'Counted again');
  await save(page);
  log = await open();
  await log.locator('ul').first().waitFor();
  const text = (await log.innerText()).split('\n').map((t) => t.trim()).filter(Boolean);
  assert.match(text[0], /^Recorded by you, /);
  assert.match(text[1], /^Changed by you, \d{1,2} \w{3} \d{4}, \d{2}:\d{2}$/);
  assert.deepEqual(text.slice(2).sort(), ['Ada: 1st → 2nd', 'Ben: 2nd → 1st', 'Ben’s points: none → 0', 'Notes added']);
  assert.equal(await overflow(page), 0);
  // A database without play_history yet.
  await db.exec('drop function public.play_history(text)');
  await page.reload();
  await page.waitForSelector('.pf-expandable');
  log = await open();
  await page.waitForFunction((id) => document.querySelector(`.pl-history[data-id="${id}"] .pl-log`)?.children.length > 1, game.id);
  assert.match(await log.innerText(), /^Recorded by you, [^\n]+\s+Last changed \d{1,2} \w{3} \d{4}, \d{2}:\d{2}$/);
  assert.deepEqual(page.errors, []);
});

test('turn order is a tap away when you record a game, and there when you noted it the last time; the game itself doesn’t say', async () => {
  const page = await as(ada, '?db=test#home');
  const add = page.locator('[data-action="turns-open"]');
  const grips = page.locator('.row-grip');
  await record(page, 'Wingspan', ['Ben', 'Cleo']);
  assert.deepEqual([await add.textContent(), await grips.count()], ['+ Add turn order', 0]);
  await add.click();
  assert.deepEqual([await add.count(), await grips.count(), await page.evaluate(() => document.activeElement.dataset.action)], [0, 3, 'turns-right']);
  await page.keyboard.press('Enter');
  assert.match(await page.locator('#turn-note').innerText(), /^In turn order: Ada went first\./);
  await page.click('[data-action="turns-clear"]');
  assert.deepEqual([await add.count(), await grips.count()], [1, 0], 'not after all');
  await add.click();
  await page.click('[data-action="turns-right"]');
  assert.equal(await overflow(page), 0);
  for (const [name, place] of [['Ada', 1], ['Ben', 2], ['Cleo', 3]]) await tapPlace(page, name, place);
  await save(page);
  // The next one: it's there. Left alone, it isn't noted, and then it isn't there the time after.
  for (const open of [true, false]) {
    await record(page, 'Wingspan', []);
    assert.deepEqual([await add.count(), await grips.count()], open ? [0, 3] : [1, 0]);
    for (const [name, place] of [['Ada', 1], ['Ben', 2], ['Cleo', 3]]) await tapPlace(page, name, place);
    await save(page);
    assert.equal((await db.query(`select count(turn)::int n from public.results where play_id = $1`, [(await latest()).id])).rows[0].n, 0);
  }
  // Alone against the game, or all together: there is none.
  await record(page, 'Bomb Busters', []);
  assert.equal(await page.locator('#turn-note').innerText(), '');
  // A game that said it has none, from when that was a box to tick: that stays as it is, and its table isn't there.
  const table = page.locator('.role-stats', { hasText: 'By turn order' });
  await go(page, '#stats/g-wing');
  assert.equal(await table.count(), 1);
  await db.query(`update public.games set no_turns = true where id = 'g-wing'`);
  await page.reload();
  await rules(page, 'Wingspan', (r) => r.locator('[name="playTime"]').fill('80'));
  assert.deepEqual((await db.query(`select id, play_time from public.games where no_turns`)).rows, [{ id: 'g-wing', play_time: 80 }]);
  await go(page, '#stats/g-wing');
  await page.waitForSelector('.stats');
  assert.equal(await table.count(), 0);
  assert.deepEqual(page.errors, []);
});

const savedSetup = async (id) => (await db.query(`select setup from public.games where id = $1`, [id])).rows[0].setup;
const toWin = (goal, team) => ({ label: 'Points to win', options: ['Most points', ...(team ? [team] : [])], goal, of: ['Most points', ...(team ? ['Teams'] : [])] });
const note = async (page) => (await page.locator('#points-note').innerText()).replace(/\s+/g, ' ').trim();

test('points needed to win: with nobody there yet you’re asked who won, and how; noted, edited, and with winners and losers too', async () => {
  const page = await as(ada, '?db=test#home');
  page.setDefaultTimeout(5000);
  await rules(page, 'Wingspan', async (r) => {
    await wonOn(page, 'Most points');
    assert.equal(await r.locator('.goals input').isVisible(), true, 'asked when you add it, like what goes with any way to win');
    await r.locator('.goals input').fill('30');
    assert.equal(await r.locator('.points-row .row-has').getAttribute('title'), 'Most points: 30 to win');
    assert.equal(await overflow(page), 0);
  });
  assert.deepEqual(await savedSetup('g-wing'), [toWin(30)]);
  await record(page, 'Wingspan', ['Ben', 'Cleo']);
  assert.equal(await page.locator('.setup-step, .points-goal').count(), 0, 'nothing to pick, and the same for everyone');
  await points(page, 'Ada').fill('28');
  assert.deepEqual([await places(page), await status(page)], [{ Ada: 0, Ben: 0, Cleo: 0 }, 'Type the points of Ben & Cleo, or pick a place.']);
  await points(page, 'Ben').fill('12');
  await points(page, 'Cleo').fill('20');
  assert.equal(await status(page), 'Nobody has the 30 points to win: pick 1st for whoever won.');
  await points(page, 'Cleo').fill('31');
  assert.deepEqual([await places(page), await note(page)], [{ Ada: 2, Ben: 3, Cleo: 1 }, '']);
  await points(page, 'Cleo').fill('20');
  await tapPlace(page, 'Ben', 1);
  assert.deepEqual(await places(page), { Ada: 2, Ben: 1, Cleo: 3 }, 'the others by their points');
  assert.equal(await note(page), 'How did Ben win? (optional)', 'and nothing to go back to');
  await page.fill('[name="won-by"]', 'Time was up');
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [2, 28, null], Ben: [1, 12, null], Cleo: [3, 20, null] });
  // Editing: as it was. Ada had 30 after all.
  await go(page, '#mygames');
  await page.locator('.pf-game[data-accent="g-wing"] summary').first().click();
  await page.locator('.pf-game[data-accent="g-wing"] [data-action="edit-result"]').first().click();
  await page.waitForSelector('#record-form');
  assert.deepEqual([await places(page), await page.inputValue('[name="won-by"]')], [{ Ada: 2, Ben: 1, Cleo: 3 }, 'Time was up']);
  await points(page, 'Ada').fill('30');
  await page.click('[data-action="follow-points"]');
  assert.deepEqual(await places(page), { Ada: 1, Ben: 3, Cleo: 2 });
  await save(page);
  // Winners and losers: the same, to tick.
  await rules(page, 'Wingspan', () => answer(page, 'Winners and losers'));
  await record(page, 'Wingspan', []);
  for (const [name, n] of [['Ada', 10], ['Ben', 12], ['Cleo', 11]]) await points(page, name).fill(String(n));
  assert.equal(await status(page), 'Nobody has the 30 points to win: tap who won.');
  await points(page, 'Ben').fill('33');
  assert.equal(await status(page), 'Ben takes the win!');
  assert.deepEqual(page.errors, []);
});

/** The numbers under Most points, as { who: number }; '' is everyone. */
const goals = (page) => page.locator('#way-list .goals label').evaluateAll((all) => Object.fromEntries(all.map((el) => [el.querySelector('span')?.textContent ?? '', el.querySelector('input').value])));

test('points needed to win, by how many play: a number for each, or the same as with fewer; with who’s at the table, and back to one for all', async () => {
  await db.query(`update public.games set min_players = 2, max_players = 4 where id = 'g-wing'`);
  const page = await as(ada, '?db=test#home');
  page.setDefaultTimeout(5000);
  const shown = () => page.locator('#way-list .goals input').evaluateAll((all) => all.map((el) => el.value || `(${el.placeholder})`));
  const box = (n) => page.locator('#way-list .goals input').nth(n);
  const mark = () => page.locator('.points-row .row-has').getAttribute('title');
  const change = () => page.click('[data-action="goals-by-count"]');
  await rules(page, 'Wingspan', async (r) => {
    await wonOn(page, 'Most points');
    await box(0).fill('40');
    await change();
    assert.deepEqual([await goals(page), await shown()], [{ '2 players': '40', '3 players': '', '4 players': '' }, ['40', '(40)', '(40)']], 'for as many as can play, from the number that’s there');
    await page.keyboard.type('35'); // you’re in the next one
    assert.deepEqual([await shown(), await mark()], [['40', '35', '(35)'], 'Most points: 40 with 2 players, 35 with 3–4']);
    await box(2).fill('30');
    assert.equal(await mark(), 'Most points: 40 with 2 players, 35 with 3, 30 with 4');
    await r.locator('[name="maxPlayers"]').fill('20');
    assert.deepEqual([Object.keys(await goals(page)).slice(-2), (await shown()).slice(2, 5)], [['10 players', '11+ players'], ['30', '(30)', '(30)']], 'ten will do');
    assert.equal(await overflow(page), 0);
    await r.locator('[name="maxPlayers"]').fill('');
    assert.deepEqual([Object.keys(await goals(page)), await mark()], [['2 players', '3 players', '4+ players'], 'Most points: 40 with 2 players, 35 with 3, 30 with 4 or more']);
    await r.locator('[name="maxPlayers"]').fill('3');
    assert.deepEqual(await shown(), ['40', '35', '30'], 'one that’s filled in stays');
    await r.locator('[name="maxPlayers"]').fill('4');
  });
  const three = { 2: 40, 3: 35, 4: 30 };
  assert.deepEqual(await savedSetup('g-wing'), [toWin(three)]);
  await record(page, 'Wingspan', ['Ben', 'Cleo']);
  for (const [name, n] of [['Ada', 33], ['Ben', 21], ['Cleo', 28]]) await points(page, name).fill(String(n));
  assert.equal(await status(page), 'Nobody has the 35 points to win with 3 players: pick 1st for whoever won.');
  await points(page, 'Ben').fill('35');
  assert.deepEqual(await places(page), { Ada: 2, Ben: 1, Cleo: 3 });
  await save(page);
  await go(page, '#mygames'); // and back in the form, those places are from the points
  await page.locator('.pf-game[data-accent="g-wing"] summary').first().click();
  await page.locator('.pf-game[data-accent="g-wing"] [data-action="edit-result"]').first().click();
  await page.waitForSelector('#record-form');
  await points(page, 'Ada').fill('36');
  assert.deepEqual(await places(page), { Ada: 1, Ben: 2, Cleo: 3 });
  await save(page);
  // An expansion for more players: one more to fill in. The same for the last two, and then for all.
  await db.query(`update public.games set boxes = '[{"id": "x-more", "name": "More birds", "players": 5}]' where id = 'g-wing'`);
  await page.reload();
  await rules(page, 'Wingspan', async () => {
    await page.locator('.points-row input').first().click();
    assert.deepEqual(await shown(), ['40', '35', '30', '(30)']);
    await box(2).fill('35');
  });
  assert.deepEqual(await savedSetup('g-wing'), [toWin({ 2: 40, 3: 35 })]);
  await rules(page, 'Wingspan', async () => {
    await page.locator('.points-row input').first().click();
    assert.deepEqual(await shown(), ['40', '35', '(35)', '(35)']);
    await change();
    assert.deepEqual(await goals(page), { '': '40' });
    await page.locator('.points-row .row-has[title="Most points: 40 to win"]').waitFor();
    await change();
    assert.deepEqual(await shown(), ['40', '35', '(35)', '(35)'], 'nothing’s lost');
    await box(1).fill('');
  });
  assert.deepEqual(await savedSetup('g-wing'), [toWin(40)], 'the same for all after all');
  assert.deepEqual(page.errors, []);
});

test('points needed to win in a game others have too: another number goes to a vote; with the fewest points there’s none', async () => {
  await db.query(`update public.games set setup = $1, scores_points = true where id = 'g-root'`, [JSON.stringify([toWin(30)])]);
  for (const who of [ada, ben]) await db.value(who.id, `select public.own_game('g-root')`);
  const page = await as(ben, '?db=test#mylibrary');
  page.setDefaultTimeout(5000);
  await (await gamePage(page, 'g-root')).locator('[data-action="edit-game"]').click();
  await page.locator('.points-row input').first().click();
  assert.deepEqual(await goals(page), { '': '30' });
  assert.equal(await page.locator('#vote-note').isVisible(), false);
  await page.locator('.goals input').fill('25');
  await page.locator('#vote-note').waitFor();
  assert.equal((await page.locator('#vote-note').innerText()).replace(/\s+/g, ' ').trim(), 'Goes to a vote: Ways to win − Most points (30 to win) + Most points (25 to win)');
  await db.query(`update public.games set min_players = 2, max_players = 4 where id = 'g-root'`);
  await page.click('[data-action="goals-by-count"]');
  await page.locator('.goals input').nth(1).fill('20');
  assert.match((await page.locator('#vote-note').innerText()).replace(/\s+/g, ' '), /− Most points \(30 to win\) \+ Most points \(25 with 2 players, 20 with 3.*\)/);
  await page.click('[aria-label="Remove Most points"]');
  await wonOn(page, 'Fewest points');
  assert.equal(await page.locator('.goals').count(), 0);
  await page.click('[aria-label="Remove Fewest points"]');
  await wonOn(page, 'Most points');
  assert.deepEqual(await goals(page), { '': '' }, 'a new one starts empty');
  assert.deepEqual(page.errors, []);
});

test('points for one team only: one of its ways to win, on its card; only that one has a box for them, and nobody has the most', async () => {
  const page = await as(ada, '?db=test#home');
  page.setDefaultTimeout(5000);
  const wing = async () => (await db.query(`select scores_points, setup from public.games where id = 'g-wing'`)).rows[0];
  const forAll = () => page.locator('#way-list > li[data-row]:visible > .row-line > input').evaluateAll((all) => all.map((el) => el.value));
  const needs = (way, team) => ({ label: 'Requires', options: [way, team], needs: true, of: [way, 'Teams'] });
  const way = (label) => ({ label, options: [], win: {} });
  await rules(page, 'Wingspan', async (r) => {
    await answer(page, 'In teams');
    await nameTeams(page, 'Free Peoples', 'Shadow');
    await teamCard(page, 0).locator('[data-action="team-goal"]').click();
    await page.keyboard.type('4');
    await teamCard(page, 1).locator('[data-action="team-add"][data-part="way-list"]').click();
    await page.keyboard.type('Corruption');
    await page.keyboard.press('Enter');
    assert.deepEqual(await forAll(), [], 'not for every team');
    await page.locator('#way-list > .add-row .add-tile').click();
    assert.equal(await page.locator('#way-taps [data-action="way-points"]:visible').count(), 2, 'that’s still there to choose');
    // It's under the team's ways to win, and can be in a restriction like the others.
    assert.equal(await teamCard(page, 0).locator('[data-part="way-list"] .team-goal').isVisible(), true);
    await teamCard(page, 1).locator('.way-choice [data-action="row-restriction"]').click();
    assert.ok((await r.locator('.team-card .restriction-that option').allTextContents()).includes('Points'));
    await teamCard(page, 1).locator('.restriction [data-action="remove-restriction"]').click();
    // Most points as well, and not after all: the team's stays.
    await wonOn(page, 'Most points');
    assert.deepEqual(await forAll(), ['Most points']);
    await page.click('[aria-label="Remove Most points"]');
    assert.deepEqual([await forAll(), await teamCard(page, 0).locator('.team-goal input').inputValue()], [[], '4']);
    assert.equal(await overflow(page), 0);
  });
  const saved = { scores_points: null, setup: [way('Corruption'), needs('Corruption', 'Shadow'), toWin(4, 'Free Peoples')] };
  assert.deepEqual(await wing(), saved);
  await rules(page, 'Wingspan', async () => assert.deepEqual(await forAll(), []));
  assert.deepEqual(await wing(), saved, 'looked at: the same');
  await record(page, 'Wingspan', ['Ben']);
  await tapPlace(page, 'Ada', 'Free Peoples');
  const team = (name) => page.locator(`.team-row[data-team="${name}"]`);
  assert.deepEqual([await page.locator('.points-in').count(), await team('Free Peoples').locator('.points-goal').textContent()], [1, 'of 4']);
  assert.equal(await team('Shadow').locator('.aim-link').textContent(), 'Won with Corruption?');
  await team('Free Peoples').locator('.points-in').fill('3');
  assert.equal(await status(page), 'No team has the 4 points to win: tap the one that won.');
  await team('Free Peoples').locator('.points-in').fill('4');
  assert.equal(await status(page), 'The win goes to Free Peoples: Ada!', 'nothing to fill in for the other');
  await team('Free Peoples').locator('.points-in').fill('2');
  await team('Shadow').locator('.aim-link').click();
  assert.deepEqual([await status(page), await note(page)], ['The win goes to Shadow: Ben!', '']);
  assert.equal(await overflow(page), 0);
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [2, 2, 'Free Peoples'], Ben: [1, null, 'Shadow'] });
  await go(page, '#mygames');
  const played = page.locator('.pf-game', { hasText: 'Wingspan' }).first();
  await played.locator('summary').first().click();
  await played.locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  assert.deepEqual([await status(page), await page.locator('.points-in').count()], ['The win goes to Shadow: Ben!', 1]);
  // Both have a number, as it was saved before this: "Most points" says nothing then, so it isn't there.
  await db.query(`update public.games set scores_points = true, setup = $1 where id = 'g-wing'`, [JSON.stringify([toWin(4, 'Free Peoples'), toWin(10, 'Shadow')])]);
  await page.reload();
  await rules(page, 'Wingspan', async () => assert.deepEqual(await forAll(), []));
  assert.deepEqual(await wing(), { scores_points: true, setup: [toWin(4, 'Free Peoples'), toWin(10, 'Shadow')] }, 'the same again');
  await record(page, 'Wingspan', ['Ben']);
  await tapPlace(page, 'Ada', 'Free Peoples');
  await team('Free Peoples').locator('.points-in').fill('4');
  assert.equal(await status(page), 'The win goes to Free Peoples: Ada!', 'before the other’s are in');
  await team('Shadow').locator('.points-in').fill('10');
  assert.equal(await status(page), 'Free Peoples & Shadow both have the points to win: tap the one that won.');
  await team('Shadow').locator('.win-opt').click();
  assert.deepEqual([await status(page), await note(page)], ['The win goes to Shadow: Ben!', '']);
  // No number for a team any more: no points.
  await rules(page, 'Wingspan', async () => {
    for (const i of [0, 1]) await teamCard(page, i).locator('[data-action="remove-team-goal"]').click();
    await settled(page);
    assert.equal(await page.locator('.team-goal:visible').count(), 0);
  });
  assert.deepEqual(await wing(), { scores_points: null, setup: [] });
  assert.deepEqual(page.errors, []);
});

test('points needed to win, for each team its own: the one that has them won, also with fewer; by the team’s name, whatever that becomes', async () => {
  const page = await as(ada, '?db=test#home');
  page.setDefaultTimeout(5000);
  await rules(page, 'Wingspan', async (r) => {
    await wonOn(page, 'Most points');
    await r.locator('.goals input').fill('7');
    await answer(page, 'In teams');
    assert.deepEqual(await goals(page), { '': '7' }, 'teams without a name: the same for all');
    await nameTeams(page, 'Shadow', 'Free Peoples');
    await teamCard(page, 0).locator('[data-action="team-goal"]').click();
    assert.equal(await page.evaluate(() => document.activeElement.placeholder), '7', 'what it is for every team');
    await page.keyboard.type('10');
    await teamCard(page, 1).locator('[data-action="team-goal"]').click();
    await page.keyboard.type('4');
    await teamCard(page, 0).locator('.team-name').click();
    assert.deepEqual([await goals(page), await teamCard(page, 1).locator('.team-goal').isVisible()], [{ '': '7' }, true]);
    assert.equal(await overflow(page), 0);
  });
  // A team with its own has that; 7 is for any other.
  assert.deepEqual(await savedSetup('g-wing'), [toWin(7), toWin(10, 'Shadow'), toWin(4, 'Free Peoples')]);
  await rules(page, 'Wingspan', async (r) => {
    await r.locator('.points-row input').first().click();
    await r.locator('.goals input').fill('');
  });
  assert.deepEqual(await savedSetup('g-wing'), [toWin(10, 'Shadow'), toWin(4, 'Free Peoples')]);
  await record(page, 'Wingspan', ['Ben']);
  await tapPlace(page, 'Ada', 'Free Peoples');
  await tapPlace(page, 'Ben', 'Shadow');
  const team = (name) => page.locator(`.team-row[data-team="${name}"]`);
  assert.deepEqual(await page.locator('.points-goal').allTextContents(), ['of 10', 'of 4']);
  await team('Shadow').locator('.points-in').fill('6');
  await team('Free Peoples').locator('.points-in').fill('4');
  assert.equal(await status(page), 'The win goes to Free Peoples: Ada!');
  await team('Free Peoples').locator('.points-in').fill('3');
  assert.equal(await status(page), 'No team has the points to win: tap the one that won.');
  await team('Shadow').locator('.win-opt').click();
  assert.deepEqual([await status(page), await note(page)], ['The win goes to Shadow: Ben!', 'How did Shadow win? (optional)']);
  assert.equal(await overflow(page), 0);
  await team('Free Peoples').locator('.points-in').fill('4');
  await page.click('[data-action="follow-points"]');
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [1, 4, 'Free Peoples'], Ben: [2, 6, 'Shadow'] });
  await rules(page, 'Wingspan', () => nameTeams(page, 'Shadow', 'Fellowship'));
  assert.deepEqual(await savedSetup('g-wing'), [toWin(10, 'Shadow'), toWin(4, 'Fellowship')]);
  await rules(page, 'Wingspan', () => answer(page, 'Everyone for themselves'));
  assert.deepEqual(await savedSetup('g-wing'), [], 'no teams, no numbers of theirs');
  assert.deepEqual(page.errors, []);
});
