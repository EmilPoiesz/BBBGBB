// The site on the shared database: points in a game that scores them (the places follow, unless someone won another way), games
// in teams, and games that can beat everyone. (Shared setup: helpers/site-db.mjs.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPlayer, answer, countFor, fillNew, gamePage, go, overflow, skipSetup, takeOut, wonOn } from '../helpers/site.mjs';
import { db, ada, ben, as } from '../helpers/site-db.mjs';

const row = (page, name) => page.locator('#place-grid .place-row', { hasText: name });
const points = (page, name) => row(page, name).locator('.points-in');
const tapPlace = (page, name, place) => row(page, name).locator(`label.place-opt:has(input[value="${place}"])`).click();
const status = (page) => page.locator('#place-status').textContent();
/** Everyone's place as the form shows it: { Ada: 2 }. */
const places = (page) =>
  page.locator('#place-grid .place-row').evaluateAll((rows) =>
    Object.fromEntries(rows.map((r) => [r.querySelector('.player-cell > span:last-child').textContent, Number(r.querySelector('.place-opt input:checked')?.value ?? 0)]))
  );
/** Ada's record form, for a game of no tournament with these players. */
async function record(page, game, others) {
  await go(page, '#record');
  await page.selectOption('#record-game', { label: game });
  await addPlayer(page, ...others); // with whoever is still in from the game before
  await skipSetup(page);
}
async function save(page) {
  await page.click('#record-form button[type=submit]');
  await page.waitForFunction(() => !location.hash.startsWith('#record'));
}
const latest = async () => {
  const play = (await db.query('select * from public.plays order by created_at desc limit 1')).rows[0];
  const results = (await db.query(`select p.name, r.rank, r.score::float score, r.team from public.results r join public.people p on p.id = r.person_id where play_id = $1 order by p.name`, [play.id])).rows;
  return { ...play, results: Object.fromEntries(results.map((r) => [r.name, [r.rank, r.score, r.team]])) };
};
/** Change how a game is played and won, in its form. (Wingspan is Ada's and Dev's; Dev hasn't joined, so it's hers to change.) */
async function rules(page, game, fill) {
  await go(page, '#mylibrary');
  await (await gamePage(page, { Azul: 'g-azul', Wingspan: 'g-wing' }[game])).locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-page:not([hidden])');
  await fill(page.locator('#game-form'));
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
}

/** Say that a game scores points, before the site loads. */
const scoring = (...ids) => db.query('update public.games set scores_points = true where id = any ($1)', [ids]);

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

test('winners and losers: said on the game; then you tick who won, one or more, and nobody else has a place', async () => {
  const page = await as(ada, '?db=test#home');
  await rules(page, 'Wingspan', () => answer(page, 'Winners and losers'));
  assert.match(await page.locator('.lib-card[data-accent="g-wing"] .chips').first().innerText(), /Winners and losers/);
  await record(page, 'Wingspan', ['Ben', 'Cleo', 'Dev']);
  const won = (name) => row(page, name).locator('label.place-opt');
  assert.deepEqual([await page.locator('#places-legend').textContent(), await won('Ada').allInnerTexts(), await status(page)], ['Who won', ['Won'], 'Tap who won: one, or more.']);
  await won('Cleo').click();
  await won('Ben').click();
  assert.equal(await status(page), 'Ben & Cleo share the win!');
  await won('Cleo').click();
  assert.equal(await status(page), 'Ben takes the win!', 'ticked off again');
  // On a phone it's beside the name.
  await page.setViewportSize({ width: 390, height: 800 });
  const [name, tick] = [await row(page, 'Ada').locator('.player-cell').boundingBox(), await won('Ada').boundingBox()];
  assert.ok(Math.abs(name.y + name.height / 2 - tick.y - tick.height / 2) < 3, 'on the same line');
  assert.equal(await overflow(page), 0);
  await save(page);
  const game = await latest();
  assert.deepEqual([game.results, game.winner_only], [{ Ada: [2, null, null], Ben: [1, null, null], Cleo: [2, null, null], Dev: [2, null, null] }, true]);
  // A game recorded with places, before the game said so: who won is ticked.
  await record(page, 'Azul', []);
  for (const [n, place] of [['Ada', 2], ['Ben', 3], ['Cleo', 1], ['Dev', 4]]) await tapPlace(page, n, place);
  await save(page);
  await rules(page, 'Azul', () => answer(page, 'Winners and losers'));
  await go(page, '#mygames');
  const played = page.locator('.pf-game[data-accent="g-azul"]').first();
  await played.locator('summary').first().click();
  await played.locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  assert.equal(await status(page), 'Cleo takes the win!');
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
  assert.deepEqual(page.errors, []);
});

test('points: a coalition shares the win, and whoever has no points gets a place by hand', async () => {
  await scoring('g-root');
  const page = await as(ada, '?db=test#home');
  await record(page, 'Root', ['Ben', 'Cleo']);
  await points(page, 'Ada').fill('30');
  await points(page, 'Cleo').fill('22');
  assert.match(await status(page), /Type the points of Ben, or pick a place/);
  await tapPlace(page, 'Ben', 1);
  assert.deepEqual(await places(page), { Ada: 2, Ben: 1, Cleo: 3 }, 'dominance: Ben alone');
  await tapPlace(page, 'Ada', 1);
  assert.deepEqual(await places(page), { Ada: 1, Ben: 1, Cleo: 3 }, 'a coalition: both');
  assert.match(await page.locator('#points-note').innerText(), /How did Ben win\?/, 'Ada won on points');
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [1, 30, null], Ben: [1, null, null], Cleo: [3, 22, null] });
});

test('points: in a team game they’re the team’s; where the lowest win, and there are only winners and losers, the winner follows too', async () => {
  await scoring('g-pairs');
  const page = await as(ada, '?db=test#home');
  await record(page, 'Pairs Game', ['Ben', 'Cleo', 'Dev']);
  for (const [name, team] of [['Ada', 'A'], ['Ben', 'B'], ['Cleo', 'B'], ['Dev', 'A']]) await tapPlace(page, name, team);
  assert.equal(await page.locator('#place-grid .points-in').count(), 0);
  await page.locator('.team-row[data-team="A"] .points-in').fill('8');
  await page.locator('.team-row[data-team="B"] .points-in').fill('10');
  assert.equal(await status(page), 'Team B wins: Ben & Cleo!');
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [2, 8, 'A'], Ben: [1, 10, 'B'], Cleo: [1, 10, 'B'], Dev: [2, 8, 'A'] });
  await rules(page, 'Wingspan', async () => {
    await wonOn(page, 'Fewest points');
    await answer(page, 'Winners and losers');
  });
  await record(page, 'Wingspan', []); // still with Ben, Cleo and Dev
  for (const [name, n] of [['Ada', '9'], ['Ben', '4'], ['Cleo', '7']]) await points(page, name).fill(n);
  assert.match(await status(page), /Type everyone’s points, or tap who won/);
  await points(page, 'Dev').fill('11');
  assert.equal(await status(page), 'Ben takes the win!');
  assert.deepEqual(page.errors, []);
});

test('teams that are always the same: any number in each, one of them wins; your statistics say how you do as each, and renaming one follows', async () => {
  const page = await as(ada, '?db=test#home');
  const problem = async () => {
    await page.click('#game-save');
    return page.locator('#game-error').textContent();
  };
  await rules(page, 'Wingspan', async (r) => {
    assert.equal(await r.locator('#team-list').isVisible(), false, 'only for a game in teams');
    await answer(page, 'In teams');
    await answer(page, 'Winners and losers');
    await fillNew(r.locator('#team-new'), 'Mr. X');
    assert.equal(await problem(), 'Who does Mr. X play against? Add the other team, or leave the names out.', '(“Add” needn’t be tapped)');
    await page.keyboard.press('Enter');
    await r.locator('#team-new').press('Enter');
    await fillNew(r.locator('#team-new'), 'B');
    await r.locator('#team-new').press('Enter');
    assert.equal(await problem(), 'Give the teams names longer than one letter.', 'that’s what one without a name is called');
    const second = r.locator('#team-list > li:not(.add-row) input').nth(1);
    await second.fill('mr. x');
    assert.equal(await problem(), 'There are two teams called “mr. x”.');
    await second.fill('Detectives');
    assert.equal(await overflow(page), 0);
  });
  assert.match(await page.locator('.lib-card[data-accent="g-wing"] .chips').first().innerText(), /Mr\. X vs Detectives/);
  await record(page, 'Wingspan', ['Ben', 'Cleo', 'Dev']);
  await tapPlace(page, 'Ada', 'Mr. X');
  assert.equal(await page.locator('#team-count input').count(), 0, 'how many teams is known');
  assert.match(await status(page), /Put Ben, Cleo & Dev in a team/);
  for (const name of ['Ben', 'Cleo', 'Dev']) await tapPlace(page, name, 'Detectives');
  const won = (side) => page.locator(`.team-row[data-team="${side}"] label.place-opt`);
  await won('Detectives').click();
  await won('Mr. X').click();
  assert.equal(await status(page), 'The win goes to Mr. X: Ada!', 'one of the two');
  assert.equal(await overflow(page), 0);
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [1, null, 'Mr. X'], Ben: [2, null, 'Detectives'], Cleo: [2, null, 'Detectives'], Dev: [2, null, 'Detectives'] });
  await go(page, '#stats/g-wing');
  const byTeam = page.locator('.role-stats', { hasText: 'By team' });
  await byTeam.locator('summary').click();
  assert.match(await byTeam.innerText(), /Mr\. X\s+1 of 1\s+1 of 1\s+Detectives\s+0 of 1\s+–/);
  await rules(page, 'Wingspan', (r) => r.locator('#team-list input').first().fill('Mister X'));
  assert.equal((await latest()).results.Ada[2], 'Mister X');
  // Without names it's still played in teams; and a third one is a team like the others.
  await rules(page, 'Wingspan', async (r) => {
    for (const _ of [1, 2]) await r.locator('#team-list .icon-btn').first().click();
    await answer(page, '1st, 2nd, 3rd…');
  });
  const how = async () => (await db.query(`select team_size, sides, winner_only from public.games where id = 'g-wing'`)).rows[0];
  assert.deepEqual([(await how()).team_size > 0, (await how()).sides, (await how()).winner_only], [true, null, false]);
  assert.match(await page.locator('.lib-card[data-accent="g-wing"] .chips').first().innerText(), /In teams/);
  await rules(page, 'Wingspan', async (r) => {
    await fillNew(r.locator('#team-new'), 'Villagers');
    for (const name of ['Werewolves', 'Loners']) {
      await r.locator('#team-new').press('Enter');
      await page.keyboard.type(name);
    }
  });
  assert.deepEqual((await how()).sides, ['Villagers', 'Werewolves', 'Loners']);
  await record(page, 'Wingspan', []);
  for (const [name, team] of [['Ada', 'Villagers'], ['Ben', 'Werewolves'], ['Cleo', 'Villagers'], ['Dev', 'Loners']]) await tapPlace(page, name, team);
  assert.equal(await status(page), 'Pick a place for Villagers, Werewolves & Loners.');
  for (const [i, team] of ['Loners', 'Villagers', 'Werewolves'].entries()) await page.locator(`.team-row[data-team="${team}"] label.place-opt`).nth(i).click();
  assert.equal(await status(page), 'The win goes to Loners: Dev!');
  assert.equal(await overflow(page), 0);
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [2, null, 'Villagers'], Ben: [3, null, 'Werewolves'], Cleo: [2, null, 'Villagers'], Dev: [1, null, 'Loners'] });
  assert.deepEqual(page.errors, []);
});

test('in teams: you say how many when you record it, as many as last time for a start; with two you tap the one that won', async () => {
  const page = await as(ada, '?db=test#home');
  await rules(page, 'Wingspan', () => answer(page, 'In teams'));
  await record(page, 'Wingspan', ['Ben', 'Cleo', 'Dev']);
  const counts = () => page.locator('#team-count input').evaluateAll((els) => els.map((el) => `${el.value}${el.checked ? '*' : ''}`).join(' '));
  const teams = () => row(page, 'Ada').locator('label.place-opt').allInnerTexts();
  const won = (team) => page.locator(`.team-row[data-team="${team}"] label.place-opt`);
  assert.deepEqual([await counts(), await teams()], ['2* 3', ['A', 'B']]);
  for (const [name, team] of [['Ada', 'A'], ['Ben', 'B'], ['Cleo', 'B'], ['Dev', 'B']]) await tapPlace(page, name, team); // one against three
  assert.equal(await status(page), 'Tap the team that won.');
  await won('A').click();
  assert.equal(await status(page), 'Team A wins: Ada!');
  await won('B').click();
  assert.equal(await status(page), 'Teams A & B share the win: Ada, Ben, Cleo & Dev!', 'places are noted, so it can be a tie');
  // Three: then each has a place.
  await page.locator('#team-count label', { hasText: '3' }).click();
  assert.deepEqual([await counts(), await teams(), await page.evaluate(() => document.activeElement.value)], ['2 3*', ['A', 'B', 'C'], '3']);
  await tapPlace(page, 'Dev', 'C');
  for (const [i, team] of ['C', 'A', 'B'].entries()) await page.locator(`.team-row[data-team="${team}"] label.place-opt`).nth(i).click();
  assert.equal(await status(page), 'Team C wins: Dev!');
  assert.equal(await overflow(page), 0);
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [2, null, 'A'], Ben: [3, null, 'B'], Cleo: [3, null, 'B'], Dev: [1, null, 'C'] });
  // Next time it starts with that; fewer players, fewer teams.
  await record(page, 'Wingspan', []);
  assert.equal(await counts(), '2 3*');
  await takeOut(page, 'Dev');
  assert.deepEqual([await counts(), await teams()], ['', ['A', 'B']], 'nothing to ask');
  // And the one that's recorded opens as it was.
  await go(page, '#mygames');
  const played = page.locator('.pf-game', { hasText: 'Wingspan' }).first();
  await played.locator('summary').first().click();
  await played.locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  assert.deepEqual([await counts(), await status(page)], ['2 3*', 'Team C wins: Dev!']);
  await page.locator('#team-count label', { hasText: '2' }).click();
  assert.equal(await status(page), 'Put Dev in a team.');
  await tapPlace(page, 'Dev', 'A');
  assert.equal(await status(page), 'Tap the team that won.');
  await won('A').click();
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [1, null, 'A'], Ben: [2, null, 'B'], Cleo: [2, null, 'B'], Dev: [1, null, 'A'] });
  // Winners and losers: one of the two.
  await rules(page, 'Wingspan', () => answer(page, 'Winners and losers'));
  await record(page, 'Wingspan', ['Dev']);
  for (const [name, team] of [['Ada', 'A'], ['Ben', 'B'], ['Cleo', 'B'], ['Dev', 'A']]) await tapPlace(page, name, team);
  await won('A').click();
  await won('B').click();
  assert.equal(await status(page), 'Team B wins: Ben & Cleo!');
  assert.deepEqual(page.errors, []);
});

test('how it’s played and won: only what applies is there; the rest stays as it was', async () => {
  await db.query(`update public.games set scores_points = true, low_wins = true, winner_only = true, can_lose = true where id = 'g-wing'`);
  const how = async () => (await db.query(`select coop, team_size, sides, scores_points, low_wins, winner_only, can_lose, no_turns from public.games where id = 'g-wing'`)).rows[0];
  const before = await how();
  const page = await as(ada, '?db=test#home');
  const asked = () => page.locator('.form-part').nth(1).locator(':scope > .ask:visible').evaluateAll((els) => els.map((el) => el.querySelector('.exp-label').textContent.trim()));
  const ways = () => page.locator('#way-list > li:not(.add-row)').evaluateAll((els) => els.map((el) => el.querySelector('input').value));
  const chosen = () => page.locator('.form-part').nth(1).locator('.owner-opt:visible:has(input:checked)').allInnerTexts();
  await rules(page, 'Wingspan', async () => {
    assert.deepEqual(await asked(), ['Who plays against whom', 'How it ends', 'Ways to win']);
    assert.deepEqual(await ways(), ['Fewest points', 'The game beats you all']);
    assert.deepEqual(await chosen(), ['Everyone for themselves', 'Winners and losers']);
    await answer(page, 'In teams');
    assert.deepEqual(await asked(), ['Who plays against whom', 'Team names, if they’re always the same', 'How it ends', 'Ways to win']);
    assert.equal(await page.locator('#way-list > .add-row').isVisible(), true, 'a team can win another way as well');
    await answer(page, 'Cooperative');
    assert.deepEqual([await asked(), await chosen()], [['Who plays against whom', 'How it ends'], ['Cooperative', 'Won or lost']]);
    await answer(page, 'Everyone for themselves');
  });
  assert.deepEqual(await how(), before, 'looked at, and back: the same');
  await rules(page, 'Wingspan', () => answer(page, 'Cooperative'));
  assert.deepEqual(await how(), { ...before, coop: true }, 'what doesn’t apply now is still there for later');
  assert.deepEqual(page.errors, []);
});

test('nobody may win: nobody won, so no places and no leaderboard; in your statistics it’s played, not won', async () => {
  const page = await as(ada, '?db=test#home');
  await record(page, 'Azul', ['Ben']);
  assert.equal(await page.locator('[data-role="nobody-won"]').count(), 0, 'only where the game can win');
  await rules(page, 'Wingspan', () => wonOn(page, 'The game beats you all'));
  await go(page, '#stats');
  const tile = async (label) => (await page.locator('.stat', { hasText: label }).first().locator('.stat-value').innerText()).trim();
  const [played, won] = [Number(await tile('Played')), Number(await tile('Won'))];
  await go(page, '#tournament/t-weekend');
  const board = await page.locator('.standings').first().innerText();
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Wingspan' });
  await addPlayer(page, 'Cleo', 'Dev', 'Eli'); // Ben is still in from the game before
  await countFor(page, 'Weekend');
  await page.locator('[data-role="nobody-won"]').check();
  assert.equal(await status(page), 'Nobody won this time.');
  assert.equal(await page.locator('#place-grid .place-opt').count(), 0);
  await save(page);
  const game = await latest();
  assert.equal(game.nobody_won, true);
  assert.deepEqual(Object.values(game.results).map((r) => r[0]), [null, null, null, null, null]);
  await go(page, '#tournament/t-weekend');
  assert.equal(await page.locator('.standings').first().innerText(), board, 'the leaderboard stays as it was');
  await page.locator('.tp-game', { hasText: 'Wingspan' }).first().locator('summary').first().click();
  assert.match(await page.locator('.tp-game', { hasText: 'Wingspan' }).first().innerText(), /Nobody won/, 'it’s in the tournament’s games');
  await go(page, '#stats');
  assert.deepEqual([Number(await tile('Played')), Number(await tile('Won'))], [played + 1, won]);
  await go(page, '#stats/g-wing');
  await page.locator('.pf-games details summary').first().click();
  assert.match(await page.locator('.pf-game-more').first().innerText(), /Nobody won/);
  // Editing: untick it, and there are places to give.
  await page.locator('.pf-game-more [data-action="edit-result"]').first().click();
  await page.waitForSelector('#record-form');
  assert.equal(await page.locator('[data-role="nobody-won"]').isChecked(), true);
  await page.locator('[data-role="nobody-won"]').uncheck();
  assert.match(await status(page), /Pick a place for/);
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

test('a recorded team game shows its teams: who against whom, and opened a block per team with its players together', async () => {
  await db.query(`update public.games set sides = '{Mr. X,Detectives}', can_lose = true where id = 'g-wing'`);
  const play = async (id, game, date, lost, results) => {
    await db.query(`insert into public.plays (id, group_id, game_id, date, nobody_won) values ($1, 'grp-bbbgbb', $2, $3, $4)`, [id, game, date, lost]);
    for (const [who, rank, team, score, role, turn] of results) {
      await db.query('insert into public.results (play_id, person_id, rank, points, team, score, role, turn) values ($1, $2, $3, $3, $4, $5, $6, $7)', [id, who, rank, team, score ?? null, role ?? null, turn ?? null]);
    }
  };
  await play('r-sides', 'g-wing', '2026-12-26', false, [['p-ben', 1, 'Mr. X'], ['p-dev', 2, 'Detectives'], ['p-ada', 2, 'Detectives'], ['p-cleo', 2, 'Detectives']]);
  await play('r-lost', 'g-wing', '2026-12-25', true, [['p-ada', null, 'Mr. X'], ['p-cleo', null, 'Detectives'], ['p-ben', null, 'Detectives']]);
  await play('r-pairs', 'g-pairs', '2026-12-24', false, [['p-cleo', 1, 'B', 41, 'Eyrie', 2], ['p-dev', 1, 'B', 41, null, 4], ['p-ada', 2, 'A', 38, 'Cats', 1], ['p-ben', 2, 'A', 38, null, 3]]);
  const page = await as(ada, '?db=test#mygames');
  const flat = (t) => t.replace(/\s+/g, ' ').trim();
  const opened = async (date) => {
    const card = page.locator('.pf-game', { hasText: date });
    await card.locator('summary').first().click();
    return [flat(await card.locator('.pf-together').innerText()), ...(await card.locator('.team-list > li').allInnerTexts()).map(flat)];
  };
  assert.deepEqual(await opened('26 Dec'), ['Cleo, Dev & you vs Ben', '1 Mr. X B Ben', '2 Detectives A Ada C Cleo D Dev'], 'your side first, whoever won; the sides by name');
  assert.deepEqual(await opened('25 Dec'), ['You vs Ben & Cleo', 'Detectives B Ben C Cleo', 'Mr. X A Ada'], 'nobody won: no places');
  assert.deepEqual(await opened('24 Dec'), ['Ben & you vs Cleo & Dev', '1 C 2 Cleo Eyrie D 4 Dev 41 points', '2 A 1 Ada Cats B 3 Ben 38 points'], 'their points once, for the team');
  assert.equal(await overflow(page), 0);
  await go(page, '#player/p-ben');
  assert.equal(await page.locator('.pf-game', { hasText: '26 Dec' }).locator('.pf-together').innerText(), 'Cleo, Dev & you vs Ben');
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

/** The numbers under Most points, as { who: number }; '' is everyone. */
const goals = (page) => page.locator('#way-list .goals label').evaluateAll((all) => Object.fromEntries(all.map((el) => [el.querySelector('span')?.textContent ?? '', el.querySelector('input').value])));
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

test('points needed to win, for each team its own: the one that has them won, also with fewer; by the team’s name, whatever that becomes', async () => {
  const page = await as(ada, '?db=test#home');
  page.setDefaultTimeout(5000);
  await rules(page, 'Wingspan', async (r) => {
    await wonOn(page, 'Most points');
    await r.locator('.goals input').fill('7');
    await answer(page, 'In teams');
    assert.deepEqual(await goals(page), { '': '7' }, 'teams without a name: the same for all');
    for (const team of ['Shadow', 'Free Peoples']) {
      await fillNew(r.locator('#team-new'), team);
      await r.locator('#team-new').press('Enter');
    }
    assert.deepEqual(await goals(page), { Shadow: '', 'Free Peoples': '' });
    await r.locator('.goals input').nth(0).fill('10');
    await r.locator('.goals input').nth(1).fill('4');
    assert.equal(await r.locator('.points-row .row-has').getAttribute('title'), 'Most points: 10 for Shadow, 4 for Free Peoples');
    assert.equal(await overflow(page), 0);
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
  await rules(page, 'Wingspan', (r) => r.locator('#team-list input').nth(1).fill('Fellowship'));
  assert.deepEqual(await savedSetup('g-wing'), [toWin(10, 'Shadow'), toWin(4, 'Fellowship')]);
  await rules(page, 'Wingspan', () => answer(page, 'Everyone for themselves'));
  assert.deepEqual(await savedSetup('g-wing'), [], 'no teams, no numbers of theirs');
  assert.deepEqual(page.errors, []);
});
