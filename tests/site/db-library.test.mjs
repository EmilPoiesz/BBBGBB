// The site on the shared database (?db=test), answered by a local database. The library: a card for each game or family of games, and its page:
// each of its games, with the expansions you have and the others there are. (What a game and your copy of it are: db-game-page.test.mjs.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from '../helpers/expansions.mjs';
import { db, ada, ben, as, givePictures } from '../helpers/site-db.mjs';
import { boxesThere, gamePage, go, haveBox, newGame, overflow, toList, toast } from '../helpers/site.mjs';

const hash = (page) => page.evaluate(() => location.hash);
const title = (page) => page.locator('h1:visible').textContent();
/** The games there that are in this library; and the rest of the family, in grey. */
const names = (page) => page.locator('.lib-card:not(.not-had) .lib-name').allTextContents();
const others = (page) => page.locator('.lib-card.not-had .lib-name').allTextContents();
const game = async (id) => (await db.query('select * from public.games where id = $1', [id])).rows[0];
const having = (id, person) => db.boxesOf(person, id);
/** A game, in someone's library. */
async function add(id, name, { family = null, who = ada, boxes = [], expansions = [] } = {}) {
  await db.query(`insert into public.games (id, name, family, min_players, max_players, play_time, boxes) values ($1, $2, $3, 2, 4, 60, $4)`, [id, name, family, JSON.stringify(boxes)]);
  if (!who) return;
  await db.value(who.id, 'select public.own_game($1)', [id]);
  await db.giveBoxes(who === ben ? 'p-ben' : 'p-ada', id, expansions);
}
async function open(path, who = ada) {
  const page = await as(who, path);
  page.setDefaultTimeout(5000);
  await page.waitForSelector('.shelf-game, .lib-page');
  return page;
}
const RING = [
  { id: 'xl', name: 'Lords', roles: ['Gollum'], setup: { Map: ['Mordor', 'Moria'] }, players: 6 },
  { id: 'xw', name: 'Warriors' },
  { id: 'xb', name: 'Bag of Dice', type: 'Extras' },
];

test('the list: a box for each game or family, the names in a row level; what’s in it under that; a small heart; and what you were looking for', async () => {
  await add('g-bb', 'Brass: Birmingham', { family: 'Brass' });
  await add('g-bl', 'Brass: Lancashire', { family: 'brass ' }); // the same one
  await add('g-bo', 'Bohnanza'); // called after it, without saying so
  await add('g-la', 'Ladybohn', { family: 'Bohnanza' });
  await add('g-wr', 'War of the Ring: the Second Edition, with everything', { boxes: RING, expansions: ['Lords', 'Bag of Dice'] });
  await db.value(ada.id, 'select public.set_favorite($1, true)', ['g-bl']);
  const red = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><rect width="300" height="100" fill="#c33"/></svg>').toString('base64')}`;
  await givePictures(ada, 'g-la', { game: red });
  const page = await open('?db=test#mylibrary');
  await page.selectOption('#lib-sort', 'name');
  const list = () => page.locator('.shelf-game').evaluateAll((els) => els.map((el) => [el.querySelector('.shelf-name').textContent, [...el.querySelectorAll('.shelf-fact')].map((x) => x.textContent).join(' · ')]));
  assert.deepEqual(await list(), [
    ['Azul', '2–4 players · ~40 min'],
    ['Bohnanza', '2 games'],
    ['Brass', '2 games'],
    ['War of the Ring: the Second Edition, with everything', '2–6 players · 2 expansions'],
    ['Wingspan', '1–5 players · ~70 min'],
  ]);
  assert.deepEqual(await page.locator('.shelf-game:has(.shelf-heart) .shelf-name').allTextContents(), ['Brass'], 'one of them is a favorite');
  assert.equal(await page.locator('.shelf-game:has-text("Bohnanza") .lib-img').count(), 1, 'the picture of the one that has one');
  assert.equal(await page.locator('#lib-search').getAttribute('placeholder'), 'Search 7 games…', 'counted as games');
  for (const width of [345, 800, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    const names = await page.locator('.shelf-text').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    assert.equal(new Set(names).size, width < 500 ? 2 : 1, `the names in a row are level, ${width} wide: ${names}`);
    assert.equal(await overflow(page), 0);
  }
  // Looking for something that's in there: it says what.
  const look = async (q) => {
    await page.fill('#lib-search', q);
    return list();
  };
  assert.deepEqual(await look('lord'), [['War of the Ring: the Second Edition, with everything', 'Lords']]);
  assert.deepEqual(await look('lanc'), [['Brass', 'Brass: Lancashire']]);
  assert.deepEqual(await look('brass'), [['Brass', '2 games']]);
  assert.deepEqual(page.errors, []);
});

test('its page: an address of its own, and back to where you were in the list', async () => {
  for (let i = 0; i < 14; i++) await add(`g-x${i}`, `Game ${String.fromCharCode(65 + i)}`);
  await add('g-bb', 'Brass: Birmingham', { family: 'Brass' });
  await add('g-bl', 'Brass: Lancashire', { family: 'Brass' });
  await add('g-zo', 'Zoo');
  const page = await open('?db=test#mylibrary');
  await page.selectOption('#lib-sort', 'name');
  const zoo = page.locator('.shelf-game', { hasText: 'Zoo' });
  await zoo.scrollIntoViewIfNeeded();
  const y = await page.evaluate(() => scrollY);
  assert.ok(y > 300, 'far down the list');
  const where = async () => [await hash(page), await page.evaluate(() => scrollY)];
  await zoo.click();
  await page.waitForSelector('.lib-page');
  assert.deepEqual([...(await where()), await title(page), await page.title()], ['#mylibrary/g-zo', 0, 'Zoo', 'Zoo · BBBGBB']);
  assert.equal(await page.locator('.lib-page h2').count(), 0, 'its name is there once');
  await toList(page);
  assert.deepEqual(await where(), ['#mylibrary', y]);
  await zoo.click();
  await page.waitForSelector('.lib-page');
  await page.goBack();
  await page.waitForSelector('#lib-grid');
  assert.deepEqual(await where(), ['#mylibrary', y], 'the same with Back in the browser');
  // By way of how it's played, and its statistics' page for one of a family: first its page again, then the list as it was.
  await page.locator('.shelf-game', { hasText: 'Zoo' }).click();
  await page.click('[data-action="edit-game"]');
  assert.equal(await page.locator('#game-back').textContent(), '‹ Zoo');
  await page.click('#game-back');
  await page.waitForSelector('.lib-page');
  await toList(page);
  assert.deepEqual(await where(), ['#mylibrary', y]);
  // Any game of a family leads to its page, also by its address, in someone else's library and in everyone's.
  for (const [at, back, both] of [['#mylibrary/g-bl', '‹ My games library', ['Brass: Birmingham', 'Brass: Lancashire']], ['#library/p-ada/g-bb', '‹ My games library', ['Brass: Birmingham', 'Brass: Lancashire']], ['#library/everyone/g-bl', '‹ Game library', ['Brass: Birmingham', 'Brass: Lancashire']]]) {
    await go(page, at);
    await page.reload();
    await page.waitForSelector('.lib-page');
    assert.deepEqual([await title(page), await names(page), await page.locator('.back-link:visible').textContent()], ['Brass', both, back], at);
    assert.equal(await overflow(page), 0);
  }
  // One that isn't in that library, or isn't there at all: the list.
  for (const [at, list] of [['#mylibrary/g-root', '#mylibrary'], ['#mylibrary/g-nothing', '#mylibrary'], ['#library/p-ben/g-zo', '#library/p-ben']]) {
    await go(page, at);
    await page.waitForSelector('#lib-grid .shelf-game');
    assert.equal(await hash(page), list);
    assert.match(await page.title(), /library · BBBGBB$/);
  }
  assert.deepEqual(page.errors, []);
});

test('its expansions: a row for each you have; the others there are behind + Add an expansion, a + on each; for everyone who shares it', async () => {
  await add('g-wr', 'War of the Ring', { boxes: RING, expansions: ['Warriors'] });
  const page = await open('?db=test#mylibrary/g-wr');
  const before = await game('g-wr');
  const players = () => page.locator('.lib-card .chip').first().innerText();
  const row = (name) => page.locator(`.exp-tap[aria-label^="${name}"]`);
  const panel = page.locator('#box-panel');
  const adding = page.locator('.box-adding');
  const shown = () => page.locator('.exp-row strong').allTextContents();
  assert.deepEqual([await shown(), await players(), await adding.count()], [['Warriors'], '2–4 players', 0], 'only hers');
  await page.click('.lib-boxes .add-tile');
  assert.deepEqual([await shown(), await page.locator('.lib-boxes .add-tile').count()], [['Warriors', 'Lords', 'Bag of Dice'], 0], 'the others under the button, which makes way');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Done', 'no keyboard over them');
  // Tapped: what it adds, under it; the others stay where they are.
  assert.match(await row('Lords').innerText(), /^LO\s+Lords\s+Gollum\s+2 maps · up to 6 players$/i);
  await row('Lords').click();
  assert.deepEqual((await panel.innerText()).split('\n').filter(Boolean), ['FACTION', 'Gollum', 'MAPS', 'Mordor, Moria', 'PLAYERS', 'up to 6', 'Change what it adds']);
  assert.equal(await row('Lords').getAttribute('aria-expanded'), 'true');
  const [l, p] = await Promise.all([row('Lords').boundingBox(), panel.boundingBox()]);
  assert.ok(p.y >= l.y + l.height - 1, 'below it');
  assert.equal(await overflow(page), 0);
  await row('Lords').click();
  assert.equal(await panel.count(), 0, 'tapped again: gone');
  // Hers, by its +: it's up there now, the list stays where it is, and the keyboard goes on to the next one.
  const top = () => adding.evaluate((el) => Math.round(el.getBoundingClientRect().top));
  await adding.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 200));
  const was = await top();
  await page.click('.exp-plus[aria-label="I have it: Lords"]');
  await page.waitForSelector('#toast.show:has-text("Lords is in your library now.")');
  assert.ok(Math.abs((await top()) - was) <= 1, `${was}, then ${await top()}`);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'I have it: Bag of Dice');
  assert.deepEqual([await shown(), await players(), await panel.count()], [['Lords', 'Warriors', 'Bag of Dice'], '2–6 players', 0]);
  await page.click('.box-ask .btn');
  assert.deepEqual([await shown(), await adding.count()], [['Lords', 'Warriors'], 0]);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), '+ Add an expansion');
  await row('Warriors').click();
  assert.deepEqual((await panel.innerText()).split('\n').filter(Boolean), ['What it adds isn’t filled in yet.', 'My copy', 'Say what it adds'], 'nothing about who has it: the same as the game');
  await page.click('#box-panel [data-action="edit-copy"]');
  await page.click('#copy-remove');
  await page.waitForSelector('#toast.show:has-text("Warriors is off your library.")');
  assert.deepEqual(await having('g-wr', 'p-ada'), ['Lords']);
  assert.deepEqual(await game('g-wr'), before, 'nothing about the game itself');
  // One that isn't among them: on the game's list, for everyone, and in her library. Typed in other capitals, one that is.
  await page.click('.lib-boxes .add-tile');
  for (const [typed, now] of [['Kings', ['Lords', 'Kings', 'Warriors', 'Bag of Dice']], ['bag of dice', ['Lords', 'Kings', 'Bag of Dice', 'Warriors']]]) {
    await page.fill('.box-adding .list-new', typed);
    await page.press('.box-adding .list-new', 'Enter');
    await page.waitForFunction((n) => document.querySelectorAll('.exp-row:not(.none)').length === n, now.length - (typed === 'Kings' ? 2 : 1));
    assert.deepEqual([await shown(), await panel.count()], [now, 0]);
    assert.equal(await page.evaluate(() => document.activeElement.matches('.box-adding .list-new') && document.activeElement.value), '', 'for one more');
  }
  await page.click('.box-ask .btn');
  assert.deepEqual(await boxesThere(page), { Expansions: ['Lords', 'Kings', '+ Warriors'], Extras: ['Bag of Dice'] });
  assert.deepEqual([(await game('g-wr')).boxes.map((b) => b.name), await having('g-wr', 'p-ada')], [['Lords', 'Warriors', 'Bag of Dice', 'Kings'], ['Lords', 'Bag of Dice', 'Kings']]);
  // What it adds: how the game is played, at that expansion, open; and back with it still tapped.
  await row('Kings').click();
  await page.click('[data-action="box-adds"]');
  await page.waitForSelector('#game-page:not([hidden])');
  assert.deepEqual(await page.locator('.box-item[open] summary strong').allTextContents(), ['Kings']);
  const at = await page.locator('.box-item[open]').evaluate((el) => el.getBoundingClientRect().top);
  assert.ok(at >= -1 && at < 400, `in view: ${at}`);
  await page.click('#game-page [data-action="close-form"]');
  await page.waitForSelector('.lib-page');
  assert.deepEqual([page.dialogs, await panel.count()], [[], 1]);
  await toList(page);
  await page.locator('.shelf-game', { hasText: 'War of the Ring' }).click();
  assert.equal(await panel.count(), 0, 'next time nothing is');
  assert.deepEqual([await overflow(page), ...page.errors], [0]);
});

test('what each adds: the main thing by name and the rest in numbers, all of it once you tap it, and every row equally high', async () => {
  const names = ['Keepers of the Northern Mountain Passes', 'Riders of the Endless Eastern Steppe', 'Wanderers'];
  const boxes = [
    { id: 'b1', name: 'Everything', roles: names, setup: { Map: ['Sea', 'Ice'], Captain: ['Ann', 'Bob', 'Cid'], Landmark: ['Tower'], Weather: ['Rain', 'Sun'] }, players: 6 },
    { id: 'b2', name: 'An expansion with quite a long name that goes on and on', roles: names, setup: { Map: ['Sky'] } },
    { id: 'b3', name: 'The Long Night', type: 'Decks', setup: { Deck: ['The Long Night'] } },
    { id: 'b4', name: 'Night Cards', type: 'Decks', setup: { Deck: ['Night Cards'], Map: ['Cave'] } },
    { id: 'b5', name: 'Maps', setup: { Map: ['Swamp', 'Dune'] } },
    { id: 'b6', name: 'Empty' },
  ];
  await add('g-far', 'Far Lands', { boxes, expansions: boxes.slice(0, 5).map((b) => b.name) });
  await db.query(`update public.games set role_label = 'Faction', setup = '[{"label":"Map","options":["Plain"]},{"label":"Deck","options":["Basic"]}]' where id = 'g-far'`);
  await givePictures(ada, 'g-far', { 'name:Wanderers': `data:image/png;base64,${PNG.toString('base64')}` });
  const page = await open('?db=test#mylibrary/g-far');
  const says = () => page.locator('.exp-text').evaluateAll((all) => all.map((el) => [...el.children].map((x) => x.textContent)));
  assert.deepEqual(await says(), [
    ['Everything', names.join(', '), '2 maps · 3 captains and more'],
    [boxes[1].name, names.join(', '), '1 map'],
    ['Maps', 'Swamp, Dune'],
    ['The Long Night'],
    ['Night Cards', 'Cave'],
  ]);
  const panel = page.locator('#box-panel');
  const lines = () => panel.locator('p, dt, dd:not(:has(.pic)), .pic-name').evaluateAll((all) => all.map((el) => el.lastChild.textContent));
  await page.click('.exp-tap[aria-label="Everything"]');
  assert.deepEqual(await lines(), ['factions', ...names, 'maps', 'Sea, Ice', 'captains', 'Ann, Bob, Cid', 'weathers', 'Rain, Sun', 'landmark', 'Tower', 'players', 'up to 6']);
  assert.deepEqual(await panel.locator('.pic-name').evaluateAll((all) => all.map((el) => Boolean(el.querySelector('img')))), [false, false, true], 'her picture of one of them, initials for the others');
  await page.click('.exp-tap[aria-label="The Long Night"]');
  assert.deepEqual(await lines(), ['One more deck to pick.']);
  await page.click('.exp-tap[aria-label="Night Cards"]');
  assert.deepEqual(await lines(), ['One more deck to pick.', 'map', 'Cave']);
  await page.click('.lib-boxes .add-tile');
  for (const width of [345, 800, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    const high = await page.locator('.exp-row').evaluateAll((all) => [...new Set(all.map((el) => Math.round(el.getBoundingClientRect().height)))]);
    assert.deepEqual([high.length, await overflow(page)], [1, 0], `${width}: ${high}`);
  }
  assert.deepEqual(page.errors, []);
});

test('whose expansions: a friend’s are theirs to say; those of a player you look after are yours to', async () => {
  await add('g-wr', 'War of the Ring', { boxes: RING, expansions: ['Warriors'] });
  await db.value(ben.id, `select public.own_game('g-wr')`);
  await db.giveBoxes('p-ben', 'g-wr', ['Lords']);
  const page = await open('?db=test#library/p-ben/g-wr');
  assert.deepEqual(await boxesThere(page), { Expansions: ['Lords'] }, 'just what he has');
  await page.locator('.exp-tap').click();
  assert.deepEqual(await page.locator('#box-panel button').allTextContents(), ['Ask to share', 'Change what it adds']);
  assert.equal(await page.locator('.lib-boxes .add-tile').count(), 0);
  // In her own library: hers.
  await go(page, '#mylibrary/g-wr');
  assert.deepEqual(await boxesThere(page), { Expansions: ['Warriors', '+ Lords'], Extras: ['+ Bag of Dice'] });
  // Cleo hasn't joined: Ada says what she has.
  await db.query(`update public.games set boxes = '[{"id":"xr","name":"Riverfolk"},{"id":"xh","name":"Homeland"}]' where id = 'g-root'`);
  await go(page, '#library/p-cleo/g-root');
  await page.reload();
  await page.waitForSelector('.lib-page');
  await page.click('.lib-boxes .add-tile');
  assert.equal(await page.locator('.box-ask strong').textContent(), 'Which ones does Cleo have?');
  assert.deepEqual(await page.locator('.exp-plus').evaluateAll((all) => all.map((el) => el.getAttribute('aria-label'))), ['Cleo has it: Riverfolk', 'Cleo has it: Homeland']);
  await haveBox(page, 'g-root', 'Homeland');
  assert.equal(await toast(page), 'Homeland is in Cleo’s library now.');
  assert.ok((await having('g-root', 'p-cleo')).includes('Homeland'));
  assert.deepEqual([await having('g-wr', 'p-ada'), await having('g-wr', 'p-ben')], [['Warriors'], ['Lords']]);
  assert.deepEqual([await overflow(page), ...page.errors], [0]);
});

test('a game that goes with others: added from their page, a new one or one that’s here already; taken off again, the rest stays', async () => {
  await add('g-bo', 'Bohnanza');
  await add('g-mu', 'Mutabohn', { who: null });
  await add('g-ms', 'My Farm Shop', { who: ben, family: 'Farms' });
  const page = await open('?db=test#mylibrary/g-bo');
  const relative = () => page.locator('[data-action="add-relative"]');
  assert.equal(await relative().textContent(), '+ Add a game that goes with Bohnanza');
  // A new one: in the family from the start.
  await relative().click();
  await newGame(page, 'Ladybohn');
  assert.equal(await page.locator('#family-section .sum-count').textContent(), ' · Bohnanza');
  await page.click('#game-save');
  await page.waitForSelector('.lib-page');
  assert.deepEqual([await title(page), await names(page)], ['Bohnanza', ['Bohnanza', 'Ladybohn']]);
  assert.deepEqual([(await game('g-bo')).family, (await db.query(`select family from public.games where name = 'Ladybohn'`)).rows[0].family], [null, 'Bohnanza'], 'it’s called after the first, which needn’t say so');
  // One that's here already, and doesn't say what it goes with yet; and one that does, which stays what it is.
  const pick = async (q) => {
    await relative().click();
    await page.fill('#game-form [name="name"]', q);
    await page.click('#game-found [data-action="own-game"]');
    await page.waitForSelector('.lib-page');
  };
  await pick('mutab');
  assert.deepEqual([await hash(page), await title(page), await names(page)], ['#mylibrary/g-mu', 'Bohnanza', ['Bohnanza', 'Ladybohn', 'Mutabohn']]);
  assert.equal((await game('g-mu')).family, 'Bohnanza');
  await pick('farm');
  assert.deepEqual([await title(page), (await game('g-ms')).family], ['My Farm Shop', 'Farms']);
  // The one nobody in this library has: Dev does. In grey, after hers.
  await gamePage(page, 'g-bo');
  assert.deepEqual([await names(page), await others(page)], [['Bohnanza', 'Ladybohn', 'Mutabohn'], ['Al Cabohne']]);
  // Taking off the one in the address: its family is still there.
  await (await gamePage(page, 'g-mu')).locator('[data-action="edit-copy"]').click();
  await page.click('#copy-remove');
  await page.waitForSelector('#toast.show:has-text("Mutabohn is off your library.")');
  await page.waitForSelector('.lib-page');
  assert.deepEqual([await title(page), await names(page)], ['Bohnanza', ['Bohnanza', 'Ladybohn']]);
  assert.deepEqual([await overflow(page), ...page.errors], [0]);
});
