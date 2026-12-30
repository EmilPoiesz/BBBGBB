// The site on the shared database (?db=test), answered by a local database. Expansions: each with its picture and what it
// adds, the ones in your box, and recording a game with them (supabase/migrations/20261231000021_expansion_boxes.sql).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, ada, ben, as } from '../helpers/site-db.mjs';
import { go, overflow, toast } from '../helpers/site.mjs';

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
const flat = async (loc) => (await loc.innerText()).replace(/\s+/g, ' ').trim();
const card = (page, name = 'Root') => page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: new RegExp(`^${name}$`) }) });
const box = (page, name) => page.locator('.box-item', { has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
const open = async (page, name) => {
  await box(page, name).locator('> summary').click();
  await page.waitForSelector(`.box-item[open] strong:text-is("${name}")`);
};
const opt = (page, name, text) => box(page, name).locator('.box-body .owner-opt', { hasText: text });
/** What a list offers: { group: [options] }. */
const offered = (loc) =>
  loc.evaluate((el) => Object.fromEntries([...el.querySelectorAll('optgroup')].map((g) => [g.label, [...g.children].map((o) => o.value)])));
const pickPlace = (page, name, place) => page.locator('#place-grid .place-row', { hasText: name }).locator(`label.place-opt:has(input[value="${place}"])`).click();
const request = (page, name = 'Hive') => page.locator('.pf-votes .pf-request', { hasText: name });
let page;
beforeEach(async () => (page = null));

test('editing a game: each expansion with its picture and what it adds, one open at a time; and which are in your box', async () => {
  await root([{ id: 'xr', name: 'Riverfolk' }, { id: 'xu', name: 'Underworld' }], { ada: ['Riverfolk', 'Underworld'] });
  page = await as(ada, '?db=test#mylibrary');
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#exp-section > summary');
  assert.deepEqual(await page.locator('.box-item summary small').allInnerTexts(), Array(2).fill('Tap for its picture and what it adds'));
  await open(page, 'Riverfolk');
  await opt(page, 'Riverfolk', 'Riverfolk Company').click();
  await opt(page, 'Riverfolk', 'Lizard Cult').click();
  await box(page, 'Riverfolk').locator('[data-box-field="players"]').fill('6');
  await box(page, 'Riverfolk').locator('[data-box-field="file"]').setInputFiles({ name: 'box.png', mimeType: 'image/png', buffer: PNG });
  await box(page, 'Riverfolk').locator('summary .box-img').waitFor();
  assert.equal(await flat(box(page, 'Riverfolk').locator('summary')), 'Riverfolk 2 factions · up to 6 players');
  // Another one folds the first; what comes with the first isn't offered here.
  await open(page, 'Underworld');
  assert.equal(await page.locator('.box-item[open]').count(), 1);
  assert.deepEqual(await box(page, 'Underworld').locator('.box-body .owner-opt:has([data-box-adds])').allInnerTexts(), ['Marquise de Cat', 'Eyrie', 'Underground Duchy', 'Lilypad Diaspora', 'Autumn', 'Lake', 'Marsh']);
  await opt(page, 'Underworld', 'Underground Duchy').click();
  await opt(page, 'Underworld', 'Lake').click();
  // One that isn't on the game's list yet.
  await box(page, 'Underworld').locator('[data-action="box-new"][aria-label^="Another faction"]').click();
  await page.keyboard.type('Corvid Conspiracy');
  await page.keyboard.press('Enter');
  assert.equal(await flat(box(page, 'Underworld').locator('summary small')), '2 factions · 1 map');
  await page.keyboard.type('Lizard Cult');
  await page.keyboard.press('Enter');
  assert.equal(await toast(page), 'Lizard Cult comes with Riverfolk.');
  // A third, not owned; and on the list of factions, whose is whose.
  await page.fill('#exp-new', 'Homeland');
  await page.keyboard.press('Enter');
  await page.locator('#own-boxes .owner-opt', { hasText: 'Homeland' }).click();
  await page.click('#roles-section > summary');
  assert.deepEqual(await page.locator('#role-list .row-box').allTextContents(), ['', '', 'Riverfolk', 'Riverfolk', 'Underworld', '', 'Underworld']);
  // Renaming a faction there, it still comes with the same expansion.
  await page.locator('#role-list input').nth(3).fill('Lizards');
  await page.locator('#role-list input').nth(3).press('Tab');
  assert.equal(await overflow(page), 0);
  await page.click('#game-save');
  await page.waitForSelector('#game-dialog', { state: 'hidden' });
  await page.waitForSelector('#toast.show:has-text("Root updated.")');
  const saved = await game();
  assert.match(saved.boxes[0].image, /^data:image\/jpeg;base64,/);
  delete saved.boxes[0].image;
  assert.deepEqual(saved.boxes.map(({ id, ...b }) => b), [
    { name: 'Riverfolk', roles: ['Riverfolk Company', 'Lizards'], players: 6 },
    { name: 'Underworld', roles: ['Underground Duchy', 'Corvid Conspiracy'], setup: { Map: ['Lake'] } },
    { name: 'Homeland' },
  ]);
  assert.equal(saved.roles.at(-1), 'Corvid Conspiracy');
  // The card: the ones in her box, and for how many it is with them.
  assert.deepEqual(await card(page).locator('.box-row li > span:last-child').allInnerTexts(), ['Riverfolk', 'Underworld']);
  assert.equal(await card(page).locator('.box-row .box-img').count(), 1);
  assert.equal(await card(page).locator('.chip').first().innerText(), '2–6 players');
  assert.deepEqual([await overflow(page), ...page.errors], [0]);
});

test('their order: drag one by its grip, or with the arrow keys; everyone sees it, and it takes no vote', async () => {
  await root(BOXES, { ada: ['Riverfolk', 'Underworld', 'Homeland'] });
  await db.value(ben.id, `select public.own_game('g-root')`); // not the admin: others have a say in what he changes
  await db.query(`update public.copies set expansions = '{Riverfolk,Homeland}' where game_id = 'g-root' and id in (select copy_id from public.copy_owners where person_id = 'p-ben')`);
  page = await as(ben, '?db=test#mylibrary');
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#exp-section > summary');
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
  assert.deepEqual(await names(), ['Homeland', 'Riverfolk', 'Underworld']);
  assert.deepEqual(await page.locator('#own-box-options .box-tick > span:last-child').allInnerTexts(), ['Homeland', 'Riverfolk', 'Underworld']);
  // With a mouse, letting go beside the grip; with the keyboard. None of it opens one; tapping the row does.
  await page.mouse.move(...Object.values(await at('Homeland')));
  await page.mouse.down();
  const past = await at('Riverfolk');
  await page.mouse.move(past.x - 60, past.y + 5, { steps: 5 });
  await page.mouse.up();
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
  await page.waitForSelector('#game-dialog', { state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('.lib-card .box-row li')?.innerText.includes('Homeland'));
  assert.deepEqual((await game()).boxes, [BOXES[2], BOXES[0], BOXES[1]]);
  assert.equal((await db.query('select count(*)::int n from public.game_changes')).rows[0].n, 0);
  assert.deepEqual(await card(page).locator('.box-row li > span:last-child').allInnerTexts(), ['Homeland', 'Riverfolk']);
  // The same when a game is recorded.
  await go(page, '#record');
  await page.selectOption('#record-game', 'g-root');
  const factions = await offered(page.locator('#place-grid [data-role="player-role"]').first());
  assert.deepEqual(Object.keys(factions).slice(0, 3), ['Root', 'Homeland', 'Riverfolk']);
  assert.deepEqual(page.errors, []);
});

test('types: decks, hirelings… under their own heading, set by a tap or by dragging; on the card and when recording too', async () => {
  const deck = { id: 'xe', name: 'Exiles & Partisans', setup: { Deck: ['Exiles & Partisans'] } };
  const all = [...BOXES, deck, { id: 'x1', name: 'Riverfolk Hirelings' }, { id: 'x2', name: 'Marauder Hirelings' }];
  await root(all, { ada: all.map((b) => b.name) });
  await db.query(`update public.games set setup = setup || '[{"label":"Deck","options":["Standard","Exiles & Partisans"]}]' where id = 'g-root'`);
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
  assert.deepEqual(await page.locator('#own-box-options .type-label').allTextContents(), ['Main', 'Hirelings', 'Decks']);
  assert.equal(await page.locator('.box-item[open]').count(), 0);
  assert.equal(await overflow(page), 0);
  await page.click('#game-save');
  await page.waitForSelector('#game-dialog', { state: 'hidden' });
  await page.waitForSelector('#toast.show:has-text("Root updated.")');
  assert.deepEqual((await game()).boxes, [...BOXES, { ...all[4], type: 'Hirelings' }, { ...all[5], type: 'Hirelings' }, { ...deck, type: 'Decks' }]);
  assert.deepEqual(await card(page).locator('.exp-line').evaluateAll((els) => els.map((el) => [el.querySelector('.exp-label').textContent, el.querySelectorAll('li').length])), [['Expansions', 3], ['Hirelings', 2], ['Decks', 1]]);
  assert.equal(await overflow(page), 0);
  // Recording: the hirelings to tick, under their heading; the deck is one to pick, and then says it all.
  await go(page, '#record');
  await page.selectOption('#record-game', 'g-root');
  assert.deepEqual(await page.locator('#expansion-picker .type-label').allTextContents(), ['Hirelings']);
  assert.deepEqual(await page.locator('[data-role="expansion"]').evaluateAll((els) => els.map((el) => el.value)), ['Riverfolk Hirelings', 'Marauder Hirelings']);
  assert.deepEqual(await page.locator('#expansion-picker .box-tick > span:last-child').allInnerTexts(), ['Riverfolk', 'Marauder'], 'the heading says the rest');
  await page.locator('#expansion-picker .box-tick', { hasText: 'Marauder' }).click();
  await page.locator('[data-role="setup"][data-label="Map"]').selectOption('Lake');
  await page.locator('[data-role="setup"][data-label="Deck"]').selectOption('Exiles & Partisans');
  assert.equal(await page.locator('#boxes-needed').textContent(), 'Played with Underworld.');
  for (const name of await page.locator('#place-grid .place-row .player-cell > span:last-child').allInnerTexts()) {
    if (!['Ada', 'Ben'].includes(name)) await page.locator('#place-grid .place-row', { hasText: name }).locator('.sat-out').click();
  }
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

test('the turn order when recording: drag a player, or use the arrow keys', async () => {
  page = await as(ada, '?db=test#record');
  await page.waitForSelector('#record-form');
  await page.locator('.turn-toggle', { has: page.locator('[data-role="turns-on"]') }).click();
  const order = () => page.locator('.turn-card .turn-name').allInnerTexts();
  const start = await order();
  assert.ok(start.length > 2);
  const [first, third] = [page.locator('.turn-card').nth(0), page.locator('.turn-card').nth(2)];
  await first.scrollIntoViewIfNeeded();
  const b = await third.boundingBox();
  await first.hover();
  await page.mouse.down();
  await page.mouse.move(b.x + 40, b.y + b.height - 4, { steps: 6 });
  await page.mouse.up();
  const moved = [start[1], start[2], start[0], ...start.slice(3)];
  assert.deepEqual(await order(), moved);
  assert.deepEqual(await page.locator('.turn-num').allInnerTexts(), start.map((_, i) => String(i + 1)));
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  assert.deepEqual(await order(), start);
  assert.deepEqual(page.errors, []);
});

test('recording: factions and maps of the expansions at the table, by box; the game says which ones it needed', async () => {
  await root(BOXES, { ada: ['Riverfolk'], cleo: ['Underworld'] });
  page = await as(ada, '?db=test#record');
  await page.waitForSelector('#record-form');
  await page.selectOption('#record-game', 'g-root');
  const faction = (name) => page.locator('#place-grid .place-row', { hasText: name }).locator('[data-role="player-role"]');
  const map = page.locator('[data-role="setup"][data-label="Map"]');
  // Weekend: Ada, Ben, Cleo… play, so Cleo's Underworld is there too. Homeland is nobody's.
  assert.deepEqual(await offered(faction('Ada')), { Root: ['Marquise de Cat', 'Eyrie'], Riverfolk: ['Riverfolk Company', 'Lizard Cult'], Underworld: ['Underground Duchy'] });
  assert.deepEqual(await offered(map), { Root: ['Autumn'], Underworld: ['Lake'] });
  assert.equal(await page.locator('[data-role="expansion"]').count(), 0, 'nothing to tick: what’s picked says it');
  assert.equal(await flat(page.locator('#expansion-picker')), 'Someone else’s expansion on the table? + Homeland');
  // Cleo sits out: her box isn't there.
  await page.locator('#place-grid .place-row', { hasText: 'Cleo' }).locator('.sat-out').click();
  assert.deepEqual(await offered(map), {}, 'only the game’s own: no headings');
  assert.deepEqual(await map.locator('option').allTextContents(), ['Choose…', 'Autumn']);
  await page.click('[data-action="box-on-table"][data-id="Homeland"]');
  assert.deepEqual(await offered(map), { Root: ['Autumn'], Homeland: ['Marsh'] });
  await map.selectOption('Marsh');
  assert.equal(await page.locator('#boxes-needed').textContent(), 'Played with Homeland.');
  await faction('Ada').selectOption('Lizard Cult');
  assert.equal(await page.locator('#boxes-needed').textContent(), 'Played with Riverfolk & Homeland.');
  await faction('Ada').selectOption('Eyrie');
  await faction('Ben').selectOption('Marquise de Cat');
  for (const name of ['Dev', 'Eli', 'Fay']) {
    const out = page.locator('#place-grid .place-row', { hasText: name }).locator('.sat-out');
    if (await out.count()) await out.click();
  }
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
  assert.equal(await map.inputValue(), 'Marsh');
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
  const ticks = page.locator('[data-role="expansion"]');
  assert.deepEqual(await ticks.evaluateAll((els) => els.map((el) => [el.value, el.checked])), [['Seafarers', false], ['5–6 Players', false]]);
  assert.match(await page.locator('#place-status').textContent(), /is for up to 2 players\. Played with 5–6 Players\? Tick it\. Or mark/);
  await page.locator('.box-tick', { hasText: '5–6 Players' }).click();
  assert.doesNotMatch(await page.locator('#place-status').textContent(), /up to/);
  await page.locator('.box-tick', { hasText: '5–6 Players' }).click();
  await page.locator('.box-tick', { hasText: 'Seafarers' }).click();
  for (const name of await page.locator('#place-grid .place-row .player-cell > span:last-child').allInnerTexts()) {
    if (!['Ada', 'Ben'].includes(name)) await page.locator('#place-grid .place-row', { hasText: name }).locator('.sat-out').click();
  }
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
  await page.fill('#exp-new', 'Homeland');
  await page.keyboard.press('Enter');
  await open(page, 'Homeland');
  await opt(page, 'Homeland', 'Marsh').click();
  await box(page, 'Homeland').locator('[data-action="box-new"][aria-label^="Another faction"]').click();
  await page.keyboard.type('Knaves');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#vote-note').isVisible(), false, 'only adding: nothing to ask');
  await open(page, 'Underworld');
  await opt(page, 'Underworld', 'Lake').click();
  assert.match(await flat(page.locator('#vote-note')), /^Goes to a vote: .*Expansions: add Homeland \(Knaves, Marsh\); Underworld: without Lake$/);
  await opt(page, 'Underworld', 'Lake').click();
  assert.equal(await page.locator('#vote-note').isVisible(), false);
  await page.click('#game-save');
  await page.waitForSelector('#toast.show:has-text("Root updated.")');
  assert.deepEqual((await game()).boxes.map((b) => b.name), ['Riverfolk', 'Underworld', 'Homeland']);
  // A new name: a vote, and until then his copy has it under the old one.
  await card(page).locator('[data-action="edit-game"]').click();
  await page.locator('#own-boxes .owner-opt', { hasText: 'Riverfolk' }).click();
  await page.click('#exp-section > summary');
  await open(page, 'Riverfolk');
  await box(page, 'Riverfolk').locator('[data-box-field="name"]').fill('The Riverfolk');
  await page.keyboard.press('Tab');
  assert.match(await flat(page.locator('#vote-note')), /Goes to a vote: Expansions: Riverfolk: now called The Riverfolk$/);
  await page.click('#game-save');
  await page.waitForSelector('#toast.show:has-text("goes to a vote")');
  const his = async () => (await db.query(`select c.expansions from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = 'g-root' and o.person_id = 'p-ben'`)).rows[0].expansions;
  assert.deepEqual([...(await his())].sort(), ['Homeland', 'Riverfolk']);
  const hers = await as(ada, '?db=test#home');
  assert.match(await flat(request(hers, 'Root')), /Expansions: Riverfolk: now called The Riverfolk/);
  await hers.getByRole('button', { name: 'Yes, change it' }).click();
  await hers.waitForTimeout(500);
  assert.equal((await game()).boxes[0].name, 'The Riverfolk');
  assert.deepEqual([...(await his())].sort(), ['Homeland', 'The Riverfolk']);
  assert.deepEqual([await overflow(page), await overflow(hers), ...page.errors, ...hers.errors], [0, 0]);
});
