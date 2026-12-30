// The site on the shared database: points in a game that scores them (the places follow, unless someone won another way), games
// with two sides, and games that can beat everyone. (Shared setup: helpers/site-db.mjs.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPlayer, go, overflow } from '../helpers/site.mjs';
import { db, ada, as } from '../helpers/site-db.mjs';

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
  while (await page.locator('[data-role="tournament"]:checked').count()) await page.locator('[data-role="tournament"]:checked').first().click();
  for (const name of others) if (!(await row(page, name).count())) await addPlayer(page, name);
  await page.selectOption('#record-game', { label: game });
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
/** Change a game's special rules in the dialog. (Wingspan is Ada's and Dev's; Dev hasn't joined, so it's hers to change.) */
async function rules(page, game, fill) {
  await go(page, '#mylibrary');
  await page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: game }) }).locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-dialog[open]');
  await page.click('#rules-section summary');
  await fill(page.locator('#rules-section'));
  await page.click('#game-save');
  await page.waitForSelector('#game-dialog', { state: 'hidden' });
}

/** Say that a game scores points, before the site loads. */
const scoring = (...ids) => db.query('update public.games set scores_points = true where id = any ($1)', [ids]);

test('points: said once on the game; then everyone has a box for theirs, and the places follow, ties too', async () => {
  const page = await as(ada, '?db=test#home');
  await record(page, 'Azul', ['Ben', 'Cleo']);
  assert.equal(await page.locator('.points-in').count(), 0, 'the game doesn’t say so');
  await go(page, '#mylibrary');
  await page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: 'Azul' }) }).locator('[data-action="edit-game"]').click();
  const low = page.locator('#game-form [name="lowWins"]');
  assert.equal(await low.isVisible(), false, 'only for a game with points');
  await page.locator('#game-form [name="scoresPoints"]').check();
  assert.equal(await low.isVisible(), true);
  assert.equal(await overflow(page), 0);
  await page.click('#game-save');
  await page.waitForSelector('#game-dialog', { state: 'hidden' });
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

test('points are optional: places alone will do, with nothing to explain; a co-op game’s score is there when it scores points', async () => {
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
  await record(page, 'Azul', []);
  assert.equal(await page.locator('[name="coop-score"]').count(), 1);
  assert.equal(await page.locator('.points-in').count(), 0);
  await db.query(`update public.games set scores_points = null where id = 'g-azul'`);
  await page.reload();
  await record(page, 'Azul', []);
  assert.equal(await page.locator('[name="coop-won"]').count(), 2);
  assert.equal(await page.locator('[name="coop-score"]').count(), 0);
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

test('points: in a team game they’re the team’s; where the lowest win, and only the winner is noted, the winner follows too', async () => {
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
  await rules(page, 'Wingspan', async (r) => {
    await page.locator('#game-form [name="scoresPoints"]').check();
    await page.locator('#game-form [name="lowWins"]').check();
    await r.locator('[name="winnerOnly"]').check();
  });
  await record(page, 'Wingspan', []); // still with Ben, Cleo and Dev
  for (const [name, n] of [['Ada', '9'], ['Ben', '4'], ['Cleo', '7']]) await points(page, name).fill(n);
  assert.match(await status(page), /Type everyone’s points, or tap who won/);
  await points(page, 'Dev').fill('11');
  assert.equal(await status(page), 'Ben takes the win!');
  assert.deepEqual(page.errors, []);
});

test('two sides: any number on each, one of them wins; your statistics say how you do as each, and renaming one follows', async () => {
  const page = await as(ada, '?db=test#home');
  await rules(page, 'Wingspan', async (r) => {
    await r.locator('[name="teams"]').check();
    await r.locator('[name="twoSides"]').check();
    assert.equal(await r.locator('[name="teams"]').isChecked(), false, 'teams or two sides, not both');
    await r.locator('[name="sideA"]').fill('Mr. X');
    await r.locator('[name="sideB"]').fill('mr. x');
    await page.click('#game-save');
    assert.match(await page.locator('#game-error').textContent(), /two sides different names/);
    await r.locator('[name="sideB"]').fill('Detectives');
  });
  assert.match(await page.locator('.lib-card[data-accent="g-wing"] .chips').first().innerText(), /Mr\. X vs Detectives/);
  await record(page, 'Wingspan', ['Ben', 'Cleo', 'Dev']);
  await tapPlace(page, 'Ada', 'Mr. X');
  assert.match(await status(page), /Pick a side for Ben, Cleo & Dev/);
  for (const name of ['Ben', 'Cleo', 'Dev']) await tapPlace(page, name, 'Detectives');
  const won = (side) => page.locator(`.team-row[data-team="${side}"] label.place-opt`);
  await won('Detectives').click();
  await won('Mr. X').click();
  assert.equal(await status(page), 'The win goes to Mr. X: Ada!', 'one of the two');
  assert.equal(await overflow(page), 0);
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [1, null, 'Mr. X'], Ben: [2, null, 'Detectives'], Cleo: [2, null, 'Detectives'], Dev: [2, null, 'Detectives'] });
  await go(page, '#stats/g-wing');
  const sides = page.locator('.role-stats', { hasText: 'By side' });
  await sides.locator('summary').click();
  assert.match(await sides.innerText(), /Mr\. X\s+1 of 1\s+1 of 1\s+Detectives\s+0 of 1\s+–/);
  await rules(page, 'Wingspan', (r) => r.locator('[name="sideA"]').fill('Mister X'));
  assert.equal((await latest()).results.Ada[2], 'Mister X');
  assert.deepEqual(page.errors, []);
});

test('everyone can lose: nobody won, so no places and no leaderboard; in your statistics it’s played, not won', async () => {
  const page = await as(ada, '?db=test#home');
  await record(page, 'Azul', ['Ben']);
  assert.equal(await page.locator('[data-role="nobody-won"]').count(), 0, 'only where the game can win');
  await rules(page, 'Wingspan', (r) => r.locator('[name="canLose"]').check());
  await go(page, '#stats');
  const tile = async (label) => (await page.locator('.stat', { hasText: label }).first().locator('.stat-value').innerText()).trim();
  const [played, won] = [Number(await tile('Played')), Number(await tile('Won'))];
  await go(page, '#tournament/t-weekend');
  const board = await page.locator('.standings').first().innerText();
  await go(page, '#record');
  while (await page.locator('[data-role="tournament"]:checked').count()) await page.locator('[data-role="tournament"]:checked').first().click();
  await page.locator('#tournament-picker label.owner-opt', { hasText: 'Weekend' }).locator('input').click();
  await page.selectOption('#record-game', { label: 'Wingspan' });
  await row(page, 'Fay').locator('.row-x').click();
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

test('no turn order: ticked under Special rules, it isn’t asked for, and My statistics has no table of it', async () => {
  const page = await as(ada, '?db=test#home');
  await go(page, '#stats/g-azul');
  assert.equal(await page.locator('.role-stats', { hasText: 'By turn order' }).count(), 1);
  await rules(page, 'Azul', (r) => r.locator('[name="noTurns"]').check());
  assert.deepEqual((await db.query('select id from public.games where no_turns')).rows, [{ id: 'g-azul' }]);
  await go(page, '#stats/g-azul');
  assert.equal(await page.locator('.role-stats', { hasText: 'By turn order' }).count(), 0);
  await record(page, 'Azul', ['Ben']);
  assert.equal(await page.locator('.row-grip').count(), 0);
  await page.selectOption('#record-game', { label: 'Wingspan' });
  assert.equal(await page.locator('.row-grip').count(), 2);
  assert.deepEqual(page.errors, []);
});
