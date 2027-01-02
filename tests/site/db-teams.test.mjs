// The site on the shared database: games that end another way than with a place for everyone: winners and losers, in teams (two
// or more, or always the same ones), and games that can beat everyone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latest, points, record, row, rules, save, scoring, status, tapPlace } from '../helpers/recording.mjs';
import { goTo, lineOf, restrict } from '../helpers/expansions.mjs';
import { addPlayer, answer, countFor, go, nameTeams, overflow, settled, takeOut, teamCard, wonOn } from '../helpers/site.mjs';
import { ada, as, db } from '../helpers/site-db.mjs';
import { entry, restrict as restrictIn, restrictions } from '../helpers/ways.mjs';

test('how it’s played and won: only what applies is there; the rest stays as it was', async () => {
  await db.query(`update public.games set scores_points = true, low_wins = true, winner_only = true, can_lose = true where id = 'g-wing'`);
  const how = async () => (await db.query(`select coop, team_size, sides, scores_points, low_wins, winner_only, can_lose, no_turns from public.games where id = 'g-wing'`)).rows[0];
  const before = await how();
  const page = await as(ada, '?db=test#home');
  const asked = () => page.locator('.form-part').nth(1).locator(':scope > .ask:visible').evaluateAll((els) => els.map((el) => [...el.querySelector('.exp-label').childNodes].filter((x) => x.checkVisibility?.() ?? true).map((x) => x.textContent).join('').trim()));
  const ways = () => page.locator('#way-list > li:not(.add-row)').evaluateAll((els) => els.map((el) => el.querySelector('input').value));
  const chosen = () => page.locator('.form-part').nth(1).locator('.owner-opt:visible:has(input:checked)').allInnerTexts();
  await rules(page, 'Wingspan', async () => {
    assert.deepEqual(await asked(), ['Who plays against whom', 'How it ends', 'Ways to win']);
    assert.deepEqual(await ways(), ['Fewest points', 'The game beats you all']);
    assert.deepEqual(await chosen(), ['Everyone for themselves', 'Winners and losers']);
    await answer(page, 'In teams');
    assert.deepEqual(await asked(), ['Who plays against whom', 'The teams: name them if they’re always the same', 'How it ends', 'Ways to win, for every team']);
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
    const cards = () => r.locator('.team-name').evaluateAll((all) => all.map((el) => el.value || el.placeholder));
    await answer(page, 'In teams');
    await answer(page, 'Winners and losers');
    assert.deepEqual([await cards(), await teamCard(page, 0).locator('[data-action="remove-list-item"]').isVisible()], [['Team A', 'Team B'], false], 'two, straight away');
    await nameTeams(page, 'Mr. X');
    assert.equal(await problem(), 'Who does Mr. X play against? Name the other team as well, or leave the names out.');
    await teamCard(page, 0).locator('.team-name').press('Enter');
    await page.keyboard.type('B');
    assert.equal(await problem(), 'Give the teams names longer than one letter.', 'that’s what one without a name is called');
    const second = teamCard(page, 1).locator('.team-name');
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
  await rules(page, 'Wingspan', () => nameTeams(page, 'Mister X'));
  assert.equal((await latest()).results.Ada[2], 'Mister X');
  // Without names it's still played in teams; and a third one is a team like the others.
  await rules(page, 'Wingspan', async (r) => {
    for (const _ of [1, 2]) {
      await r.locator('#team-list .icon-btn:visible').first().click();
      await settled(page);
    }
    assert.equal(await r.locator('.team-card').count(), 2, 'there are always two');
    await answer(page, '1st, 2nd, 3rd…');
  });
  const how = async () => (await db.query(`select team_size, sides, winner_only from public.games where id = 'g-wing'`)).rows[0];
  assert.deepEqual([(await how()).team_size > 0, (await how()).sides, (await how()).winner_only], [true, null, false]);
  assert.match(await page.locator('.lib-card[data-accent="g-wing"] .chips').first().innerText(), /In teams/);
  await rules(page, 'Wingspan', () => nameTeams(page, 'Villagers', 'Werewolves', 'Loners'));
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

test('how many are in a team, all alike: a number on one is on all, and says how many teams there are; recording fills them, and asks when it doesn’t come out', async () => {
  await db.query(`update public.games set min_players = 4, max_players = 6, scores_points = null where id = 'g-wing'`);
  const page = await as(ada, '?db=test#home');
  const size = (i, n = '') => teamCard(page, i).locator(`.team-size [data-size="${n}"]`);
  const come = async () => (await settled(page), (await page.locator('.team-come').allInnerTexts()).join());
  const entrySaved = async () => (await db.query(`select sides, setup from public.games where id = 'g-wing'`)).rows[0];
  await rules(page, 'Wingspan', async (r) => {
    await answer(page, 'In teams');
    assert.deepEqual([await size(0).getAttribute('placeholder'), await r.locator('.size-more').first().isVisible()], ['any', false]);
    await size(1).fill('2');
    assert.deepEqual([await come(), await size(0).inputValue()], ['Team C with 6 players', '2'], 'the same for all');
    await r.locator('[name="maxPlayers"]').fill('10');
    assert.equal(await come(), 'Team C from 6 players, D from 8, E with 10');
    await r.locator('[name="maxPlayers"]').fill('');
    assert.equal(await come(), 'Team C from 6 players');
    await r.locator('[name="maxPlayers"]').fill('6');
    await size(0).fill('4');
    await page.click('#game-save');
    assert.equal(await page.locator('#game-error').textContent(), 'Teams of 4 don’t fit with 4–6 players.');
    await size(0).fill('2');
    // The third one, to do something with: it's alike too, and then it doesn't come by itself.
    await page.click('[data-action="team-new"]');
    assert.deepEqual([await come(), await size(2).inputValue(), await teamCard(page, 2).locator('.team-size').getAttribute('data-when')], ['', '2', 'with 6 players']);
    await teamCard(page, 2).locator('.icon-btn').first().click();
    assert.equal(await come(), 'Team C with 6 players');
    assert.equal(await overflow(page), 0);
  });
  assert.deepEqual(await entrySaved(), { sides: null, setup: [{ label: 'Players in a team', options: [], size: 2 }] });
  assert.match(await page.locator('.lib-card[data-accent="g-wing"] .chips').first().innerText(), /Teams of 2/);
  // Recording: pairs. Once a team is full the others are in the one that's left.
  await record(page, 'Wingspan', ['Ben', 'Cleo', 'Dev']);
  const teams = () => page.locator('#place-grid .place-row').evaluateAll((rows) => rows.map((el) => el.querySelector('.team-opt input:checked')?.value ?? '-').join(''));
  const letters = () => row(page, 'Ada').locator('label.place-opt').allInnerTexts();
  const split = () => page.locator('#team-split').innerText();
  const asked = () => page.locator('#team-count input').count();
  assert.deepEqual([await letters(), await asked(), await split()], [['A', 'B'], 0, 'Teams of 2. Not this time?']);
  await tapPlace(page, 'Ada', 'A');
  assert.equal(await teams(), 'A---');
  await tapPlace(page, 'Cleo', 'A');
  assert.equal(await teams(), 'ABAB');
  await tapPlace(page, 'Ben', 'A');
  assert.equal(await teams(), 'BAAB', 'it’s full: who was in it first goes where Ben was');
  // Two more: another team, and as they're all of two nobody has to change.
  await addPlayer(page, 'Eli', 'Fay');
  assert.deepEqual([await letters(), await teams()], [['A', 'B', 'C'], 'BAABCC']);
  await page.locator('.team-row[data-team="C"] label.place-opt').first().click();
  // With five it doesn't come out: as if it didn't say.
  await takeOut(page, 'Fay');
  assert.deepEqual([await asked(), await split(), await teams()], [3, '', 'BAAB-']);
  await addPlayer(page, 'Fay');
  await takeOut(page, 'Eli', 'Fay');
  // Another time it's one against three.
  await page.click('[data-action="any-split"]');
  assert.deepEqual([await asked(), await split(), await teams()], [2, '', 'BAAB']);
  await tapPlace(page, 'Ada', 'A');
  assert.equal(await teams(), 'AAAB');
  await page.locator('.team-row[data-team="B"] label.place-opt').click();
  assert.equal(await overflow(page), 0);
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [2, null, 'A'], Ben: [2, null, 'A'], Cleo: [2, null, 'A'], Dev: [1, null, 'B'] });
  // And what's recorded opens as it was.
  await go(page, '#mygames');
  const played = page.locator('.pf-game', { hasText: 'Wingspan' }).first();
  await played.locator('summary').first().click();
  await played.locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  assert.deepEqual([[...(await teams())].sort().join(''), await split()], ['AAAB', '']);
  assert.deepEqual(page.errors, []);
});

test('how many are in a team, by name and by how many play: what one doesn’t say is for the others, and recording goes by it', async () => {
  await db.query(`update public.games set min_players = 2, max_players = 4, scores_points = null where id = 'g-wing'`);
  const page = await as(ada, '?db=test#home');
  /** A card's boxes: what's typed, and in brackets what's in grey. */
  const sizes = async () => {
    await settled(page);
    return page.locator('.team-size').evaluateAll((all) => all.map((el) => [...el.querySelectorAll('input')].map((x) => x.value || `(${x.placeholder})`).join(' ')));
  };
  const size = (i, n = '') => teamCard(page, i).locator(`.team-size [data-size="${n}"]`);
  const problem = async () => (await page.click('#game-save'), page.locator('#game-error').textContent());
  const wing = async () => (await db.query(`select setup from public.games where id = 'g-wing'`)).rows[0].setup;
  const players = (team, size) => ({ label: 'Players in a team', options: [team], size, of: ['Teams'] });
  await rules(page, 'Wingspan', async (r) => {
    await answer(page, 'In teams');
    await nameTeams(page, 'Free Peoples', 'Shadow');
    await size(0).fill('5');
    assert.equal(await problem(), 'Free Peoples with 5 doesn’t fit with 2–4 players.');
    await size(0).fill('1');
    assert.deepEqual(await sizes(), ['1', '(1–3)']);
    assert.equal(await r.locator('.size-more:visible').count(), 2, 'it’s for all teams, so it’s on each card: they stay alike');
    await teamCard(page, 0).locator('[data-action="sizes-by-count"]').click();
    assert.deepEqual([await sizes(), await page.evaluate(() => document.activeElement.ariaLabel)], [['1 (1) (1)', '(1) (2) (3)'], 'Players in Free Peoples with 3']);
    await page.keyboard.press('Enter'); // on to the next
    await page.keyboard.type('2');
    assert.deepEqual(await sizes(), ['1 (1) 2', '(1) (2) (2)']);
    await size(1, 3).fill('3');
    assert.equal(await problem(), 'Free Peoples with 1 & Shadow with 3 don’t fit with 3 players.');
    await size(1, 3).fill('');
    assert.equal(await overflow(page), 0);
  });
  assert.deepEqual(await wing(), [players('Free Peoples', { 2: 1, 4: 2 })]);
  const first = await wing();
  await rules(page, 'Wingspan', async () => assert.deepEqual(await sizes(), ['1 (1) 2', '(1) (2) (2)']));
  assert.deepEqual(await wing(), first, 'looked at: the same');
  // With three: one against two, and it says so.
  await record(page, 'Wingspan', ['Ben', 'Cleo']);
  const teams = () => page.locator('#place-grid .place-row').evaluateAll((rows) => rows.map((el) => el.querySelector('.team-opt input:checked')?.value[0] ?? '-').join(''));
  const split = () => page.locator('#team-split').innerText();
  assert.equal(await split(), '1 in Free Peoples, 2 in Shadow. Not this time?');
  await tapPlace(page, 'Ada', 'Free Peoples');
  assert.equal(await teams(), 'FSS');
  await tapPlace(page, 'Ben', 'Free Peoples');
  assert.equal(await teams(), 'SFS');
  await addPlayer(page, 'Dev');
  assert.deepEqual([await teams(), await split()], ['SFSF', '2 in Free Peoples, 2 in Shadow. Not this time?']);
  await takeOut(page, 'Cleo', 'Dev');
  assert.deepEqual([await teams(), await split()], ['SF', ''], 'nothing left to say');
  await page.locator('.team-row[data-team="Shadow"] label.place-opt').click();
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [1, null, 'Shadow'], Ben: [2, null, 'Free Peoples'] });
  // The same however many play; a third team, from 4 players; another name; and none of it when it isn't in teams.
  await rules(page, 'Wingspan', async () => {
    await teamCard(page, 0).locator('[data-action="sizes-by-count"]').click();
    await nameTeams(page, 'The Free Peoples', 'Shadow', 'Ringbearers');
    await size(2).fill('1');
    await teamCard(page, 2).locator('.team-adds [data-action="row-restriction"]').click();
    await page.keyboard.type('4');
    assert.deepEqual(await sizes(), ['1', '(1–2)', '1']);
  });
  assert.deepEqual((await wing()).filter((c) => c.size), [players('The Free Peoples', 1), players('Ringbearers', 1)]);
  await rules(page, 'Wingspan', () => answer(page, 'Everyone for themselves'));
  assert.deepEqual(await wing(), []);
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

/** A role that's only for one team, and one that's from a number of players, as they're saved: like any restriction. */
const only = (role, team) => entry('needs', [role, team], ['', 'Teams']);
const from = (role, players) => entry('from', [role], [''], players);

test('a team’s card: its roles, ways to win, points and restrictions, saved as restrictions; what’s for every team is on the lists, and it follows what happens to the team', async () => {
  const page = await as(ada, '?db=test#home');
  page.setDefaultTimeout(5000);
  const wing = async () => (await db.query(`select role_label, roles, setup, sides, scores_points from public.games where id = 'g-wing'`)).rows[0];
  const form = page.locator('#game-form');
  /** What's on each card, and on the lists for every team: { Shadow: 'Corruption | Sauron, Isengard' }. */
  const lists = () =>
    page.evaluate(() => {
      const names = (el) => [...el.querySelectorAll(':scope > li[data-row]:not([hidden]) > .row-line > input')].map((x) => x.value).join(', ');
      const two = (...lists) => lists.map(names).filter(Boolean).join(' | ');
      const cards = [...document.querySelectorAll('.team-card')].map((li) => [li.querySelector('.team-name').value || li.querySelector('.team-name').placeholder, two(...li.querySelectorAll('.team-part > .exp-list'))]);
      return Object.fromEntries([...cards, ['any', two(document.querySelector('#way-list'), document.querySelector('#role-list'))]]);
    });
  const add = async (i, part, ...names) => {
    const [link, tile] = [teamCard(page, i).locator(`[data-action="team-add"][data-part="${part}"]`), teamCard(page, i).locator(`[data-part="${part}"] .add-tile`)];
    const input = teamCard(page, i).locator(`[data-part="${part}"] .list-new`);
    if (await link.isVisible()) await link.click();
    else if (await tile.isVisible()) await tile.click();
    await input.waitFor();
    for (const [n, name] of names.entries()) {
      if (n) await page.keyboard.press('Enter');
      await page.keyboard.type(name);
    }
  };
  const edit = (fill) => rules(page, 'Wingspan', fill);
  await edit(async () => {
    await answer(page, 'In teams');
    await add(0, 'role-list', 'Gondor', 'Rohan');
    await page.keyboard.press('Enter');
    await page.click('#game-save');
    assert.equal(await page.locator('#game-error').textContent(), 'Give Team A a name: it has something of its own.');
    await teamCard(page, 0).locator('.team-name').fill('Free Peoples');
    await page.keyboard.press('Enter'); // on to the other one
    await page.keyboard.type('Shadow');
    await teamCard(page, 0).locator('.role-called').fill('Nations');
    await add(0, 'way-list', 'Ring victory');
    await page.keyboard.press('Enter');
    await teamCard(page, 0).locator('[data-action="team-goal"]').click(); // one of its ways to win: nobody has the most
    await page.keyboard.type('4');
    await add(1, 'role-list', 'Sauron', 'Isengard');
    assert.equal(await teamCard(page, 1).locator('.role-called').inputValue(), 'Nations');
    await page.keyboard.press('Enter');
    await add(1, 'way-list', 'Corruption'); // (“Add” needn’t be tapped for the last)
    assert.deepEqual(await lists(), { 'Free Peoples': 'Ring victory | Gondor, Rohan', Shadow: 'Sauron, Isengard', any: '' });
    assert.equal(await overflow(page), 0);
  });
  const ring = entry('needs', ['Ring victory', 'Free Peoples'], ['Ring victory', 'Teams']);
  const corruption = entry('needs', ['Corruption', 'Shadow'], ['Corruption', 'Teams']);
  const way = (label) => ({ label, options: [], win: {} });
  const goal = { label: 'Points to win', options: ['Most points', 'Free Peoples'], goal: 4, of: ['Most points', 'Teams'] };
  const nations = { 'Free Peoples': [only('Gondor', 'Free Peoples'), only('Rohan', 'Free Peoples')], Shadow: [only('Sauron', 'Shadow'), only('Isengard', 'Shadow')] };
  const first = await wing();
  assert.deepEqual({ ...first, setup: new Set(first.setup.map((c) => JSON.stringify(c, Object.keys(c).sort()))) }, {
    role_label: 'Nations', roles: ['Gondor', 'Rohan', 'Sauron', 'Isengard'], sides: ['Free Peoples', 'Shadow'], scores_points: null, // it’s just that one’s
    setup: new Set([way('Ring victory'), way('Corruption'), ...nations['Free Peoples'], ring, ...nations.Shadow, corruption, goal].map((c) => JSON.stringify(c, Object.keys(c).sort()))),
  });
  await edit(async () => {
    assert.deepEqual(await lists(), { 'Free Peoples': 'Ring victory | Gondor, Rohan', Shadow: 'Corruption | Sauron, Isengard', any: '' });
    assert.equal(await form.locator('.team-card .row-has').count(), 0, 'the card says it');
  });
  assert.deepEqual(await wing(), first, 'looked at: the same');
  // On another card: say so in its panel, or type it there. Another restriction is a line, as always.
  await edit(async () => {
    await page.click('#roles-section > summary');
    assert.equal(await page.locator('#roles-section .own-label').innerText().then((t) => t.toLowerCase()), 'for any team');
    await page.locator('#role-list .add-tile').click();
    await page.keyboard.type('Ents');
    await page.keyboard.press('Enter');
    await restrict(form, 'Ents', 'requires', 'Free Peoples (team)');
    await settled(page);
    assert.equal((await lists())['Free Peoples'], 'Ring victory | Gondor, Rohan, Ents');
    assert.equal(await lineOf(form, 'Ents').locator('.restriction').count(), 0);
    await restrict(form, 'Ents', 'requires', 'Shadow (team)');
    await settled(page);
    assert.equal((await lists()).Shadow, 'Corruption | Sauron, Isengard, Ents', 'it’s in one of the two');
    await add(0, 'role-list', 'Ents');
    await page.keyboard.press('Enter');
    assert.equal((await lists())['Free Peoples'], 'Ring victory | Gondor, Rohan, Ents');
    await restrictIn(await goTo(form, 'Sauron'), 'from', '3');
    assert.deepEqual(await restrictions(await goTo(form, 'Sauron')), ['from 3 players']);
    await teamCard(page, 1).locator('.team-name').fill('The Shadow');
  });
  assert.deepEqual((await wing()).setup.filter((c) => c.options[1] === 'The Shadow' || c.from || c.options[0] === 'Ents'), [only('Sauron', 'The Shadow'), only('Isengard', 'The Shadow'), { ...corruption, options: ['Corruption', 'The Shadow'] }, only('Ents', 'Free Peoples'), from('Sauron', 3)]);
  // A third team, that's only there with more players. What's for either of two has those as lines, and what was a team's that's gone is for any.
  await edit(async () => {
    await nameTeams(page, 'Free Peoples', 'The Shadow', 'Ringbearers');
    await teamCard(page, 2).locator('.team-adds [data-action="row-restriction"]').click();
    await page.keyboard.type('5');
    assert.deepEqual(await restrictions(teamCard(page, 2)), ['from 5 players']);
    await restrict(form, 'Ents', 'requires', 'Ringbearers (team)');
    await settled(page);
    assert.deepEqual(await lists(), { 'Free Peoples': 'Ring victory | Gondor, Rohan', 'The Shadow': 'Corruption | Sauron, Isengard', Ringbearers: '', any: 'Ents' });
    assert.equal(await lineOf(form, 'Ents').locator('.restriction').count(), 2);
    await page.locator('#team-list [aria-label="Remove The Shadow"]').click();
    await settled(page);
    assert.deepEqual(await lists(), { 'Free Peoples': 'Ring victory | Gondor, Rohan', Ringbearers: 'Ents', any: 'Corruption | Sauron, Isengard' }, '(two again, so the Ents are on the one that was said last)');
  });
  assert.deepEqual((await wing()).setup.filter((c) => c.from || c.options[0] === 'Ents'), [from('Sauron', 3), entry('from', ['Ringbearers'], ['Teams'], 5), only('Ents', 'Ringbearers')]);
  await edit(async () => {
    await answer(page, 'Everyone for themselves');
    assert.equal((await lists()).any, 'Ring victory, Corruption | Gondor, Rohan, Sauron, Isengard, Ents');
    await settled(page);
    assert.deepEqual(await form.locator('.row-has').evaluateAll((all) => all.map((el) => el.title)), ['Sauron: 1 restriction'], 'nothing about teams');
  });
  assert.deepEqual((await wing()).setup, [way('Ring victory'), way('Corruption'), from('Sauron', 3)]);
  assert.deepEqual([...page.errors, ...page.dialogs], []);
});

test('recording with roles for one team, and from a number of players: you’re offered the ones that fit; one that’s only for one team says which you’re in', async () => {
  const roles = ['Gondor', 'Rohan', 'Sauron', 'Isengard', 'Wanderer'];
  const teams = [only('Gondor', 'Free Peoples'), only('Rohan', 'Free Peoples'), only('Sauron', 'Shadow'), only('Isengard', 'Shadow')];
  // Two: a side each. Three: the Shadow is split. Four: both are.
  const split = [from('Sauron', 3), from('Isengard', 3), from('Gondor', 4), from('Rohan', 4)];
  const set = (names, ...more) => db.query(`update public.games set sides = '{Free Peoples,Shadow}', winner_only = true, role_label = 'Nations', roles = $1, setup = $2 where id = 'g-wing'`, [names, JSON.stringify([...teams, ...more])]);
  await set(roles.slice(0, 4), ...split);
  const page = await as(ada, '?db=test#home');
  const picker = (name) => row(page, name).locator('[data-role="player-role"]');
  /** Everyone's team, and what they're offered: nothing when there's nothing to pick. */
  const offered = () =>
    page.locator('#place-grid .place-row').evaluateAll((rows) =>
      rows.map((el) => [el.querySelector('[data-role="team"]:checked')?.value ?? '', ...[...el.querySelectorAll('[data-role="player-role"] option')].slice(1).map((o) => o.textContent)].join(' '))
    );
  const saved = async () => Object.fromEntries((await db.query(`select p.name, r.team, r.role from public.results r join public.people p on p.id = r.person_id where play_id = (select id from public.plays order by created_at desc limit 1) order by p.name`)).rows.map((r) => [r.name, [r.team, r.role]]));
  const win = (team) => page.locator(`.team-row[data-team="${team}"] label.place-opt`).click();
  await record(page, 'Wingspan', ['Ben']);
  assert.deepEqual(await offered(), ['', '']);
  await tapPlace(page, 'Ada', 'Shadow');
  assert.deepEqual(await offered(), ['Shadow', 'Free Peoples'], 'with two teams, the other one is in the other');
  await addPlayer(page, 'Cleo');
  await tapPlace(page, 'Cleo', 'Shadow');
  assert.deepEqual(await offered(), ['Shadow Sauron Isengard', 'Free Peoples', 'Shadow Sauron Isengard']);
  await picker('Ada').selectOption('Sauron');
  await picker('Cleo').selectOption('Isengard');
  await addPlayer(page, 'Dev');
  await tapPlace(page, 'Dev', 'Free Peoples');
  assert.deepEqual(await offered(), ['Shadow Sauron Isengard', 'Free Peoples Gondor Rohan', 'Shadow Sauron Isengard', 'Free Peoples Gondor Rohan']);
  await picker('Dev').selectOption('Rohan');
  assert.equal(await overflow(page), 0);
  // Someone goes over to the other side: nothing of the Shadow's any more.
  await tapPlace(page, 'Cleo', 'Free Peoples');
  assert.deepEqual([(await offered())[2], await picker('Cleo').inputValue()], ['Free Peoples Gondor Rohan', '']);
  await tapPlace(page, 'Cleo', 'Shadow');
  // And with one fewer there's no Rohan.
  await takeOut(page, 'Ben');
  assert.deepEqual(await offered(), ['Shadow Sauron Isengard', 'Shadow Sauron Isengard', 'Free Peoples']);
  await win('Shadow');
  await save(page);
  assert.deepEqual(await saved(), { Ada: ['Shadow', 'Sauron'], Cleo: ['Shadow', null], Dev: ['Free Peoples', null] });
  // With any number of players: it says which team they're in.
  await set(roles);
  await page.reload();
  await record(page, 'Wingspan', ['Ben']);
  assert.equal((await offered())[0], ' Gondor Rohan Sauron Isengard Wanderer');
  await picker('Ada').selectOption('Wanderer');
  assert.deepEqual(await offered().then((all) => all.map((x) => x.split(' ')[0])), ['', ''], 'that one can be in either');
  await picker('Ada').selectOption('Sauron');
  assert.deepEqual(await offered(), ['Shadow Sauron Isengard Wanderer', 'Free Peoples Gondor Rohan Wanderer']);
  assert.equal(await page.evaluate(() => document.activeElement.dataset.role), 'player-role');
  await picker('Ben').selectOption('Gondor');
  await win('Shadow');
  await save(page);
  assert.deepEqual(await saved(), { Ada: ['Shadow', 'Sauron'], Ben: ['Free Peoples', 'Gondor'] });
  assert.deepEqual(page.dialogs, []);
  // The library says since that they're for more players: what was noted stays, and saving asks.
  await set(roles, ...split);
  await page.reload();
  await go(page, '#mygames');
  const played = page.locator('.pf-game[data-accent="g-wing"]').first();
  await played.locator('summary').first().click();
  await played.locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  assert.deepEqual([await picker('Ada').inputValue(), await picker('Ben').inputValue()], ['Sauron', 'Gondor']);
  await save(page);
  assert.deepEqual(page.dialogs, ['Ada is noted as Sauron, but that’s from 3 players.\nBen is noted as Gondor, but that’s from 4 players.\n\nSave it anyway?']);
  assert.deepEqual(await saved(), { Ada: ['Shadow', 'Sauron'], Ben: ['Free Peoples', 'Gondor'] });
  assert.deepEqual(page.errors, []);
});
