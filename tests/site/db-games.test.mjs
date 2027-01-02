// The site on the shared database (?db=test), answered by a local database. Recording a game: saving, editing and conflicts, who
// may change what, a new game from the form, co-op games, missions and scenarios.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ada, as, ben, db, playCount } from '../helpers/site-db.mjs';
import { answer, gamePage, go, overflow, playing, recordGame, settled, takeOut, toast, whoPlayed } from '../helpers/site.mjs';

test('recording: saved as Ada’s, logged, and the same game again right after is just another one', async () => {
  const page = await as(ada);
  const before = await playCount('g-root');
  await recordGame(page, { tournament: 'Weekend', game: 'Root', places: { Cleo: 1, Dev: 2 }, others: ['Ada', 'Ben', 'Eli', 'Fay'] });
  assert.match(await toast(page), /Saved! Cleo wins Root/);
  assert.equal(await playCount('g-root'), before + 1);
  const mine = (await db.query(`select recorded_by = $1 as mine from public.plays where game_id = 'g-root' order by created_at desc limit 1`, [ada.id])).rows[0];
  assert.equal(mine.mine, true);
  assert.match((await db.query('select summary from public.changes order by id desc limit 1')).rows[0].summary, /^Record Root .* Cleo wins$/);

  await recordGame(page, { tournament: 'Weekend', game: 'Root', places: { Cleo: 1, Dev: 2 }, others: ['Ada', 'Ben', 'Eli', 'Fay'] });
  assert.match(await toast(page), /Saved! Cleo wins Root/);
  assert.equal(await playCount('g-root'), before + 2);
  const latest = page.locator('.tp-game', { hasText: 'Root' }).first();
  await latest.locator(':scope > details > summary').click();
  assert.deepEqual(await latest.locator('.pf-game-actions > *').allTextContents(), ['Edit', 'Delete'], 'no My stats: Ada didn’t play');
  assert.deepEqual([page.dialogs, page.errors], [[], []], 'nothing asked');
});

test('a save whose answer got lost: saving it again is the same game, with what you changed since, not a second one', async () => {
  const page = await as(ada, '?db=test#record');
  const before = await playCount('g-azul');
  await page.selectOption('#record-game', { label: 'Azul' });
  await playing(page, ['Ada', 'Ben']);
  const place = (name, n) => page.locator('#place-grid .place-row', { hasText: name }).locator(`label.place-opt:has(input[value="${n}"])`).click();
  await place('Ada', 1);
  await place('Ben', 2);
  await page.route('**/rest/v1/rpc/load_all', (route) => route.abort(), { times: 1 }); // saved, but the phone doesn't hear back
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show.error');
  assert.match(await toast(page), /Check your connection and try again/);
  assert.equal(await playCount('g-azul'), before + 1);
  await page.fill('#record-form textarea', 'On the train');
  await page.click('#record-form button[type=submit]');
  await page.waitForFunction(() => !location.hash.startsWith('#record'));
  assert.match(await toast(page), /Saved! Ada wins Azul/);
  assert.equal(await playCount('g-azul'), before + 1);
  assert.equal((await db.query(`select notes from public.plays where game_id = 'g-azul' order by created_at desc limit 1`)).rows[0].notes, 'On the train');
  // The next one is a game of its own.
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Azul' });
  await place('Ada', 2);
  await place('Ben', 1);
  await page.click('#record-form button[type=submit]');
  await page.waitForFunction(() => !location.hash.startsWith('#record'));
  assert.equal(await playCount('g-azul'), before + 2);
  assert.deepEqual(page.dialogs, []);
});

test('editing in History, and a stale edit refused', async () => {
  const page = await as(ada);
  await go(page, '#tournament/s-season');
  const editRoot = async () => {
    const row = page.locator('.tp-game', { hasText: 'Root' }).first();
    await row.locator(':scope > details > summary').click(); // open it for Edit
    await row.locator('[data-action="edit-result"]').click();
  };
  await editRoot();
  await page.fill('#record-form textarea', 'Close game');
  await page.click('#record-form button[type=submit]');
  await settled(page);
  assert.match(await toast(page), /Saved changes to Root/);
  assert.deepEqual((await db.query(`select notes, version from public.plays where id = 'r-2'`)).rows[0], { notes: 'Close game', version: 2 });

  await db.query(`update public.plays set notes = 'Changed on another phone' where id = 'r-2'`); // someone else, meanwhile
  assert.equal(await page.evaluate(() => location.hash), '#tournament/s-season', 'back on the tournament after saving');
  await editRoot(); // this page hasn't seen the other change yet
  await page.fill('#record-form textarea', 'Mine');
  await page.click('#record-form button[type=submit]');
  await settled(page);
  assert.match(await toast(page), /Someone else changed this just now/);
  assert.equal((await db.query(`select notes from public.plays where id = 'r-2'`)).rows[0].notes, 'Changed on another phone');
  assert.deepEqual(page.errors, []);
});

test('buttons follow the rules: a member edits only their own games and players without a login', async () => {
  const page = await as(ben);
  await go(page, '#tournament/t-weekend');
  assert.equal(await page.locator('.tp-game .pf-game-actions button').count(), 0, 'imported games are for admins');
  const actions = (p) => p.locator('.pf-actions button').allTextContents();
  await go(page, '#player/p-ada');
  assert.deepEqual(await actions(page), ['Remove friend'], 'Ada has joined: hers to change; he may only take her off his lists');
  await go(page, '#player/p-cleo');
  assert.deepEqual(await actions(page), ['Edit', 'Invite'], 'no Merge: Ben didn’t add Cleo');

  const admin = await as(ada);
  await go(admin, '#player/p-cleo');
  assert.deepEqual(await actions(admin), ['Edit', 'Invite', 'Merge…', 'Remove']);
  await go(admin, '#player/p-ben');
  assert.deepEqual(await actions(admin), ['Unlink login', 'Remove friend']);
  await go(admin, '#library');
  await (await gamePage(admin, 'g-azul')).locator('[data-action="edit-copy"]').click();
  const benChip = admin.locator('#own-copy label.owner-opt', { hasText: 'Ben' }).locator('input');
  assert.equal(await benChip.isChecked(), true);
  assert.equal(await benChip.isDisabled(), true, 'Ben looks after his own library');
  assert.deepEqual([...page.errors, ...admin.errors], []);
});

test('a new game: which game, then who played (or someone new), then how it ended; it’s today and for no tournament, and saved on its own', async () => {
  const page = await as(ada, '?db=test#record');
  await page.waitForSelector('#record-form');
  assert.equal((await page.locator('#record-form :is(input, select, textarea, button):visible').count()), 1, 'only the game to choose');
  assert.equal(await page.locator('[data-action="add-game-from-record"]').isVisible(), true);
  await page.selectOption('#record-game', { label: 'Azul' });
  assert.equal(await page.locator('[data-action="add-game-from-record"]').isVisible(), false);
  assert.equal(await page.locator('#when-for-now').textContent(), 'Today · counts for no tournament');
  assert.equal(await page.locator('#record-form [name="date"]').isVisible(), false, 'folded');
  await page.locator('.when-for summary').click();
  const today = await page.evaluate(() => new Date().toLocaleDateString('sv'));
  assert.equal(await page.inputValue('#record-form [name="date"]'), today);
  const cells = () => page.locator('#place-grid .player-cell > span:last-child').allInnerTexts();
  const done = page.locator('[data-action="who-done"]');
  const note = () => page.locator('.who-note').textContent();
  assert.match(await page.locator('.tourney-pick').innerText(), /Nothing ticked: it counts for no tournament/);
  assert.equal(await page.locator('#record-result').isVisible(), false, 'not how it ended yet');
  assert.deepEqual([await whoPlayed(page), await note(), await done.count()], [['Ada'], 'Tap who else played.', 0], 'you, to start with');
  await page.locator('.who-opt', { hasText: 'Ben' }).focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.id), 'p-ben', 'the keyboard stays there');
  assert.equal(await done.count(), 1);
  await playing(page, ['Ada', 'Ben', 'Dev', 'Cleo', 'Eli'], { done: false });
  assert.deepEqual([await note(), await done.count()], ['Azul is for up to 4 players: tap 1 out.', 0]);
  await playing(page, ['Ada', 'Ben', 'Cleo'], { done: false });
  await page.fill('#add-player-name', 'Gus');
  await page.press('#add-player-name', 'Enter'); // adds Gus, doesn't save the game
  await page.waitForSelector('.who-opt:has-text("Gus")');
  assert.deepEqual((await whoPlayed(page)).sort(), ['Ada', 'Ben', 'Cleo', 'Gus']);
  assert.equal(await overflow(page), 0);
  assert.equal(await done.textContent(), 'Next', 'there’s more to come');
  await done.click();
  assert.deepEqual([await whoPlayed(page), await cells()], [['Ada', 'Ben', 'Cleo', 'Gus'], ['Ada', 'Ben', 'Cleo', 'Gus']]);
  assert.equal(await overflow(page), 0);
  await page.fill('#record-form [name="date"]', '2026-12-24');
  assert.equal(await page.locator('#when-for-now').textContent(), '24 Dec 2026 · counts for no tournament');
  for (const [name, place] of Object.entries({ Ada: 1, Ben: 2, Cleo: 3, Gus: 4 })) {
    await page.locator('#place-grid .place-row', { hasText: name }).locator(`label.place-opt:has(input[value="${place}"])`).click();
  }
  await page.click('#record-form button[type=submit]');
  await settled(page);
  assert.match(await toast(page), /Saved! Ada wins Azul/);
  const play = (await db.query(`select p.id, p.date::text, (select count(*)::int from public.play_tournaments t where t.play_id = p.id) n,
      (select string_agg(q.name, ',' order by r.rank) from public.results r join public.people q on q.id = r.person_id where r.play_id = p.id) who
    from public.plays p order by p.created_at desc limit 1`)).rows[0];
  assert.deepEqual([play.n, play.who, play.date], [0, 'Ada,Ben,Cleo,Gus', '2026-12-24'], 'no tournament; Gus is a new player');
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Azul' });
  assert.equal(await page.locator('#when-for-now').textContent(), 'Today · counts for no tournament', 'the next one is today again');
  assert.deepEqual([await whoPlayed(page), await page.locator('.who-step').count()], [['Ada', 'Ben', 'Cleo', 'Gus'], 0], 'with the same people, to change');
  // One that isn't for four: they're asked again.
  await db.query(`update public.games set max_players = 2 where id = 'g-wing'`);
  await page.reload();
  await page.selectOption('#record-game', { label: 'Azul' });
  await playing(page, ['Ada', 'Ben', 'Cleo']);
  await page.selectOption('#record-game', { label: 'Wingspan' });
  assert.equal(await note(), 'Wingspan is for up to 2 players: tap 1 out.');
  await go(page, '#mygames');
  assert.match(await page.locator('.pf-games li').first().innerText(), /Azul/, 'in My games');
  assert.deepEqual(page.errors, []);
});

/** The form of one of your games. */
async function editGame(page, id) {
  await go(page, '#mylibrary');
  await (await gamePage(page, id)).locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-page:not([hidden])');
}
const saveGame = async (page) => {
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
};

test('a cooperative game ends won or lost, or goes chapter by chapter: how many, and what they’re called', async () => {
  const page = await as(ada, '?db=test#home');
  const how = async () => (await db.query(`select coop, scenario_count n, scenario_label word from public.games where id = 'g-wing'`)).rows[0];
  const [count, word] = ['scenarioCount', 'scenarioLabel'].map((name) => page.locator(`#game-form [name="${name}"]`));
  await editGame(page, 'g-wing');
  assert.equal(await count.isVisible(), false, 'not for a game you play against each other');
  await answer(page, 'Cooperative');
  assert.equal(await count.isVisible(), false, 'won or lost');
  await answer(page, 'Chapter by chapter');
  assert.equal(await page.evaluate(() => document.activeElement.name), 'scenarioCount');
  await page.click('#game-save');
  assert.deepEqual([await page.locator('#game-error').textContent(), await page.evaluate(() => document.activeElement.name)], ['How many chapters are there?', 'scenarioCount']);
  await count.fill('18');
  assert.equal(await overflow(page), 0);
  await saveGame(page);
  assert.deepEqual(await how(), { coop: true, n: 18, word: 'Chapter' });
  // Called something else: one of them is what's kept, and the form says it as you would.
  await editGame(page, 'g-wing');
  assert.deepEqual([await count.inputValue(), await word.inputValue()], ['18', 'Chapters']);
  await word.fill('Stories');
  await saveGame(page);
  assert.deepEqual(await how(), { coop: true, n: 18, word: 'Story' });
  await editGame(page, 'g-wing');
  assert.equal(await word.inputValue(), 'Stories');
  // Won or lost after all: none. And none for a game that isn't cooperative any more.
  await answer(page, 'Won or lost');
  await saveGame(page);
  assert.deepEqual(await how(), { coop: true, n: null, word: null });
  await db.query(`update public.games set scenario_count = 24, scenario_label = 'Episode' where id = 'g-wing'`);
  await page.reload();
  await editGame(page, 'g-wing');
  await answer(page, 'Everyone for themselves');
  await saveGame(page);
  assert.deepEqual(await how(), { coop: false, n: null, word: null });
  // One that had them from when any game could: it keeps them.
  await db.query(`update public.games set scenario_count = 24, scenario_label = 'Episode' where id = 'g-wing'`);
  await page.reload();
  await editGame(page, 'g-wing');
  await page.fill('#game-form [name="playTime"]', '45');
  await saveGame(page);
  assert.deepEqual(await how(), { coop: false, n: 24, word: 'Episode' });
  assert.deepEqual(page.errors, []);
});

test('recording missions: from one number to another; the next one is filled in, and they needn’t be in a row', async () => {
  const page = await as(ada, '?db=test#record');
  await page.waitForSelector('#record-form');
  await page.selectOption('#record-game', { label: 'Bomb Busters' });
  await playing(page, ['Ada', 'Ben', 'Eli']);
  const picker = page.locator('#scenario-picker');
  const boxes = picker.locator('[data-role="scenario-number"]');
  const numbers = () => boxes.evaluateAll((els) => els.map((el) => el.value));
  const asks = () => picker.locator('legend').innerText();
  const line = async () => (await picker.locator('p').first().innerText()).replace(' Change group', '');
  const status = () => page.locator('#place-status').textContent();
  const another = picker.locator('[data-action="scenario-add"]');
  assert.deepEqual([await asks(), await line(), await numbers(), await status()], ['Which missions did you complete?', 'Crew has done missions 1–3 of 66.', ['4', ''], 'Mission 4 completed!']);
  assert.equal(await page.locator('#places').isVisible(), false, 'who played is there already');
  // What's filled in is a guess: typing goes in its place.
  await boxes.first().click();
  await page.keyboard.type('7');
  assert.deepEqual([await numbers(), await boxes.nth(1).getAttribute('placeholder'), await status()], [['7', ''], '7', 'Mission 7 completed!']);
  await boxes.first().fill('67');
  assert.equal(await status(), 'There’s no mission 67: they go from 1 to 66.');
  await boxes.first().fill('');
  assert.equal(await status(), 'Which missions did you complete? Type the number.');
  await boxes.first().fill('4');
  // Many at once: how far you got.
  await boxes.nth(1).fill('12');
  assert.equal(await status(), 'Missions 4–12 completed!');
  await boxes.nth(1).fill('999999999');
  assert.equal(await status(), 'There’s no mission 999999999: they go from 1 to 66.');
  await boxes.nth(1).fill('3');
  assert.equal(await status(), '4 to 3? Put the lowest number first.');
  await boxes.nth(1).fill('6');
  // Not in a row: a line of its own, with the one after that, or any other.
  assert.equal(await another.innerText(), 'Not in a row?');
  await another.click();
  assert.deepEqual([await numbers(), await page.evaluate(() => document.activeElement.value), await status()], [['4', '6', '7', ''], '7', 'Missions 4–7 completed!']);
  await page.keyboard.type('20');
  assert.equal(await another.innerText(), '+ Add another');
  await another.click();
  assert.deepEqual([await numbers(), await status()], [['4', '6', '20', '', '21', ''], 'Missions 4–6 & 20–21 completed!']);
  await boxes.nth(2).fill(''); // not that one
  assert.equal(await status(), 'Missions 4–6 & 21 completed!');
  // Someone is missing: a group of their own, unless you say it's the crew.
  await takeOut(page, 'Eli');
  assert.deepEqual([await line(), await numbers()], ['Ada & Ben haven’t done any of the 66 yet.', ['1', '']]);
  assert.equal(await picker.locator('select').count(), 0);
  await picker.locator('[data-action="scenario-group"]').click();
  await picker.locator('select').selectOption({ label: 'Count it for Crew (Ada, Ben & Eli)' });
  assert.deepEqual([await line(), await numbers()], ['Crew has done missions 1–3 of 66.', ['4', '']]);
  await boxes.nth(1).fill('6');
  await another.click();
  await page.keyboard.type('9');
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await overflow(page), 0);
  }
  await page.click('#record-form button[type=submit]');
  await page.waitForFunction(() => !location.hash.startsWith('#record'));
  const last = async () => (await db.query(`select scenarios, scenario_group_id g, coop_won won from public.plays order by created_at desc limit 1`)).rows[0];
  assert.deepEqual(await last(), { scenarios: [4, 5, 6, 9], g: 'c-crew', won: true });
  // It opens as it was. And with characters to pick, who played is there for that.
  await db.query(`update public.games set role_label = 'Character', roles = '{Frodo,Pippin}' where id = 'g-bomb'`);
  await go(page, '#mygames');
  await page.reload();
  const played = page.locator('.pf-game[data-accent="g-bomb"]').first();
  await played.locator('summary').first().click();
  await played.locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  assert.deepEqual([await line(), await numbers()], ['Crew has done missions 1–6 & 9 of 66.', ['4', '6', '9', '']]);
  assert.equal(await page.locator('#places .role-slot select:visible, #places .role-slot details:visible').count(), 2);
  assert.deepEqual(page.errors, []);
});

test('scenario groups nobody has played: Remove group (groups with recorded games stay)', async () => {
  await db.as(ada.id, `insert into public.scenario_groups (id, game_id, name, players) values ('c-empty', 'g-bomb', 'Old', '{p-ada,p-cleo}')`);
  await db.as(ada.id, `insert into public.scenario_groups (id, game_id, name, players, done) values ('c-ticked', 'g-bomb', 'Kids', '{p-ben,p-cleo}', '{4}')`);
  const page = await as(ada, '?db=test#library/p-eli/g-bomb');
  const bomb = await gamePage(page, 'g-bomb');
  const box = (name) => bomb.locator('.sc-campaign-box', { hasText: name });
  assert.equal(await box('Crew').locator('[data-action="remove-group"]').count(), 0, 'Crew has a recorded game');
  assert.equal(await box('Old').locator('[data-action="remove-group"]').count(), 1);
  await box('Old').locator('[data-action="remove-group"]').click();
  await settled(page);
  assert.match(page.dialogs.at(-1), /^Remove the group Old from Bomb Busters\?$/);
  assert.match(await toast(page), /Removed the group Old\./);
  assert.equal(await box('Old').count(), 0);
  await box('Kids').locator('[data-action="remove-group"]').click();
  await settled(page);
  assert.match(page.dialogs.at(-1), /Its 1 mission ticked off by hand go with it\./);
  const left = (await db.query(`select id from public.scenario_groups where game_id = 'g-bomb' order by id`)).rows.map((r) => r.id);
  assert.deepEqual(left, ['c-crew']);
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('another page opened while the site is still loading: no errors, and it opens', async () => {
  const page = await as(ada, '?db=test#home');
  await page.reload({ waitUntil: 'commit' });
  for (let i = 0; i < 30; i++) {
    await page.evaluate(() => (location.hash = location.hash === '#mygames' ? '#home' : '#mygames')).catch(() => {}); // (the page itself may be on its way)
    await page.waitForTimeout(8);
  }
  await go(page, '#mygames');
  await page.waitForSelector('.pf-game');
  assert.deepEqual(page.errors, []);
});
