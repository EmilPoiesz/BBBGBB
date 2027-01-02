// The site on the shared database: the lists in a game's form, with what expansions bring under their names, and what doesn't
// go together: excludes and requires, set under what they're about, and asked about when a game is saved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, added, box, card, game, goTo, lastPlay, lineOf, offered, onlyAdaAndBen, open, own, pickPlace, removeAdded, restrict, root, saveGame } from '../helpers/expansions.mjs';
import { fillNew, go, overflow, setupAsked, setupPick, skipSetup, toast } from '../helpers/site.mjs';
import { ada, as, db } from '../helpers/site-db.mjs';

/** A game with three factions of its own and an expansion that brings two more, relics, and something the Machinists pick. */
const relics = async () => {
  const boxes = [
    { id: 'xf', name: 'Frontier', roles: ['Machinists', 'Drifters'], setup: { Tools: ['Drill', 'Lens', 'Rope'], Relics: ['Idol', 'Mask'] } },
    { id: 'xd', name: 'Depths', roles: ['Divers'], setup: { Relics: ['Pearl'] } },
  ];
  await root(boxes, { ada: ['Frontier', 'Depths'] });
  await db.query(`update public.games set roles = '{Marquise de Cat,Eyrie,Alliance,Machinists,Drifters,Divers}', setup = $1 where id = 'g-root'`, [
    JSON.stringify([
      { label: 'Map', options: ['Autumn'] },
      { label: 'Relics', options: ['Idol', 'Mask', 'Pearl'], several: true },
      { label: 'Tools', options: ['Drill', 'Lens', 'Rope'], for: 'Machinists', pick: 2 },
    ]),
  ]);
};
/** The form of Root, with its lists open. */
const editRoot = async (page) => {
  await card(page).locator('[data-action="edit-game"]').click();
  for (const s of ['#roles-section', '#setup-section', '#exp-section']) await page.click(`${s} > summary`);
};

test('choices that only come with expansions are on the game’s own lists, under their names, and on the expansions', async () => {
  await relics();
  const page = await as(ada, '?db=test#mylibrary/g-root');
  page.setDefaultTimeout(5000);
  await editRoot(page);
  // The game itself: its own map, and the relics, with nothing of its own. What an expansion's faction picks is under that one.
  assert.deepEqual(await page.locator('#roles-section .setup-choice:visible, #setup-section .setup-choice:visible').evaluateAll((els) => els.map((el) => el.querySelector('.setup-label').value)), ['Map', 'Relics']);
  assert.deepEqual([(await own(page)).Relics, await page.locator('.own-label:visible').allTextContents()], [['Frontier: Idol, Mask', 'Depths: Pearl'], ['Root']], 'the place for one of the game’s own says so');
  assert.deepEqual(await page.locator('#roles-section .row-has').evaluateAll((els) => els.map((el) => [el.getAttribute('aria-label'), el.getAttribute('aria-expanded')])), [['Machinists: picks 2 of 3 tools', 'false']]);
  assert.deepEqual([await page.locator('[data-count="roles"]').textContent(), await page.locator('[data-count="setup"]').textContent()], [' · 3 factions + 3 from expansions', ' · 1 choice + 1 from expansions']);
  // On the expansion: who picks how many of what, and that there's more than one relic.
  await open(page, 'Frontier');
  const [tools, relic] = ['Tools', 'Relics'].map((what) => box(page, 'Frontier').locator(`.box-choice:has(> .setup-head [value="${what}"])`));
  assert.deepEqual(await added(page, 'Frontier'), { Faction: ['Machinists', 'Drifters'], Tools: ['Drill', 'Lens', 'Rope'], Relics: ['Idol', 'Mask'] });
  // What a faction picks is under it once you tap that, and stays as you left it.
  const has = box(page, 'Frontier').locator('.row-has');
  assert.equal(await has.getAttribute('aria-label'), 'Machinists: picks 2 of 3 tools');
  assert.ok(await tools.isHidden());
  await has.click();
  assert.deepEqual([await tools.locator('.choice-for').isVisible(), await tools.locator('[data-choice-field="pick"]').inputValue(), await relic.locator('[type=checkbox]').isChecked()], [false, '2', true]);
  await add(page, 'Frontier', 'machinist tool', 'Saw');
  assert.deepEqual([await has.getAttribute('aria-label'), await tools.isVisible()], ['Machinists: picks 2 of 4 tools', true]);
  await removeAdded(page, 'Frontier', 'Saw');
  // Without that faction it asks who; then it's under them.
  await removeAdded(page, 'Frontier', 'Machinists');
  assert.deepEqual(await tools.locator('.choice-for option').allTextContents(), ['Who picks it?', 'Every player', 'Drifters']);
  await tools.locator('.choice-for').focus();
  await tools.locator('.choice-for').selectOption({ label: 'Drifters' });
  await box(page, 'Frontier').locator('.row-has[aria-expanded="true"][aria-label^="Drifters"]').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.value), 'Tools', 'still there for the keyboard');
  await add(page, 'Frontier', 'faction', 'Machinists');
  await has.click(); // (you were at the new one)
  await tools.locator('[data-choice-field="pick"]').fill('1');
  await relic.locator('.setup-several').click();
  await relic.locator('[data-choice-field="label"]').fill('');
  await relic.locator('[data-choice-field="label"]').blur(); // it can't do without a name
  await relic.locator('[data-choice-field="label"]').fill('Treasures');
  await page.keyboard.press('Enter');
  await box(page, 'Frontier').locator('summary small', { hasText: /^New: 2 factions, 3 drifter tools, 2 treasures$/ }).waitFor();
  assert.deepEqual((await own(page)).Treasures, ['Frontier: Idol, Mask', 'Depths: Pearl']);
  assert.equal(await page.locator('#setup-section [data-action="remove-setup-choice"]:visible').count(), 1, 'just the map: what comes with an expansion is taken off there');
  // The other expansion with relics has the same; the tools are none of its business.
  await open(page, 'Depths');
  assert.deepEqual(await added(page, 'Depths'), { Faction: ['Divers'], Treasures: ['Pearl'] });
  // Something for its own faction to pick.
  await box(page, 'Depths').locator('[aria-label="Faction from Depths"]').click();
  await box(page, 'Depths').locator('[data-action="role-pick"]').click();
  for (const suit of ['Suit', 'Brass', 'Rubber']) {
    await page.keyboard.type(suit);
    await page.keyboard.press('Enter');
  }
  assert.deepEqual(await added(page, 'Depths'), { Faction: ['Divers'], Suit: ['Brass', 'Rubber'], Treasures: ['Pearl'] });
  assert.equal(await overflow(page), 0);
  await saveGame(page);
  let now = await game();
  assert.deepEqual(now.setup, [
    { label: 'Tools', options: ['Drill', 'Lens', 'Rope'], for: 'Drifters', pick: 1 },
    { label: 'Suit', options: ['Brass', 'Rubber'], for: 'Divers', pick: 1 },
    { label: 'Map', options: ['Autumn'] },
    { label: 'Treasures', options: ['Idol', 'Mask', 'Pearl'] },
  ]);
  assert.deepEqual(now.boxes.map((b) => b.setup), [{ Tools: ['Drill', 'Lens', 'Rope'], Treasures: ['Idol', 'Mask'] }, { Suit: ['Brass', 'Rubber'], Treasures: ['Pearl'] }]);
  // Opened and saved again: nothing changes.
  await editRoot(page);
  await saveGame(page);
  assert.deepEqual((await game()).setup, now.setup);
  // The game has a treasure of its own after all.
  await editRoot(page);
  await page.locator('#setup-list .setup-options .add-tile').last().click();
  await page.keyboard.type('Crown');
  await page.keyboard.press('Enter');
  assert.deepEqual((await own(page)).Treasures, ['Crown', 'Frontier: Idol, Mask', 'Depths: Pearl']);
  assert.equal(await page.locator('.own-label:visible').count(), 0);
  assert.equal(await page.locator('[data-count="setup"]').textContent(), ' · 2 choices');
  // Two factions that go: with one, what it picks; taken off by hand, all of a choice's options here.
  await open(page, 'Depths');
  await box(page, 'Depths').locator('.row-has').click();
  await box(page, 'Depths').locator('[data-action="box-choice-remove"][aria-label="Remove Diver suit"]').click();
  await open(page, 'Frontier');
  await box(page, 'Frontier').locator('[data-action="box-remove"]').click();
  await saveGame(page);
  now = await game();
  assert.deepEqual([now.roles, now.setup], [['Marquise de Cat', 'Eyrie', 'Alliance', 'Divers'], [{ label: 'Map', options: ['Autumn'] }, { label: 'Treasures', options: ['Pearl', 'Crown'] }]]);
  assert.deepEqual(page.errors, []);
});

test('adding to a list: a button in the first free place, and a field there once it’s tapped', async () => {
  await relics();
  const page = await as(ada, '?db=test#mylibrary/g-root');
  page.setDefaultTimeout(5000);
  await editRoot(page);
  const list = page.locator('#role-list');
  const last = () => list.locator('> li').last().evaluate((li) => [...li.querySelectorAll('button, input')].filter((x) => x.offsetParent).map((x) => x.id || x.textContent));
  const where = () => list.locator('> li').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
  assert.deepEqual(await page.locator('.add-tile:visible').allTextContents(), ['+ Add a way to win', '+ Add a faction', '+ Add a faction', '+ Add a faction', '+ Add a map', '+ Add a relic', '+ Add a relic', '+ Add a relic', '+ Add an expansion'], 'also for each expansion that has one');
  const heights = await where();
  await list.locator('.add-tile').click();
  assert.deepEqual([await last(), await page.evaluate(() => document.activeElement.id), await where()], [['role-new', 'Add'], 'role-new', heights], 'nothing moves');
  // One after another, each time in the next place.
  for (const name of ['Corvids', 'Duchy']) {
    await page.keyboard.type(name);
    await page.keyboard.press('Enter');
  }
  await page.keyboard.type('Lizards');
  await list.locator('[data-action="add-to-list"]').click();
  assert.deepEqual((await own(page)).Roles.slice(0, 6), ['Marquise de Cat', 'Eyrie', 'Alliance', 'Corvids', 'Duchy', 'Lizards']);
  assert.deepEqual([await last(), await page.evaluate(() => document.activeElement.id)], [['role-new', 'Add'], 'role-new'], 'ready for one more');
  // Done: it's a button again; but not with something typed, which is saved as well.
  await page.focus('#role-label');
  assert.deepEqual(await last(), ['+ Add a faction']);
  await fillNew(page.locator('#role-new'), 'Keepers');
  await page.fill('#role-label', 'Animal');
  assert.deepEqual([await last(), await list.locator('.add-tile').textContent()], [['role-new', 'Add'], '+ Add an animal']);
  assert.equal(await overflow(page), 0);
  await saveGame(page);
  assert.deepEqual((await game()).roles.slice(-4), ['Corvids', 'Duchy', 'Lizards', 'Keepers']);
  assert.deepEqual(page.errors, []);
});

test('adding to what an expansion brings, on the game’s own list or on the expansion: it’s on both', async () => {
  await relics();
  const page = await as(ada, '?db=test#mylibrary/g-root');
  page.setDefaultTimeout(5000);
  await editRoot(page);
  await open(page, 'Frontier');
  const roles = async () => (await own(page)).Roles;
  const there = async () => (await added(page, 'Frontier')).Faction;
  const inHand = () => page.evaluate(() => document.activeElement.getAttribute('aria-label'));
  const tile = (what, name) => page.locator(`#roles-section .add-tile[aria-label="+ Add ${what} from ${name}"]`);
  // On the list, under Frontier: one after another.
  await tile('a faction', 'Frontier').click();
  assert.ok(await tile('a faction', 'Frontier').isHidden());
  for (const name of ['Smiths', 'Scouts']) {
    assert.equal(await inHand(), 'New faction from Frontier');
    await page.keyboard.type(name);
    await page.keyboard.press('Enter');
  }
  assert.deepEqual(await roles(), ['Marquise de Cat', 'Eyrie', 'Alliance', 'Frontier: Machinists, Drifters, Smiths, Scouts', 'Depths: Divers']);
  assert.deepEqual(await there(), ['Machinists', 'Drifters', 'Smiths', 'Scouts']);
  // There already: it says where; one of the game itself comes with Frontier from now on, as when it's added on Frontier.
  await page.keyboard.type('smiths');
  await page.keyboard.press('Enter');
  assert.equal(await toast(page), 'smiths is already on the list: it comes with Frontier.');
  await page.keyboard.type('Alliance');
  await page.locator('#roles-section .add-row[data-box] .btn:visible').click();
  assert.deepEqual((await roles()).slice(0, 3), ['Marquise de Cat', 'Eyrie', 'Frontier: Alliance, Machinists, Drifters, Smiths, Scouts']);
  assert.equal(await inHand(), 'New faction from Frontier');
  await page.focus('#role-label');
  assert.ok(await tile('a faction', 'Frontier').isVisible(), 'a button again');
  // On Frontier: the same button behind its list, and what it has none of yet below.
  assert.deepEqual(await box(page, 'Frontier').locator('.add-tile:visible').allTextContents(), ['+ Add a faction', '+ Add a relic']);
  assert.deepEqual(await box(page, 'Frontier').locator('.box-adds .link-btn').allTextContents(), ['+ map', '+ choice per game', '+ choice per player']);
  await add(page, 'Frontier', 'faction', 'Miners');
  assert.equal((await roles())[2], 'Frontier: Alliance, Machinists, Drifters, Smiths, Scouts, Miners');
  assert.equal(await inHand(), 'Another faction from Frontier');
  // Its first map: from then on there's a button behind that list as well, here and there.
  await add(page, 'Frontier', 'map', 'Canyon');
  assert.deepEqual([(await own(page)).Map, await inHand()], [['Autumn', 'Frontier: Canyon'], 'Another map from Frontier']);
  await page.focus('#role-label');
  assert.deepEqual(await page.locator('#setup-section .add-tile:visible').allTextContents(), ['+ Add a map', '+ Add a map', '+ Add a relic', '+ Add a relic', '+ Add a relic']);
  // It says what you call them, and by the expansion's own name.
  await page.fill('#role-label', 'Animal');
  await box(page, 'Frontier').locator('[data-box-field="name"]').fill('Outback');
  await page.keyboard.press('Tab');
  await box(page, 'Outback').waitFor();
  assert.equal(await tile('an animal', 'Outback').textContent(), '+ Add an animal');
  // Typed but not added yet counts as well, on both; and it's counted with the expansions'.
  await tile('an animal', 'Outback').click();
  await page.keyboard.type('Herders');
  await box(page, 'Outback').locator('.add-tile[data-kind="Map"]').click();
  await page.keyboard.type('Mesa');
  assert.equal(await page.locator('[data-count="roles"]').textContent(), ' · 2 animals + 8 from expansions');
  assert.equal(await overflow(page), 0);
  await saveGame(page);
  const saved = await game();
  assert.deepEqual([saved.boxes[0].roles, saved.boxes[0].setup.Map], [['Alliance', 'Machinists', 'Drifters', 'Smiths', 'Scouts', 'Miners', 'Herders'], ['Canyon', 'Mesa']]);
  assert.deepEqual([saved.roles.length, saved.setup.find((c) => c.label === 'Map').options], [10, ['Autumn', 'Canyon', 'Mesa']]);
  // Opened again: buttons, with nothing left in them. With the last one gone, so is its place on the list.
  await editRoot(page);
  await page.locator('#roles-section [data-action="remove-list-item"][aria-label="Remove Divers"]').click();
  await page.locator('#roles-section .by-box .exp-label', { hasText: 'Depths' }).waitFor({ state: 'detached' });
  assert.deepEqual(await page.locator('#roles-section .add-tile:visible').allTextContents(), ['+ Add an animal', '+ Add an animal']);
  assert.deepEqual((await roles()).length, 3);
  assert.deepEqual(page.errors, []);
});

test('something that comes with more than one expansion: under both names, on both, offered with either, and counted for the one that was there', async () => {
  await relics();
  const page = await as(ada, '?db=test#mylibrary/g-root');
  page.setDefaultTimeout(5000);
  await editRoot(page);
  // Added on the other one, or under its name on the list: it's not there twice, it comes with both.
  await open(page, 'Depths');
  await add(page, 'Depths', 'relic', 'idol');
  assert.equal(await toast(page), 'Idol comes with Frontier or Depths now.');
  await page.locator('#roles-section .add-tile[aria-label="+ Add a faction from Frontier"]').click();
  await page.keyboard.type('Divers');
  await page.keyboard.press('Enter');
  assert.deepEqual([(await own(page)).Relics, (await own(page)).Roles.slice(3)], [['Frontier: Mask', 'Frontier or Depths: Idol', 'Depths: Pearl'], ['Frontier: Machinists, Drifters', 'Frontier or Depths: Divers']]);
  assert.deepEqual(await added(page, 'Depths'), { Faction: [], 'Also with Frontier': ['Idol'], Relics: ['Pearl'] });
  assert.equal(await box(page, 'Frontier').locator('summary small').textContent(), 'New: 3 factions, 3 machinist tools, 2 relics');
  // What a faction picks comes along with it.
  await add(page, 'Depths', 'faction', 'Machinists');
  assert.equal(await (await goTo(box(page, 'Depths'), 'Machinists')).locator('.box-choice [data-choice-field="label"]').inputValue(), 'Tools');
  // To choose from in a list, it's under both.
  const eyrie = await goTo(page.locator('#roles-section'), 'Eyrie');
  await eyrie.locator('[data-action="row-restriction"]').click();
  assert.deepEqual(await eyrie.locator('.restriction-that optgroup').evaluateAll((els) => els.map((el) => [el.label, ...[...el.children].map((o) => o.textContent)].join(' | '))), [
    'Root | Marquise de Cat | Alliance | Autumn (map)', 'Frontier | Drifters | Mask (relic)', 'Depths | Pearl (relic)', 'Frontier or Depths | Machinists | Divers | Idol (relic) | Drill (tool) | Lens (tool) | Rope (tool)',
  ]);
  await eyrie.locator('[data-action="remove-restriction"]').click();
  assert.equal(await overflow(page), 0);
  await box(page, 'Depths').locator('.add-tile[aria-label="+ Add a relic from Depths"]').click();
  await page.keyboard.type('mask'); // not added yet: that counts as well
  await saveGame(page);
  const boxes = async () => (await game()).boxes.map(({ roles, setup }) => ({ roles, ...setup }));
  const both = { roles: ['Machinists', 'Divers'], Tools: ['Drill', 'Lens', 'Rope'] };
  assert.deepEqual(await boxes(), [{ ...both, roles: ['Machinists', 'Drifters', 'Divers'], Relics: ['Idol', 'Mask'] }, { ...both, Relics: ['Idol', 'Mask', 'Pearl'] }]);
  assert.deepEqual((await game()).setup.find((c) => c.label === 'Relics').options, ['Idol', 'Mask', 'Pearl'], 'on the list once');
  const saved = await game();
  await editRoot(page);
  await saveGame(page);
  assert.deepEqual([(await game()).boxes, (await game()).setup, (await game()).roles], [saved.boxes, saved.setup, saved.roles], 'opened and saved: the same');
  // Taken off one of them it's still with the other; with nothing left, it's gone.
  await editRoot(page);
  await open(page, 'Depths');
  await removeAdded(page, 'Depths', 'Mask');
  await removeAdded(page, 'Depths', 'Machinists');
  assert.deepEqual([(await own(page)).Relics, (await own(page)).Roles.slice(3)], [['Frontier: Mask', 'Frontier or Depths: Idol', 'Depths: Pearl'], ['Frontier: Machinists, Drifters', 'Frontier or Depths: Divers']]);
  assert.equal(await box(page, 'Depths').locator('.box-choice').count(), 1, 'nor its tools');
  await saveGame(page);
  assert.deepEqual(await boxes(), [{ ...both, roles: ['Machinists', 'Drifters', 'Divers'], Relics: ['Idol', 'Mask'] }, { roles: ['Divers'], Relics: ['Idol', 'Pearl'] }]);

  // Recording: offered once, when either is there; it's played with the one that is.
  const offers = () => page.locator('.setup-step .owner-opt').allTextContents();
  const needed = () => page.locator('#boxes-needed').textContent();
  const factions = () => offered(page.locator('#place-grid [data-role="player-role"]').first());
  const record = async (hers) => {
    await db.giveBoxes('p-ada', 'g-root', hers);
    await page.goto(page.url().replace(/#.*/, '#record'));
    await page.reload();
    await page.selectOption('#record-game', 'g-root');
    await onlyAdaAndBen(page);
    await setupPick(page, 'Autumn');
  };
  await record(['Depths']);
  assert.deepEqual(await offers(), ['Idol', 'Pearl']);
  await setupPick(page, 'Idol');
  assert.deepEqual([await needed(), await factions()], ['Played with Depths.', ['Marquise de Cat', 'Eyrie', 'Alliance', 'Divers']], 'Frontier isn’t there for that');
  await record(['Frontier', 'Depths']);
  assert.deepEqual(await offers(), ['Idol', 'Mask', 'Pearl']);
  await setupPick(page, 'Idol', 'Pearl');
  assert.equal(await needed(), 'Played with Depths.', 'the one that was there for something else too');
  await record(['Depths']);
  await setupPick(page, 'Idol');
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("Saved!")');
  assert.deepEqual((await lastPlay()).expansions, ['Depths']);
  // With one of the two gone from the game, what came with both is the other's.
  await go(page, '#mylibrary/g-root');
  await editRoot(page);
  await open(page, 'Frontier');
  await box(page, 'Frontier').locator('[data-action="box-remove"]').click();
  await saveGame(page);
  assert.deepEqual([await boxes(), (await game()).roles], [[{ roles: ['Divers'], Relics: ['Idol', 'Pearl'] }], ['Marquise de Cat', 'Eyrie', 'Alliance', 'Divers']]);
  assert.deepEqual(page.errors, []);
});

const reads = (loc) => loc.locator('.restriction').evaluateAll((els) => els.map((el) => [...el.querySelectorAll('select')].map((x) => x.selectedOptions[0].textContent).join(' ')));

test('what goes with a faction is under the one you tap or add: choices of its own, and its restrictions', async () => {
  await relics();
  const page = await as(ada, '?db=test#mylibrary/g-root');
  page.setDefaultTimeout(5000);
  await editRoot(page);
  await open(page, 'Frontier');
  const row = (name) => page.locator(`#roles-section li[data-row]:has(> .row-line > [aria-label="Remove ${name}"])`);
  const tap = (name) => row(name).locator('> .row-line > input').click();
  const links = (loc) => loc.locator('.panel-head .link-btn:visible').allTextContents();
  const there = () => reads(box(page, 'Frontier')); // on its expansion, where the same one is open
  const marks = () => page.locator('#roles-section .row-has').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label'))); // a › at the end of the name
  const inHand = () => page.evaluate(() => document.activeElement.closest('.row-panel, .box-item') && document.activeElement.selectedOptions[0].textContent);
  // Just the one you're at.
  await tap('Eyrie');
  assert.deepEqual(await links(row('Eyrie')), ['+ choice', '+ restriction', 'Done']);
  await tap('Machinists');
  assert.deepEqual([await links(row('Machinists')), await links(row('Eyrie'))], [['+ choice', '+ restriction', 'Done'], []]);
  assert.deepEqual(await links(box(page, 'Frontier')), ['+ choice', '+ restriction', 'Done'], 'on its expansion as well');
  assert.deepEqual(await marks(), ['Machinists: picks 2 of 3 tools'], 'only where there’s something');
  // A restriction: it's about this one, so it asks for the other.
  await tap('Eyrie');
  await row('Eyrie').locator('[data-action="row-restriction"]').click();
  assert.equal(await inHand(), 'Which one?');
  const other = row('Eyrie').locator('.panel-lines .restriction-that');
  assert.ok(!(await other.locator('option').allTextContents()).includes('Eyrie'), 'not with itself');
  await other.selectOption({ label: 'Machinists' });
  assert.equal(await inHand(), 'Machinists', 'still there for the keyboard');
  assert.deepEqual([await reads(row('Eyrie')), await there()], [['excludes Machinists'], []]);
  assert.deepEqual(await marks(), ['Eyrie: 1 restriction', 'Machinists: picks 2 of 3 tools, 1 restriction']);
  assert.deepEqual(await box(page, 'Frontier').locator('.row-has').evaluateAll((els) => els.map((el) => el.title)), ['Machinists: picks 2 of 3 tools, 1 restriction']);
  // It goes both ways: the same one is under the other, where it means what it reads when it's changed.
  await tap('Machinists');
  assert.deepEqual([await reads(row('Machinists')), await there()], [['excludes Eyrie'], ['excludes Eyrie']]);
  await row('Machinists').locator('.restriction-kind').focus();
  await row('Machinists').locator('.restriction-kind').selectOption({ label: 'requires' });
  assert.deepEqual([await reads(row('Machinists')), await inHand()], [['requires Eyrie'], 'requires']);
  await box(page, 'Frontier').locator('.restriction-kind option:checked', { hasText: 'requires' }).waitFor({ state: 'attached' });
  assert.deepEqual(await there(), ['requires Eyrie']);
  await tap('Eyrie');
  assert.deepEqual(await reads(row('Eyrie')), [], 'but not the other way round: that’s nothing the Eyrie need');
  assert.deepEqual(await marks(), ['Machinists: picks 2 of 3 tools, 1 restriction']);
  // Not filled in: it says so, where it is. Taken off there.
  await tap('Drifters');
  await row('Drifters').locator('[data-action="row-restriction"]').click();
  await page.click('#game-save');
  assert.equal(await page.locator('#game-error').textContent(), 'Finish “Drifters excludes …”, or remove it.');
  assert.deepEqual([await there(), await box(page, 'Frontier').locator('.restriction').isVisible()], [['excludes Which one?'], true]);
  await row('Drifters').locator('[data-action="remove-restriction"]').click();
  assert.deepEqual([await reads(row('Drifters')), await there()], [[], []]);
  // Added on the expansion: the same there.
  await add(page, 'Frontier', 'faction', 'Smiths');
  assert.deepEqual([await links(box(page, 'Frontier')), await links(row('Smiths'))], [['+ choice', '+ restriction', 'Done'], ['+ choice', '+ restriction', 'Done']]);
  await box(page, 'Frontier').locator('[data-action="row-restriction"]:visible').click();
  assert.equal(await inHand(), 'Which one?');
  await box(page, 'Frontier').locator('.restriction-that').selectOption({ label: 'Divers' });
  await box(page, 'Frontier').locator('[data-action="role-pick"]:visible').click();
  for (const name of ['Hammers', 'Sledge']) {
    await page.keyboard.type(name);
    await page.keyboard.press('Enter');
  }
  assert.deepEqual([await reads(row('Smiths')), await row('Smiths').locator('.row-has').getAttribute('aria-label')], [['excludes Divers'], 'Smiths: picks 1 of 1 hammer, 1 restriction']);
  // What a faction picks can have some too: in a panel inside theirs. Done there is back to theirs.
  const sledge = await goTo(row('Smiths'), 'Sledge');
  assert.deepEqual([await links(sledge), await row('Smiths').locator('.row-panel').first().isVisible()], [['+ restriction', 'Done'], true]);
  await sledge.locator('[data-action="row-close"]').click();
  assert.deepEqual([await sledge.isVisible(), await links(row('Smiths'))], [false, ['+ choice', '+ restriction', 'Done']]);
  assert.equal(await overflow(page), 0);
  await saveGame(page);
  assert.deepEqual((await game()).setup.filter((c) => c.apart || c.needs || c.for), [
    { label: 'Tools', options: ['Drill', 'Lens', 'Rope'], for: 'Machinists', pick: 2 },
    { label: 'Hammers', options: ['Sledge'], for: 'Smiths', pick: 1 },
    { label: 'Requires', options: ['Machinists', 'Eyrie'], needs: true },
    { label: 'Not together', options: ['Smiths', 'Divers'], apart: true },
  ]);
  await editRoot(page);
  assert.equal(await page.locator('.row-panel:visible').count(), 0);
  assert.deepEqual(page.errors, []);
});

test('every faction’s line is as high as the others, whatever goes with it: that opens below the line, all across the list', async () => {
  await relics();
  const page = await as(ada, '?db=test#mylibrary/g-root');
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 1280, height: 700 });
  await card(page).locator('[data-action="edit-game"]').click(); // (its sections are open on a wide screen)
  await open(page, 'Frontier');
  const row = (name) => page.locator(`#roles-section .has-panel:has(> .row-line > [aria-label="Remove ${name}"])`);
  const line = (name) => row(name).locator('> .row-line');
  const at = async (loc) => Object.fromEntries(Object.entries(await loc.boundingBox()).map(([k, v]) => [k, Math.round(v)]));
  const heights = () => page.locator('.has-panel > .row-line').evaluateAll((els) => [...new Set(els.filter((el) => el.offsetParent).map((el) => Math.round(el.getBoundingClientRect().height)))].length);
  const has = row('Machinists').locator('.row-has');
  const names = async (list) => (await own(page))[list].length;
  // Side by side, and it stays that way: the panel is below them, as wide as the list, and only the one.
  const together = async (what) => {
    const [a, b, panel, list] = await Promise.all([at(line('Machinists')), at(line('Drifters')), at(page.locator('#roles-section .row-panel:visible')), at(page.locator('#roles-section .by-box > ul').first())]);
    assert.deepEqual([a.y, a.height, await heights()], [b.y, b.height, 1], what);
    assert.ok(panel.y >= a.y + a.height && panel.width === list.width, what);
    return a;
  };
  assert.deepEqual([(await at(line('Machinists'))).y, await heights(), await page.locator('.row-panel:visible').count()], [(await at(line('Drifters'))).y, 1, 0]);
  await has.click();
  const { height } = await together('open');
  assert.equal(height, (await at(line('Eyrie'))).height);
  assert.ok(await row('Machinists').locator('.role-choice').isVisible());
  await row('Drifters').locator('> .row-line > input').click();
  await together('another one, after it');
  // Just added: the same, there and on the expansion.
  await add(page, 'Frontier', 'faction', 'Smiths');
  assert.deepEqual([await heights(), await page.locator('.row-panel:visible').count(), await names('Roles')], [1, 2, 5]);
  // On a phone what you tap stays where it is, also when what was open above it closes.
  await page.setViewportSize({ width: 390, height: 700 });
  await has.click();
  await line('Divers').scrollIntoViewIfNeeded();
  const before = await at(line('Divers'));
  await row('Divers').locator('> .row-line > input').click();
  await row('Divers').locator('.row-panel').waitFor();
  assert.ok(Math.abs((await at(line('Divers'))).y - before.y) <= 1);
  assert.deepEqual([await heights(), await overflow(page)], [1, 0]);
  // Closed with Done, or by tapping its › again.
  await row('Divers').locator('[data-action="row-close"]').click();
  await has.click();
  assert.equal(await page.locator('#roles-section .row-panel:visible').count(), 1);
  await has.click();
  assert.deepEqual([await page.locator('.row-panel:visible').count(), await has.getAttribute('aria-expanded')], [0, 'false']);
  // Something's not right with what one picks: that one opens.
  await has.click();
  await row('Machinists').locator('.setup-label').fill('');
  await has.click();
  await page.click('#game-save');
  assert.equal(await page.locator('#game-error').textContent(), 'Say what the Machinists picks, like “Character”.');
  assert.ok(await row('Machinists').locator('.setup-label').isVisible());
  assert.deepEqual(page.errors, []);
});

test('what an expansion brings is on the game’s own lists too, under its name; changed or taken off there, it is on the expansion', async () => {
  await relics();
  const page = await as(ada, '?db=test#mylibrary/g-root');
  page.setDefaultTimeout(5000);
  await editRoot(page);
  const roles = async () => (await own(page)).Roles;
  assert.deepEqual(await roles(), ['Marquise de Cat', 'Eyrie', 'Alliance', 'Frontier: Machinists, Drifters', 'Depths: Divers']);
  await open(page, 'Frontier');
  const row = page.locator('#roles-section > .plus-body > .by-box > ul > li > .row-line > input').nth(1);
  await row.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' & Co'); // letter by letter: it stays in hand
  assert.deepEqual(await added(page, 'Frontier'), { Faction: ['Machinists', 'Drifters & Co'], Tools: ['Drill', 'Lens', 'Rope'], Relics: ['Idol', 'Mask'] });
  // What one of them picks as well: more of it is the expansion's too, without saying so again.
  await page.locator('#roles-section .row-has').click();
  await fillNew(page.locator('#roles-section .row-panel .setup-new'), 'Wrench');
  await page.keyboard.press('Enter');
  await page.locator('#roles-section .row-panel .choice-pick input[type="number"]').fill('3');
  assert.deepEqual([(await own(page)).Tools, await page.locator('#roles-section .row-has').getAttribute('aria-label')], [['Drill', 'Lens', 'Rope', 'Wrench'], 'Machinists: picks 3 of 4 tools']);
  assert.deepEqual((await added(page, 'Frontier')).Tools, ['Drill', 'Lens', 'Rope', 'Wrench']);
  assert.equal(await box(page, 'Frontier').locator('[data-choice-field="pick"]').inputValue(), '3');
  await saveGame(page);
  assert.deepEqual([(await game()).setup.find((c) => c.for), (await game()).boxes[0].setup.Tools], [{ label: 'Tools', options: ['Drill', 'Lens', 'Rope', 'Wrench'], for: 'Machinists', pick: 3 }, ['Drill', 'Lens', 'Rope', 'Wrench']]);
  await editRoot(page);
  await open(page, 'Frontier');
  await page.locator('#roles-section .row-has').click();
  await page.locator('#roles-section .row-panel [data-action="remove-setup-choice"]').click();
  await box(page, 'Frontier').locator('.box-choice').nth(1).waitFor({ state: 'detached' });
  assert.deepEqual([await page.locator('.row-has').count(), Object.keys(await added(page, 'Frontier'))], [0, ['Faction', 'Relics']]);
  // One of the game itself goes with those, not after what the expansions bring.
  await fillNew(page.locator('#role-new'), 'Corvids');
  await page.keyboard.press('Enter');
  await page.locator('#roles-section .by-box [data-action="remove-list-item"][aria-label="Remove Machinists"]').click();
  assert.deepEqual(await roles(), ['Marquise de Cat', 'Eyrie', 'Alliance', 'Corvids', 'Frontier: Drifters & Co', 'Depths: Divers']);
  // By the expansion's own name and order.
  await box(page, 'Frontier').locator('[data-box-field="name"]').fill('Outback');
  await page.keyboard.press('Tab');
  await box(page, 'Outback').waitFor();
  assert.deepEqual((await roles()).slice(4), ['Outback: Drifters & Co', 'Depths: Divers']);
  await open(page, 'Depths');
  await box(page, 'Depths').locator('[data-action="box-remove"]').click();
  assert.deepEqual((await roles()).slice(4), ['Outback: Drifters & Co']);
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('two factions that can’t be in the same game: the game’s own or an expansion’s; saving a game asks when both were there', async () => {
  await relics();
  const page = await as(ada, '?db=test#mylibrary/g-root');
  page.setDefaultTimeout(5000);
  page.answer = false;
  await editRoot(page);
  const mine = page.locator('#roles-section');
  const own = await goTo(mine, 'Eyrie');
  await own.locator('[data-action="row-restriction"]').click();
  const offers = (loc) => loc.evaluate((el) => [...el.children].map((x) => (x.matches('optgroup') ? [x.label, ...[...x.children].map((o) => o.textContent)].join(' | ') : x.textContent)));
  assert.deepEqual(await offers(own.locator('.restriction-that')), ['Which one?', 'Root | Marquise de Cat | Alliance | Autumn (map)', 'Frontier | Machinists | Drifters | Idol (relic) | Mask (relic) | Drill (tool) | Lens (tool) | Rope (tool)',
    'Depths | Divers | Pearl (relic)'], 'everything but itself, under what it comes with; and what it is, if not a faction');
  await page.click('#game-save');
  assert.equal(await page.locator('#game-error').textContent(), 'Finish “Eyrie excludes …”, or remove it.');
  assert.ok(await own.isVisible(), 'it’s right there');
  await own.locator('.restriction-that').selectOption({ label: 'Alliance' });
  // An expansion's: under its faction there, with any other.
  await open(page, 'Depths');
  const depths = box(page, 'Depths');
  const divers = await goTo(depths, 'Divers');
  await divers.locator('[data-action="row-restriction"]').click();
  assert.deepEqual(await offers(divers.locator('.restriction-that')), ['Which one?', 'Depths | Pearl (relic)', 'Root | Marquise de Cat | Eyrie | Alliance | Autumn (map)', 'Frontier | Machinists | Drifters | Idol (relic) | Mask (relic) | Drill (tool) | Lens (tool) | Rope (tool)'], 'its own first');
  await divers.locator('.restriction-that').selectOption({ label: 'Drifters' });
  assert.deepEqual(await mine.locator('.row-has').evaluateAll((els) => els.map((el) => el.title)), ['Eyrie: 1 restriction', 'Alliance: 1 restriction', 'Machinists: picks 2 of 3 tools', 'Drifters: 1 restriction', 'Divers: 1 restriction'], 'on the game’s own list as well');
  await open(page, 'Frontier'); // and it's under the other one as well
  const drifters = await goTo(box(page, 'Frontier'), 'Drifters');
  assert.deepEqual(await reads(drifters), ['excludes Divers']);
  // How they go together is a list as well. What's changed there is meant as it reads there; the Drifters requiring something is nothing to the Divers.
  const relation = drifters.locator('.restriction-kind');
  const mark = lineOf(depths, 'Divers').locator('.row-has');
  assert.deepEqual([await relation.locator('option').allTextContents(), await mark.getAttribute('aria-label')], [['excludes', 'requires', 'from'], 'Divers: 1 restriction']);
  await relation.selectOption({ label: 'requires' });
  assert.deepEqual(await reads(drifters), ['requires Divers']);
  await mark.waitFor({ state: 'detached' });
  await relation.selectOption({ label: 'excludes' });
  assert.deepEqual(await reads(drifters), ['excludes Divers']);
  await mark.waitFor({ state: 'attached' });
  assert.equal(await overflow(page), 0);
  await page.locator('#role-list input').nth(1).fill('Eyrie Dynasties'); // it's still them
  await saveGame(page);
  const apart = async () => (await game()).setup.filter((c) => c.apart);
  assert.deepEqual(await apart(), [
    { label: 'Not together', options: ['Eyrie Dynasties', 'Alliance'], apart: true },
    { label: 'Not together', options: ['Drifters', 'Divers'], apart: true },
  ]);
  // Recording: it's nothing to pick, everyone stays on offer, and only saving asks.
  await go(page, '#record');
  await page.selectOption('#record-game', 'g-root');
  await onlyAdaAndBen(page);
  assert.deepEqual(await setupAsked(page), ['Map', 'Autumn']);
  await skipSetup(page);
  const roleOf = (name) => page.locator('#place-grid .place-row', { hasText: name }).locator('[data-role="player-role"]');
  await roleOf('Ada').selectOption('Divers');
  assert.ok((await offered(roleOf('Ben'))).includes('Drifters'));
  await roleOf('Ben').selectOption('Drifters');
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  assert.deepEqual(page.dialogs, []);
  await page.click('#record-form button[type=submit]');
  assert.deepEqual(page.dialogs, ['Ben is noted as Drifters and Ada is noted as Divers, but those can’t be in the same game.\n\nSave it anyway?']);
  assert.match(await page.evaluate(() => location.hash), /^#record/, 'not saved');
  await roleOf('Ben').selectOption('Machinists');
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("Saved!")');
  assert.equal(page.dialogs.length, 1);
  // Gone with its faction.
  await go(page, '#mylibrary/g-root');
  await editRoot(page);
  await open(page, 'Depths');
  await removeAdded(page, 'Depths', 'Divers');
  assert.equal(await page.locator('#restriction-list .restriction').count(), 1);
  await (await goTo(mine, 'Alliance')).locator('[data-action="remove-restriction"]').click(); // under either of the two
  await saveGame(page);
  assert.deepEqual(await apart(), []);
  assert.deepEqual(page.errors, []);
});

test('and one that requires another: a relic with a map and another relic, what a faction picks with a faction', async () => {
  await relics();
  const page = await as(ada, '?db=test#mylibrary/g-root');
  page.setDefaultTimeout(5000);
  page.answer = false;
  await editRoot(page);
  await open(page, 'Depths');
  await restrict(box(page, 'Depths'), 'Pearl', 'requires', 'Autumn (map)');
  await restrict(box(page, 'Depths'), 'Pearl', 'requires', 'Mask (relic)'); // and that one: it's from another list
  await open(page, 'Frontier');
  await goTo(box(page, 'Frontier'), 'Machinists'); // what they pick is in there
  await restrict(box(page, 'Frontier'), 'Lens', 'requires', 'Eyrie');
  await restrict(box(page, 'Frontier'), 'Lens', 'requires', 'Eyrie'); // once will do
  assert.deepEqual(await page.locator('#box-list .row-has').evaluateAll((els) => els.map((el) => el.title)), ['Machinists: picks 2 of 3 tools', 'Lens: 2 restrictions', 'Pearl: 2 restrictions'], 'only under what requires it');
  assert.equal(await overflow(page), 0);
  await saveGame(page);
  const needs = async () => (await game()).setup.filter((c) => c.needs);
  const saved = [
    { label: 'Requires', options: ['Pearl', 'Autumn'], needs: true, of: ['Relics', 'Map'] },
    { label: 'Requires', options: ['Pearl', 'Mask'], needs: true, of: ['Relics', 'Relics'] },
    { label: 'Requires', options: ['Lens', 'Eyrie'], needs: true, of: ['Tools', ''] },
  ];
  assert.deepEqual(await needs(), saved);
  await editRoot(page);
  await saveGame(page);
  assert.deepEqual(await needs(), saved, 'opened and saved: the same');
  // Recording: each without what it requires is asked about on saving.
  await go(page, '#record');
  await page.selectOption('#record-game', 'g-root');
  await onlyAdaAndBen(page);
  await setupPick(page);
  await setupPick(page, 'Pearl');
  const roleOf = (name) => page.locator('#place-grid .place-row', { hasText: name }).locator('[data-role="player-role"]');
  await roleOf('Ada').selectOption('Machinists');
  await roleOf('Ben').selectOption('Alliance');
  await page.locator('#place-grid .place-row', { hasText: 'Ada' }).locator('.pick-many summary').click();
  await page.locator('#place-grid .place-row', { hasText: 'Ada' }).locator('.owner-opt', { hasText: 'Lens' }).click();
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  await page.click('#record-form button[type=submit]');
  assert.deepEqual(page.dialogs, ['Pearl is in play, but Autumn isn’t noted.\nPearl is in play, but Mask isn’t noted.\nAda is noted as Machinists (Lens), but nobody is noted as Eyrie.\n\nSave it anyway?']);
  await roleOf('Ben').selectOption('Eyrie');
  await page.click('#record-form button[type=submit]');
  assert.deepEqual(page.dialogs.slice(1), ['Pearl is in play, but Autumn isn’t noted.\nPearl is in play, but Mask isn’t noted.\n\nSave it anyway?']);
  assert.deepEqual(page.errors, []);
});

test('whatever you pick can be what doesn’t go together: a relic and its faction, a relic and a map', async () => {
  await relics();
  await db.query(`update public.games set boxes = jsonb_set(boxes, '{0,setup,Map}', '["Dunes"]'), setup = jsonb_set(setup, '{0,options}', '["Autumn","Dunes"]') where id = 'g-root'`);
  const page = await as(ada, '?db=test#mylibrary/g-root');
  page.setDefaultTimeout(5000);
  page.answer = false;
  const namesIn = (list) => list.locator('option').allTextContents();
  await editRoot(page);
  const [frontier, depths] = ['Frontier', 'Depths'].map((name) => box(page, name));
  await open(page, 'Frontier');
  const dunes = await goTo(frontier, 'Dunes');
  await dunes.locator('[data-action="row-restriction"]').click();
  const offers = await namesIn(dunes.locator('.restriction-that'));
  assert.ok(!offers.includes('Autumn (map)') && offers.includes('Eyrie') && offers.includes('Pearl (relic)'), 'one map or the other: there’s nothing to say about two');
  await dunes.locator('[data-action="remove-restriction"]').click();
  const idol = await goTo(frontier, 'Idol');
  await idol.locator('[data-action="row-restriction"]').click();
  assert.ok((await namesIn(idol.locator('.restriction-that'))).includes('Mask (relic)'), 'there can be more than one relic');
  await idol.locator('.restriction-that').selectOption({ label: 'Eyrie' });
  await open(page, 'Depths');
  await restrict(depths, 'Pearl', 'excludes', 'Autumn (map)');
  await restrict(depths, 'Pearl', 'excludes', 'Drifters');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(await reads(await goTo(depths, 'Pearl')), ['excludes Autumn (map)', 'excludes Drifters']);
  // Under the others too: on another expansion, and on the game's own lists.
  await open(page, 'Frontier');
  assert.deepEqual(await reads(await goTo(frontier, 'Drifters')), ['excludes Pearl (relic)']);
  assert.deepEqual(await reads(await goTo(page.locator('#setup-section'), 'Autumn')), ['excludes Pearl (relic)']);
  // One of the game's own, with something of an expansion's: it's under that as well.
  await restrict(page.locator('#roles-section'), 'Eyrie', 'excludes', 'Mask (relic)');
  assert.deepEqual(await reads(await goTo(frontier, 'Mask')), ['excludes Eyrie']);
  assert.equal(await overflow(page), 0);
  await saveGame(page);
  assert.deepEqual((await game()).setup.filter((c) => c.apart).length, 4);
  await editRoot(page);
  await open(page, 'Frontier');
  await (await goTo(frontier, 'Mask')).locator('[data-action="remove-restriction"]').click();
  await saveGame(page);
  const apart = async () => (await game()).setup.filter((c) => c.apart).map(({ options, of }) => [options, of]);
  assert.deepEqual(await apart(), [[['Idol', 'Eyrie'], ['Relics', '']], [['Pearl', 'Autumn'], ['Relics', 'Map']], [['Pearl', 'Drifters'], ['Relics', '']]]);
  // Recording: asked on saving, each that was there.
  await go(page, '#record');
  await page.selectOption('#record-game', 'g-root');
  await onlyAdaAndBen(page);
  await setupPick(page, 'Autumn');
  await setupPick(page, 'Idol', 'Pearl');
  const roleOf = (name) => page.locator('#place-grid .place-row', { hasText: name }).locator('[data-role="player-role"]');
  await roleOf('Ada').selectOption('Eyrie');
  await roleOf('Ben').selectOption('Alliance');
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  assert.deepEqual(page.dialogs, []);
  await page.click('#record-form button[type=submit]');
  assert.deepEqual(page.dialogs, ['Idol is in play and Ada is noted as Eyrie, but those can’t be in the same game.\nPearl is in play and Autumn is in play, but those can’t be in the same game.\n\nSave it anyway?']);
  await roleOf('Ada').selectOption('Marquise de Cat');
  page.answer = true;
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("Saved!")');
  assert.deepEqual(page.dialogs.slice(1), ['Pearl is in play and Autumn is in play, but those can’t be in the same game.\n\nSave it anyway?']);
  // By other names it's still them; and gone with one of the two.
  await go(page, '#mylibrary/g-root');
  await editRoot(page);
  await open(page, 'Depths');
  await box(page, 'Depths').locator('[data-choice-field="label"]').fill('Treasures');
  await box(page, 'Depths').locator('[data-box-row]').last().fill('Black pearl');
  await saveGame(page);
  assert.deepEqual(await apart(), [[['Idol', 'Eyrie'], ['Treasures', '']], [['Black pearl', 'Autumn'], ['Treasures', 'Map']], [['Black pearl', 'Drifters'], ['Treasures', '']]]);
  await editRoot(page);
  await open(page, 'Depths');
  await removeAdded(page, 'Depths', 'Black pearl');
  await saveGame(page);
  assert.deepEqual(await apart(), [[['Idol', 'Eyrie'], ['Treasures', '']]]);
  // The game itself has something of the kind; with nothing it could go with, there's still from how many players.
  await db.query(`update public.games set boxes = '[]', roles = '{}', setup = '[{"label":"Map","options":["Autumn","Winter"]}]' where id = 'g-root'`);
  await page.reload();
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#setup-section > summary');
  await page.locator('#setup-list .row-line > input').first().click();
  await page.locator('#setup-list [data-action="row-restriction"]:visible').click();
  assert.equal(await page.evaluate(() => document.activeElement.className), 'restriction-players');
  await page.locator('#setup-list [data-action="remove-restriction"]').click();
  await page.click('[data-action="add-setup-choice"]');
  await page.keyboard.type('Weather');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Snow');
  await page.keyboard.press('Enter');
  const snow = await goTo(page.locator('#setup-section'), 'Snow');
  await snow.locator('[data-action="row-restriction"]').click();
  assert.deepEqual(await namesIn(snow.locator('.restriction-that')), ['Which one?', 'Autumn (map)', 'Winter (map)']);
  await snow.locator('.restriction-that').selectOption({ label: 'Autumn (map)' });
  await saveGame(page);
  assert.deepEqual(await apart(), [[['Snow', 'Autumn'], ['Weather', 'Map']]]);
  assert.deepEqual(page.errors, []);
});
