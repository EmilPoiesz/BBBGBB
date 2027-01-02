// The site on the shared database (?db=test), answered by a local database. A game's expansions in its form: each with what it
// adds, their order and types, and a game someone else has too (supabase/migrations/20261231000021_expansion_boxes.sql).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, added, box, BOXES, card, flat, game, offered, onlyAdaAndBen, open, own, pickPlace, pictures, PNG, removeAdded, restrict, root } from '../helpers/expansions.mjs';
import { boxesThere, fillNew, go, haveBox, openCopy, overflow, playing, saveCopy, settled, setupAsked, setupPick, setupSaid, skipSetup, toast } from '../helpers/site.mjs';
import { ada, as, ben, db } from '../helpers/site-db.mjs';

test('editing a game: each expansion with what it adds, one open at a time; which ones you have, and their pictures, aren’t part of it', async () => {
  await root([{ id: 'xr', name: 'Riverfolk' }, { id: 'xu', name: 'Underworld' }], { ada: ['Riverfolk', 'Underworld'] });
  const page = await as(ada, '?db=test#mylibrary/g-root');
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#exp-section > summary');
  assert.deepEqual(await page.locator('.box-item summary small').allInnerTexts(), Array(2).fill('Tap for what it adds'));
  await open(page, 'Riverfolk');
  // They were on the game's own list (from before it had expansions): typed here, they move.
  await add(page, 'Riverfolk', 'faction', 'riverfolk company', 'Lizard Cult');
  assert.deepEqual(await added(page, 'Riverfolk'), { Faction: ['Riverfolk Company', 'Lizard Cult'] });
  await box(page, 'Riverfolk').locator('[data-box-field="players"]').fill('6');
  await page.keyboard.press('Tab');
  assert.equal(await flat(box(page, 'Riverfolk').locator('summary')), 'Ri Riverfolk New: 2 factions · up to 6 players');
  // Another one folds the first; what comes with the first isn't offered here.
  await open(page, 'Underworld');
  assert.equal(await page.locator('.box-item[open]').count(), 1);
  assert.deepEqual(await added(page, 'Underworld'), {});
  await add(page, 'Underworld', 'map', 'Lake');
  await add(page, 'Underworld', 'faction', 'Underground Duchy', 'Corvid Conspiracy');
  assert.equal(await flat(box(page, 'Underworld').locator('summary small')), 'New: 2 factions, 1 map');
  await page.keyboard.type('Lizard Cult'); // Riverfolk's: it's with both then; not after all
  await page.keyboard.press('Enter');
  assert.equal(await toast(page), 'Lizard Cult comes with Riverfolk or Underworld now.');
  await removeAdded(page, 'Underworld', 'Lizard Cult');
  // A third, not owned; and on the list of factions, whose is whose.
  await fillNew(page.locator('#exp-new'), 'Homeland');
  await page.keyboard.press('Enter');
  await page.click('#roles-section > summary');
  await page.click('#setup-section > summary');
  assert.deepEqual(await own(page), { Roles: ['Marquise de Cat', 'Eyrie', 'Lilypad Diaspora', 'Riverfolk: Riverfolk Company, Lizard Cult', 'Underworld: Underground Duchy, Corvid Conspiracy'], Map: ['Autumn', 'Marsh', 'Underworld: Lake'] });
  await fillNew(page.locator('#role-new'), 'lizard cult');
  await page.keyboard.press('Enter');
  assert.equal(await toast(page), 'lizard cult is already on the list: it comes with Riverfolk.');
  // Renamed on its expansion's page.
  await open(page, 'Riverfolk');
  await box(page, 'Riverfolk').locator('[data-box-row]').nth(1).fill('Lizards');
  await page.keyboard.press('Enter');
  assert.deepEqual(await added(page, 'Riverfolk'), { Faction: ['Riverfolk Company', 'Lizards'] });
  assert.equal(await overflow(page), 0);
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  await page.waitForSelector('#toast.show:has-text("Root updated.")');
  const saved = await game();
  assert.deepEqual(saved.boxes.map(({ id, ...b }) => b), [
    { name: 'Riverfolk', roles: ['Riverfolk Company', 'Lizards'], players: 6 },
    { name: 'Underworld', roles: ['Underground Duchy', 'Corvid Conspiracy'], setup: { Map: ['Lake'] } },
    { name: 'Homeland' },
  ]);
  assert.equal(saved.roles.at(-1), 'Corvid Conspiracy');
  // The card: the ones she has, and for how many it is with them.
  assert.deepEqual(await boxesThere(page), { Expansions: ['Riverfolk', 'Underworld', '+ Homeland'] });
  assert.equal(await card(page).locator('.chip').first().innerText(), '2–6 players');
  // She has Homeland too now; and on her copy of Riverfolk, a picture of its box.
  await haveBox(page, 'g-root', 'Homeland');
  await openCopy(page, 'g-root', 'Riverfolk');
  await page.click('#image-preview');
  await page.setInputFiles('#image-file', { name: 'box.png', mimeType: 'image/png', buffer: PNG });
  await page.waitForSelector('#image-preview img');
  assert.equal(await overflow(page), 0);
  await saveCopy(page);
  assert.match((await pictures('g-root'))['box:xr'], /^data:image\/jpeg;base64,/, 'her own picture of it, on her copy');
  assert.deepEqual(await game(), saved, 'nothing about the game itself');
  assert.deepEqual(await boxesThere(page), { Expansions: ['Riverfolk', 'Underworld', 'Homeland'] });
  assert.equal(await card(page).locator('.exp-tap .box-img').count(), 1);
  // And on the game's own page it's only shown.
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#exp-section > summary');
  assert.equal(await box(page, 'Riverfolk').locator('.box-thumb img').count(), 1);
  assert.equal(await page.locator('#game-form input[type="file"]').count(), 0);
  assert.deepEqual([await overflow(page), ...page.errors], [0]);
});

test('their order: drag one by its grip, or with the arrow keys; everyone sees it, and it takes no vote', async () => {
  await root(BOXES, { ada: ['Riverfolk', 'Underworld', 'Homeland'] });
  await db.value(ben.id, `select public.own_game('g-root')`); // not the admin: others have a say in what he changes
  await db.giveBoxes('p-ben', 'g-root', ['Riverfolk', 'Homeland']);
  const page = await as(ben, '?db=test#mylibrary/g-root');
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#exp-section > summary');
  const letGo = () => page.waitForFunction(() => !document.querySelector('.dragging')); // the list is drawn again just after
  const names = () => page.locator('.box-item summary strong').allInnerTexts();
  const grip = (name) => box(page, name).locator('.box-grip');
  await grip('Homeland').scrollIntoViewIfNeeded();
  // With a finger: Homeland up to the top.
  const touch = await page.context().newCDPSession(page);
  const at = async (name) => (({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 }))(await grip(name).boundingBox());
  const [from, to] = [await at('Homeland'), await at('Riverfolk')];
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
  for (let i = 1; i <= 8; i++) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x, y: from.y + ((to.y - 12 - from.y) * i) / 8 }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await letGo();
  assert.deepEqual(await names(), ['Homeland', 'Riverfolk', 'Underworld']);
  // With a mouse, letting go beside the grip; with the keyboard. None of it opens one; tapping the row does.
  await page.mouse.move(...Object.values(await at('Homeland')));
  await page.mouse.down();
  const past = await at('Riverfolk');
  await page.mouse.move(past.x - 60, past.y + 5, { steps: 5 });
  await page.mouse.up();
  await letGo();
  assert.deepEqual(await names(), ['Riverfolk', 'Homeland', 'Underworld']);
  await grip('Homeland').click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  assert.deepEqual(await names(), ['Homeland', 'Riverfolk', 'Underworld']);
  await page.waitForFunction(() => !document.querySelector('.box-item.dragging')); // (a moment after letting go)
  assert.equal(await page.locator('.box-item[open]').count(), 0);
  await open(page, 'Riverfolk');
  assert.deepEqual(await names(), ['Homeland', 'Riverfolk', 'Underworld']);
  assert.equal(await page.locator('#vote-note').isVisible(), false);
  assert.equal(await overflow(page), 0);
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('.exp-row')?.innerText.includes('Homeland'));
  assert.deepEqual((await game()).boxes, [BOXES[2], BOXES[0], BOXES[1]]);
  assert.equal((await db.query('select count(*)::int n from public.game_changes')).rows[0].n, 0);
  assert.deepEqual(await boxesThere(page), { Expansions: ['Homeland', 'Riverfolk', '+ Underworld'] });
  // The same when a game is recorded.
  await go(page, '#record');
  await page.selectOption('#record-game', 'g-root');
  await onlyAdaAndBen(page);
  await skipSetup(page);
  const factions = await offered(page.locator('#place-grid [data-role="player-role"]').first());
  assert.deepEqual(factions.slice(0, 5), ['Marquise de Cat', 'Eyrie', 'Lilypad Diaspora', 'Riverfolk Company', 'Lizard Cult'], 'Root’s own, then Homeland’s, then Riverfolk’s');
  assert.deepEqual(page.errors, []);
});

test('types: decks, hirelings… under their own heading, set by a tap or by dragging; on the card and when recording too', async () => {
  const deck = { id: 'xe', name: 'Exiles & Partisans' };
  const all = [...BOXES, deck, { id: 'x1', name: 'Riverfolk Hirelings' }, { id: 'x2', name: 'Marauder Hirelings' }];
  await root(all, { ada: all.map((b) => b.name) });
  const page = await as(ada, '?db=test#mylibrary/g-root');
  assert.deepEqual(Object.keys(await boxesThere(page)), ['Expansions']);
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#exp-section > summary');
  /** The list as it reads: { heading: [names] }. */
  const list = () => page.locator('.box-group').evaluateAll((els) => Object.fromEntries(els.map((el) => [el.querySelector('h4')?.textContent.trim() ?? '', [...el.querySelectorAll('strong')].map((x) => x.textContent)])));
  const type = (name, text) => box(page, name).locator('.owner-opt:has([data-box-type])', { hasText: text }).click();
  assert.deepEqual(Object.keys(await list()), [''], 'no types yet: no headings');
  await open(page, 'Exiles & Partisans');
  await type('Exiles & Partisans', 'Decks');
  await open(page, 'Marauder Hirelings');
  await box(page, 'Marauder Hirelings').locator('[data-action="box-new"][aria-label^="Another type"]').click();
  await page.keyboard.type('Hirelings');
  await page.keyboard.press('Enter');
  assert.equal(await box(page, 'Marauder Hirelings').locator('[data-box-type]:checked').inputValue(), 'Hirelings');
  assert.deepEqual(await list(), { Main: ['Riverfolk', 'Underworld', 'Homeland', 'Riverfolk Hirelings'], Decks: ['Exiles & Partisans'], Hirelings: ['Marauder Hirelings'] });
  await box(page, 'Marauder Hirelings').locator('> summary').click(); // folded again
  // Dragged under another heading, it's that type; the arrow keys go on to the next one too.
  const drag = async (from, to, dy) => {
    await from.scrollIntoViewIfNeeded();
    const [a, b] = [await from.boundingBox(), await to.boundingBox()];
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + a.width / 2, b.y + b.height / 2 + dy, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('.dragging'));
  };
  const grip = (name) => box(page, name).locator('.box-grip');
  await drag(grip('Riverfolk Hirelings'), grip('Marauder Hirelings'), 12);
  assert.deepEqual(await list(), { Main: ['Riverfolk', 'Underworld', 'Homeland'], Decks: ['Exiles & Partisans'], Hirelings: ['Marauder Hirelings', 'Riverfolk Hirelings'] });
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  assert.deepEqual((await list()).Decks, ['Exiles & Partisans', 'Riverfolk Hirelings']);
  await page.keyboard.press('ArrowDown');
  assert.deepEqual((await list()).Hirelings, ['Riverfolk Hirelings', 'Marauder Hirelings']);
  // A heading takes its own along.
  await drag(page.locator('.box-group[data-type="Hirelings"] .group-grip'), page.locator('.box-group[data-type="Decks"] h4'), -4);
  assert.deepEqual(Object.keys(await list()), ['Main', 'Hirelings', 'Decks']);
  assert.equal(await page.locator('.box-item[open]').count(), 0);
  assert.equal(await overflow(page), 0);
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  await page.waitForSelector('#toast.show:has-text("Root updated.")');
  assert.deepEqual((await game()).boxes, [...BOXES, { ...all[4], type: 'Hirelings' }, { ...all[5], type: 'Hirelings' }, { ...deck, type: 'Decks', setup: { Deck: ['Exiles & Partisans'] } }]);
  assert.deepEqual(await boxesThere(page), { Expansions: ['Riverfolk', 'Underworld', 'Homeland'], Hirelings: ['Riverfolk', 'Marauder'], Decks: ['Exiles & Partisans'] });
  assert.equal(await overflow(page), 0);
  // Recording: the hirelings to tick, under their heading; the deck is one to pick, and then says it all.
  await go(page, '#record');
  await page.selectOption('#record-game', 'g-root');
  await onlyAdaAndBen(page);
  assert.equal(await page.locator('[data-role="expansion"]').count(), 0, 'after the setup');
  await setupPick(page, 'Lake');
  await setupPick(page, 'Exiles & Partisans');
  assert.deepEqual(await setupSaid(page), ['Map: Lake', 'Deck: Exiles & Partisans']);
  assert.deepEqual(await page.locator('.setup-step .type-label').allTextContents(), ['Hirelings']);
  assert.deepEqual(await page.locator('[data-role="expansion"]').evaluateAll((els) => els.map((el) => el.value)), ['Riverfolk Hirelings', 'Marauder Hirelings']);
  assert.deepEqual(await page.locator('.setup-step .box-tick > span:last-child').allInnerTexts(), ['Riverfolk', 'Marauder'], 'the heading says the rest');
  await page.locator('.setup-step .box-tick', { hasText: 'Marauder' }).click();
  await page.click('[data-action="setup-next"]:text-is("Next")');
  assert.deepEqual((await setupSaid(page)).at(-1), 'Expansions: Marauder Hirelings');
  assert.equal(await page.locator('#boxes-needed').textContent(), 'Played with Underworld.');
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  assert.equal(await overflow(page), 0);
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("Saved!")');
  assert.deepEqual((await db.query(`select expansions from public.plays where game_id = 'g-root' order by created_at desc limit 1`)).rows[0].expansions, ['Underworld', 'Marauder Hirelings', 'Exiles & Partisans']);
  await go(page, '#mygames');
  const row = page.locator('.pf-game[data-accent="g-root"]').first();
  await row.locator('summary').first().click();
  assert.deepEqual(await row.locator('.chip.exp').allTextContents(), ['Underworld', 'Marauder Hirelings']);
  assert.deepEqual(page.errors, []);
});

test('a deck is added once: under Decks it’s an option of Deck too, renamed and taken off along with it', async () => {
  await root(BOXES, { ada: ['Riverfolk'] });
  const page = await as(ada, '?db=test#mylibrary/g-root');
  const edit = async () => {
    await card(page).locator('[data-action="edit-game"]').click();
    await page.click('#exp-section > summary');
    await page.click('#setup-section > summary');
  };
  /** The setup choices as they read: { Map: ['Autumn', …], Deck: ['Standard', 'Expansions: …'] }. */
  const shown = async () => { const { Roles, ...setup } = await own(page); return setup; };
  const save = async () => {
    await page.click('#game-save');
    await page.waitForSelector('#game-page', { state: 'hidden' });
  };
  const type = (name, text) => box(page, name).locator('.owner-opt:has([data-box-type])', { hasText: text }).click();
  const Map = ['Autumn', 'Underworld: Lake', 'Homeland: Marsh'];
  await edit();
  await fillNew(page.locator('#exp-new'), 'Exiles');
  await page.keyboard.press('Enter');
  await open(page, 'Exiles');
  await type('Exiles', 'Decks');
  assert.deepEqual(await shown(), { Map, Deck: ['Standard', 'Expansions: Exiles'] });
  assert.equal(await page.locator('#setup-list li[data-deck-of] input').getAttribute('readonly'), '', 'it’s called what the expansion is');
  assert.equal(await box(page, 'Exiles').locator('[data-box-row]').count(), 0);
  assert.deepEqual(await box(page, 'Exiles').locator('.box-adds .link-btn').allTextContents(), ['+ restriction'], 'nothing more to add to it');
  // Tapped by mistake: nothing stays behind.
  await type('Exiles', 'Main');
  assert.deepEqual(await shown(), { Map });
  await type('Exiles', 'Decks');
  await open(page, 'Riverfolk');
  assert.deepEqual(await box(page, 'Riverfolk').locator('.box-adds .link-btn').allTextContents(), ['+ map', '+ choice per game', '+ choice per player'], 'a deck is an expansion of its own');
  assert.deepEqual(await page.locator('.setup-choice', { has: page.locator('[data-deck-of]') }).locator('.add-tile').allTextContents(), ['+ Add a deck'], 'also on the list');
  await save();
  const deck = async () => { const g = await game(); return [g.setup.find((c) => c.label === 'Deck')?.options, g.boxes.at(-1).setup]; };
  assert.deepEqual(await deck(), [['Standard', 'Exiles'], { Deck: ['Exiles'] }]);
  // Renamed: the option too, and in the games recorded with it.
  await db.query(`update public.plays set setup = '{"Deck":"Exiles"}' where id in (select id from public.plays where game_id = 'g-root' limit 1)`);
  await page.reload();
  await edit();
  await open(page, 'Exiles');
  await box(page, 'Exiles').locator('[data-box-field="name"]').fill('Exiles & Partisans');
  await page.keyboard.press('Enter');
  assert.deepEqual((await shown()).Deck, ['Standard', 'Expansions: Exiles & Partisans']);
  // An option that was already there becomes one of them when it's added as an expansion.
  await fillNew(page.locator('.setup-choice').last().locator('.setup-new'), 'Squires & Disciples');
  await page.keyboard.press('Enter');
  await fillNew(page.locator('#exp-new'), 'squires & disciples');
  await page.keyboard.press('Enter');
  assert.deepEqual((await shown()).Deck, ['Standard', 'Expansions: Exiles & Partisans, Squires & Disciples'], 'spelled as it was');
  assert.equal(await overflow(page), 0);
  await save();
  assert.deepEqual(await deck(), [['Standard', 'Exiles & Partisans', 'Squires & Disciples'], { Deck: ['Squires & Disciples'] }]);
  assert.equal((await db.query(`select count(*)::int n from public.plays where setup ->> 'Deck' = 'Exiles & Partisans'`)).rows[0].n, 1);
  // Another name, and saved in the same tap: the deck to pick has it too.
  await edit();
  await open(page, 'Squires & Disciples');
  await box(page, 'Squires & Disciples').locator('[data-box-field="name"]').fill('Squires');
  await save();
  assert.deepEqual(await deck(), [['Standard', 'Exiles & Partisans', 'Squires'], { Deck: ['Squires'] }]);
  await edit();
  await open(page, 'Squires');
  await box(page, 'Squires').locator('[data-box-field="name"]').fill('Squires & Disciples');
  await save();
  // Taken off the list, it's no option any more.
  await edit();
  await open(page, 'Squires & Disciples');
  await box(page, 'Squires & Disciples').locator('[data-action="box-remove"]').click();
  await save();
  assert.deepEqual(await deck(), [['Standard', 'Exiles & Partisans'], { Deck: ['Exiles & Partisans'] }]);
  assert.deepEqual(page.errors, []);
});

test('an expansion adds what the game itself has no choice of; taken off, what it added goes too; recording offers only what someone has', async () => {
  await db.query(`update public.games set role_label = null, roles = '{}', setup = '[]', boxes = '[{"id":"xs","name":"Seafarers"}]' where id = 'g-root'`);
  await db.query('delete from public.copies where box is not null');
  await db.value(ada.id, `select public.own_game('g-root')`);
  const page = await as(ada, '?db=test#mylibrary/g-root');
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#exp-section > summary');
  await open(page, 'Seafarers');
  // Thought better of it: a choice without anything in it isn't saved.
  await add(page, 'Seafarers', 'choice per game', 'Harbour');
  await add(page, 'Seafarers', 'choice per game', 'Island', 'Pirate', 'Desert');
  await add(page, 'Seafarers', 'faction', 'Sailors');
  assert.deepEqual(await added(page, 'Seafarers'), { Faction: ['Sailors'], Island: ['Pirate', 'Desert'] });
  assert.equal(await flat(box(page, 'Seafarers').locator('[data-action="box-remove"]')), 'Remove Seafarers and what it adds');
  assert.equal(await overflow(page), 0);
  const save = async () => {
    await page.click('#game-save');
    await page.waitForSelector('#game-page', { state: 'hidden' });
  };
  await save();
  let now = await game();
  assert.deepEqual([now.roles, now.setup], [['Sailors'], [{ label: 'Island', options: ['Pirate', 'Desert'] }]]);
  assert.deepEqual(now.boxes, [{ id: 'xs', name: 'Seafarers', roles: ['Sailors'], setup: { Island: ['Pirate', 'Desert'] } }]);
  // Nobody has it ticked: it's not offered, but can be put on the table.
  await go(page, '#record');
  await page.selectOption('#record-game', 'g-root');
  await onlyAdaAndBen(page);
  assert.deepEqual([await setupAsked(page), await page.locator('[data-role="player-role"]').count()], [[], 0]);
  assert.equal(await flat(page.locator('#expansion-picker')), 'Someone else’s expansion on the table? + Seafarers');
  await page.click('[data-action="box-on-table"][data-id="Seafarers"]');
  assert.deepEqual(await offered(page.locator('[data-role="player-role"]').first()), ['Sailors']);
  assert.deepEqual(await setupAsked(page), ['Island', 'Pirate', 'Desert']);
  // Off the list, with what it added.
  await go(page, '#mylibrary/g-root');
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#exp-section > summary');
  await open(page, 'Seafarers');
  await page.click('[data-action="box-remove"]');
  await save();
  now = await game();
  assert.deepEqual([now.roles, now.setup, now.boxes], [[], [], []]);
  assert.deepEqual(page.errors, []);
});

test('hirelings and landmarks: more than one per game, offered with the expansions that have them; counted one by one', async () => {
  const LM = 'Landmarks';
  await root(
    [
      { id: 'xu', name: 'Underworld', roles: ['Underground Duchy'], setup: { Map: ['Lake'], [LM]: ['Ferry', 'Tower'] } },
      { id: 'xm', name: 'Marauder Hirelings', type: 'Hirelings' },
      { id: 'xl', name: 'Landmarks', type: 'Extras', setup: { [LM]: ['Black Market', 'Lost City'] } },
    ],
    { ada: ['Underworld', 'Marauder Hirelings'] }
  );
  await db.query(`update public.games set setup = setup || '[{"label":"Landmarks","options":["Ferry","Tower","Black Market","Lost City"],"several":true}]' where id = 'g-root'`);
  // The hirelings are added on their expansion, and so is that there's more than one.
  const page = await as(ada, '?db=test#mylibrary/g-root');
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#exp-section > summary');
  assert.equal(await flat(box(page, 'Underworld').locator('summary small')), 'New: 1 faction, 1 map, 2 landmarks');
  await open(page, 'Marauder Hirelings');
  assert.deepEqual(await box(page, 'Marauder Hirelings').locator('.box-adds .link-btn').allTextContents(), ['+ faction', '+ map', '+ landmark', '+ choice per game', '+ choice per player']);
  await add(page, 'Marauder Hirelings', 'choice per game', 'Hirelings', 'Flame Bearers', 'Vault Keepers', 'Popular Bnad');
  await box(page, 'Marauder Hirelings').locator('.setup-several').click();
  assert.equal(await flat(box(page, 'Marauder Hirelings').locator('summary small')), 'New: 3 hirelings');
  assert.equal(await overflow(page), 0);
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  assert.deepEqual((await game()).setup.slice(1), [
    { label: LM, options: ['Ferry', 'Tower', 'Black Market', 'Lost City'], several: true },
    { label: 'Hirelings', options: ['Flame Bearers', 'Vault Keepers', 'Popular Bnad'], several: true },
  ]);
  // Recording: what's owned, one after the other.
  await go(page, '#record');
  await page.selectOption('#record-game', 'g-root');
  await onlyAdaAndBen(page);
  const next = page.locator('[data-action="setup-next"]');
  const tap = (name) => page.locator('.setup-step .owner-opt', { hasText: name }).click();
  assert.deepEqual(await setupAsked(page), ['Map', 'Autumn', 'Marsh', 'Lake']);
  assert.equal(await next.textContent(), 'Skip');
  await next.click();
  assert.deepEqual([await setupAsked(page), await next.textContent()], [[LM, 'Ferry', 'Tower'], 'None']);
  await next.click();
  assert.deepEqual(await setupAsked(page), ['Hirelings', 'Flame Bearers', 'Vault Keepers', 'Popular Bnad']);
  assert.equal(await page.locator('[data-role="expansion"]').count(), 0, 'nothing to tick');
  for (const name of ['Popular Bnad', 'Vault Keepers', 'Flame Bearers']) await tap(name);
  await tap('Vault Keepers'); // not that one
  assert.equal(await page.locator('#boxes-needed').textContent(), 'Played with Marauder Hirelings.');
  await playing(page, ['Ada', 'Ben', 'Cleo']); // Cleo was there too; no, she wasn't
  await onlyAdaAndBen(page);
  assert.equal((await setupAsked(page))[0], 'Hirelings', 'still there');
  assert.equal(await next.textContent(), 'Next');
  await next.click();
  assert.deepEqual([await setupAsked(page), await setupSaid(page)], [[], ['Map: not noted', 'Landmarks: none', 'Hirelings: Flame Bearers, Popular Bnad']]);
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  assert.equal(await overflow(page), 0);
  const last = async () => (await db.query(`select id, setup, expansions from public.plays where game_id = 'g-root' order by created_at desc limit 1`)).rows[0];
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("Saved!")');
  const saved = await last();
  assert.deepEqual([saved.setup, saved.expansions], [{ Hirelings: ['Flame Bearers', 'Popular Bnad'] }, ['Marauder Hirelings']], 'no landmarks: nothing about them');
  // The spelling corrected on the expansion: the recorded game follows.
  await go(page, '#mylibrary/g-root');
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#exp-section > summary');
  await open(page, 'Marauder Hirelings');
  await box(page, 'Marauder Hirelings').locator('[data-box-row]').nth(2).fill('Popular Band');
  await page.keyboard.press('Enter');
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  assert.deepEqual((await last()).setup, { Hirelings: ['Flame Bearers', 'Popular Band'] });
  // Shown, edited (a landmark too), and what changed.
  await go(page, '#mygames');
  const row = page.locator('.pf-game[data-accent="g-root"]').first();
  await row.locator('summary').first().click();
  assert.deepEqual(await row.locator('.game-choices .chip').allTextContents(), ['Hirelings: Flame Bearers, Popular Band', 'Marauder Hirelings']);
  await row.locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  assert.deepEqual([await setupAsked(page), await setupSaid(page)], [[], ['Map: not noted', 'Landmarks: none', 'Hirelings: Flame Bearers, Popular Band']], 'nothing is asked again');
  await page.locator('.setup-said .chip', { hasText: LM }).click();
  await tap('Tower');
  await next.click();
  await page.click('#record-form button[type=submit]');
  await settled(page);
  assert.deepEqual([(await last()).setup, (await last()).expansions], [{ Landmarks: ['Tower'], Hirelings: ['Flame Bearers', 'Popular Band'] }, ['Underworld', 'Marauder Hirelings']]);
  await go(page, '#mygames');
  assert.match(await page.locator('body').innerHTML(), /Hirelings:<\/b> Flame Bearers, Popular Band/);
  assert.deepEqual(page.errors, []);
});

const request = (page, name = 'Hive') => page.locator('.pf-request[data-vote]', { hasText: name });

test('a game someone else has too: adding an expansion is saved, changing one goes to a vote that says what changes', async () => {
  await root(BOXES.slice(0, 2), { ada: ['Riverfolk'] });
  await db.value(ben.id, `select public.own_game('g-root')`);
  const page = await as(ben, '?db=test#mylibrary/g-root');
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#exp-section > summary');
  await fillNew(page.locator('#exp-new'), 'Homeland');
  await page.keyboard.press('Enter');
  await open(page, 'Homeland');
  await add(page, 'Homeland', 'map', 'Marsh');
  await add(page, 'Homeland', 'faction', 'Knaves');
  assert.equal(await page.locator('#vote-note').isVisible(), false, 'only adding: nothing to ask');
  await open(page, 'Underworld');
  await removeAdded(page, 'Underworld', 'Lake');
  await page.locator('#vote-note').waitFor();
  assert.equal(await flat(page.locator('#vote-note')), 'Goes to a vote: Player roles + Knaves Homeland Map − Lake Underworld ~ Marsh now with Homeland Expansions + Homeland');
  await add(page, 'Underworld', 'map', 'Lake');
  assert.equal(await page.locator('#vote-note').isVisible(), false);
  // Two that can't be in the same game: a restriction is the game's, so that takes one too.
  await open(page, 'Homeland');
  await restrict(box(page, 'Homeland'), 'Knaves', 'excludes', 'Eyrie');
  assert.match(await flat(page.locator('#vote-note')), /Restrictions \+ Knaves excludes Eyrie$/);
  await box(page, 'Homeland').locator('[data-action="remove-restriction"]').click();
  await page.locator('#vote-note').waitFor({ state: 'hidden' });
  const way = page.locator('.way-choice');
  await fillNew(page.locator('#way-new'), 'Siege');
  await page.keyboard.press('Enter');
  await fillNew(way.locator('.setup-new'), 'Land');
  await page.keyboard.press('Enter');
  await restrict(way, 'Land', 'requires', 'Eyrie');
  assert.match(await flat(page.locator('#vote-note')), /Ways to win \+ Siege Siege new \+ Land .*Restrictions \+ Land requires Eyrie$/);
  await way.locator('[data-action="remove-setup-choice"]').click();
  await page.locator('#vote-note').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.restriction').count(), 0, 'its restriction goes with it');
  await page.click('#game-save');
  await page.waitForSelector('#toast.show:has-text("Root updated.")');
  assert.deepEqual((await game()).boxes.map((b) => b.name), ['Riverfolk', 'Underworld', 'Homeland']);
  // A new name: a vote, and until then he has it under the old one.
  for (const name of ['Riverfolk', 'Homeland']) await haveBox(page, 'g-root', name);
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#exp-section > summary');
  await open(page, 'Riverfolk');
  await box(page, 'Riverfolk').locator('[data-box-field="name"]').fill('The Riverfolk');
  await page.keyboard.press('Tab');
  assert.match(await flat(page.locator('#vote-note')), /Goes to a vote: Expansions ~ Riverfolk: now called The Riverfolk$/);
  await page.click('#game-save');
  await page.waitForSelector('#toast.show:has-text("goes to a vote")');
  const his = () => db.boxesOf('p-ben', 'g-root');
  assert.deepEqual(await his(), ['Riverfolk', 'Homeland']);
  const hers = await as(ada, '?db=test#updates');
  assert.match(await flat(request(hers, 'Root')), /Expansions ~ Riverfolk: now called The Riverfolk/);
  await hers.getByRole('button', { name: 'Yes, change it' }).click();
  await settled(hers);
  assert.equal((await game()).boxes[0].name, 'The Riverfolk');
  assert.deepEqual(await his(), ['The Riverfolk', 'Homeland']);
  assert.deepEqual([await overflow(page), await overflow(hers), ...page.errors, ...hers.errors], [0, 0]);
});
