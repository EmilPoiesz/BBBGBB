// The site on the shared database: a game's setup when you record it. The factions, maps and decks of the expansions at the
// table, what one faction or every player picks, the turn order, and which expansions a game needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { add, added, box, BOXES, card, flat, game, lastPlay, offered, onlyAdaAndBen, open, own, pickPlace, PNG, root, vagabonds } from '../helpers/expansions.mjs';
import { addPlayer, countFor, fillNew, go, haveBox, overflow, playing, settled, setupAsked, setupPick, setupSaid, skipSetup, takeOut, whoPlayed } from '../helpers/site.mjs';
import { ada, as, db, givePictures } from '../helpers/site-db.mjs';

test('the game setup is asked one by one, with all of Root’s expansions: each answer makes room for the next, and can be changed', async () => {
  await db.value(ada.id, `select public.own_game('g-root')`);
  await db.exec(readFileSync(new URL('../../supabase/extras/root_expansions.sql', import.meta.url), 'utf8'));
  await db.giveBoxes('p-ada', 'g-root', (await db.query(`select b ->> 'name' as name from public.games g, jsonb_array_elements(g.boxes) b where g.id = 'g-root'`)).rows.map((b) => b.name));
  const page = await as(ada, '?db=test#record');
  await page.waitForSelector('#record-form');
  await page.selectOption('#record-game', 'g-root');
  assert.equal(await page.locator('#setup-picker').isVisible(), false, 'first who played');
  await onlyAdaAndBen(page);
  const count = async () => (await setupAsked(page)).length - 1;
  assert.deepEqual(await setupAsked(page), ['Map', 'Autumn', 'Winter', 'Lake', 'Mountain', 'Marsh', 'Gorge']);
  assert.equal(await page.locator('.setup-step').count(), 1, 'one at a time');
  assert.equal(await page.locator('[data-role="expansion"]').count(), 0, 'nothing to tick: they all add something');
  assert.equal(await page.locator('#record-result').isVisible(), false, 'and how it ended last');
  await setupPick(page, 'Lake');
  assert.deepEqual([(await setupAsked(page))[0], await setupSaid(page)], ['Deck', ['Map: Lake']]);
  // Another map after all: then on with the deck.
  await page.locator('.setup-said .chip').click();
  assert.deepEqual([(await setupAsked(page))[0], await setupSaid(page)], ['Map', []]);
  assert.equal(await page.locator('.setup-step [aria-pressed="true"]').textContent(), 'Lake');
  await setupPick(page, 'Marsh');
  assert.equal((await setupAsked(page))[0], 'Deck');
  // By keyboard: on to the next one, from its start.
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Standard');
  await page.keyboard.press('Enter');
  assert.deepEqual([(await setupAsked(page))[0], await count()], ['Landmarks', 9]);
  await setupPick(page, 'Ferry', 'Lost City');
  assert.deepEqual([(await setupAsked(page))[0], await count()], ['Hirelings', 16]);
  assert.equal(await overflow(page), 0);
  // Someone more played: it goes on at the hirelings.
  await addPlayer(page, 'Cleo');
  assert.equal((await setupAsked(page))[0], 'Hirelings');
  await setupPick(page);
  assert.deepEqual([await setupAsked(page), await setupSaid(page)], [[], ['Map: Marsh', 'Deck: Standard', 'Landmarks: Ferry, Lost City', 'Hirelings: none']]);
  assert.equal(await page.locator('#record-result').isVisible(), true);
  assert.equal(await overflow(page), 0);
  // Another game and back: asked from the start.
  await page.selectOption('#record-game', { label: 'Azul' });
  assert.equal(await page.locator('#setup-picker').innerHTML(), '');
  await page.selectOption('#record-game', 'g-root');
  assert.deepEqual([(await setupAsked(page))[0], await setupSaid(page)], ['Map', []]);
  // It's optional: the rest skipped, saved with what was picked.
  await setupPick(page, 'Gorge');
  await onlyAdaAndBen(page);
  await page.click('[data-action="setup-skip"]:text-is("Skip the rest")');
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("Saved!")');
  assert.deepEqual([(await lastPlay()).setup, (await lastPlay()).expansions], [{ Map: 'Gorge' }, ['Homeland']]);
  assert.deepEqual(page.errors, []);
});

test('a choice for one faction: in a panel under that one on the list; an expansion adds to it, and it follows the faction', async () => {
  await root([{ id: 'xv', name: 'Vagabond Pack', type: 'Extras' }, { id: 'xh', name: 'Homeland', roles: ['Lilypad Diaspora'] }], { ada: ['Vagabond Pack'] });
  const page = await as(ada, '?db=test#mylibrary/g-root');
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#roles-section > summary');
  const choice = page.locator('.role-choice');
  assert.equal(await page.locator('.row-panel:visible').count(), 0);
  // Just added: what can go with it is under it.
  await fillNew(page.locator('#role-new'), 'Vagabond');
  await page.keyboard.press('Enter');
  const vagabond = page.locator('#role-list > li[data-row]').last();
  await vagabond.locator('[data-action="role-pick"]').click();
  await page.keyboard.type('Character');
  assert.ok(await vagabond.locator('.row-panel .role-choice').isVisible());
  await fillNew(choice.locator('.setup-new'), 'Thief');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#role-picks .setup-choice').count(), 0);
  assert.ok(await choice.locator('.choice-for').isHidden());
  // Its own line has a › now; what's there is for who can't see that.
  const has = vagabond.locator('.row-has');
  assert.deepEqual([await has.getAttribute('aria-label'), await has.getAttribute('aria-expanded')], ['Vagabond: picks 1 of 1 character', 'true']);
  await page.click('#exp-section > summary');
  await open(page, 'Vagabond Pack');
  assert.deepEqual(await box(page, 'Vagabond Pack').locator('.box-adds .link-btn').allTextContents(), ['+ faction', '+ vagabond character', '+ map', '+ choice per game', '+ choice per player']);
  await add(page, 'Vagabond Pack', 'vagabond character', 'Ronin', 'Harrier');
  assert.equal(await flat(box(page, 'Vagabond Pack').locator('summary small')), 'New: 2 vagabond characters');
  assert.deepEqual((await own(page)).Character, ['Thief', 'Vagabond Pack: Ronin, Harrier']);
  assert.equal(await has.getAttribute('aria-label'), 'Vagabond: picks 1 of 3 characters');
  // The faction gets another name: still its choice.
  await vagabond.locator('> .row-line > input').fill('The Vagabond');
  assert.equal(await choice.locator('.choice-for option:checked').textContent(), 'The Vagabond');
  assert.equal(await overflow(page), 0);
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  const g = await game();
  assert.deepEqual(g.setup.find((c) => c.for), { label: 'Character', options: ['Thief', 'Ronin', 'Harrier'], for: 'The Vagabond', pick: 1 });
  assert.deepEqual(g.boxes.find((b) => b.id === 'xv').setup, { Character: ['Ronin', 'Harrier'] });
  // Opened again as it was; it isn't one of the game setup's.
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#roles-section > summary');
  assert.equal(await vagabond.locator('.choice-for option:checked').textContent(), 'The Vagabond');
  assert.equal(await page.locator('#setup-list .setup-choice').count(), 1);
  // Closed until you tap it. Nothing's left to choose who for but the others.
  assert.ok(await choice.isHidden());
  await has.click();
  assert.deepEqual(await choice.locator('li input:visible').evaluateAll((els) => els.map((x) => x.value)), ['Thief', 'Ronin', 'Harrier']);
  assert.equal(await overflow(page), 0);
  // The faction goes: what it picked doesn't without being asked about.
  await vagabond.locator('> .row-line > [data-action="remove-list-item"]').click();
  await page.locator('#role-picks .role-choice:visible .choice-for option:checked', { hasText: 'Who picks it?' }).waitFor({ state: 'attached' });
  await page.click('#game-save');
  assert.equal(await page.locator('#game-error').textContent(), 'Say who picks “Character”, or remove it.');
  // Once it says who, it's under them, and what you go on to is its name.
  await choice.locator('.choice-for').focus();
  await choice.locator('.choice-for').selectOption({ label: 'Eyrie' });
  await page.locator('#role-list > li[data-row]:has(> .row-line > [aria-label="Remove Eyrie"]) > .row-panel > .role-choice').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.value), 'Character');
  assert.deepEqual(page.errors, []);
});

test('the Vagabond’s character and the Knaves’ three captains: picked below the faction, shown, counted and corrected', async () => {
  await vagabonds(['Homeland']);
  await db.query(`update public.games set boxes = jsonb_set(boxes, '{1,setup}', '{"Character":["Ronin"]}'), setup = jsonb_set(setup, '{0,options}', '["Thief","Tinker","Ronin"]') where id = 'g-root'`);
  const page = await as(ada, '?db=test#record');
  await page.selectOption('#record-game', 'g-root');
  await onlyAdaAndBen(page);
  assert.equal(await page.locator('#setup-picker').innerHTML(), '', 'nothing for the whole game');
  const row = (name) => page.locator('#place-grid .place-row', { hasText: name });
  const pick = (name) => row(name).locator('.role-pick');
  assert.equal(await flat(pick('Ada')), '');
  await row('Ada').locator('[data-role="player-role"]').selectOption('Vagabond');
  assert.deepEqual(await pick('Ada').locator('option').allTextContents(), ['Character (optional)', 'Thief', 'Tinker'], 'nobody here has the Vagabond Pack');
  const [faction, character] = await Promise.all([row('Ada').locator('[data-role="player-role"]').boundingBox(), pick('Ada').locator('select').boundingBox()]);
  assert.ok(character.y >= faction.y + faction.height && character.x === faction.x, 'below it');
  await pick('Ada').locator('select').selectOption('Tinker');
  // Another faction: what was picked goes with the first.
  await row('Ada').locator('[data-role="player-role"]').selectOption('Eyrie');
  assert.equal(await pick('Ada').innerHTML(), '');
  await row('Ada').locator('[data-role="player-role"]').selectOption('Vagabond');
  assert.equal(await pick('Ada').locator('select').inputValue(), '');
  await page.locator('[data-action="box-on-table"]', { hasText: 'Vagabond Pack' }).click();
  assert.deepEqual(await offered(pick('Ada').locator('select')), ['Thief', 'Tinker', 'Ronin']);
  await pick('Ada').locator('select').selectOption('Ronin');
  await row('Ben').locator('[data-role="player-role"]').selectOption('Knaves');
  const says = () => pick('Ben').locator('.picked').textContent();
  assert.equal(await says(), '3 captains (optional)');
  await pick('Ben').locator('summary').click();
  const chip = (name) => pick('Ben').locator('.owner-opt', { hasText: name });
  await chip('Thief').click();
  assert.equal(await says(), 'Thief (1 of 3)');
  await chip('Cheat').click();
  await chip('Jailor').click();
  assert.equal(await says(), 'Jailor, Cheat, Thief');
  assert.equal(await chip('Ronin').locator('input').isDisabled(), true, 'three is three');
  await chip('Jailor').click();
  await chip('Ronin').click();
  assert.equal(await says(), 'Cheat, Thief, Ronin');
  assert.equal(await page.locator('#boxes-needed').textContent(), 'Played with Homeland & Vagabond Pack.');
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  assert.equal(await overflow(page), 0);
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("Saved!")');
  assert.deepEqual(await lastPlay(), { setup: null, expansions: ['Homeland', 'Vagabond Pack'], roles: [['p-ada', 'Vagabond', ['Ronin']], ['p-ben', 'Knaves', ['Cheat', 'Thief', 'Ronin']]] });
  // Shown with the faction; corrected.
  await go(page, '#mygames');
  const played = page.locator('.pf-game[data-accent="g-root"]').first();
  await played.locator('summary').first().click();
  assert.deepEqual((await played.locator('.rl-role').allTextContents()).map((t) => t.trim()), ['Vagabond (Ronin)', 'Knaves (Cheat, Thief, Ronin)']);
  assert.equal(await overflow(page), 0);
  await played.locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  assert.equal(await pick('Ada').locator('select').inputValue(), 'Ronin');
  assert.equal(await says(), 'Cheat, Thief, Ronin');
  await pick('Ada').locator('select').selectOption('Thief');
  await page.click('#record-form button[type=submit]');
  await settled(page);
  assert.deepEqual((await lastPlay()).roles[0], ['p-ada', 'Vagabond', ['Thief']]);
  assert.deepEqual((await lastPlay()).expansions, ['Homeland']);
  // Another name for a captain: also in the recorded game, but the Vagabond's Thief is another list.
  await go(page, '#mylibrary/g-root');
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#exp-section > summary');
  await open(page, 'Homeland');
  await box(page, 'Homeland').locator('.row-has').click();
  await box(page, 'Homeland').locator('[aria-label="Knave captains from Homeland"]').nth(2).fill('Master Thief');
  await page.keyboard.press('Enter');
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  assert.deepEqual((await lastPlay()).roles.map((r) => r[2]), [['Thief'], ['Cheat', 'Master Thief', 'Ronin']]);
  // Counted under the faction.
  await go(page, '#stats/g-root');
  await page.waitForSelector('.role-stats');
  const stats = page.locator('.role-stats', { hasText: 'By faction' }).first();
  await stats.locator('summary').click();
  const rows = await stats.locator('tbody tr').evaluateAll((all) => all.map((tr) => [tr.className, ...[...tr.cells].map((c) => c.textContent)]));
  const at = rows.findIndex((r) => r[1] === 'Vagabond');
  assert.deepEqual(rows[at + 1], ['sub', 'Thief', '1', '1']);
  assert.deepEqual(rows.slice(rows.findIndex((r) => r[1] === 'Knaves') + 1).slice(0, 3).map((r) => r[1]).sort(), ['Cheat', 'Master Thief', 'Ronin']);
  assert.deepEqual(page.errors, []);
});

test('a choice for every player, in a game nothing like Root: added, recorded with or without a faction’s own, and counted', async () => {
  await root([], { ada: [] });
  await db.query(`update public.games set name = 'Scythe', role_label = null, roles = '{}', setup = '[]' where id = 'g-root'`);
  const page = await as(ada, '?db=test#mylibrary/g-root');
  page.setDefaultTimeout(5000);
  const edit = async () => {
    await card(page).locator('[data-action="edit-game"]').click();
    for (const s of ['#roles-section', '#exp-section']) await page.click(`${s} > summary`);
  };
  const save = async () => {
    await page.click('#game-save');
    await page.waitForSelector('#game-page', { state: 'hidden' });
    await page.locator('#toast.show', { hasText: 'updated.' }).waitFor();
  };
  const type = async (...names) => {
    for (const name of names) {
      await page.keyboard.type(name);
      await page.keyboard.press('Enter');
    }
  };
  const row = (name) => page.locator(`#roles-section li[data-row]:has(> .row-line > [aria-label="Remove ${name}"])`);
  await edit();
  await page.locator('#role-list .add-tile').click();
  await type('Rusviet', 'Crimea');
  // What every player picks is below the list, and says so.
  await page.click('[data-action="add-each-choice"]');
  await type('Player mat', 'Industrial', 'Engineering');
  const mats = page.locator('#role-picks > .setup-choice').first();
  assert.deepEqual([await mats.locator('.choice-for option:checked').textContent(), await mats.locator('.add-row .btn').isVisible()], ['Every player', true]);
  assert.equal(await page.locator('[data-count="roles"]').textContent(), ' · 2 factions · 1 choice each');
  // A faction can have more than one of its own.
  await row('Crimea').locator('> .row-line > input').click();
  for (const [what, option] of [['Coat', 'Red'], ['Hat', 'Tall']]) {
    await row('Crimea').locator('[data-action="role-pick"]').click();
    await type(what, option);
  }
  const has = row('Crimea').locator('.row-has');
  assert.equal(await has.getAttribute('aria-label'), 'Crimea: picks 1 of 1 coat, picks 1 of 1 hat');
  // Nothing of the same name in two that one player picks from.
  await type('Industrial');
  await page.click('#game-save');
  assert.equal(await page.locator('#game-error').textContent(), '“Industrial” is in both Player mat and Hat, and one player can pick from both: give one of them another name.');
  await row('Crimea').locator('[data-action="remove-list-item"][aria-label="Remove Industrial"]').click();
  // An expansion adds to it, and brings another; a choice per player is under Player roles as well.
  await fillNew(page.locator('#exp-new'), 'Invaders');
  await page.keyboard.press('Enter');
  await open(page, 'Invaders');
  await add(page, 'Invaders', 'player mat', 'Militant');
  await add(page, 'Invaders', 'choice per player', 'Airship', 'Bombardier', 'Hero');
  assert.equal(await box(page, 'Invaders').locator('.box-choice .choice-for option:checked').textContent(), 'Every player');
  assert.deepEqual(await added(page, 'Invaders'), { 'Player mat': ['Militant'], Airship: ['Bombardier', 'Hero'] });
  const lists = await own(page);
  assert.deepEqual([lists['Player mat'], lists.Airship], [['Industrial', 'Engineering', 'Invaders: Militant'], ['Invaders: Bombardier, Hero']]);
  assert.equal(await page.locator('#setup-list .setup-choice').count(), 0, 'not a choice for the whole game');
  // A restriction can be about one of them.
  await row('Rusviet').locator('> .row-line > input').click();
  await row('Rusviet').locator('[data-action="row-restriction"]').click();
  await row('Rusviet').locator('.panel-lines .restriction-that').selectOption({ label: 'Industrial (player mat)' });
  assert.equal(await overflow(page), 0);
  await save();
  assert.deepEqual([(await game()).setup, (await game()).boxes[0].setup], [
    [
      { label: 'Player mat', options: ['Industrial', 'Engineering', 'Militant'], each: true, pick: 1 },
      { label: 'Coat', options: ['Red'], for: 'Crimea', pick: 1 },
      { label: 'Hat', options: ['Tall'], for: 'Crimea', pick: 1 },
      { label: 'Airship', options: ['Bombardier', 'Hero'], each: true, pick: 1 },
      { label: 'Not together', options: ['Rusviet', 'Industrial'], apart: true, of: ['', 'Player mat'] },
    ],
    { 'Player mat': ['Militant'], Airship: ['Bombardier', 'Hero'] },
  ]);

  // Recording: asked in everyone's row, below their faction and what goes with that.
  await haveBox(page, 'g-root', 'Invaders');
  await go(page, '#record');
  await page.selectOption('#record-game', 'g-root');
  await onlyAdaAndBen(page);
  assert.equal(await page.locator('#setup-picker').innerHTML(), '');
  const at = (name) => page.locator('#place-grid .place-row', { hasText: name });
  const faction = (name, to) => at(name).locator('[data-role="player-role"]').selectOption(to);
  const pick = (name, what) => at(name).locator(`[data-role="player-pick"][data-choice="${what}"]`);
  const asked = (name) => at(name).locator('[data-role="player-pick"]').evaluateAll((els) => els.map((el) => `${el.dataset.choice}: ${el.value}`));
  assert.deepEqual([await asked('Ada'), await offered(pick('Ada', 'Player mat'))], [['Player mat: ', 'Airship: '], ['Industrial', 'Engineering', 'Militant']], 'Ada has Invaders');
  await pick('Ada', 'Player mat').selectOption('Industrial');
  await faction('Ada', 'Rusviet');
  await faction('Ben', 'Crimea');
  await pick('Ben', 'Coat').selectOption('Red');
  await pick('Ben', 'Hat').selectOption('Tall');
  await pick('Ben', 'Player mat').selectOption('Militant');
  assert.deepEqual([await asked('Ada'), await asked('Ben')], [['Player mat: Industrial', 'Airship: '], ['Coat: Red', 'Hat: Tall', 'Player mat: Militant', 'Airship: ']]);
  // Another faction: what every player picks stays, what went with the faction goes.
  await faction('Ben', 'Rusviet');
  assert.deepEqual(await asked('Ben'), ['Player mat: Militant', 'Airship: ']);
  await faction('Ben', 'Crimea');
  await pick('Ben', 'Coat').selectOption('Red');
  assert.deepEqual(await asked('Ben'), ['Coat: Red', 'Hat: ', 'Player mat: Militant', 'Airship: ']);
  assert.equal(await page.locator('#boxes-needed').textContent(), 'Played with Invaders.');
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  assert.equal(await overflow(page), 0);
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("Saved!")');
  await page.waitForFunction(() => location.hash === '#home');
  assert.match(page.dialogs.at(-1), /Ada is noted as Rusviet and Industrial \(player mat\), but those can’t go together\./);
  assert.deepEqual(await lastPlay(), { setup: null, expansions: ['Invaders'], roles: [['p-ada', 'Rusviet', ['Industrial']], ['p-ben', 'Crimea', ['Red', 'Militant']]] });

  // In the statistics: by faction, with what's its own under it, and by player mat.
  const table = async (what) => {
    await go(page, '#stats/g-root');
    await page.waitForSelector('.role-stats');
    return page.locator('.role-stats', { has: page.locator('summary', { hasText: new RegExp(`^By ${what}$`) }) }).first().locator('tbody tr').evaluateAll((all) => all.map((tr) => [...tr.cells].map((c) => c.textContent).join(' ')));
  };
  assert.deepEqual(await table('faction'), ['Rusviet 1 1', 'Crimea 1 0', 'Red 1 0']);
  assert.deepEqual(await table('player mat'), ['Industrial 1 1', 'Militant 1 0']);
  // Another name for a mat: in the games before too.
  await go(page, '#mylibrary/g-root');
  await edit();
  await page.locator('#role-picks > .setup-choice').first().locator('li[data-row] > .row-line > input').first().fill('Industry');
  await save();
  assert.deepEqual((await lastPlay()).roles, [['p-ada', 'Rusviet', ['Industry']], ['p-ben', 'Crimea', ['Red', 'Militant']]]);

  // Without factions: just what everyone picks.
  await go(page, '#home');
  await db.query(`update public.games set roles = '{}', setup = '[{"label":"Player mat","options":["Industry","Engineering","Militant"],"each":true,"pick":2}]', boxes = '[]' where id = 'g-root'`);
  await page.reload();
  await go(page, '#record');
  await page.selectOption('#record-game', 'g-root');
  await onlyAdaAndBen(page);
  assert.equal(await at('Ada').locator('[data-role="player-role"]').count(), 0);
  await at('Ada').locator('.role-pick summary').click();
  for (const name of ['Militant', 'Industry']) await at('Ada').locator('.role-pick .owner-opt', { hasText: name }).click();
  assert.equal(await at('Ada').locator('.role-pick .picked').textContent(), 'Industry, Militant');
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("Saved!")');
  await page.waitForFunction(() => location.hash === '#home');
  assert.deepEqual((await lastPlay()).roles, [['p-ada', null, ['Industry', 'Militant']], ['p-ben', null, null]]);
  await go(page, '#mygames');
  const played = page.locator('.pf-game[data-accent="g-root"]').first();
  await played.locator('summary').first().click();
  assert.deepEqual((await played.locator('.rl-role').allTextContents()).map((t) => t.trim()), ['Industry, Militant']);
  assert.deepEqual(page.errors, []);
});

test('recording with pictures: tiles that unfold and fold away again; the captains too; without any it’s a list', async () => {
  await vagabonds(['Homeland']);
  const image = `data:image/png;base64,${PNG.toString('base64')}`;
  await givePictures(ada, 'g-root', { 'name:Eyrie': image, 'name:Vagabond': image, 'name:Knaves': image, 'name:Thief': image });
  const page = await as(ada, '?db=test#record');
  await page.selectOption('#record-game', 'g-root');
  await onlyAdaAndBen(page);
  const row = (name) => page.locator('#place-grid .place-row', { hasText: name });
  const faction = (name) => row(name).locator('.role-slot > details');
  const pick = (name) => row(name).locator('.role-pick details');
  const tile = (list, name) => list.locator('.tile', { hasText: new RegExp(`^\\s*(?:[A-Z][a-zA-Z])?\\s*${name}$`) });
  assert.equal(await faction('Ada').locator('.picked').textContent(), 'Faction…');
  assert.equal(await tile(faction('Ada'), 'Eyrie').isVisible(), false);
  await faction('Ada').locator('summary').click();
  assert.deepEqual(await faction('Ada').locator('.tile input').evaluateAll((all) => all.map((x) => x.value)), ['Eyrie', 'Vagabond', 'Knaves', '']);
  await tile(faction('Ada'), 'Vagabond').click();
  assert.equal(await faction('Ada').getAttribute('open'), null, 'folded away');
  assert.equal(await flat(faction('Ada').locator('.picked')), 'Vagabond');
  assert.equal(await faction('Ada').locator('.picked img').count(), 1);
  await pick('Ada').locator('summary').click();
  assert.equal(await pick('Ada').locator('.tile img').count(), 1, 'the Tinker has none: initials');
  await tile(pick('Ada'), 'Thief').click();
  assert.equal(await flat(pick('Ada').locator('.picked')), 'Thief');
  // With the arrow keys it stays open, to look on.
  await faction('Ben').locator('summary').click();
  await faction('Ben').locator('input').first().focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await faction('Ben').getAttribute('open'), '');
  assert.equal(await flat(faction('Ben').locator('.picked')), 'Vagabond');
  await tile(faction('Ben'), 'Knaves').click();
  await pick('Ben').locator('summary').click();
  for (const name of ['Ronin', 'Thief', 'Cheat']) await tile(pick('Ben'), name).click();
  assert.equal(await pick('Ben').getAttribute('open'), '');
  assert.equal(await tile(pick('Ben'), 'Jailor').locator('input').isDisabled(), true);
  assert.equal(await overflow(page), 0);
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("Saved!")');
  assert.deepEqual((await lastPlay()).roles, [['p-ada', 'Vagabond', ['Thief']], ['p-ben', 'Knaves', ['Cheat', 'Thief', 'Ronin']]]);
  // Corrected: nothing noted after all.
  await go(page, '#mygames');
  const played = page.locator('.pf-game[data-accent="g-root"]').first();
  await played.locator('summary').first().click();
  await played.locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  assert.equal(await flat(faction('Ada').locator('.picked')), 'Vagabond');
  await pick('Ada').locator('summary').click();
  await tile(pick('Ada'), 'None').click();
  assert.equal(await flat(pick('Ada').locator('.picked')), 'Character (optional)');
  await faction('Ben').locator('summary').click();
  await tile(faction('Ben'), 'None').click();
  assert.equal(await row('Ben').locator('.role-pick').innerHTML(), '');
  await page.click('#record-form button[type=submit]');
  await settled(page);
  assert.deepEqual((await lastPlay()).roles, [['p-ada', 'Vagabond', null], ['p-ben', null, null]]);
  assert.deepEqual(page.errors, []);
});

test('games recorded before there were characters keep the Vagabond Pack that was ticked', async () => {
  await vagabonds(['Homeland']);
  await db.query(`update public.games set boxes = jsonb_set(boxes, '{1,setup}', '{"Character":["Ronin"]}'), setup = jsonb_set(setup, '{0,options}', '["Thief","Tinker","Ronin"]') where id = 'g-root'`);
  const id = 'r-old';
  await db.query(`insert into public.plays (id, group_id, game_id, date, expansions) values ($1, 'grp-bbbgbb', 'g-root', '2026-12-29', '{Vagabond Pack}')`, [id]);
  await db.query(`insert into public.results (play_id, person_id, rank, role) values ($1, 'p-ada', 1, 'Vagabond'), ($1, 'p-ben', 2, 'Eyrie')`, [id]);
  const chips = async () => {
    const page = await as(ada, '?db=test#mygames');
    const played = page.locator(`.pf-game:has([data-action="edit-result"][data-id="${id}"])`).first();
    return played.locator('.chip.exp').allTextContents();
  };
  assert.deepEqual(await chips(), ['Vagabond Pack']);
  await db.query(`update public.results set picks = '{Thief}' where play_id = $1 and person_id = 'p-ada'`, [id]);
  assert.deepEqual(await chips(), [], 'it was the Thief, who isn’t from there');
});

test('a deck spelled another way than its expansion, or twice on the list, is offered once; and the game doesn’t name the expansion as well', async () => {
  const decks = [['xe', 'Exiles & Partisans', ['Exiles & Partisans']], ['xs', 'Squires and Disciples', ['Squires & Disciples', 'squires and  disciples']]];
  await root(decks.map(([id, name, Deck]) => ({ id, name, type: 'Decks', setup: { Deck } })), { ada: decks.map((d) => d[1]) });
  await db.query(`update public.games set setup = $1 where id = 'g-root'`, [JSON.stringify([{ label: 'Deck', options: ['Standard', ...decks.flatMap((d) => d[2])] }])]);
  const page = await as(ada, '?db=test#record');
  await page.selectOption('#record-game', 'g-root');
  await onlyAdaAndBen(page);
  assert.deepEqual(await setupAsked(page), ['Deck', 'Standard', 'Exiles & Partisans', 'Squires & Disciples']);
  await setupPick(page, 'Squires & Disciples');
  assert.equal(await page.locator('#boxes-needed').textContent(), '', 'the deck says it');
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("Saved!")');
  const { id, setup } = (await db.query('select id, setup from public.plays order by created_at desc limit 1')).rows[0];
  assert.deepEqual(setup, { Deck: 'Squires & Disciples' });
  await go(page, '#mygames');
  const played = page.locator(`.pf-game:has([data-action="edit-result"][data-id="${id}"])`).first();
  assert.deepEqual(await played.locator('.chip.exp').allTextContents(), []);
  // Noted with the other spelling: still what's picked when it's edited.
  await db.query(`update public.plays set setup = '{"Deck":"squires and  disciples"}' where id = $1`, [id]);
  await page.reload();
  await played.locator('summary').first().click();
  await played.locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  await page.locator('.setup-said .chip', { hasText: 'Deck' }).click();
  assert.deepEqual(await setupAsked(page), ['Deck', 'Standard', 'Exiles & Partisans', 'squires and  disciples']);
  assert.equal(await page.locator('.setup-step [aria-pressed="true"]').textContent(), 'squires and  disciples');
  assert.deepEqual(page.errors, []);
});

test('recording without a deck expansion at the table: the standard deck, nothing to pick; one put on the table is picked', async () => {
  const deck = { id: 'xe', name: 'Exiles & Partisans', type: 'Decks', setup: { Deck: ['Exiles & Partisans'] } };
  await root([...BOXES, deck], { cleo: ['Exiles & Partisans'] });
  await db.query(`update public.games set setup = setup || '[{"label":"Deck","options":["Standard","Exiles & Partisans"]}]' where id = 'g-root'`);
  const page = await as(ada, '?db=test#record');
  await page.waitForSelector('#record-form');
  await page.selectOption('#record-game', 'g-root');
  await onlyAdaAndBen(page);
  assert.deepEqual(await setupAsked(page), ['Map', 'Autumn'], 'a map isn’t filled in, also with one to pick');
  await setupPick(page); // skipped
  assert.deepEqual([await setupAsked(page), await setupSaid(page)], [[], ['Map: not noted']], 'the deck isn’t asked');
  await playing(page, ['Ada', 'Ben', 'Cleo']);
  assert.deepEqual(await setupAsked(page), ['Deck', 'Standard', 'Exiles & Partisans'], 'Cleo has it');
  await onlyAdaAndBen(page);
  assert.deepEqual(await setupAsked(page), []);
  await page.click('.box-more summary'); // four of them: folded
  await page.click('[data-action="box-on-table"][data-id="Exiles & Partisans"]');
  assert.deepEqual([await setupAsked(page), await setupSaid(page)], [[], ['Map: not noted', 'Deck: Exiles & Partisans']]);
  await page.locator('.setup-said .chip', { hasText: 'Deck' }).click();
  await page.click('[data-action="setup-next"]:text-is("Don’t note it")');
  assert.deepEqual(await setupSaid(page), ['Map: not noted', 'Deck: not noted']);
  const save = async () => {
    await page.click('#record-form button[type=submit]');
    await page.waitForSelector('#toast.show:has-text("Saved!")');
    return (await db.query(`select id, setup, expansions from public.plays where game_id = 'g-root' order by created_at desc limit 1`)).rows[0];
  };
  // Again, without it.
  await page.reload();
  await page.waitForSelector('#record-form');
  await page.selectOption('#record-game', 'g-root');
  await onlyAdaAndBen(page);
  await skipSetup(page);
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  const saved = await save();
  assert.deepEqual([saved.setup, saved.expansions ?? []], [{ Deck: 'Standard' }, []]);
  // A game recorded before without a word about the deck: opened and saved again, it still says nothing.
  await db.query('update public.plays set setup = null where id = $1', [saved.id]).catch(() => db.query(`update public.plays set setup = '{}' where id = $1`, [saved.id]));
  await page.reload();
  await go(page, '#mygames');
  const row = page.locator('.pf-game[data-accent="g-root"]').first();
  await row.locator('summary').first().click();
  await row.locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  assert.deepEqual(await setupSaid(page), ['Map: not noted', 'Deck: not noted']);
  await page.click('#record-form button[type=submit]');
  await settled(page);
  assert.deepEqual((await db.query('select setup from public.plays where id = $1', [saved.id])).rows[0].setup ?? {}, {});
  assert.deepEqual(page.errors, []);
});

test('the turn order when recording: drag the players’ rows, or use the arrow keys; only noted once you did', async () => {
  const page = await as(ada, '?db=test#record');
  await page.waitForSelector('#record-form');
  const rows = page.locator('#place-grid .place-row');
  const order = () => rows.locator('.player-cell > span:last-child').allInnerTexts();
  const turns = () => rows.locator('.turn-dot').allTextContents();
  const note = () => flat(page.locator('#turn-note'));
  const drag = async (name, onto) => {
    const at = async (n) => rows.filter({ hasText: n }).locator('.row-grip').boundingBox();
    await rows.filter({ hasText: name }).scrollIntoViewIfNeeded();
    const from = await at(name);
    await page.mouse.move(from.x + 12, from.y + 15);
    await page.mouse.down();
    await page.mouse.move(from.x + 12, from.y + 16); // the rows fold to the names, around the finger
    const [held, to] = [await at(name), await at(onto)];
    assert.ok(Math.abs(held.y - from.y) < 12, `stays under the finger: ${held.y - from.y}`);
    assert.equal(await page.locator('#place-grid .place-options').first().isVisible(), false);
    await page.mouse.move(to.x + 12, to.y + to.height / 2 + (to.y > held.y ? 8 : -8), { steps: 5 });
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('.place-row.dragging'));
    assert.equal(await page.locator('#place-grid .place-options').first().isVisible(), true);
  };
  assert.equal(await page.locator('.row-grip').count(), 0, 'no game yet');
  await page.selectOption('#record-game', { label: 'Azul' });
  await playing(page, ['Ada', 'Ben', 'Cleo']);
  assert.deepEqual((await order()).slice(0, 3), ['Ada', 'Ben', 'Cleo']);
  assert.equal(await page.locator('.row-grip').count(), 3);
  assert.equal(await note(), 'Turn order? Drag the players. Already right');
  await drag('Ada', 'Cleo');
  assert.deepEqual([(await order()).slice(0, 3), (await turns()).slice(0, 4)], [['Ben', 'Cleo', 'Ada'], ['1', '2', '3']]);
  assert.equal(await note(), 'In turn order: Ben went first. Don’t note it');
  await page.keyboard.press('ArrowUp');
  assert.deepEqual((await order()).slice(0, 3), ['Ben', 'Ada', 'Cleo']);
  await drag('Cleo', 'Ben');
  assert.deepEqual((await order()).slice(0, 3), ['Cleo', 'Ben', 'Ada']);
  // Someone who didn't play after all: the others move up; and back in their place.
  await takeOut(page, 'Ben');
  assert.deepEqual([await order(), await turns()], [['Cleo', 'Ada'], ['1', '2']]);
  await addPlayer(page, 'Ben');
  assert.deepEqual([await order(), await turns()], [['Cleo', 'Ben', 'Ada'], ['1', '2', '3']]);
  assert.equal(await overflow(page), 0);
  for (const [name, place] of [['Ada', 1], ['Ben', 2], ['Cleo', 3]]) await pickPlace(page, name, place);
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("Saved!")');
  const saved = async () => (await db.query(`select person_id p, turn from public.results where play_id = (select id from public.plays order by created_at desc limit 1) order by person_id`)).rows.map((r) => [r.p, r.turn]);
  assert.deepEqual(await saved(), [['p-ada', 3], ['p-ben', 2], ['p-cleo', 1]]);

  // Nobody looked at it: not noted. Right as it is: noted.
  await go(page, '#mygames');
  const edit = async () => {
    const played = page.locator('.pf-game[data-accent="g-azul"]').first();
    await played.locator('summary').first().click();
    await played.locator('[data-action="edit-result"]').click();
    await page.waitForSelector('#record-form');
  };
  const save = async () => {
    await page.click('#record-form button[type=submit]');
    await page.waitForFunction(() => !location.hash.startsWith('#record'));
  };
  await edit();
  assert.deepEqual((await order()).slice(0, 3), ['Cleo', 'Ben', 'Ada']);
  await page.click('[data-action="turns-clear"]');
  assert.deepEqual([(await order()).slice(0, 3), (await turns()).join('')], [['Ada', 'Ben', 'Cleo'], '']);
  await save();
  assert.deepEqual((await saved()).map((r) => r[1]), [null, null, null]);
  await edit();
  await page.click('[data-action="turns-open"]'); // it isn't noted for this game any more
  await page.click('[data-action="turns-right"]');
  await save();
  assert.deepEqual(await saved(), [['p-ada', 1], ['p-ben', 2], ['p-cleo', 3]]);
  assert.deepEqual(page.errors, []);
});

test('recording: factions and maps of the expansions at the table; the game says which ones it needed', async () => {
  await root(BOXES, { ada: ['Riverfolk'], cleo: ['Underworld'] });
  const page = await as(ada, '?db=test#record');
  await page.waitForSelector('#record-form');
  await page.selectOption('#record-game', 'g-root');
  const faction = (name) => page.locator('#place-grid .place-row', { hasText: name }).locator('[data-role="player-role"]');
  await onlyAdaAndBen(page);
  assert.deepEqual(await setupAsked(page), ['Map', 'Autumn'], 'Ada’s adds no map');
  await page.reload();
  await page.selectOption('#record-game', 'g-root');
  await countFor(page, 'Weekend');
  assert.equal((await whoPlayed(page)).length, 6, 'everyone in it');
  await takeOut(page, 'Fay');
  // Weekend: Ada, Ben, Cleo… play, so Cleo's Underworld is there too. Homeland is nobody's.
  assert.deepEqual(await offered(faction('Ada')), ['Marquise de Cat', 'Eyrie', 'Riverfolk Company', 'Lizard Cult', 'Underground Duchy']);
  assert.deepEqual(await setupAsked(page), ['Map', 'Autumn', 'Lake']);
  assert.equal(await page.locator('[data-role="expansion"]').count(), 0, 'nothing to tick: what’s picked says it');
  assert.equal(await flat(page.locator('#expansion-picker')), 'Someone else’s expansion on the table? + Homeland');
  // Cleo sits out: her box isn't there.
  await takeOut(page, 'Cleo');
  assert.deepEqual(await setupAsked(page), ['Map', 'Autumn'], 'only the game’s own');
  await page.click('[data-action="box-on-table"][data-id="Homeland"]');
  assert.deepEqual(await setupAsked(page), ['Map', 'Autumn', 'Marsh']);
  await setupPick(page, 'Marsh');
  assert.equal(await page.locator('#boxes-needed').textContent(), 'Played with Homeland.');
  await faction('Ada').selectOption('Lizard Cult');
  assert.equal(await page.locator('#boxes-needed').textContent(), 'Played with Riverfolk & Homeland.');
  await faction('Ada').selectOption('Eyrie');
  await faction('Ben').selectOption('Marquise de Cat');
  await takeOut(page, 'Dev', 'Eli');
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  assert.equal(await overflow(page), 0);
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("Saved!")');
  const { id, expansions, setup } = (await db.query(`select id, expansions, setup from public.plays where game_id = 'g-root' order by created_at desc limit 1`)).rows[0];
  assert.deepEqual([expansions, setup], [['Homeland'], { Map: 'Marsh' }], 'Riverfolk is Ada’s, but wasn’t needed');
  // Opened again to edit: what was picked is still there.
  await go(page, '#mygames');
  const row = page.locator('.pf-game[data-accent="g-root"]').first();
  await row.locator('summary').first().click();
  assert.match(await flat(row), /Map: Marsh Homeland/);
  await row.locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  assert.deepEqual(await setupSaid(page), ['Map: Marsh']);
  assert.equal(await page.locator('#boxes-needed').textContent(), 'Played with Homeland.');
  await page.click('#record-form button[type=submit]');
  await settled(page);
  assert.deepEqual((await db.query('select expansions from public.plays where id = $1', [id])).rows[0].expansions, ['Homeland']);
  assert.deepEqual([await overflow(page), ...page.errors], [0]);
});

test('an expansion that adds nothing to pick is ticked when you played with it; one that’s for more players says so', async () => {
  await db.query(`update public.games set max_players = 2, boxes = '[{"id":"xs","name":"Seafarers"},{"id":"x5","name":"5–6 Players","players":6}]' where id = 'g-wing'`);
  await db.giveBoxes('p-ada', 'g-wing', ['Seafarers', '5–6 Players']);
  const page = await as(ada, '?db=test#record');
  await page.waitForSelector('#record-form');
  await page.selectOption('#record-game', 'g-wing');
  await countFor(page, 'Weekend'); // six players
  assert.equal(await page.locator('.who-note').textContent(), 'Wingspan is for up to 2 players, or more with 5–6 Players: that’s asked next.');
  await page.click('[data-action="who-done"]');
  const ticks = page.locator('[data-role="expansion"]');
  assert.deepEqual(await ticks.evaluateAll((els) => els.map((el) => [el.value, el.checked])), [['Seafarers', false], ['5–6 Players', false]]);
  await setupPick(page);
  assert.match(await page.locator('#place-status').textContent(), /is for up to 2 players\. Played with 5–6 Players\? Tap Expansions\. Or take 4 out: tap Change by who played\./);
  const again = () => page.locator('.setup-said .chip', { hasText: 'Expansions' }).click();
  await again();
  await page.locator('.box-tick', { hasText: '5–6 Players' }).click();
  await setupPick(page);
  assert.doesNotMatch(await page.locator('#place-status').textContent(), /up to/);
  await again();
  await page.locator('.box-tick', { hasText: '5–6 Players' }).click();
  await page.locator('.box-tick', { hasText: 'Seafarers' }).click();
  await setupPick(page);
  await onlyAdaAndBen(page);
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("Saved!")');
  assert.deepEqual((await db.query(`select expansions from public.plays where game_id = 'g-wing' order by created_at desc limit 1`)).rows[0].expansions, ['Seafarers']);
  assert.deepEqual([await overflow(page), ...page.errors], [0]);
});

test('games recorded before: the expansions their factions and map say, not everything that was ticked; without those, what was ticked', async () => {
  await root(BOXES, { ada: ['Riverfolk', 'Underworld', 'Homeland'] });
  const all = '{Riverfolk,Underworld,Homeland}';
  const play = async (id, date, setup, roles) => {
    await db.query(`insert into public.plays (id, group_id, game_id, date, expansions, setup) values ($1, 'grp-bbbgbb', 'g-root', $2, $3, $4)`, [id, date, all, setup]);
    for (const [i, p] of ['p-ada', 'p-ben'].entries()) await db.query(`insert into public.results (play_id, person_id, rank, role) values ($1, $2, $3, $4)`, [id, p, i + 1, roles[i] ?? null]);
  };
  await play('r-b1', '2026-12-29', '{"Map":"Autumn"}', ['Lizard Cult', 'Eyrie']);
  await play('r-b2', '2026-12-28', null, []);
  const page = await as(ada, '?db=test#mygames');
  const chips = async (date) => {
    const row = page.locator('.pf-game', { hasText: date });
    await row.locator('summary').first().click();
    return row.locator('.chip.exp').allInnerTexts();
  };
  await page.waitForSelector('.pf-game');
  assert.deepEqual((await chips('29 Dec')).map((t) => t.replace('+ ', '')), ['Riverfolk']);
  assert.deepEqual((await chips('28 Dec')).map((t) => t.replace('+ ', '')), ['Riverfolk', 'Underworld', 'Homeland']);
  assert.deepEqual((await db.query(`select expansions from public.plays where id = 'r-b1'`)).rows[0].expansions, ['Riverfolk', 'Underworld', 'Homeland'], 'the record itself is as it was');
  assert.deepEqual([await overflow(page), ...page.errors], [0]);
});
