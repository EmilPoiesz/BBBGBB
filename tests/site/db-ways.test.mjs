// The site on the shared database: other ways to win than on points (dominance and the Vagabond's coalition in Root, four
// mermaids): what someone's row asks, what it does to the places, how it's shown, and adding one to a game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asked, faction, flat, goTo, latest, link, noPoints, open, pick, record, restrict, restrictions, wayPanel } from '../helpers/ways.mjs';
import { places, points, row, save, status, tapPlace } from '../helpers/recording.mjs';
import { fillNew, gamePage, go, overflow, playing, settled, setupPick, skipSetup, wonOn } from '../helpers/site.mjs';
import { db } from '../helpers/site-db.mjs';

test('Root: dominance gives up the points and comes last unless it worked; the Vagabond’s coalition goes with it; saved, shown, edited and counted', async () => {
  const page = await open('?db=test#home');
  await record(page, ['Ada', 'Ben', 'Cleo', 'Dev'], 'Standard');
  await faction(page, 'Ben', 'Marquise');
  await faction(page, 'Cleo', 'Vagabond');
  assert.equal(await asked(page, 'Ben'), null, 'nothing extra until you tap it');
  assert.equal(await link(page, 'Ben').textContent(), 'Not on points?');
  await points(page, 'Ada').fill('30');
  await points(page, 'Dev').fill('12');
  await link(page, 'Ben').click();
  assert.deepEqual(await asked(page, 'Ben'), { what: 'Dominance', offers: ['Mouse', 'Rabbit', 'Fox', 'Bird', 'Frog'] }, 'the only way for the Marquise');
  assert.equal(await points(page, 'Ben').isVisible(), false);
  assert.deepEqual(await places(page), { Ada: 1, Ben: 4, Cleo: 0, Dev: 2 }, 'last');
  await pick(page, 'Ben', 'Rabbit');
  await pick(page, 'Ben', 'Fox'); // one of them
  await link(page, 'Cleo').click();
  assert.deepEqual(await asked(page, 'Cleo'), { what: 'Coalition with', offers: ['Ada', 'Ben', 'Dev'] });
  assert.equal(await status(page), 'Tap who Cleo was in the coalition with.');
  await pick(page, 'Cleo', 'Ben');
  assert.deepEqual(await places(page), { Ada: 1, Ben: 3, Cleo: 3, Dev: 2 }, 'both last');
  assert.equal(await status(page), 'Ada takes the win!');
  assert.equal(await overflow(page), 0);
  // It worked: tap 1st for either of them.
  await tapPlace(page, 'Cleo', 1);
  assert.deepEqual(await places(page), { Ada: 3, Ben: 1, Cleo: 1, Dev: 4 });
  assert.equal(await status(page), 'Ben & Cleo share the win!');
  assert.equal(flat(await page.locator('#points-note').innerText()), '', 'nothing left to explain');
  await save(page);
  const game = await latest();
  assert.deepEqual(game.results, {
    Ada: [3, 30, null], Ben: [1, null, { way: 'Dominance', picks: ['Fox'] }], Cleo: [1, null, { way: 'Coalition', with: 'p-ben' }], Dev: [4, 12, null],
  });
  assert.equal(game.won_by, null);

  await go(page, '#stats/g-root');
  await page.locator('.role-stats', { hasText: 'By way to win' }).locator('summary').click();
  const table = await page.locator('.role-stats', { hasText: 'By way to win' }).locator('tr').evaluateAll((trs) => trs.map((tr) => [...tr.cells].map((c) => c.textContent).join(' ')));
  assert.deepEqual(table, ['Played for Tried Won', `Points ${table[1].match(/\d+ \d+/)[0]}`, 'Coalition 1 1', 'Dominance 1 1', 'Fox 1 1']);
  await page.locator('.pf-games details summary').first().click();
  const list = await page.locator('.pf-games .result-list').first().locator('li').allInnerTexts();
  assert.match(flat(list.find((x) => x.includes('Marquise'))), /Ben Marquise · Dominance \(Fox\)/);
  assert.match(flat(list.find((x) => x.includes('Vagabond'))), /Cleo Vagabond · Coalition with Ben/);

  // Editing: as it was. It didn't work after all.
  await page.locator('.pf-game-more [data-action="edit-result"]').first().click();
  await page.waitForSelector('#record-form');
  assert.deepEqual(await places(page), { Ada: 3, Ben: 1, Cleo: 1, Dev: 4 });
  assert.deepEqual(await row(page, 'Ben').locator('.aim-slot input:checked').evaluateAll((els) => els.map((x) => x.value)), ['Fox']);
  await tapPlace(page, 'Ben', 3);
  await tapPlace(page, 'Ada', 1);
  await tapPlace(page, 'Dev', 2);
  assert.deepEqual(await places(page), { Ada: 1, Ben: 3, Cleo: 3, Dev: 2 }, 'Cleo goes with Ben');
  await link(page, 'Cleo').click(); // on points after all
  assert.equal(await points(page, 'Cleo').isVisible(), true);
  await points(page, 'Cleo').fill('20');
  await save(page);
  assert.deepEqual((await latest()).results.Cleo.slice(1), [20, null]);
  // Its history says so.
  await go(page, '#mygames');
  const card = page.locator('.pf-game[data-accent="g-root"]').first();
  await card.locator('summary').first().click();
  await card.locator('.pl-history summary').click();
  await page.waitForFunction(() => document.querySelector('.pl-log')?.children.length > 1);
  assert.match(await card.locator('.pl-log').innerText(), /Cleo played for: Coalition with Ben → none/);
  assert.deepEqual(page.errors, []);
});

test('Root: the frogs’ dominance can be picked before anyone’s faction; saving asks when nobody turns out to play the Diaspora', async () => {
  const page = await open('?db=test#home');
  const games = async () => (await db.query(`select count(*)::int n from public.plays where game_id = 'g-root'`)).rows[0].n;
  await record(page, ['Ada', 'Ben', 'Cleo'], 'Standard');
  await link(page, 'Ben').click();
  await pick(page, 'Ben', 'Frog');
  for (const [name, place] of [['Ben', 1], ['Ada', 2], ['Cleo', 3]]) await tapPlace(page, name, place);
  await faction(page, 'Ben', 'Marquise');
  await faction(page, 'Cleo', 'Twilight Council'); // from Homeland too, but not the frogs
  assert.deepEqual(page.dialogs, [], 'not before it’s saved');
  const before = await games();
  page.answer = false;
  await page.click('#record-form button[type=submit]');
  await settled(page);
  assert.deepEqual(page.dialogs, ['Ben won with Dominance (Frog), but nobody is noted as Lilypad Diaspora.\n\nSave it anyway?']);
  assert.equal(await games(), before, 'not saved');
  assert.deepEqual((await row(page, 'Ben').locator('.aim-slot input:checked').evaluateAll((els) => els.map((x) => x.value))).slice(-1), ['Frog'], 'all still there');
  // Put right: nothing to ask.
  await faction(page, 'Cleo', 'Lilypad Diaspora');
  await save(page);
  assert.equal(page.dialogs.length, 1);
  assert.equal(await games(), before + 1);
  assert.deepEqual((await latest()).results.Ben, [1, null, { way: 'Dominance', picks: ['Frog'] }]);
  // Or saved as it is; also when it didn't work.
  page.answer = true;
  await record(page, ['Ada', 'Ben', 'Cleo', 'Dev'], 'Standard');
  await faction(page, 'Ben', 'Marquise');
  await link(page, 'Ben').click();
  await pick(page, 'Ben', 'Frog');
  for (const [name, place] of [['Ada', 1], ['Cleo', 2], ['Dev', 3], ['Ben', 4]]) await tapPlace(page, name, place);
  await save(page);
  assert.match(page.dialogs[1], /^Ben went for Dominance \(Frog\), but nobody is noted as Lilypad Diaspora\./);
  assert.deepEqual((await latest()).results.Ben, [4, null, { way: 'Dominance', picks: ['Frog'] }]);
  assert.deepEqual(page.errors, []);
});

test('points typed, and 1st tapped for someone without the most: “How did they win?” offers the ways there are', async () => {
  const page = await open('?db=test#home');
  await record(page, ['Ada', 'Ben', 'Cleo', 'Dev'], 'Standard');
  for (const [name, n] of [['Ada', 30], ['Ben', 14], ['Cleo', 9], ['Dev', 21]]) await points(page, name).fill(String(n));
  await tapPlace(page, 'Ben', 1);
  assert.match(flat(await page.locator('#points-note').innerText()), /How did Ben win\? Dominance Coalition/i);
  assert.equal(await page.locator('[name="won-by"]').count(), 0);
  await page.locator('#points-note button', { hasText: 'Dominance' }).click();
  assert.deepEqual(await places(page), { Ada: 2, Ben: 1, Cleo: 4, Dev: 3 }, 'still 1st');
  await pick(page, 'Ben', 'Bird');
  assert.equal(flat(await page.locator('#points-note').innerText()), '');
  await save(page);
  assert.deepEqual((await latest()).results.Ben, [1, null, { way: 'Dominance', picks: ['Bird'] }]);
  assert.deepEqual(page.errors, []);
});

test('an expansion can add to a way to win: Homeland’s frogs, there when someone at the table has Homeland', async () => {
  // Root as someone fills it in by hand: dominance with a frog among the game's own suits, and nothing with Homeland but its factions.
  const boxes = [{ id: 'xh', name: 'Homeland', roles: ['Lilypad Diaspora'] }, { id: 'xo', name: 'Otters', setup: {} }];
  await db.query(`update public.games set roles = '{Marquise,Eyrie,Vagabond,Lilypad Diaspora}', boxes = $1, setup = $2, scores_points = true where id = 'g-root'`, [
    JSON.stringify(boxes),
    JSON.stringify([{ label: 'Dominance', options: ['Fox', 'Frog'], win: { noPoints: true } }, { label: 'Coalition', options: [], win: { shares: true } }]),
  ]);
  await db.giveBoxes('p-ada', 'g-root', ['Homeland']);
  const page = await open('?db=test#mylibrary');
  const box = (name) => page.locator('.box-item', { has: page.locator('strong', { hasText: name }) });
  const edit = async () => {
    await (await gamePage(page, 'g-root')).locator('[data-action="edit-game"]').click();
    await page.waitForSelector('#game-page:not([hidden])');
    await page.click('#exp-section > summary');
  };
  const savedGame = async () => {
    await page.click('#game-save');
    await page.waitForSelector('#game-page', { state: 'hidden' });
    return (await db.query(`select setup, boxes from public.games where id = 'g-root'`)).rows[0];
  };
  await edit();
  await box('Homeland').locator('> summary').click();
  assert.deepEqual(await box('Homeland').locator('.box-adds .link-btn').allTextContents(), ['+ dominance', '+ choice per game', '+ choice per player'], 'what it has none of yet; a coalition has nothing to add to');
  for (const suit of ['Frog', 'Toad']) {
    if (suit === 'Frog') await box('Homeland').locator('.box-adds .link-btn', { hasText: '+ dominance' }).click();
    await page.keyboard.type(suit);
    await page.keyboard.press('Enter');
  }
  assert.equal(await box('Homeland').locator('summary small').textContent(), 'New: 1 faction, 2 dominances');
  assert.equal(await overflow(page), 0);
  await box('Homeland').locator('[data-action="box-row-remove"][aria-label="Remove Toad"]').click();
  const way = page.locator('.way-choice').first();
  const values = (loc) => loc.evaluateAll((els) => els.map((x) => x.value));
  assert.deepEqual([await values(way.locator('.setup-options li[data-row] input')), await way.locator('.by-box .exp-label').allTextContents(), await values(way.locator('.by-box li[data-row] input'))], [['Fox'], ['Homeland'], ['Frog']], 'the frog is under Homeland now');
  await way.locator('.setup-label').fill('Dominance card'); // a new name goes for the expansion too
  const game = await savedGame();
  assert.deepEqual(game.boxes.map((b) => b.setup), [{ 'Dominance card': ['Frog'] }, undefined]);
  assert.deepEqual([game.setup[0], game.setup[2]], [{ label: 'Dominance card', options: ['Fox', 'Frog'], win: {} }, noPoints('Dominance card')]);
  await edit();
  assert.deepEqual([await savedGame()], [game], 'opened and saved: the same');

  // Recording: Ada has Homeland, so the frog is there, whatever factions are noted.
  await record(page, ['Ada', 'Ben', 'Cleo']);
  await link(page, 'Ben').click();
  await pick(page, 'Ben', 'Dominance card');
  const offers = async () => (await asked(page, 'Ben')).offers.filter((x) => ['Fox', 'Frog'].includes(x));
  assert.deepEqual(await offers(), ['Fox', 'Frog']);
  await faction(page, 'Ada', 'Marquise');
  await faction(page, 'Ben', 'Eyrie');
  await faction(page, 'Cleo', 'Vagabond');
  assert.deepEqual(await offers(), ['Fox', 'Frog']);
  assert.equal(await page.locator('#boxes-needed').textContent(), '');
  // Picked, it says Homeland was there.
  await pick(page, 'Ben', 'Frog');
  assert.equal(await page.locator('#boxes-needed').textContent(), 'Played with Homeland.');
  for (const [name, place] of [['Ben', 1], ['Ada', 2], ['Cleo', 3]]) await tapPlace(page, name, place);
  await save(page);
  assert.deepEqual(page.dialogs, ['Ben won with Dominance card (Frog), but nobody is noted with any faction from Homeland.\n\nSave it anyway?'], 'which faction it needs isn’t set: any from Homeland');
  const play = await latest();
  assert.deepEqual([play.results.Ben[2], play.expansions], [{ way: 'Dominance card', picks: ['Frog'] }, ['Homeland']]);
  // Nobody with Homeland at the table: no frogs.
  await db.query(`delete from public.copies where game_id = 'g-root' and box is not null`);
  const other = await open('?db=test#home');
  await record(other, ['Ada', 'Ben', 'Cleo']);
  await link(other, 'Ben').click();
  await pick(other, 'Ben', 'Dominance card');
  assert.deepEqual((await asked(other, 'Ben')).offers.filter((x) => ['Fox', 'Frog'].includes(x)), ['Fox']);
  assert.deepEqual([...page.errors, ...other.errors], []);
});

test('any game: a way to win is added in its dialog, asked when it’s recorded, and a new name goes for the games before', async () => {
  const page = await open('?db=test#mylibrary');
  const edit = async (game) => {
    await (await gamePage(page, { Azul: 'g-azul', Wingspan: 'g-wing', Root: 'g-root' }[game])).locator('[data-action="edit-game"]').click();
    await page.waitForSelector('#game-page:not([hidden])');
  };
  const saved = async () => {
    await page.click('#game-save');
    await page.waitForSelector('#game-page', { state: 'hidden' });
  };
  await edit('Azul');
  await page.locator('#way-list .add-tile').click();
  await saved(); // nothing typed: nothing added
  assert.deepEqual((await db.query(`select setup, scores_points from public.games where id = 'g-azul'`)).rows[0], { setup: [], scores_points: null });
  await edit('Azul');
  await wonOn(page, 'Most points');
  await fillNew(page.locator('#way-new'), 'Siege');
  await page.keyboard.press('Enter');
  const panel = await wayPanel(page, 0); // it's there for what goes with it
  await restrict(panel, 'excludes', 'Most points');
  assert.deepEqual(await restrictions(await goTo(page.locator('.ask'), 'Most points')), ['excludes Siege (way to win)'], 'it goes both ways');
  await page.locator('.way-choice [data-action="remove-setup-choice"]').click();
  await page.locator('#way-list .row-has').waitFor({ state: 'detached' }); // its restriction goes with it
  // With nothing else there, it's only from how many players that's left to say.
  await page.locator('.points-row [data-action="row-restriction"]').click();
  assert.equal(await page.evaluate(() => document.activeElement.className), 'restriction-players');
  await page.locator('.points-row [data-action="remove-restriction"]').click();
  await fillNew(page.locator('#way-new'), 'Four mermaids'); // (“Add” needn't be tapped)
  assert.equal(await overflow(page), 0);
  await saved();
  assert.deepEqual((await db.query(`select setup from public.games where id = 'g-azul'`)).rows[0].setup, [{ label: 'Four mermaids', options: [], win: {} }]);

  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Azul' });
  await playing(page, ['Ada', 'Ben']);
  assert.equal(await page.locator('.setup-step').count(), 0, 'not a setup choice');
  await points(page, 'Ada').fill('34');
  await points(page, 'Ben').fill('12');
  await tapPlace(page, 'Ben', 1);
  await page.locator('#points-note button', { hasText: 'Four mermaids' }).click();
  assert.equal(await points(page, 'Ben').inputValue(), '12', 'their points stay');
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [2, 34, null], Ben: [1, 12, { way: 'Four mermaids' }] });

  await edit('Azul');
  await page.locator('.way-choice .setup-label').fill('4 mermaids');
  await saved();
  assert.deepEqual((await latest()).results.Ben[2], { way: '4 mermaids' });

  // Root: opened and saved, everything about its ways is as it was; and it follows new names.
  const ways = async () => (await db.query(`select setup from public.games where id = 'g-root'`)).rows[0].setup.filter((c) => c.win);
  const before = await ways();
  await edit('Root');
  assert.deepEqual(await page.locator('#way-list > li:not(.add-row)').evaluateAll((els) => els.map((el) => [el.querySelector('input').value, el.querySelector('.row-has')?.title])), [
    ['Most points', 'Most points: 1 restriction'],
    ['Dominance', 'Dominance: 5 options, 3 restrictions'],
    ['Coalition', 'Coalition: joins another player, 2 restrictions'],
  ], 'points are one of them');
  assert.deepEqual([await restrictions(await wayPanel(page, 0)), await restrictions(await wayPanel(page, 1))], [['from 3 players', 'excludes Most points', 'excludes Vagabond'], ['from 4 players', 'requires Vagabond']]);
  assert.equal(await page.locator('.way-choice > .row-panel:visible').count(), 1, 'one at a time');
  // What an expansion adds, by whose it is, and in the order it's asked.
  await page.click('#exp-section > summary');
  const homeland = page.locator('.box-item', { has: page.locator('strong', { hasText: /^Homeland$/ }) });
  assert.equal(await homeland.locator('summary small').textContent(), 'New: 3 factions, 3 vagabond characters, 12 knave captains, 2 maps, 3 landmarks, 1 dominance');
  await homeland.locator('> summary').click();
  assert.deepEqual(await homeland.locator('.exp-list').evaluateAll((els) => els.map((el) => el.parentElement.querySelector(':scope > * > [data-choice-field="label"]')?.value ?? el.previousElementSibling.textContent)), ['Faction', 'Captains', 'Vagabond character', 'Map', 'Landmarks', 'Dominance']);
  assert.deepEqual(await homeland.locator('.box-adds .link-btn').allTextContents(), ['+ hireling', '+ choice per game', '+ choice per player'], 'what it has none of yet');
  assert.deepEqual(await homeland.locator('.add-tile').allTextContents(), ['+ Add a captain', '+ Add a faction', '+ Add a character', '+ Add a map', '+ Add a landmark', '+ Add a dominance'], 'and the rest where it is');
  // The restrictions are under what they're about, which has a › then: both of two that exclude each other, just the one that requires something.
  assert.deepEqual(await homeland.locator('.row-has').evaluateAll((els) => els.map((el) => el.title)), ['Lilypad Diaspora: 1 restriction', 'Twilight Council: 1 restriction', 'Knaves of the Deepwood: picks 3 of 12 captains, 2 restrictions', 'Frog: 1 restriction']);
  for (const [name, all] of Object.entries({ 'Lilypad Diaspora': ['excludes River Roamers'], 'Twilight Council': ['excludes Sunny Advocates'], 'Knaves of the Deepwood': ['excludes The Exile (hireling)', 'excludes Vagabond'], Frog: ['requires Lilypad Diaspora'] })) {
    assert.deepEqual((await restrictions(await goTo(homeland, name))).toSorted(), all, name);
  }
  await page.click('#roles-section > summary');
  assert.deepEqual((await restrictions(await goTo(page.locator('#roles-section'), 'Vagabond'))).toSorted(), ['excludes Dominance (way to win)', 'excludes Knaves of the Deepwood', 'excludes The Exile (hireling)'], 'the other way round on the game’s own list');
  await page.locator('.box-item > summary', { hasText: 'Squires & Disciples' }).click();
  assert.deepEqual(await restrictions(page.locator('.box-item[open]')), []);
  assert.deepEqual(await page.locator('.box-group[data-type="Hirelings"] strong').allTextContents(), ['Marauder Hirelings & Hireling Box', 'Riverfolk Hirelings', 'Underworld Hirelings', 'Homeland Hirelings']);
  await page.locator('.box-item > summary', { hasText: 'Hireling Box' }).click();
  assert.deepEqual(await restrictions(page.locator('.box-item[open]')), []);
  assert.deepEqual(await restrictions(await goTo(page.locator('.box-item[open]'), 'Vault Keepers')), ['excludes Keepers in Iron']);
  assert.deepEqual(await restrictions(await goTo(page.locator('.box-item[open]'), 'Flame Bearers')), ['excludes Lord of the Hundreds']);
  const under = (label) => page.locator('.box-item[open] .restriction-that').first().locator(`optgroup[label="${label}"] option`).allTextContents();
  assert.deepEqual([await under('Decks'), await under('Marauder'), await under('Riverfolk Hirelings')], [
    ['Exiles & Partisans', 'Squires & Disciples'],
    ['Lord of the Hundreds', 'Keepers in Iron', 'Forest Patrol (hireling)', 'Last Dynasty (hireling)', 'Spring Uprising (hireling)', 'The Exile (hireling)'],
    ['Riverfolk Flotilla', 'Warm Sun Prophets', 'Highway Bandits'],
  ], 'what it is, unless the heading says so');
  assert.equal(await overflow(page), 0);
  await saved();
  assert.deepEqual(await ways(), before);
  const labels = (await db.query(`select setup from public.games where id = 'g-root'`)).rows[0].setup.map((c) => c.label);
  assert.deepEqual([...new Set(labels)], ['Character', 'Captains', 'Map', 'Deck', 'Landmarks', 'Hirelings', 'Dominance', 'Coalition', 'From', 'Not together', 'Requires'], 'called what they were');
  await edit('Root');
  await page.click('#roles-section summary');
  await page.locator('#role-list li', { has: page.locator('input') }).locator('input').evaluateAll((els) => {
    const el = els.find((x) => x.value === 'Vagabond');
    el.value = 'The Vagabond';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await (await wayPanel(page, 0)).locator('.setup-options input').nth(2).fill('Foxes');
  await saved();
  assert.equal((await ways())[0].options[2], 'Foxes');
  assert.deepEqual((await db.query(`select setup from public.games where id = 'g-root'`)).rows[0].setup.filter((c) => c.needs || c.of?.[0] === 'Dominance').map((c) => c.options), [
    ['Dominance'], ['Dominance', 'Most points'], ['Dominance', 'The Vagabond'], ['Frog', 'Lilypad Diaspora'], ['Coalition', 'The Vagabond'],
  ]);
  assert.deepEqual(page.errors, []);
});

test('any game: an option of a way to win that needs a faction is set in the app; saving asks', async () => {
  // Nothing like Root: a siege by land or sea; the sea comes with an expansion.
  const boxes = [
    { id: 'xt', name: 'Tides', roles: ['Sailors', 'Divers'], setup: { Siege: ['Sea'] } },
    { id: 'xp', name: 'Pacts', setup: { Treaty: ['Long truce'] } },
  ];
  const start = [
    { label: 'Treaty', options: ['Open war', 'Truce', 'Long truce'] },
    { label: 'Siege', options: ['Land', 'Sea'], win: { noPoints: true } },
  ];
  await db.query(`update public.games set role_label = 'House', roles = '{Bears,Wolves,Sailors,Divers}', boxes = $1, setup = $2, scores_points = true where id = 'g-root'`, [JSON.stringify(boxes), JSON.stringify(start)]);
  await db.giveBoxes('p-ada', 'g-root', ['Tides', 'Pacts']);
  const page = await open('?db=test#mylibrary');
  const edit = async () => {
    await (await gamePage(page, 'g-root')).locator('[data-action="edit-game"]').click();
    await page.waitForSelector('#game-page:not([hidden])');
    await page.click('#exp-section > summary');
  };
  const saved = async () => {
    await page.click('#game-save');
    await page.waitForSelector('#game-page', { state: 'hidden' });
    return (await db.query(`select setup from public.games where id = 'g-root'`)).rows[0].setup;
  };
  const box = (name) => page.locator('.box-item', { has: page.locator('strong', { hasText: name }) });
  const card = page.locator('.way-choice').first();
  const siegePanel = () => wayPanel(page, 0);
  await edit();
  // Everything there is, under what it comes with; also a way to win itself. (In its own panel: not a part of itself.)
  const offers = (loc) => loc.evaluate((el) => [...el.children].map((x) => (x.label && x.matches('optgroup') ? [x.label, ...[...x.children].map((o) => o.textContent)] : x.textContent)));
  await (await siegePanel()).locator('[data-action="row-restriction"]').first().click();
  assert.equal(await page.evaluate(() => document.activeElement.className), 'restriction-that', 'straight to which one');
  assert.deepEqual(await offers(card.locator('.restriction-that').last()), ['Which one?', ['Root', 'Most points', 'Bears', 'Wolves', 'Open war (treaty)', 'Truce (treaty)'], ['Tides', 'Sailors', 'Divers'], ['Pacts', 'Long truce (treaty)']]);
  await card.locator('[data-action="row-close"]').first().click();
  await page.click('#game-save');
  assert.equal(await page.locator('#game-error').textContent(), 'Finish “Siege excludes …”, or remove it.');
  await card.locator('[data-action="remove-restriction"]').last().click(); // (it's open again)
  await page.click('#roles-section > summary');
  const bears = await goTo(page.locator('#roles-section'), 'Bears');
  await bears.locator('[data-action="row-restriction"]').click();
  assert.deepEqual(await offers(bears.locator('.restriction-that')), ['Which one?', ['Root', 'Most points', 'Wolves', 'Open war (treaty)', 'Truce (treaty)', 'Siege (way to win)', 'Land (siege)'], ['Tides', 'Sailors', 'Divers', 'Sea (siege)'], ['Pacts', 'Long truce (treaty)']]);
  await bears.locator('[data-action="remove-restriction"]').click();
  const land = await goTo(await siegePanel(), 'Land');
  await land.locator('[data-action="row-restriction"]').click();
  await land.locator('.restriction-kind').selectOption({ label: 'requires' });
  await page.click('#game-save');
  assert.equal(await page.locator('#game-error').textContent(), 'Finish “Land requires …”, or remove it.');
  await land.locator('.restriction-that').selectOption({ label: 'Bears' });
  assert.equal(await overflow(page), 0);
  // With an expansion: under what it's about.
  await box('Tides').locator('> summary').click();
  for (const [i, house] of ['Sailors', 'Divers'].entries()) { // either of two
    const sea = await goTo(box('Tides'), 'Sea');
    await sea.locator('[data-action="row-restriction"]').click();
    await sea.locator('.restriction-kind').nth(i).selectOption({ label: 'requires' });
    await sea.locator('.restriction-that').nth(i).selectOption({ label: house });
  }
  assert.deepEqual([await restrictions(await goTo(await siegePanel(), 'Land')), await restrictions(await goTo(await siegePanel(), 'Sea'))], [['requires Bears'], ['requires Sailors', 'requires Divers']]);
  // By another name it's still that one.
  await card.locator('.setup-options li[data-row] > .row-line > input').fill('Overland');
  const now = await saved();
  const requires = (...options) => ({ label: 'Requires', options, needs: true, of: ['Siege', ''] });
  const siege = { label: 'Siege', options: ['Overland', 'Sea'], win: {} };
  const without = noPoints('Siege'); // (it was part of the way to win before)
  assert.deepEqual(now, [start[0], siege, without, requires('Overland', 'Bears'), requires('Sea', 'Sailors'), requires('Sea', 'Divers')]);
  await edit();
  assert.deepEqual(await saved(), now, 'opened and saved: the same');

  // Recording: by sea takes a house of the sea, one or the other.
  const house = (name, role) => faction(page, name, role);
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Root' });
  await playing(page, ['Ada', 'Ben', 'Cleo']);
  await setupPick(page, 'Long truce');
  await skipSetup(page);
  await points(page, 'Ada').fill('30');
  await points(page, 'Cleo').fill('15');
  await house('Ben', 'Wolves');
  await link(page, 'Ben').click();
  await pick(page, 'Ben', 'Sea');
  assert.deepEqual(await places(page), { Ada: 1, Ben: 3, Cleo: 2 });
  page.answer = false;
  await page.click('#record-form button[type=submit]');
  assert.deepEqual(page.dialogs, ['Ben went for Siege (Sea), but nobody is noted as Sailors or Divers.\n\nSave it anyway?']);
  await house('Cleo', 'Divers');
  await save(page);
  assert.equal(page.dialogs.length, 1);
  assert.deepEqual((await latest()).results.Ben, [3, null, { way: 'Siege', picks: ['Sea'] }]);

  // Taken off: gone from the game too.
  await edit();
  await (await goTo(await siegePanel(), 'Overland')).locator('[data-action="remove-restriction"]').click();
  assert.deepEqual(await saved(), [start[0], siege, without, requires('Sea', 'Sailors'), requires('Sea', 'Divers')]);
  // As it was kept before, on the way to win: read the same, and kept as the rest when it's saved.
  await db.query(`update public.games set setup = $1 where id = 'g-root'`, [JSON.stringify([start[0], { ...siege, win: { noPoints: true, only: { Sea: ['Sailors', 'Divers'] } } }])]);
  await page.reload();
  await edit();
  assert.deepEqual(await saved(), [start[0], siege, without, requires('Sea', 'Sailors'), requires('Sea', 'Divers')]);
  // A way to win itself has them too, also with something of an expansion's; what it excludes has it there too.
  await edit();
  await restrict(await siegePanel(), 'requires', 'Sailors');
  await restrict(await siegePanel(), 'excludes', 'Divers');
  await saved();
  await edit();
  assert.deepEqual(await restrictions(await siegePanel()), ['excludes Most points', 'requires Sailors', 'excludes Divers']);
  await box('Tides').locator('> summary').click();
  assert.deepEqual(await restrictions(await goTo(box('Tides'), 'Divers')), ['excludes Siege (way to win)']);
  assert.deepEqual(await page.locator('.box-item[open] .row-has').evaluateAll((els) => els.map((el) => el.title)), ['Divers: 1 restriction', 'Sea: 2 restrictions'], 'the Sailors don’t require anything');
  assert.deepEqual(page.errors, []);
});
