// The site on the shared database: games that end another way than with a place for everyone: winners and losers, in teams (two
// or more, or always the same ones), and games that can beat everyone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latest, points, record, row, rules, save, scoring, status, tapPlace } from '../helpers/recording.mjs';
import { addPlayer, answer, countFor, fillNew, go, overflow, takeOut, wonOn } from '../helpers/site.mjs';
import { ada, as, db } from '../helpers/site-db.mjs';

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
