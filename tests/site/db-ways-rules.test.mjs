// The site on the shared database: who can go for another way to win. Restrictions on one, joining another player, what one
// player can't have both of, a game others have too, and each team with ways of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asked, editRoot, entry, faction, flat, goTo, latest, link, noPoints, open, pick, record, restrict, restrictions, saveRoot, wayPanel } from '../helpers/ways.mjs';
import { places, points, row, save, status, tapPlace } from '../helpers/recording.mjs';
import { answer, fillNew, gamePage, go, nameTeams, overflow, playing, settled, setupPick, skipSetup, takeOut, teamCard, wonOn } from '../helpers/site.mjs';
import { as, ben, db } from '../helpers/site-db.mjs';

test('any game: who can go for a way to win is a restriction on it, with one faction or more; who can’t isn’t offered it, and saving asks who it was', async () => {
  const roles = '{Bears,Wolves,Otters,Foxes}';
  const setup = [
    { label: 'Treaty', options: ['Open war', 'Truce'] },
    { label: 'Siege', options: [], win: { noPoints: true } },
    { label: 'Alliance', options: [], win: { shares: true, for: 'Bears' } }, // as it was kept before
    { label: 'Escape', options: [], win: { not: 'Foxes' } },
  ];
  await db.query(`update public.games set role_label = 'House', roles = $1, boxes = '[]', setup = $2, scores_points = true where id = 'g-root'`, [roles, JSON.stringify(setup)]);
  const page = await open('?db=test#home');
  /** What Ada could go for, with each house, and with none noted. (Just one: its name is above it, with nothing to pick.) */
  const offered = async () => {
    await record(page, ['Ada', 'Ben', 'Cleo', 'Dev']);
    await link(page, 'Ada').click();
    const all = {};
    for (const house of ['', 'Bears', 'Wolves', 'Otters', 'Foxes']) {
      await faction(page, 'Ada', house);
      const { what, offers } = await asked(page, 'Ada');
      all[house || 'none'] = offers.length ? offers : [what];
    }
    return all;
  };
  assert.deepEqual(await offered(), { none: ['Siege', 'Alliance', 'Escape'], Bears: ['Siege', 'Alliance', 'Escape'], Wolves: ['Siege', 'Escape'], Otters: ['Siege', 'Escape'], Foxes: ['Siege'] });
  // In the form it's a restriction like any other. Two more: Siege for neither of two, an Alliance for either.
  await (await gamePage(page, 'g-root')).locator('[data-action="edit-game"]').click();
  assert.deepEqual([await restrictions(await wayPanel(page, 0)), await restrictions(await wayPanel(page, 1)), await restrictions(await wayPanel(page, 2))], [['excludes Most points'], ['requires Bears'], ['excludes Foxes']]);
  await restrict(await wayPanel(page, 0), 'excludes', 'Wolves');
  await page.click('#roles-section > summary');
  await restrict(await goTo(page.locator('#roles-section'), 'Otters'), 'excludes', 'Siege (way to win)'); // from the other side
  await restrict(await wayPanel(page, 1), 'requires', 'Wolves');
  assert.deepEqual(await restrictions(await wayPanel(page, 0)), ['excludes Most points', 'excludes Wolves', 'excludes Otters']);
  assert.equal(await overflow(page), 0);
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  const both = (kind, ...options) => entry(kind, options, options.map((o) => (['Siege', 'Alliance', 'Escape'].includes(o) ? o : '')));
  assert.deepEqual((await db.query(`select setup from public.games where id = 'g-root'`)).rows[0].setup, [
    setup[0], { ...setup[1], win: {} }, { ...setup[2], win: { shares: true } }, { ...setup[3], win: {} },
    noPoints('Siege'), both('needs', 'Alliance', 'Bears'), both('apart', 'Escape', 'Foxes'), both('apart', 'Siege', 'Wolves'),
    both('apart', 'Otters', 'Siege'), both('needs', 'Alliance', 'Wolves'),
  ]);
  assert.deepEqual(await offered(), { none: ['Siege', 'Alliance', 'Escape'], Bears: ['Siege', 'Alliance', 'Escape'], Wolves: ['Alliance', 'Escape'], Otters: ['Escape'], Foxes: ['Siege'] });
  // It's about who goes for it, not about who else is there: the Bears can, with the Wolves in the game. Without a house noted, saving asks.
  await faction(page, 'Ada', 'Bears');
  await pick(page, 'Ada', 'Siege');
  await faction(page, 'Ben', 'Wolves');
  await link(page, 'Cleo').click();
  assert.equal(await points(page, 'Cleo').isVisible(), true, 'as long as it isn’t said for what');
  await pick(page, 'Cleo', 'Alliance');
  await pick(page, 'Cleo', 'Ben');
  await points(page, 'Dev').fill('30');
  await tapPlace(page, 'Ada', 1);
  for (const name of ['Ben', 'Cleo']) if (await points(page, name).isVisible()) await points(page, name).fill('10');
  page.answer = false;
  await page.click('#record-form button[type=submit]');
  assert.deepEqual(page.dialogs, ['Cleo went for Alliance, but isn’t noted as Bears or Wolves.\n\nSave it anyway?']);
  assert.deepEqual(page.errors, []);
});

test('a restriction on a way to win itself: with something in the setup, and what requires it; saving asks', async () => {
  await db.query(`update public.games set role_label = 'House', roles = '{Bears,Wolves}', boxes = '[]', setup = $1, scores_points = true where id = 'g-root'`, [JSON.stringify([
    { label: 'Treaty', options: ['Open war', 'Truce'] },
    { label: 'Siege', options: ['Land', 'Sea'], win: { noPoints: true } },
    { label: 'Alliance', options: [], win: { shares: true } },
  ])]);
  const page = await open('?db=test#mylibrary');
  await (await gamePage(page, 'g-root')).locator('[data-action="edit-game"]').click();
  await page.click('#setup-section > summary');
  await restrict(await wayPanel(page, 0), 'excludes', 'Truce (treaty)');
  const war = await goTo(page.locator('#setup-section'), 'Open war');
  await restrict(war, 'requires', 'Siege (way to win)');
  await restrict(war, 'requires', 'Alliance (way to win)');
  await page.locator('.way-choice .setup-label').first().fill('Blockade'); // by another name it's still that one
  assert.deepEqual(await restrictions(await goTo(page.locator('#setup-section'), 'Open war')), ['requires Blockade (way to win)', 'requires Alliance (way to win)']);
  assert.deepEqual(await restrictions(await wayPanel(page, 0)), ['excludes Most points', 'excludes Truce (treaty)']);
  assert.deepEqual(await restrictions(await goTo(page.locator('#setup-section'), 'Truce')), ['excludes Blockade (way to win)']);
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  const { setup } = (await db.query(`select setup from public.games where id = 'g-root'`)).rows[0];
  assert.deepEqual(setup.slice(3), [
    noPoints('Blockade'),
    { label: 'Not together', options: ['Blockade', 'Truce'], apart: true, of: ['Blockade', 'Treaty'] },
    { label: 'Requires', options: ['Open war', 'Blockade'], needs: true, of: ['Treaty', 'Blockade'] },
    { label: 'Requires', options: ['Open war', 'Alliance'], needs: true, of: ['Treaty', 'Alliance'] },
  ]);
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Root' });
  await playing(page, ['Ada', 'Ben', 'Cleo']);
  await setupPick(page, 'Open war');
  await skipSetup(page);
  await points(page, 'Ada').fill('30');
  await points(page, 'Cleo').fill('15');
  await points(page, 'Ben').fill('10');
  page.answer = false;
  await page.click('#record-form button[type=submit]');
  assert.deepEqual(page.dialogs, ['Open war is in play, but nobody went for Blockade or Alliance.\n\nSave it anyway?']);
  await link(page, 'Ben').click();
  await pick(page, 'Ben', 'Blockade');
  await save(page);
  assert.equal(page.dialogs.length, 1);
  assert.equal((await latest()).results.Ben[2].way, 'Blockade');
  assert.deepEqual(page.errors, []);
});

test('any game: joining another player is what you pick for a way to win, from how many players is a restriction, and the game beating you all is on the list', async () => {
  await db.query(`update public.games set role_label = 'House', roles = '{Bears,Wolves}', boxes = '[]', setup = '[{"label":"Map","options":["Plains","Peaks"]}]', scores_points = true where id = 'g-root'`);
  const page = await open('?db=test#mylibrary');
  await editRoot(page);
  const list = () => page.locator('#way-list > li:not(.add-row)').evaluateAll((els) => els.map((el) => el.querySelector('input').value));
  await wonOn(page, 'The game beats you all');
  for (const name of ['Pact', 'Heist']) {
    await fillNew(page.locator('#way-new'), name);
    await page.keyboard.press('Enter');
  }
  assert.deepEqual(await list(), ['Most points', 'Pact', 'Heist', 'The game beats you all'], 'that’s the last one');
  assert.equal(await page.locator('#way-taps').isVisible(), false, 'nothing left to tap');
  // A pact: with another player, and then there's nothing else to pick for it.
  const pact = await wayPanel(page, 0);
  await pact.locator('.add-tile').click();
  await pact.locator('[data-action="way-joins"]').click();
  assert.deepEqual([await pact.locator('.joins-row input').inputValue(), await pact.locator('.add-row').isVisible()], ['Joins another player', false]);
  await restrict(pact, 'from', '4');
  // A heist has options instead: with one there, joining isn't offered.
  const heist = await wayPanel(page, 1);
  await fillNew(heist.locator('.setup-new'), 'Vault');
  await page.keyboard.press('Enter');
  assert.equal(await heist.locator('[data-action="way-joins"]').isVisible(), false);
  await restrict(heist, 'excludes', 'Most points');
  await restrict(heist, 'from', '9');
  await heist.locator('.restriction-players').fill('3');
  assert.deepEqual(await restrictions(heist), ['excludes Most points', 'from 3 players']);
  // Anything can be from some number of players; not filled in, it says so.
  await page.click('#setup-section > summary');
  const peaks = await goTo(page.locator('#setup-section'), 'Peaks');
  await restrict(peaks, 'from', '');
  await page.click('#game-save');
  assert.equal(await page.locator('#game-error').textContent(), 'Finish “Peaks from … players”, or remove it.');
  await peaks.locator('.restriction-kind').selectOption({ label: 'excludes' });
  assert.deepEqual(await restrictions(peaks), ['excludes Which one?']);
  await peaks.locator('.restriction-kind').selectOption({ label: 'from' });
  await peaks.locator('.restriction-players').fill('4');
  assert.equal(await overflow(page), 0);
  const ways = [{ label: 'Pact', options: [], win: { shares: true } }, { label: 'Heist', options: ['Vault'], win: {} }];
  const now = await saveRoot(page);
  assert.deepEqual(now, { can_lose: true, scores_points: true, setup: [
    { label: 'Map', options: ['Plains', 'Peaks'] }, ...ways, entry('from', ['Pact'], ['Pact'], 4), noPoints('Heist'), entry('from', ['Heist'], ['Heist'], 3), entry('from', ['Peaks'], ['Map'], 4),
  ] });
  await editRoot(page);
  assert.deepEqual(await page.locator('#way-list .row-has').evaluateAll((els) => els.map((el) => el.title)), ['Most points: 1 restriction', 'Pact: joins another player, 1 restriction', 'Heist: 1 option, 2 restrictions']);
  assert.deepEqual(await saveRoot(page), now, 'opened and saved: the same');

  // Recording: with three, no pact, and only the other map.
  await record(page, ['Ada', 'Ben', 'Cleo'], null);
  await link(page, 'Ada').click();
  assert.deepEqual(await asked(page, 'Ada'), { what: 'Heist', offers: ['Vault'] });
  await record(page, ['Ada', 'Ben']);
  assert.equal(await page.locator('.aim-link:visible').count(), 0, 'nor a heist with two');
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Root' });
  await playing(page, ['Ada', 'Ben', 'Cleo']);
  const maps = () => page.locator('.setup-step .owner-opt').allTextContents();
  assert.deepEqual(await maps(), ['Plains']);
  await playing(page, ['Ada', 'Ben', 'Cleo', 'Dev']);
  assert.deepEqual(await maps(), ['Plains', 'Peaks']);
  await setupPick(page, 'Peaks');
  await takeOut(page, 'Dev'); // it was picked already: saving asks
  for (const [name, n] of [['Ada', 9], ['Ben', 12], ['Cleo', 4]]) await points(page, name).fill(String(n));
  page.answer = false;
  await page.click('#record-form button[type=submit]');
  assert.deepEqual(page.dialogs, ['Peaks is in play, but that’s from 4 players.\n\nSave it anyway?']);
  // Who joined someone has no points of their own: it's their place.
  await record(page, ['Ada', 'Ben', 'Cleo', 'Dev']);
  await link(page, 'Dev').click();
  await pick(page, 'Dev', 'Pact');
  assert.equal(await points(page, 'Dev').isVisible(), false);
  await pick(page, 'Dev', 'Ben');
  assert.equal(await status(page), 'Type the points of Ada, Ben & Cleo, or pick a place.', 'not Dev’s');
  for (const [name, n] of [['Ada', 9], ['Ben', 12], ['Cleo', 4]]) await points(page, name).fill(String(n));
  assert.equal(await status(page), 'Ben & Dev share the win!');
  await save(page);
  assert.deepEqual((await latest()).results.Dev, [1, null, { way: 'Pact', with: 'p-ben' }]);
  // Taken off: it's points again, and the game can't win.
  await editRoot(page);
  await (await wayPanel(page, 0)).locator('[data-action="remove-joins"]').click();
  await page.click('[data-action="remove-nobody"]');
  const after = await saveRoot(page);
  assert.deepEqual([after.can_lose, after.setup[1].win], [false, {}]);
  assert.deepEqual(page.errors, []);
});

test('a game others have too, with its ways to win kept as they were before: nothing to vote on until you change something', async () => {
  const setup = [
    { label: 'Map', options: ['Plains'] },
    { label: 'Siege', options: ['Land'], win: { players: 3, noPoints: true, not: 'Bears', only: { Land: 'Wolves' } } },
    { label: 'Pact', options: [], win: { players: 4, noPoints: true, shares: true, for: 'Bears' } },
  ];
  await db.query(`update public.games set roles = '{Bears,Wolves}', boxes = '[]', setup = $1, scores_points = true, max_players = null where id = 'g-root'`, [JSON.stringify(setup)]);
  await db.value(ben.id, `select public.own_game('g-root')`);
  const page = await as(ben, '?db=test#mylibrary');
  page.setDefaultTimeout(5000);
  const now = async () => (await db.query(`select setup, max_players from public.games where id = 'g-root'`)).rows[0];
  await editRoot(page);
  assert.deepEqual([await restrictions(await wayPanel(page, 0)), await restrictions(await wayPanel(page, 1))], [['from 3 players', 'excludes Most points', 'excludes Bears'], ['from 4 players', 'requires Bears']]);
  assert.equal(await page.locator('#vote-note').isVisible(), false);
  await page.fill('#game-form [name="maxPlayers"]', '6'); // (that was missing: it's just filled in)
  assert.equal(await page.locator('#vote-note').isVisible(), false);
  await saveRoot(page);
  assert.deepEqual(await now(), { setup, max_players: 6 }, 'as it was kept');
  await editRoot(page);
  await (await wayPanel(page, 1)).locator('.restriction-players').fill('5');
  await page.locator('#vote-note').waitFor();
  assert.equal(flat(await page.locator('#vote-note').innerText()), 'Goes to a vote: Restrictions − Pact from 4 players + Pact from 5 players', 'only that');
  await page.click('#game-save');
  await page.waitForSelector('#toast.show:has-text("goes to a vote")');
  assert.deepEqual((await now()).setup, setup);
  const asked = (await db.query(`select changes from public.game_changes order by created_at desc limit 1`)).rows[0].changes;
  assert.deepEqual([Object.keys(asked), asked.setup.find((c) => c.from === 5).options], [['setup'], ['Pact']]);
  assert.deepEqual(page.errors, []);
});

test('any game: what one player can’t have both of is about each player; what requires more, from two lists, needs one of each', async () => {
  // Like Scythe: a mat for everyone beside their faction. The Nomads never score, and nobody does on the Steppe.
  const setup = [
    { label: 'Player mat', options: ['Industrial', 'Patriotic'], each: true, pick: 1 },
    { label: 'Map', options: ['Plains', 'Steppe', 'Peaks'] },
    { label: 'Uprising', options: ['Red', 'Black'], win: {} },
    entry('apart', ['Rusviet', 'Industrial'], ['', 'Player mat']),
    entry('apart', ['Most points', 'Nomads'], ['Most points', '']),
    entry('apart', ['Most points', 'Steppe'], ['Most points', 'Map']),
    entry('apart', ['Uprising', 'Most points'], ['Uprising', 'Most points']),
    entry('apart', ['Uprising', 'Patriotic'], ['Uprising', 'Player mat']),
    entry('apart', ['Black', 'Crimea'], ['Uprising', '']),
    entry('needs', ['Peaks', 'Crimea'], ['Map', '']),
    entry('needs', ['Peaks', 'Rusviet'], ['Map', '']),
    entry('needs', ['Peaks', 'Patriotic'], ['Map', 'Player mat']),
  ];
  await db.query(`update public.games set roles = '{Rusviet,Crimea,Nomads,Saxony}', boxes = '[]', setup = $1, scores_points = true where id = 'g-root'`, [JSON.stringify(setup)]);
  const page = await open('?db=test#home');
  page.answer = false;
  const mat = (name, to) => row(page, name).locator('[data-role="player-pick"]').selectOption(to);
  const asks = async () => {
    page.dialogs.length = 0;
    await page.click('#record-form button[type=submit]');
    return page.dialogs.map((x) => x.replace('\n\nSave it anyway?', '').split('\n')).flat();
  };
  await record(page, ['Ada', 'Ben', 'Cleo']);
  // The Nomads have no points: last, unless you say so.
  await points(page, 'Ada').fill('40');
  await points(page, 'Ben').fill('20');
  await faction(page, 'Cleo', 'Nomads');
  assert.equal(await points(page, 'Cleo').isVisible(), false);
  assert.deepEqual(await places(page), { Ada: 1, Ben: 2, Cleo: 3 });
  // Rusviet and Industrial: fine with two players, not with one.
  await faction(page, 'Ada', 'Rusviet');
  await mat('Ben', 'Industrial');
  await mat('Ada', 'Industrial');
  assert.deepEqual(await asks(), ['Ada is noted as Rusviet and Industrial (player mat), but those can’t go together.']);
  await mat('Ada', 'Patriotic');
  assert.equal(await link(page, 'Ada').isVisible(), false, 'no uprising with that mat');
  await faction(page, 'Ben', 'Crimea');
  await link(page, 'Ben').click();
  await pick(page, 'Ben', 'Black');
  assert.deepEqual(await asks(), ['Ben went for Uprising (Black) and is noted as Crimea, but those can’t go together.']);
  await pick(page, 'Ben', 'Red');
  assert.deepEqual(await places(page), { Ada: 1, Ben: 2, Cleo: 2 }, 'both without points');
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [1, 40, null], Ben: [2, null, { way: 'Uprising', picks: ['Red'] }], Cleo: [2, null, null] });
  // And back in the form: the same.
  await go(page, '#mygames');
  await page.locator('.pf-game summary').first().click();
  await page.locator('[data-action="edit-result"]:visible').first().click();
  await page.waitForSelector('#record-form');
  assert.deepEqual(await places(page), { Ada: 1, Ben: 2, Cleo: 2 });
  assert.equal(flat(await page.locator('#points-note').innerText()), '', 'nothing by hand');
  // Peaks requires one of two factions, and a mat.
  const onPeaks = async (house, its) => {
    await go(page, '#record');
    await page.selectOption('#record-game', { label: 'Root' });
    await playing(page, ['Ada', 'Ben']);
    await setupPick(page, 'Peaks');
    await points(page, 'Ada').fill('40');
    await points(page, 'Ben').fill('20');
    await faction(page, 'Ben', house);
    await mat('Ben', its);
    return asks();
  };
  assert.deepEqual(await onPeaks('Saxony', 'Industrial'), ['Peaks is in play, but nobody is noted as Crimea or Rusviet.', 'Peaks is in play, but nobody is noted as Patriotic (player mat).']);
  assert.deepEqual(await onPeaks('Crimea', 'Industrial'), ['Peaks is in play, but nobody is noted as Patriotic (player mat).']);
  await mat('Ben', 'Patriotic');
  await save(page);
  assert.deepEqual(page.dialogs.length, 1, 'then it adds up');
  // On the Steppe there are no points at all: places, by hand.
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Root' });
  await playing(page, ['Ada', 'Ben', 'Cleo']);
  await setupPick(page, 'Steppe');
  assert.equal(await page.locator('#place-grid .points-in:visible').count(), 0);
  assert.equal(await status(page), 'Pick a place for Ada, Ben & Cleo.');
  // Everyone for an uprising: nobody has won yet.
  await record(page, ['Ada', 'Ben', 'Cleo']);
  for (const name of ['Ada', 'Ben', 'Cleo']) {
    await faction(page, name, '');
    await mat(name, '');
    await link(page, name).click();
    await pick(page, name, 'Red');
  }
  assert.deepEqual(await places(page), { Ada: 0, Ben: 0, Cleo: 0 });
  assert.equal(await status(page), 'Pick a place for Ada, Ben & Cleo.');
  await tapPlace(page, 'Ben', 1);
  assert.deepEqual(await places(page), { Ada: 2, Ben: 1, Cleo: 2 });
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

/** In a game played in teams: a team's row, and the form of the game it's about. */
const teamRow = (page, team) => page.locator(`.team-row[data-team="${team}"]`);
const teamAsks = (page) => page.locator('.team-row').evaluateAll((rows) => Object.fromEntries(rows.map((el) => [el.dataset.team, el.querySelector('.aim-link').hidden ? '' : el.querySelector('.aim-link').textContent])));
const editWing = async (page, fill) => {
  await go(page, '#mylibrary');
  await (await gamePage(page, 'g-wing')).locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-page:not([hidden])');
  await fill();
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
};
const wingSetup = async () => (await db.query(`select setup, sides from public.games where id = 'g-wing'`)).rows[0];

test('in teams: points for both sides, and a way to win for each of its own; asked in the team’s row, shown, counted and edited', async () => {
  const page = await open('?db=test#mylibrary');
  await editWing(page, async () => {
    await answer(page, 'In teams');
    await nameTeams(page, 'Shadow', 'Free Peoples');
    await wonOn(page, 'Most points');
    // On a team's card; or on the list, and then whose it is: that puts it on the card.
    await teamCard(page, 1).locator('[data-action="team-add"][data-part="way-list"]').click();
    await page.keyboard.type('Ring victory');
    await page.keyboard.press('Enter');
    assert.equal(await teamCard(page, 1).locator('[data-action="way-joins"]').isVisible(), false, 'a team joins nobody');
    await fillNew(page.locator('#way-new'), 'Corruption');
    await page.keyboard.press('Enter');
    const panel = page.locator('#way-list > .way-choice > .row-panel');
    await panel.locator('[data-action="row-restriction"]').click();
    assert.equal(await panel.locator('.restriction-kind').inputValue(), 'needs', 'whose it is, for a start');
    await panel.locator('.restriction-that').selectOption({ label: 'Shadow (team)' });
    await settled(page);
    const ways = (i) => teamCard(page, i).locator('[data-part="way-list"] .setup-label').evaluateAll((els) => els.map((el) => el.value));
    assert.deepEqual([await ways(0), await ways(1), await page.locator('#way-list > .way-choice').count()], [['Corruption'], ['Ring victory'], 0]);
    assert.deepEqual(await restrictions(teamCard(page, 0)), [], 'the card says it');
    // Looked at the other answers, and back: still there.
    await answer(page, 'Everyone for themselves');
    assert.equal(await page.locator('#way-list > .way-choice').count(), 2);
    assert.equal(await (await wayPanel(page, 0)).locator('.restriction').count(), 0, 'nothing about teams');
    await answer(page, 'In teams');
    assert.equal(await overflow(page), 0);
  });
  const needs = (way, team) => entry('needs', [way, team], [way, 'Teams']);
  assert.deepEqual(await wingSetup(), { sides: ['Shadow', 'Free Peoples'], setup: [{ label: 'Ring victory', options: [], win: {} }, { label: 'Corruption', options: [], win: {} }, needs('Ring victory', 'Free Peoples'), needs('Corruption', 'Shadow')] });

  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Wingspan' });
  await playing(page, ['Ada', 'Ben', 'Cleo']);
  for (const [name, team] of [['Ada', 'Free Peoples'], ['Ben', 'Shadow'], ['Cleo', 'Free Peoples']]) await tapPlace(page, name, team);
  assert.equal(await page.locator('#place-grid .aim-link:visible').count(), 0, 'it’s the team’s, not each player’s');
  assert.deepEqual(await teamAsks(page), { Shadow: 'Not on points?', 'Free Peoples': 'Not on points?' });
  await teamRow(page, 'Shadow').locator('.points-in').fill('6');
  await teamRow(page, 'Free Peoples').locator('.points-in').fill('2');
  assert.equal(await status(page), 'The win goes to Shadow: Ben!');
  // One tap: what it was, and that they won.
  await teamRow(page, 'Free Peoples').locator('.aim-link').click();
  assert.equal(flat(await teamRow(page, 'Free Peoples').locator('.aim-slot').innerText()).toLowerCase(), 'ring victory', 'the only one of theirs');
  assert.equal(await status(page), 'The win goes to Free Peoples: Ada & Cleo!');
  assert.equal(await teamRow(page, 'Free Peoples').locator('.points-in').inputValue(), '2', 'their points stay');
  await teamRow(page, 'Free Peoples').locator('.aim-link').click();
  assert.equal(await status(page), 'The win goes to Shadow: Ben!', 'after all: by the points again');
  // Or the other way round: who won, and it asks how.
  await teamRow(page, 'Shadow').locator('.win-opt').click();
  await teamRow(page, 'Free Peoples').locator('.win-opt').click();
  assert.match(flat(await page.locator('#points-note').innerText()), /How did Free Peoples win\? Ring victory/i);
  await page.locator('#points-note button', { hasText: 'Ring victory' }).click();
  assert.equal(flat(await page.locator('#points-note').innerText()), '');
  assert.equal(await overflow(page), 0);
  await save(page);
  const ring = { way: 'Ring victory' };
  assert.deepEqual((await latest()).results, { Ada: [1, 2, ring], Ben: [2, 6, null], Cleo: [1, 2, ring] });

  await go(page, '#stats/g-wing');
  const table = page.locator('.role-stats', { hasText: 'By way to win' });
  await table.locator('summary').click();
  const before = await table.locator('tr').evaluateAll((trs) => trs.map((tr) => [...tr.cells].map((c) => c.textContent).join(' ')));
  assert.equal(before.at(-1), 'Ring victory 1 1', 'a team’s counts once');
  await page.locator('.pf-games details summary').first().click();
  assert.match(flat(await page.locator('.pf-games .team-list').first().innerText()), /Free Peoples .*Ada.* Cleo Ring victory · 2 points/);
  // Editing: as it was. And then it was the Shadow, by its own.
  await page.locator('.pf-game-more [data-action="edit-result"]').first().click();
  await page.waitForSelector('#record-form');
  assert.deepEqual([await status(page), await teamAsks(page)], ['The win goes to Free Peoples: Ada & Cleo!', { Shadow: 'Not on points?', 'Free Peoples': 'On points after all' }]);
  await teamRow(page, 'Free Peoples').locator('.aim-link').click();
  await teamRow(page, 'Shadow').locator('.aim-link').click();
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [2, 2, null], Ben: [1, 6, { way: 'Corruption' }], Cleo: [2, 2, null] });
  // Another name for a team: its way to win goes along.
  await editWing(page, () => nameTeams(page, 'The Shadow'));
  assert.deepEqual((await wingSetup()).setup.at(-1), needs('Corruption', 'The Shadow'));
  // Not in teams after all: then nothing about them is kept.
  await editWing(page, () => answer(page, 'Everyone for themselves'));
  assert.deepEqual((await wingSetup()).setup.map((c) => c.label), ['Ring victory', 'Corruption']);
  assert.deepEqual([...page.errors, ...page.dialogs], []);
});

test('in teams, more than two: a way that excludes points comes last unless it worked; what a faction or a team requires', async () => {
  const setup = [
    { label: 'Dominance', options: [], win: {} },
    { label: 'Coalition', options: [], win: { shares: true } },
    noPoints('Dominance'),
    entry('needs', ['Dominance', 'Wolves'], ['Dominance', '']),
  ];
  await db.query(`update public.games set team_size = 2, scores_points = true, roles = '{Wolves,Bears}', setup = $1 where id = 'g-wing'`, [JSON.stringify(setup)]);
  const page = await open('?db=test#record');
  await page.selectOption('#record-game', { label: 'Wingspan' });
  await playing(page, ['Ada', 'Ben', 'Cleo', 'Dev']);
  await page.locator('#team-count label', { hasText: '3' }).click();
  for (const [name, team] of [['Ada', 'A'], ['Ben', 'B'], ['Cleo', 'C'], ['Dev', 'A']]) await tapPlace(page, name, team);
  await faction(page, 'Ada', 'Bears');
  await faction(page, 'Dev', 'Wolves');
  await faction(page, 'Ben', 'Bears');
  const chips = (team) => teamRow(page, team).locator('.aim-slot .owner-opt').allTextContents();
  await teamRow(page, 'B').locator('.aim-link').click();
  assert.match(flat(await teamRow(page, 'B').locator('.aim-slot').innerText()), /^coalition$/i, 'no Wolves in it, so only that, and with nobody');
  await teamRow(page, 'B').locator('.aim-link').click();
  await teamRow(page, 'A').locator('.aim-link').click();
  assert.deepEqual(await chips('A'), ['Dominance', 'Coalition'], 'one of them is');
  await teamRow(page, 'A').locator('.aim-slot .owner-opt', { hasText: 'Dominance' }).click();
  assert.equal(await teamRow(page, 'A').locator('.points-in').isVisible(), false);
  await teamRow(page, 'B').locator('.points-in').fill('10');
  await teamRow(page, 'C').locator('.points-in').fill('20');
  const teamPlaces = () => page.locator('.team-row').evaluateAll((rows) => rows.map((el) => Number(el.querySelector('.place-opt input:checked')?.value ?? 0)));
  assert.deepEqual(await teamPlaces(), [3, 2, 1], 'last');
  await teamRow(page, 'A').locator('label.place-opt').first().click();
  assert.deepEqual(await teamPlaces(), [1, 3, 2], 'it worked');
  assert.equal(await overflow(page), 0);
  await save(page);
  const dominance = { way: 'Dominance' };
  assert.deepEqual((await latest()).results, { Ada: [1, null, dominance], Ben: [3, 10, null], Cleo: [2, 20, null], Dev: [1, null, dominance] });
  // A faction that's only for one of the teams isn't on the list in another one. In a game from before the library said so, saving asks.
  await db.query(`update public.games set sides = '{Shadow,Free Peoples}', setup = '[]' where id = 'g-wing'`);
  await page.reload();
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Wingspan' });
  await playing(page, ['Ada', 'Ben']);
  await tapPlace(page, 'Ada', 'Free Peoples');
  await faction(page, 'Ada', 'Wolves');
  await faction(page, 'Ben', 'Bears');
  await teamRow(page, 'Shadow').locator('.win-opt').click();
  await save(page);
  await db.query(`update public.games set setup = $1 where id = 'g-wing'`, [JSON.stringify([entry('needs', ['Wolves', 'Shadow'], ['', 'Teams']), entry('apart', ['Bears', 'Shadow'], ['', 'Teams'])])]);
  await page.reload();
  await go(page, '#mygames');
  const played = page.locator('.pf-game[data-accent="g-wing"]').first();
  await played.locator('summary').first().click();
  await played.locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  const offered = (name) => row(page, name).locator('[data-role="player-role"] option').allTextContents();
  assert.deepEqual([await offered('Ada'), await offered('Ben')], [['Faction…', 'Wolves', 'Bears'], ['Faction…', 'Wolves', 'Bears']], 'what they had stays');
  await save(page);
  assert.equal(page.dialogs.at(-1), 'Ben is noted as Bears and is in Shadow, but those can’t go together.\nAda is noted as Wolves, but isn’t in Shadow.\n\nSave it anyway?');
  assert.deepEqual(page.errors, []);
});
