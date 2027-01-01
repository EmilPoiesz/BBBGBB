// The site on the shared database (?db=test), answered by a local database. Expansions: each with its picture and what it
// adds, the ones in your box, and recording a game with them (supabase/migrations/20261231000021_expansion_boxes.sql).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { db, ada, ben, as, adminVotesToo, givePictures } from '../helpers/site-db.mjs';
import { addPlayer, countFor, fillNew, go, newGame, openCopy, overflow, playing, saveCopy, setupAsked, setupPick, setupSaid, skipSetup, takeOut, toast, whoPlayed } from '../helpers/site.mjs';

const BOXES = [
  { id: 'xr', name: 'Riverfolk', roles: ['Riverfolk Company', 'Lizard Cult'], players: 6 },
  { id: 'xu', name: 'Underworld', roles: ['Underground Duchy'], setup: { Map: ['Lake'] } },
  { id: 'xh', name: 'Homeland', roles: ['Lilypad Diaspora'], setup: { Map: ['Marsh'] } },
];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
/** Root, with Ada's copy (and Cleo's, who hasn't joined): what each has in the box. */
async function root(boxes, { ada: hers = [], cleo = [] } = {}) {
  await db.query(
    `update public.games set role_label = 'Faction', min_players = 2, max_players = 4, boxes = $1, setup = '[{"label":"Map","options":["Autumn","Lake","Marsh"]}]',
     roles = '{Marquise de Cat,Eyrie,Riverfolk Company,Lizard Cult,Underground Duchy,Lilypad Diaspora}' where id = 'g-root'`,
    [JSON.stringify(boxes)]
  );
  await db.value(ada.id, `select public.own_game('g-root')`);
  for (const [who, list] of [['p-ada', hers], ['p-cleo', cleo]]) {
    await db.query(`update public.copies set expansions = $1 where game_id = 'g-root' and id in (select copy_id from public.copy_owners where person_id = $2)`, [list, who]);
  }
}
const game = async (id = 'g-root') => (await db.query('select * from public.games where id = $1', [id])).rows[0];
/** The pictures of a game on anyone's copy: { 'name:Thief': image }. */
const pictures = async (id) =>
  Object.fromEntries((await db.query('select p.what, p.image from public.copy_pictures p join public.copies c on c.id = p.copy_id where c.game_id = $1 order by p.what', [id])).rows.map((r) => [r.what, r.image]));
const flat = async (loc) => (await loc.innerText()).replace(/\s+/g, ' ').trim();
const card = (page, name = 'Root') => page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: new RegExp(`^${name}$`) }) });
const box = (page, name) => page.locator('.box-item', { has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
const open = async (page, name) => {
  await box(page, name).locator('> summary').click();
  await page.waitForSelector(`.box-item[open] strong:text-is("${name}")`);
};
/** On an expansion's page: what it adds, as { Faction: [names], Map: [names] }; and add some more. */
const added = (page, name) =>
  box(page, name).locator('.box-body').evaluate((el) => Object.fromEntries([...el.querySelectorAll('.exp-list')].map((ul) => [(!/^Also with/.test(ul.previousElementSibling.textContent) && ul.parentElement.querySelector(':scope > * > [data-choice-field="label"]')?.value) || ul.previousElementSibling.textContent, [...ul.querySelectorAll(':scope > li:not(.add-row)')].map((li) => li.querySelector('input').value)])));
const add = async (page, name, what, ...names) => {
  await box(page, name).locator('.box-adds .link-btn', { hasText: `+ ${what}` }).or(box(page, name).locator(`.add-tile[data-action="box-new"]:has(+ .inline-add [aria-label^="Another ${what} from"])`)).click();
  for (const n of names) {
    await page.keyboard.type(n);
    await page.keyboard.press('Enter');
  }
};
/** On your copy's page: one of its pictures, to tap. */
const picture = (page, name) => page.locator('#picture-tiles .tile', { has: page.locator(':scope > span:last-child', { hasText: new RegExp(`^${name}$`) }) });
const removeAdded = (page, name, what) => box(page, name).locator(`[data-action="box-row-remove"][aria-label="Remove ${what}"]`).click();
/** Something on a list, in a section of the form or on an expansion: tapped, its panel. What goes with it is there, as it reads. */
const lineOf = (scope, name) => scope.locator(`.has-panel:has(> .row-line > [aria-label="Remove ${name}"])`).first();
const goTo = async (scope, name) => {
  await lineOf(scope, name).locator('> .row-line > input').click();
  await lineOf(scope, name).locator('> .row-panel').waitFor();
  return lineOf(scope, name).locator('> .row-panel');
};
const reads = (loc) => loc.locator('.restriction').evaluateAll((els) => els.map((el) => [...el.querySelectorAll('select')].map((x) => x.selectedOptions[0].textContent).join(' ')));
/** Another restriction on it. */
const restrict = async (scope, name, kind, other) => {
  const panel = await goTo(scope, name);
  await panel.locator('> .panel-head [data-action="row-restriction"]').click();
  await panel.locator('.restriction-kind').last().selectOption({ label: kind });
  await panel.locator('.restriction-that').last().selectOption({ label: other });
};
/** The lists on the game's own cards: what's the game's, then what expansions add, each as "Homeland: Marsh, Gorge". */
const own = (page) =>
  page.evaluate(() => Object.fromEntries([['Roles', document.querySelector('#roles-section')], ...[...document.querySelectorAll('.setup-choice')].map((c) => [c.querySelector('.setup-label').value, c])]
    .map(([label, el]) => {
      const at = el.querySelector('.exp-list').parentElement;
      const names = (ul) => [...ul.querySelectorAll(':scope > li[data-row]')].map((li) => li.querySelector('input').value);
      return [label, [...names(at.querySelector(':scope > .exp-list')), ...[...at.querySelectorAll(':scope > .by-box > .exp-label')].map((p) => `${p.textContent}: ${names(p.nextElementSibling).join(', ')}`)]];
    })));
/** What a list offers: { group: [options] }. */
/** What a list offers, in order; no headings: you have it because you have the expansion. */
const offered = (loc) => loc.evaluate((el) => (el.querySelector('optgroup') ? ['a heading'] : [...el.options].map((o) => o.value).filter(Boolean)));
const pickPlace = (page, name, place) => page.locator('#place-grid .place-row', { hasText: name }).locator(`label.place-opt:has(input[value="${place}"])`).click();
const request = (page, name = 'Hive') => page.locator('.pf-votes .pf-request', { hasText: name });
let page;
beforeEach(async () => (page = null));

test('editing a game: each expansion with what it adds, one open at a time; which are in your box, and their pictures, are on your copy', async () => {
  await root([{ id: 'xr', name: 'Riverfolk' }, { id: 'xu', name: 'Underworld' }], { ada: ['Riverfolk', 'Underworld'] });
  page = await as(ada, '?db=test#mylibrary');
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
  // The card: the ones in her box, and for how many it is with them.
  assert.deepEqual(await card(page).locator('.box-row li > span:last-child').allInnerTexts(), ['Riverfolk', 'Underworld']);
  assert.equal(await card(page).locator('.chip').first().innerText(), '2–6 players');
  // Her copy: Homeland too now, and a picture of the Riverfolk box.
  await openCopy(page, 'g-root');
  assert.deepEqual(await page.locator('#own-box-options input').evaluateAll((els) => els.map((el) => el.checked)), [true, true, false]);
  await page.locator('#own-box-options .owner-opt', { hasText: 'Homeland' }).click();
  await page.click('#copy-pictures summary');
  await picture(page, 'Riverfolk').click();
  await page.setInputFiles('#image-file', { name: 'box.png', mimeType: 'image/png', buffer: PNG });
  await picture(page, 'Riverfolk').locator('img').waitFor();
  assert.equal(await overflow(page), 0);
  await saveCopy(page);
  assert.match((await pictures('g-root'))['box:xr'], /^data:image\/jpeg;base64,/, 'her own picture of it, on her copy');
  assert.deepEqual(await game(), saved, 'nothing about the game itself');
  assert.deepEqual(await card(page).locator('.box-row li > span:last-child').allInnerTexts(), ['Riverfolk', 'Underworld', 'Homeland']);
  assert.equal(await card(page).locator('.box-row .box-img').count(), 1);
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
  await db.query(`update public.copies set expansions = '{Riverfolk,Homeland}' where game_id = 'g-root' and id in (select copy_id from public.copy_owners where person_id = 'p-ben')`);
  page = await as(ben, '?db=test#mylibrary');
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
  await page.waitForFunction(() => document.querySelector('.lib-card .box-row li')?.innerText.includes('Homeland'));
  assert.deepEqual((await game()).boxes, [BOXES[2], BOXES[0], BOXES[1]]);
  assert.equal((await db.query('select count(*)::int n from public.game_changes')).rows[0].n, 0);
  assert.deepEqual(await card(page).locator('.box-row li > span:last-child').allInnerTexts(), ['Homeland', 'Riverfolk']);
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
  page = await as(ada, '?db=test#mylibrary');
  assert.deepEqual(await card(page).locator('.exp-line > .exp-label').allTextContents(), ['Expansions']);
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
  assert.deepEqual(await card(page).locator('.exp-line').evaluateAll((els) => els.map((el) => [el.querySelector('.exp-label').textContent, el.querySelectorAll('li').length])), [['Expansions', 3], ['Hirelings', 2], ['Decks', 1]]);
  await openCopy(page, 'g-root');
  assert.deepEqual(await page.locator('#own-box-options .type-label').allTextContents(), ['Main', 'Hirelings', 'Decks'], 'the same on her copy');
  await page.click('#copy-page [data-action="close-form"]');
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
  page = await as(ada, '?db=test#mylibrary');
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
  await db.query('update public.copies set expansions = null');
  await db.value(ada.id, `select public.own_game('g-root')`);
  page = await as(ada, '?db=test#mylibrary');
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
  await go(page, '#mylibrary');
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
  page = await as(ada, '?db=test#mylibrary');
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
  await go(page, '#mylibrary');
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
  await page.waitForTimeout(500);
  assert.deepEqual([(await last()).setup, (await last()).expansions], [{ Landmarks: ['Tower'], Hirelings: ['Flame Bearers', 'Popular Band'] }, ['Underworld', 'Marauder Hirelings']]);
  await go(page, '#mygames');
  assert.match(await page.locator('body').innerHTML(), /Hirelings:<\/b> Flame Bearers, Popular Band/);
  assert.deepEqual(page.errors, []);
});

test('the game setup is asked one by one, with all of Root’s expansions: each answer makes room for the next, and can be changed', async () => {
  await db.value(ada.id, `select public.own_game('g-root')`);
  await db.exec(readFileSync(new URL('../../supabase/extras/root_expansions.sql', import.meta.url), 'utf8'));
  await db.query(`update public.copies set expansions = (select array_agg(b->>'name') from public.games g, jsonb_array_elements(g.boxes) b where g.id = 'g-root')
    where game_id = 'g-root' and id in (select copy_id from public.copy_owners where person_id = 'p-ada')`);
  page = await as(ada, '?db=test#record');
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

/** Root with a Vagabond, who has a character, and Knaves, who have three captains. */
const vagabonds = async (own) => {
  await root(
    [
      { id: 'xh', name: 'Homeland', roles: ['Knaves'], setup: { Captains: ['Jailor', 'Cheat', 'Thief', 'Ronin'] } },
      { id: 'xv', name: 'Vagabond Pack', type: 'Extras' },
    ],
    { ada: own }
  );
  await db.query(`update public.games set roles = '{Eyrie,Vagabond,Knaves}',
    setup = '[{"label":"Character","options":["Thief","Tinker"],"for":"Vagabond","pick":1},{"label":"Captains","options":["Jailor","Cheat","Thief","Ronin"],"for":"Knaves","pick":3}]' where id = 'g-root'`);
};
/** In the form: Ada and Ben played, and nobody else. */
const onlyAdaAndBen = (page) => playing(page, ['Ada', 'Ben']);
const lastPlay = async () => {
  const p = (await db.query(`select id, setup, expansions from public.plays where game_id = 'g-root' order by created_at desc limit 1`)).rows[0];
  const { rows } = await db.query('select person_id, role, picks from public.results where play_id = $1 order by person_id', [p.id]);
  return { setup: p.setup, expansions: p.expansions, roles: rows.map((r) => [r.person_id, r.role, r.picks]) };
};

test('a choice for one faction: in a panel under that one on the list; an expansion adds to it, and it follows the faction', async () => {
  await root([{ id: 'xv', name: 'Vagabond Pack', type: 'Extras' }, { id: 'xh', name: 'Homeland', roles: ['Lilypad Diaspora'] }], { ada: ['Vagabond Pack'] });
  page = await as(ada, '?db=test#mylibrary');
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
  page = await as(ada, '?db=test#record');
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
  await page.waitForTimeout(500);
  assert.deepEqual((await lastPlay()).roles[0], ['p-ada', 'Vagabond', ['Thief']]);
  assert.deepEqual((await lastPlay()).expansions, ['Homeland']);
  // Another name for a captain: also in the recorded game, but the Vagabond's Thief is another list.
  await go(page, '#mylibrary');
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
  page = await as(ada, '?db=test#mylibrary');
  page.setDefaultTimeout(5000);
  const edit = async () => {
    await card(page, 'Scythe').locator('[data-action="edit-game"]').click();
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
  await openCopy(page, 'g-root');
  await page.locator('#own-box-options .owner-opt', { hasText: 'Invaders' }).click();
  await saveCopy(page);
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
  await go(page, '#mylibrary');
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

test('pictures of factions and characters: on your copy, to find, upload or paste one; in front of the names on the game’s page; one goes with the name', async () => {
  await vagabonds(['Homeland']);
  page = await as(ada, '?db=test#mylibrary');
  page.setDefaultTimeout(5000);
  await openCopy(page, 'g-root');
  assert.equal(await page.locator('#pictures-what').textContent(), 'of expansions, factions, characters & captains');
  await page.click('#copy-pictures summary');
  const upload = async (name) => {
    await picture(page, name).click();
    await page.locator('#picture-options').waitFor();
    await page.setInputFiles('#image-file', { name: 'face.png', mimeType: 'image/png', buffer: PNG });
    await picture(page, name).locator('img').waitFor();
    assert.equal(await page.locator('#picture-options').isVisible(), false);
  };
  const tiles = () => page.locator('#picture-tiles .tiles').evaluateAll((els) => els.map((el) => [el.previousElementSibling.textContent, [...el.querySelectorAll('.tile')].map((x) => x.lastElementChild.textContent)]));
  // What her box has. The Thief is a character and, with Homeland, a captain: one picture.
  const all = [['Expansions', ['Homeland']], ['Factions', ['Eyrie', 'Vagabond', 'Knaves']], ['Characters', ['Thief', 'Tinker']], ['Captains', ['Jailor', 'Cheat', 'Ronin']]];
  assert.deepEqual(await tiles(), all);
  for (const name of ['Eyrie', 'Thief', 'Ronin']) await upload(name);
  assert.equal(await page.locator('#pictures-count').textContent(), ' · 3');
  // Without Homeland there's nothing of it to have a picture of, but for what there's a picture of already.
  await page.locator('#own-box-options .owner-opt', { hasText: 'Homeland' }).click();
  assert.deepEqual(await tiles(), [['Factions', ['Eyrie', 'Vagabond']], ['Characters', ['Thief', 'Tinker']], ['Captains', ['Ronin']]]);
  await page.locator('#own-box-options .owner-opt', { hasText: 'Homeland' }).click();
  assert.deepEqual(await tiles(), all);
  // Without one again.
  await picture(page, 'Ronin').click();
  assert.match(await page.locator('#image-credit').textContent(), /^Only you see it$/);
  await page.click('[data-action="clear-image"]');
  assert.equal(await picture(page, 'Ronin').locator('img').count(), 0);
  assert.equal(await page.locator('#pictures-count').textContent(), ' · 2');
  // Looked for with the game's name, right under the one you tapped; another one moves it there.
  await picture(page, 'Cheat').click();
  await page.click('[data-action="find-pictures"]');
  assert.equal(await page.locator('#picture-query').inputValue(), 'Root Cheat');
  assert.equal(await picture(page, 'Cheat').evaluate((el) => el.nextElementSibling.id), 'picture-options');
  await picture(page, 'Jailor').click();
  assert.deepEqual([await picture(page, 'Jailor').evaluate((el) => el.nextElementSibling.id), await page.locator('#picture-search').isVisible(), await picture(page, 'Cheat').getAttribute('aria-expanded')], ['picture-options', false, 'false']);
  assert.equal(await overflow(page), 0);
  await saveCopy(page);
  assert.deepEqual(Object.keys(await pictures('g-root')), ['name:Eyrie', 'name:Thief']);
  // On the game's page they're in front of the names, just to look at. Another name takes its picture along.
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#roles-section > summary');
  const square = (name) => page.locator(`#role-list li[data-row]:has(> .row-line > [aria-label="Remove ${name}"]) > .row-line > .row-pic`);
  assert.deepEqual([await square('Eyrie').locator('img').count(), await square('Vagabond').locator('img').count(), await square('Vagabond').textContent()], [1, 0, 'Va']);
  assert.equal(await page.locator('#setup-list .row-pic, button.row-pic').count(), 0);
  await page.locator('#role-list input').first().fill('Eyrie Dynasties');
  assert.equal(await overflow(page), 0);
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  await page.locator('#toast.show', { hasText: 'Root updated.' }).waitFor();
  const saved = await pictures('g-root');
  assert.deepEqual(Object.keys(saved), ['name:Eyrie Dynasties', 'name:Thief']);
  assert.match(saved['name:Thief'], /^data:image\/jpeg;base64,/);
  assert.deepEqual(page.errors, []);
});

test('recording with pictures: tiles that unfold and fold away again; the captains too; without any it’s a list', async () => {
  await vagabonds(['Homeland']);
  const image = `data:image/png;base64,${PNG.toString('base64')}`;
  await givePictures(ada, 'g-root', { 'name:Eyrie': image, 'name:Vagabond': image, 'name:Knaves': image, 'name:Thief': image });
  page = await as(ada, '?db=test#record');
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
  await page.waitForTimeout(500);
  assert.deepEqual((await lastPlay()).roles, [['p-ada', 'Vagabond', null], ['p-ben', null, null]]);
  assert.deepEqual(page.errors, []);
});

test('which Vagabond, and the captains, are optional', async () => {
  await vagabonds(['Homeland']);
  page = await as(ada, '?db=test#record');
  await page.selectOption('#record-game', 'g-root');
  await onlyAdaAndBen(page);
  const row = (name) => page.locator('#place-grid .place-row', { hasText: name });
  await row('Ada').locator('[data-role="player-role"]').selectOption('Vagabond');
  await row('Ben').locator('[data-role="player-role"]').selectOption('Knaves');
  await row('Ben').locator('.role-pick summary').click();
  await row('Ben').locator('.role-pick .owner-opt', { hasText: 'Cheat' }).click();
  await pickPlace(page, 'Ada', 1);
  await pickPlace(page, 'Ben', 2);
  await page.click('#record-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("Saved!")');
  assert.deepEqual((await lastPlay()).roles, [['p-ada', 'Vagabond', null], ['p-ben', 'Knaves', ['Cheat']]]);
  assert.deepEqual(page.errors, []);
});

test('games recorded before there were characters keep the Vagabond Pack that was ticked', async () => {
  await vagabonds(['Homeland']);
  await db.query(`update public.games set boxes = jsonb_set(boxes, '{1,setup}', '{"Character":["Ronin"]}'), setup = jsonb_set(setup, '{0,options}', '["Thief","Tinker","Ronin"]') where id = 'g-root'`);
  const id = 'r-old';
  await db.query(`insert into public.plays (id, group_id, game_id, date, expansions) values ($1, 'grp-bbbgbb', 'g-root', '2026-12-29', '{Vagabond Pack}')`, [id]);
  await db.query(`insert into public.results (play_id, person_id, rank, role) values ($1, 'p-ada', 1, 'Vagabond'), ($1, 'p-ben', 2, 'Eyrie')`, [id]);
  const chips = async () => {
    page = await as(ada, '?db=test#mygames');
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
  page = await as(ada, '?db=test#record');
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
  page = await as(ada, '?db=test#record');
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
  await page.waitForTimeout(500);
  assert.deepEqual((await db.query('select setup from public.plays where id = $1', [saved.id])).rows[0].setup ?? {}, {});
  assert.deepEqual(page.errors, []);
});

test('the turn order when recording: drag the players’ rows, or use the arrow keys; only noted once you did', async () => {
  page = await as(ada, '?db=test#record');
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
  page = await as(ada, '?db=test#record');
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
  await page.waitForTimeout(500);
  assert.deepEqual((await db.query('select expansions from public.plays where id = $1', [id])).rows[0].expansions, ['Homeland']);
  assert.deepEqual([await overflow(page), ...page.errors], [0]);
});

test('an expansion that adds nothing to pick is ticked when you played with it; one that’s for more players says so', async () => {
  await db.query(`update public.games set max_players = 2, boxes = '[{"id":"xs","name":"Seafarers"},{"id":"x5","name":"5–6 Players","players":6}]' where id = 'g-wing'`);
  await db.query(`update public.copies set expansions = '{Seafarers,5–6 Players}' where game_id = 'g-wing' and id in (select copy_id from public.copy_owners where person_id = 'p-ada')`);
  page = await as(ada, '?db=test#record');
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
  page = await as(ada, '?db=test#mygames');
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

test('a game someone else has too: adding an expansion is saved, changing one goes to a vote that says what changes', async () => {
  await root(BOXES.slice(0, 2), { ada: ['Riverfolk'] });
  await db.value(ben.id, `select public.own_game('g-root')`);
  page = await as(ben, '?db=test#mylibrary');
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
  // A new name: a vote, and until then his copy has it under the old one.
  await openCopy(page, 'g-root');
  for (const name of ['Riverfolk', 'Homeland']) await page.locator('#own-box-options .owner-opt', { hasText: name }).click();
  await saveCopy(page);
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#exp-section > summary');
  await open(page, 'Riverfolk');
  await box(page, 'Riverfolk').locator('[data-box-field="name"]').fill('The Riverfolk');
  await page.keyboard.press('Tab');
  assert.match(await flat(page.locator('#vote-note')), /Goes to a vote: Expansions ~ Riverfolk: now called The Riverfolk$/);
  await page.click('#game-save');
  await page.waitForSelector('#toast.show:has-text("goes to a vote")');
  const his = async () => (await db.query(`select c.expansions from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = 'g-root' and o.person_id = 'p-ben'`)).rows[0].expansions;
  assert.deepEqual([...(await his())].sort(), ['Homeland', 'Riverfolk']);
  const hers = await as(ada, '?db=test#home');
  assert.match(await flat(request(hers, 'Root')), /Expansions ~ Riverfolk: now called The Riverfolk/);
  await hers.getByRole('button', { name: 'Yes, change it' }).click();
  await hers.waitForTimeout(500);
  assert.equal((await game()).boxes[0].name, 'The Riverfolk');
  assert.deepEqual([...(await his())].sort(), ['Homeland', 'The Riverfolk']);
  assert.deepEqual([await overflow(page), await overflow(hers), ...page.errors, ...hers.errors], [0, 0]);
});

/* ---------- Your pictures ---------- */
/** Wikimedia Commons and Openverse, answered here. asked: the addresses looked up. */
async function finder(page, { photos = true } = {}) {
  const asked = [];
  const open = { 'Access-Control-Allow-Origin': '*' };
  await page.context().route(/commons\.wikimedia\.org|api\.openverse\.org|upload\.example/, (route) => {
    const url = new URL(route.request().url());
    asked.push(url);
    if (url.host === 'upload.example') return route.fulfill({ contentType: 'image/png', headers: open, body: PNG });
    if (!photos) return route.fulfill({ status: 503, headers: open, body: '' });
    if (url.host === 'api.openverse.org') {
      const photo = (title, license) => ({ title, license, license_version: '2.0', creator: 'Kim', thumbnail: `https://upload.example/${license}.png` });
      return route.fulfill({ headers: open, json: { results: [photo('Free one', 'by'), photo('Not for sale', 'by-nc')] } });
    }
    const info = { thumburl: 'https://upload.example/commons.png', extmetadata: { Artist: { value: '<a href="//x.test">Kim <b>K</b></a>' }, LicenseShortName: { value: 'CC BY-SA 4.0' } } };
    return route.fulfill({ headers: open, json: { query: { pages: { 7: { index: 1, title: 'File:Root on the table.jpg', imageinfo: [info] } } } } });
  });
  return asked;
}
const edit = async (page) => {
  await card(page).locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-page:not([hidden])');
};
const saveGame = async (page) => {
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
};
const accent = (page) => card(page).evaluate((el) => el.style.getPropertyValue('--accent'));

test('finding a picture: only free photos, with who made them; it’s on your card, in its colour, and others keep the initials and set colour', async () => {
  await root(BOXES, { ada: ['Riverfolk'] });
  await db.value(ben.id, `select public.own_game('g-root')`);
  page = await as(ada, '?db=test#mylibrary');
  const setColour = await accent(page);
  assert.equal(await card(page).locator('.lib-thumb').innerText(), 'Ro');
  const asked = await finder(page);
  await openCopy(page, 'g-root');
  // What you can do with a picture is there once you tap it, and gone again with another one picked.
  const options = page.locator('#picture-options');
  const big = page.getByRole('button', { name: 'Add a picture', exact: true });
  assert.deepEqual([await options.isVisible(), await big.getAttribute('aria-expanded')], [false, 'false']);
  await big.click();
  assert.deepEqual([await big.getAttribute('aria-expanded'), (await options.locator('.btn:visible').allInnerTexts()).join()], ['true', 'Find a picture,Take photo,Upload,Paste'], 'nothing to remove yet');
  assert.equal(await page.locator('#image-credit').textContent(), 'Only you see it');
  await page.click('[data-action="find-pictures"]');
  await page.waitForSelector('.ps-item');
  assert.deepEqual(await page.locator('.ps-item').evaluateAll((all) => all.map((el) => el.title)), [
    '“Root on the table” by Kim K (CC BY-SA 4.0, Wikimedia Commons)', '“Free one” by Kim (CC BY 2.0)',
  ], 'only what’s free for anything');
  assert.ok(asked.some((u) => u.searchParams.get('license_type') === 'commercial,modification') && !asked.some((u) => u.host.includes('wikipedia')));
  assert.equal(await overflow(page), 0);
  await page.locator('.ps-item').first().click();
  await page.waitForSelector('#image-preview img');
  await options.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#picture-search').isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Change the picture', 'the keyboard goes on from there');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('[data-action="clear-image"]').isVisible(), true);
  assert.match(await page.locator('#image-credit').textContent(), /^Only you see it · .*by Kim K \(CC BY-SA 4\.0/);
  await page.keyboard.press('Enter');
  assert.equal(await options.isVisible(), false, 'tapped again: gone');
  // And one for Riverfolk, and for a faction.
  await page.click('#copy-pictures summary');
  for (const name of ['Riverfolk', 'Marquise de Cat']) {
    assert.equal(await options.isVisible(), false);
    await page.getByRole('button', { name: `Add the picture of ${name}`, exact: true }).click();
    await page.click('[data-action="find-pictures"]');
    await page.locator('#picture-tiles .ps-item').first().click();
    await picture(page, name).locator('img').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), `Change the picture of ${name}`);
    assert.equal(await overflow(page), 0);
  }
  // Then a photo of her own instead, all red: that's the card's colour too.
  const red = await page.evaluate(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 200, height: 200 });
    const x = c.getContext('2d');
    x.fillStyle = '#c81e28';
    x.fillRect(0, 0, 200, 200);
    return c.toDataURL('image/png').split(',')[1];
  });
  await page.click('#image-preview');
  await page.setInputFiles('#image-file', { name: 'red.png', mimeType: 'image/png', buffer: Buffer.from(red, 'base64') });
  await page.waitForFunction(() => document.querySelector('#color-options .color-label').textContent === 'From the box');
  await saveCopy(page);
  assert.equal((await game()).image, null);
  assert.deepEqual(Object.keys(await pictures('g-root')), ['box:xr', 'game', 'name:Marquise de Cat']);
  await page.waitForFunction((was) => ![...document.querySelectorAll('.lib-card')].some((el) => el.style.getPropertyValue('--accent') === was && el.innerText.includes('Root')), setColour);
  const [r, g, b] = (await accent(page)).match(/\w\w/g).map((x) => parseInt(x, 16));
  assert.ok(r > 170 && g < 70 && b < 80, `red, like her photo: ${r} ${g} ${b}`);
  assert.equal(await card(page).locator('.lib-thumb img').count(), 1);
  assert.deepEqual(page.errors, []);
  // Ben has Root too: its initials, on the set colour; and when recording, the factions by name.
  page = await as(ben, '?db=test#mylibrary');
  assert.equal(await card(page).locator('.lib-thumb').innerText(), 'Ro');
  assert.equal(await accent(page), setColour);
  assert.equal((await page.content()).includes('data:image/jpeg'), false);
  await page.goto(page.url().replace('#mylibrary', '#record'));
  await page.selectOption('#record-game', 'g-root');
  assert.equal(await page.locator('#place-grid .role-slot').first().locator('select').count(), 1);
  assert.equal(await page.locator('#place-grid .tile').count(), 0);
  assert.deepEqual(page.errors, []);
});

test('a game that isn’t yours has nowhere to put a picture; and no photos to reach says so', async () => {
  await root(BOXES);
  await adminVotesToo();
  await db.value(ben.id, `select public.own_game('g-root')`);
  await db.value(ada.id, `select public.leave_copy('g-root')`);
  page = await as(ada, '?db=test#library');
  // She looks after Cleo's copy, who hasn't joined: what's in the box, without pictures. And on the game's page, nothing to show.
  await openCopy(page, 'g-root');
  assert.equal(await page.locator('#copy-title').textContent(), 'Cleo’s copy of Root');
  for (const sel of ['#image-preview', '#copy-pictures', '#picture-options']) assert.equal(await page.locator(sel).isVisible(), false, sel);
  await page.click('#copy-page [data-action="close-form"]');
  await edit(page);
  await page.click('#roles-section > summary');
  await page.click('#exp-section > summary');
  assert.equal(await page.locator('.row-pic').count(), 0);
  assert.deepEqual(page.errors, []);
  await db.value(ada.id, `select public.own_game('g-root')`);
  page = await as(ada, '?db=test#mylibrary');
  await finder(page, { photos: false });
  await openCopy(page, 'g-root');
  await page.click('#image-preview');
  await page.click('[data-action="find-pictures"]');
  await page.waitForFunction(() => document.querySelector('#picture-status').textContent.startsWith('Couldn’t reach the photo search'));
});

test('a new name that goes to a vote: your picture is there before and after', async () => {
  await root(BOXES);
  await adminVotesToo();
  await db.value(ben.id, `select public.own_game('g-root')`);
  const image = `data:image/png;base64,${PNG.toString('base64')}`;
  await givePictures(ada, 'g-root', { 'name:Eyrie': image, 'box:xr': image });
  page = await as(ada, '?db=test#mylibrary');
  await edit(page);
  await page.click('#roles-section > summary');
  await page.locator('#role-list input[data-original="Eyrie"]').fill('Eyrie Dynasties');
  await page.click('#exp-section > summary');
  await open(page, 'Riverfolk');
  await box(page, 'Riverfolk').locator('[data-box-field="name"]').fill('The Riverfolk');
  await saveGame(page);
  assert.match(await toast(page), /goes to a vote/);
  assert.deepEqual(Object.keys(await pictures('g-root')), ['box:xr', 'name:Eyrie', 'name:Eyrie Dynasties']);
  const { id, changes } = (await db.query('select id, changes from public.game_changes')).rows[0];
  assert.equal(JSON.stringify(changes).includes('base64'), false, 'nobody is shown it');
  // Ben agrees: she still has both pictures, under the new names.
  assert.equal(await db.value(ben.id, 'select public.vote_change($1, true)', [id]), 'live');
  page = await as(ada, '?db=test#mylibrary');
  await edit(page);
  await page.click('#roles-section > summary');
  await page.click('#exp-section > summary');
  assert.equal(await page.locator('#role-list li[data-row]:has(> .row-line > [aria-label="Remove Eyrie Dynasties"]) .row-pic img').count(), 1);
  assert.equal(await box(page, 'The Riverfolk').locator('.box-thumb img').count(), 1);
  assert.deepEqual(page.errors, []);
});

test('a new game with a photo of your own, and taking it off again', async () => {
  page = await as(ada, '?db=test#mylibrary');
  await page.locator('[data-action="add-game"]').click();
  await page.waitForSelector('#game-page:not([hidden])');
  await newGame(page, 'Everdell');
  await page.click('#game-save');
  await page.waitForSelector('#copy-page:not([hidden])');
  await page.click('#image-preview');
  await page.setInputFiles('#image-file', { name: 'box.png', mimeType: 'image/png', buffer: PNG });
  await page.waitForSelector('#image-preview img');
  await saveCopy(page);
  const { id, image } = (await db.query(`select id, image from public.games where name = 'Everdell'`)).rows[0];
  assert.equal(image, null);
  assert.match((await pictures(id)).game, /^data:image\/jpeg;base64,/);
  const everdell = page.locator('.lib-card', { hasText: 'Everdell' });
  assert.equal(await everdell.locator('.lib-thumb img').count(), 1);
  await openCopy(page, id);
  await page.click('#image-preview');
  await page.click('[data-action="clear-image"]');
  assert.deepEqual([await page.locator('#picture-options').isVisible(), await page.locator('#image-preview').innerText()], [false, 'Add a picture']);
  await saveCopy(page);
  assert.deepEqual(await pictures(id), {});
  assert.equal(await everdell.locator('.lib-thumb img').count(), 0);
  assert.deepEqual(page.errors, []);
});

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
const editRoot = async () => {
  await card(page).locator('[data-action="edit-game"]').click();
  for (const s of ['#roles-section', '#setup-section', '#exp-section']) await page.click(`${s} > summary`);
};
const saveRoot = async () => {
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
};

test('choices that only come with expansions are on the game’s own lists, under their names, and on the expansions', async () => {
  await relics();
  page = await as(ada, '?db=test#mylibrary');
  page.setDefaultTimeout(5000);
  await editRoot();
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
  await saveRoot();
  let now = await game();
  assert.deepEqual(now.setup, [
    { label: 'Tools', options: ['Drill', 'Lens', 'Rope'], for: 'Drifters', pick: 1 },
    { label: 'Suit', options: ['Brass', 'Rubber'], for: 'Divers', pick: 1 },
    { label: 'Map', options: ['Autumn'] },
    { label: 'Treasures', options: ['Idol', 'Mask', 'Pearl'] },
  ]);
  assert.deepEqual(now.boxes.map((b) => b.setup), [{ Tools: ['Drill', 'Lens', 'Rope'], Treasures: ['Idol', 'Mask'] }, { Suit: ['Brass', 'Rubber'], Treasures: ['Pearl'] }]);
  // Opened and saved again: nothing changes.
  await editRoot();
  await saveRoot();
  assert.deepEqual((await game()).setup, now.setup);
  // The game has a treasure of its own after all.
  await editRoot();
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
  await saveRoot();
  now = await game();
  assert.deepEqual([now.roles, now.setup], [['Marquise de Cat', 'Eyrie', 'Alliance', 'Divers'], [{ label: 'Map', options: ['Autumn'] }, { label: 'Treasures', options: ['Pearl', 'Crown'] }]]);
  assert.deepEqual(page.errors, []);
});

test('a problem with a choice of an expansion’s opens the section it’s in', async () => {
  await relics();
  page = await as(ada, '?db=test#mylibrary');
  page.setDefaultTimeout(5000);
  await editRoot();
  await open(page, 'Frontier');
  await removeAdded(page, 'Frontier', 'Machinists');
  await box(page, 'Frontier').locator('> summary').click();
  for (const s of ['#exp-section', '#roles-section']) await page.click(`${s} > summary`);
  await page.click('#game-save');
  assert.equal(await page.locator('#game-error').textContent(), 'Say who picks “Tools”, or remove it.');
  await page.locator('#role-picks .choice-for').selectOption({ label: 'Drifters' });
  await saveRoot();
  assert.deepEqual((await game()).setup.at(0), { label: 'Tools', options: ['Drill', 'Lens', 'Rope'], for: 'Drifters', pick: 2 });
  assert.deepEqual(page.errors, []);
});

test('adding to a list: a button in the first free place, and a field there once it’s tapped', async () => {
  await relics();
  page = await as(ada, '?db=test#mylibrary');
  page.setDefaultTimeout(5000);
  await editRoot();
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
  await saveRoot();
  assert.deepEqual((await game()).roles.slice(-4), ['Corvids', 'Duchy', 'Lizards', 'Keepers']);
  assert.deepEqual(page.errors, []);
});

test('adding to what an expansion brings, on the game’s own list or on the expansion: it’s on both', async () => {
  await relics();
  page = await as(ada, '?db=test#mylibrary');
  page.setDefaultTimeout(5000);
  await editRoot();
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
  await saveRoot();
  const saved = await game();
  assert.deepEqual([saved.boxes[0].roles, saved.boxes[0].setup.Map], [['Alliance', 'Machinists', 'Drifters', 'Smiths', 'Scouts', 'Miners', 'Herders'], ['Canyon', 'Mesa']]);
  assert.deepEqual([saved.roles.length, saved.setup.find((c) => c.label === 'Map').options], [10, ['Autumn', 'Canyon', 'Mesa']]);
  // Opened again: buttons, with nothing left in them. With the last one gone, so is its place on the list.
  await editRoot();
  await page.locator('#roles-section [data-action="remove-list-item"][aria-label="Remove Divers"]').click();
  await page.locator('#roles-section .by-box .exp-label', { hasText: 'Depths' }).waitFor({ state: 'detached' });
  assert.deepEqual(await page.locator('#roles-section .add-tile:visible').allTextContents(), ['+ Add an animal', '+ Add an animal']);
  assert.deepEqual((await roles()).length, 3);
  assert.deepEqual(page.errors, []);
});

test('something that comes with more than one expansion: under both names, on both, offered with either, and counted for the one that was there', async () => {
  await relics();
  page = await as(ada, '?db=test#mylibrary');
  page.setDefaultTimeout(5000);
  await editRoot();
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
  await saveRoot();
  const boxes = async () => (await game()).boxes.map(({ roles, setup }) => ({ roles, ...setup }));
  const both = { roles: ['Machinists', 'Divers'], Tools: ['Drill', 'Lens', 'Rope'] };
  assert.deepEqual(await boxes(), [{ ...both, roles: ['Machinists', 'Drifters', 'Divers'], Relics: ['Idol', 'Mask'] }, { ...both, Relics: ['Idol', 'Mask', 'Pearl'] }]);
  assert.deepEqual((await game()).setup.find((c) => c.label === 'Relics').options, ['Idol', 'Mask', 'Pearl'], 'on the list once');
  const saved = await game();
  await editRoot();
  await saveRoot();
  assert.deepEqual([(await game()).boxes, (await game()).setup, (await game()).roles], [saved.boxes, saved.setup, saved.roles], 'opened and saved: the same');
  // Taken off one of them it's still with the other; with nothing left, it's gone.
  await editRoot();
  await open(page, 'Depths');
  await removeAdded(page, 'Depths', 'Mask');
  await removeAdded(page, 'Depths', 'Machinists');
  assert.deepEqual([(await own(page)).Relics, (await own(page)).Roles.slice(3)], [['Frontier: Mask', 'Frontier or Depths: Idol', 'Depths: Pearl'], ['Frontier: Machinists, Drifters', 'Frontier or Depths: Divers']]);
  assert.equal(await box(page, 'Depths').locator('.box-choice').count(), 1, 'nor its tools');
  await saveRoot();
  assert.deepEqual(await boxes(), [{ ...both, roles: ['Machinists', 'Drifters', 'Divers'], Relics: ['Idol', 'Mask'] }, { roles: ['Divers'], Relics: ['Idol', 'Pearl'] }]);

  // Recording: offered once, when either is there; it's played with the one that is.
  const offers = () => page.locator('.setup-step .owner-opt').allTextContents();
  const needed = () => page.locator('#boxes-needed').textContent();
  const factions = () => offered(page.locator('#place-grid [data-role="player-role"]').first());
  const record = async (hers) => {
    await db.query(`update public.copies set expansions = $1 where game_id = 'g-root' and id in (select copy_id from public.copy_owners where person_id = 'p-ada')`, [hers]);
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
  await go(page, '#mylibrary');
  await editRoot();
  await open(page, 'Frontier');
  await box(page, 'Frontier').locator('[data-action="box-remove"]').click();
  await saveRoot();
  assert.deepEqual([await boxes(), (await game()).roles], [[{ roles: ['Divers'], Relics: ['Idol', 'Pearl'] }], ['Marquise de Cat', 'Eyrie', 'Alliance', 'Divers']]);
  assert.deepEqual(page.errors, []);
});

test('what goes with a faction is under the one you tap or add: choices of its own, and its restrictions', async () => {
  await relics();
  page = await as(ada, '?db=test#mylibrary');
  page.setDefaultTimeout(5000);
  await editRoot();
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
  await saveRoot();
  assert.deepEqual((await game()).setup.filter((c) => c.apart || c.needs || c.for), [
    { label: 'Tools', options: ['Drill', 'Lens', 'Rope'], for: 'Machinists', pick: 2 },
    { label: 'Hammers', options: ['Sledge'], for: 'Smiths', pick: 1 },
    { label: 'Requires', options: ['Machinists', 'Eyrie'], needs: true },
    { label: 'Not together', options: ['Smiths', 'Divers'], apart: true },
  ]);
  await editRoot();
  assert.equal(await page.locator('.row-panel:visible').count(), 0);
  assert.deepEqual(page.errors, []);
});

test('every faction’s line is as high as the others, whatever goes with it: that opens below the line, all across the list', async () => {
  await relics();
  page = await as(ada, '?db=test#mylibrary');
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
  page = await as(ada, '?db=test#mylibrary');
  page.setDefaultTimeout(5000);
  await editRoot();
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
  await saveRoot();
  assert.deepEqual([(await game()).setup.find((c) => c.for), (await game()).boxes[0].setup.Tools], [{ label: 'Tools', options: ['Drill', 'Lens', 'Rope', 'Wrench'], for: 'Machinists', pick: 3 }, ['Drill', 'Lens', 'Rope', 'Wrench']]);
  await editRoot();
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
  page = await as(ada, '?db=test#mylibrary');
  page.setDefaultTimeout(5000);
  page.answer = false;
  await editRoot();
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
  await saveRoot();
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
  await go(page, '#mylibrary');
  await editRoot();
  await open(page, 'Depths');
  await removeAdded(page, 'Depths', 'Divers');
  assert.equal(await page.locator('#restriction-list .restriction').count(), 1);
  await (await goTo(mine, 'Alliance')).locator('[data-action="remove-restriction"]').click(); // under either of the two
  await saveRoot();
  assert.deepEqual(await apart(), []);
  assert.deepEqual(page.errors, []);
});

test('and one that requires another: a relic with a map and another relic, what a faction picks with a faction', async () => {
  await relics();
  page = await as(ada, '?db=test#mylibrary');
  page.setDefaultTimeout(5000);
  page.answer = false;
  await editRoot();
  await open(page, 'Depths');
  await restrict(box(page, 'Depths'), 'Pearl', 'requires', 'Autumn (map)');
  await restrict(box(page, 'Depths'), 'Pearl', 'requires', 'Mask (relic)'); // and that one: it's from another list
  await open(page, 'Frontier');
  await goTo(box(page, 'Frontier'), 'Machinists'); // what they pick is in there
  await restrict(box(page, 'Frontier'), 'Lens', 'requires', 'Eyrie');
  await restrict(box(page, 'Frontier'), 'Lens', 'requires', 'Eyrie'); // once will do
  assert.deepEqual(await page.locator('#box-list .row-has').evaluateAll((els) => els.map((el) => el.title)), ['Machinists: picks 2 of 3 tools', 'Lens: 2 restrictions', 'Pearl: 2 restrictions'], 'only under what requires it');
  assert.equal(await overflow(page), 0);
  await saveRoot();
  const needs = async () => (await game()).setup.filter((c) => c.needs);
  const saved = [
    { label: 'Requires', options: ['Pearl', 'Autumn'], needs: true, of: ['Relics', 'Map'] },
    { label: 'Requires', options: ['Pearl', 'Mask'], needs: true, of: ['Relics', 'Relics'] },
    { label: 'Requires', options: ['Lens', 'Eyrie'], needs: true, of: ['Tools', ''] },
  ];
  assert.deepEqual(await needs(), saved);
  await editRoot();
  await saveRoot();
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
  page = await as(ada, '?db=test#mylibrary');
  page.setDefaultTimeout(5000);
  page.answer = false;
  const namesIn = (list) => list.locator('option').allTextContents();
  await editRoot();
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
  await saveRoot();
  assert.deepEqual((await game()).setup.filter((c) => c.apart).length, 4);
  await editRoot();
  await open(page, 'Frontier');
  await (await goTo(frontier, 'Mask')).locator('[data-action="remove-restriction"]').click();
  await saveRoot();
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
  await go(page, '#mylibrary');
  await editRoot();
  await open(page, 'Depths');
  await box(page, 'Depths').locator('[data-choice-field="label"]').fill('Treasures');
  await box(page, 'Depths').locator('[data-box-row]').last().fill('Black pearl');
  await saveRoot();
  assert.deepEqual(await apart(), [[['Idol', 'Eyrie'], ['Treasures', '']], [['Black pearl', 'Autumn'], ['Treasures', 'Map']], [['Black pearl', 'Drifters'], ['Treasures', '']]]);
  await editRoot();
  await open(page, 'Depths');
  await removeAdded(page, 'Depths', 'Black pearl');
  await saveRoot();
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
  await saveRoot();
  assert.deepEqual(await apart(), [[['Snow', 'Autumn'], ['Weather', 'Map']]]);
  assert.deepEqual(page.errors, []);
});
