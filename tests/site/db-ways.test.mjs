// The site on the shared database: other ways to win than on points (dominance and the Vagabond's coalition in Root, four mermaids):
// who can go for one, what it does to the places, how it's shown, and setting them on a game. (Shared setup: helpers/site-db.mjs.)
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { go, overflow, playing, setupPick, skipSetup } from '../helpers/site.mjs';
import { REPO } from '../helpers/database.mjs';
import { db, ada, as } from '../helpers/site-db.mjs';

const ROOT_SQL = readFileSync(join(REPO, 'supabase/extras/root_expansions.sql'), 'utf8');
/** Root as the script fills it in, with every expansion in Ada's box. */
beforeEach(async () => {
  await db.value(ada.id, `select public.own_game('g-root')`);
  await db.exec(ROOT_SQL);
  await db.query(`update public.copies set expansions = (select array_agg(b ->> 'name') from public.games g, jsonb_array_elements(g.boxes) b where g.id = 'g-root')
    where game_id = 'g-root' and id in (select copy_id from public.copy_owners where person_id = 'p-ada')`);
});

const row = (page, name) => page.locator('#place-grid .place-row', { has: page.locator('.player-cell', { hasText: name }) });
const points = (page, name) => row(page, name).locator('.points-in');
const link = (page, name) => row(page, name).locator('.aim-link');
const tapPlace = (page, name, place) => row(page, name).locator(`label.place-opt:has(input[value="${place}"])`).click();
const faction = async (page, name, role) => row(page, name).locator('[data-role="player-role"]').selectOption(role);
/** What someone's row asks, as { what: 'Dominance', offers: ['Mouse', …] }; null when it's about points. */
const asked = (page, name) =>
  row(page, name).locator('.aim-slot').evaluate((el) => (el.children.length ? { what: el.querySelector('.exp-label')?.textContent ?? '', offers: [...el.querySelectorAll('.owner-opt')].map((x) => x.textContent) } : null));
const pick = async (page, name, ...options) => {
  for (const o of options) await row(page, name).locator('.aim-slot .owner-opt', { hasText: o }).click();
};
const status = (page) => page.locator('#place-status').textContent();
const places = (page) =>
  page.locator('#place-grid .place-row').evaluateAll((rows) =>
    Object.fromEntries(rows.map((r) => [r.querySelector('.player-cell > span:last-child').textContent, Number(r.querySelector('.place-opt input:checked')?.value ?? 0)]))
  );
/** Root with these players, up to how it ended. deck: the one that's picked. */
async function record(page, names, deck) {
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Root' });
  await playing(page, names);
  if (deck) {
    await setupPick(page, 'Lake');
    await setupPick(page, deck);
  }
  await skipSetup(page);
}
async function save(page) {
  await page.click('#record-form button[type=submit]');
  await page.waitForFunction(() => !location.hash.startsWith('#record'));
}
const latest = async () => {
  const play = (await db.query('select * from public.plays order by created_at desc limit 1')).rows[0];
  const { rows } = await db.query(`select p.name, r.rank, r.score::float score, r.aim from public.results r join public.people p on p.id = r.person_id where play_id = $1 order by p.name`, [play.id]);
  return { ...play, results: Object.fromEntries(rows.map((r) => [r.name, [r.rank, r.score, r.aim]])) };
};
/** The rules shown there, each as it reads. */
const rules = (loc) =>
  loc.locator('.rule:visible').evaluateAll((els) => els.map((el) => [el.querySelector('.rule-this'), el.querySelector('span'), el.querySelector('.rule-that')].map((x) => x.selectedOptions?.[0].textContent ?? x.textContent).join(' ')));
const flat = (t) => t.replace(/\s+/g, ' ').trim();
/** Ada's page; what isn't there soon isn't coming. */
async function open(path) {
  const page = await as(ada, path);
  page.setDefaultTimeout(5000);
  return page;
}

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

test('Root: who can go for what: nobody with two players, the Vagabond only a coalition with four', async () => {
  const page = await open('?db=test#home');
  await record(page, ['Ada', 'Ben']);
  assert.equal(await page.locator('.aim-link:visible').count(), 0, 'two players: no dominance cards');
  await record(page, ['Ada', 'Ben', 'Cleo']);
  assert.equal(await page.locator('.aim-link:visible').count(), 3);
  await faction(page, 'Cleo', 'Vagabond');
  assert.equal(await link(page, 'Cleo').isVisible(), false, 'no coalitions with three');
  await record(page, ['Ada', 'Ben', 'Cleo', 'Dev']);
  await link(page, 'Cleo').click();
  assert.deepEqual((await asked(page, 'Cleo')).offers, ['Dominance', 'Coalition'], 'no faction noted: either');
  assert.equal(await points(page, 'Cleo').isVisible(), true, 'as long as it isn’t said which');
  await pick(page, 'Cleo', 'Dominance');
  assert.deepEqual((await asked(page, 'Cleo')).offers, ['Dominance', 'Coalition', 'Mouse', 'Rabbit', 'Fox', 'Bird', 'Frog']);
  await faction(page, 'Cleo', 'Vagabond');
  assert.deepEqual(await asked(page, 'Cleo'), { what: 'Coalition with', offers: ['Ada', 'Ben', 'Dev'] }, 'then it can only have been a coalition');
  await faction(page, 'Cleo', 'Eyrie');
  assert.deepEqual(await asked(page, 'Cleo'), { what: 'Dominance', offers: ['Mouse', 'Rabbit', 'Fox', 'Bird', 'Frog'] });
  await link(page, 'Cleo').click();
  assert.equal(await asked(page, 'Cleo'), null);
  // Without a word about points: places alone will do, and nothing opens by itself.
  for (const [name, place] of [['Ada', 1], ['Ben', 2], ['Cleo', 3], ['Dev', 4]]) await tapPlace(page, name, place);
  assert.equal(await status(page), 'Ada takes the win!');
  assert.equal(flat(await page.locator('#points-note').innerText()), '');
  assert.deepEqual(page.errors, []);
});

test('Root: with the Squires & Disciples deck a player can keep their points, and go for more than one', async () => {
  const page = await open('?db=test#home');
  await record(page, ['Ada', 'Ben', 'Cleo'], 'Squires & Disciples');
  await points(page, 'Ada').fill('30');
  await points(page, 'Cleo').fill('15');
  await faction(page, 'Ben', 'Eyrie');
  await link(page, 'Ben').click();
  assert.equal(await points(page, 'Ben').isVisible(), true);
  assert.match(await row(page, 'Ben').locator('.aim-slot').innerText(), /Kept their points \(Squires & Disciples\)\? Type them/);
  assert.deepEqual(await places(page), { Ada: 1, Ben: 3, Cleo: 2 }, 'not kept: last');
  await points(page, 'Ben').fill('22');
  assert.deepEqual(await places(page), { Ada: 1, Ben: 2, Cleo: 3 }, 'kept: by their points');
  await pick(page, 'Ben', 'Fox', 'Bird');
  await save(page);
  assert.deepEqual((await latest()).results.Ben, [2, 22, { way: 'Dominance', picks: ['Fox', 'Bird'] }]);
  // Another deck: no keeping them.
  await record(page, ['Ada', 'Ben', 'Cleo'], 'Exiles & Partisans');
  await faction(page, 'Ben', 'Eyrie');
  await link(page, 'Ben').click();
  assert.equal(await points(page, 'Ben').isVisible(), false);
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
  await page.waitForTimeout(300);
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
  await db.query(`update public.copies set expansions = '{Homeland}' where game_id = 'g-root' and id in (select copy_id from public.copy_owners where person_id = 'p-ada')`);
  const page = await open('?db=test#mylibrary');
  const box = (name) => page.locator('.box-item', { has: page.locator('strong', { hasText: name }) });
  const edit = async () => {
    await go(page, '#mylibrary');
    await page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: 'Root' }) }).locator('[data-action="edit-game"]').click();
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
  assert.deepEqual(await box('Homeland').locator('.box-adds .link-btn').allTextContents(), ['+ faction', '+ dominance', '+ something else', '+ not in a game with…'], 'a coalition has nothing to add to');
  for (const suit of ['Frog', 'Toad']) {
    if (suit === 'Frog') await box('Homeland').locator('.box-adds .link-btn', { hasText: '+ dominance' }).click();
    await page.keyboard.type(suit);
    await page.keyboard.press('Enter');
  }
  assert.equal(await box('Homeland').locator('summary small').textContent(), 'New: 1 faction, 2 dominances');
  assert.equal(await overflow(page), 0);
  await box('Homeland').locator('[data-action="box-row-remove"][aria-label="Remove Toad"]').click();
  await page.click('#ways-section > summary');
  const way = page.locator('.way-choice').first();
  assert.deepEqual(await way.locator('.setup-options li:visible input').evaluateAll((els) => els.map((x) => x.value)), ['Fox'], 'the frog is under Homeland now');
  assert.equal(await way.locator('.from-boxes').textContent(), '+ 1 from expansions');
  await way.locator('.setup-label').fill('Dominance card'); // a new name goes for the expansion too
  const game = await savedGame();
  assert.deepEqual(game.boxes.map((b) => b.setup), [{ 'Dominance card': ['Frog'] }, undefined]);
  assert.deepEqual(game.setup[0], { label: 'Dominance card', options: ['Fox', 'Frog'], win: { noPoints: true } });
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
  await db.query(`update public.copies set expansions = '{}' where game_id = 'g-root'`);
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
    await go(page, '#mylibrary');
    await page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: game }) }).locator('[data-action="edit-game"]').click();
    await page.waitForSelector('#game-page:not([hidden])');
  };
  const saved = async () => {
    await page.click('#game-save');
    await page.waitForSelector('#game-page', { state: 'hidden' });
  };
  await edit('Azul');
  await page.click('#ways-section .plus');
  assert.match(await page.evaluate(() => document.activeElement.className), /setup-label/, 'straight away adding the first');
  assert.equal(await page.locator('.way-for').isVisible(), false, 'no roles: nothing to pick there');
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' }); // left empty: not saved
  assert.deepEqual((await db.query(`select setup from public.games where id = 'g-azul'`)).rows[0].setup, []);
  await edit('Azul');
  await page.click('#ways-section .plus');
  await page.keyboard.type('Four mermaids');
  await page.locator('#game-form [name="scoresPoints"]').check();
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
  await page.click('#ways-section summary');
  await page.locator('.way-choice .setup-label').fill('4 mermaids');
  await saved();
  assert.deepEqual((await latest()).results.Ben[2], { way: '4 mermaids' });

  // Root: opened and saved, everything about its ways is as it was; and it follows new names.
  const ways = async () => (await db.query(`select setup from public.games where id = 'g-root'`)).rows[0].setup.filter((c) => c.win);
  const before = await ways();
  await edit('Root');
  assert.equal(await page.locator('[data-count="ways"]').textContent(), ' · 2 ways');
  await page.click('#ways-section summary');
  assert.deepEqual(await page.locator('.way-choice').evaluateAll((els) => els.map((el) => [el.querySelector('.setup-label').value, el.querySelector('.way-for').selectedOptions[0].textContent, el.querySelector('.way-players').value])), [
    ['Dominance', 'Not Vagabond', '3'], ['Coalition', 'Only Vagabond', '4'],
  ]);
  // What an expansion adds, by whose it is, and in the order it's asked.
  await page.click('#exp-section > summary');
  const homeland = page.locator('.box-item', { has: page.locator('strong', { hasText: /^Homeland$/ }) });
  assert.equal(await homeland.locator('summary small').textContent(), 'New: 3 factions, 3 vagabond characters, 12 knave captains, 2 maps, 3 landmarks, 1 dominance');
  await homeland.locator('> summary').click();
  assert.deepEqual(await homeland.locator('.exp-list').evaluateAll((els) => els.map((el) => el.parentElement.querySelector(':scope > * > [data-choice-field="label"]')?.value ?? el.previousElementSibling.textContent)), ['Faction', 'Vagabond character', 'Captains', 'Map', 'Landmarks', 'Dominance']);
  assert.deepEqual(await homeland.locator('.box-adds .link-btn').allTextContents(), ['+ faction', '+ vagabond character', '+ knave captain', '+ map', '+ landmark', '+ hireling', '+ dominance', '+ something else',
    '+ not in a game with…', '+ needs someone playing…', '+ lets them keep their points for…']);
  // The rules about something of an expansion's are on that one, and none of them with the game's own.
  assert.deepEqual(await rules(page.locator('.box-item[open]')), ['Frog needs someone playing Lilypad Diaspora', 'Knaves of the Deepwood not in a game with Vagabond']);
  await page.locator('.box-item > summary', { hasText: 'Squires & Disciples' }).click();
  assert.deepEqual(await rules(page.locator('.box-item[open]')), ['Squires & Disciples lets them keep their points for Dominance']);
  assert.equal(await page.locator('#way-rules .rule:visible, #role-rules .rule:visible').count(), 0);
  assert.equal(await overflow(page), 0);
  await saved();
  assert.deepEqual(await ways(), before);
  const labels = (await db.query(`select setup from public.games where id = 'g-root'`)).rows[0].setup.map((c) => c.label);
  assert.deepEqual(labels, ['Character', 'Captains', 'Map', 'Deck', 'Landmarks', 'Hirelings', 'Dominance', 'Coalition', 'Not together'], 'called what they were');
  await edit('Root');
  await page.click('#roles-section summary');
  await page.locator('#role-list li', { has: page.locator('input') }).locator('input').evaluateAll((els) => {
    const el = els.find((x) => x.value === 'Vagabond');
    el.value = 'The Vagabond';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.click('#ways-section summary');
  await page.locator('.way-choice .setup-options input').nth(2).fill('Foxes');
  await saved();
  const [dominance, coalition] = await ways();
  assert.deepEqual([dominance.options[2], dominance.win.not, coalition.win.for], ['Foxes', 'The Vagabond', 'The Vagabond']);
  assert.deepEqual([dominance.win.only, dominance.win.keeps], [before[0].win.only, before[0].win.keeps]);
  assert.deepEqual(page.errors, []);
});

test('any game: an option that needs a faction, and what lets you keep your points, are set in the app; saving asks, and points stay', async () => {
  // Nothing like Root: a siege by land or sea; the sea comes with an expansion, and so does one of the two treaties.
  const boxes = [
    { id: 'xt', name: 'Tides', roles: ['Sailors', 'Divers'], setup: { Siege: ['Sea'] } },
    { id: 'xp', name: 'Pacts', setup: { Treaty: ['Long truce'] } },
  ];
  const start = [
    { label: 'Treaty', options: ['Open war', 'Truce', 'Long truce'] },
    { label: 'Siege', options: ['Land', 'Sea'], win: { noPoints: true } },
  ];
  await db.query(`update public.games set role_label = 'House', roles = '{Bears,Wolves,Sailors,Divers}', boxes = $1, setup = $2, scores_points = true where id = 'g-root'`, [JSON.stringify(boxes), JSON.stringify(start)]);
  await db.query(`update public.copies set expansions = '{Tides,Pacts}' where game_id = 'g-root' and id in (select copy_id from public.copy_owners where person_id = 'p-ada')`);
  const page = await open('?db=test#mylibrary');
  const edit = async () => {
    await go(page, '#mylibrary');
    await page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: 'Root' }) }).locator('[data-action="edit-game"]').click();
    await page.waitForSelector('#game-page:not([hidden])');
    await page.click('#ways-section > summary');
    await page.click('#exp-section > summary');
  };
  const saved = async () => {
    await page.click('#game-save');
    await page.waitForSelector('#game-page', { state: 'hidden' });
    return (await db.query(`select setup from public.games where id = 'g-root'`)).rows[0].setup;
  };
  const box = (name) => page.locator('.box-item', { has: page.locator('strong', { hasText: name }) });
  const own = page.locator('#way-rules .rule:visible');
  const adds = (kind) => page.locator(`[data-action="add-rule"][data-kind="${kind}"]`);
  await edit();
  // With the game itself: what comes with it.
  assert.deepEqual([await adds('needs').textContent(), await adds('keeps').textContent()], ['+ One that needs a certain house', '+ Something that lets them keep their points']);
  await adds('needs').click();
  const offers = (loc) => loc.locator('option').allTextContents();
  assert.deepEqual([await offers(own.locator('.rule-this')), await offers(own.locator('.rule-that'))], [['Which one?', 'Land'], ['Which house?', 'Bears', 'Wolves']]);
  await own.locator('.rule-this').selectOption({ label: 'Land' });
  await page.click('#game-save');
  assert.equal(await page.locator('#game-error').textContent(), 'Finish “Land needs someone playing …”, or remove it.');
  await own.locator('.rule-that').selectOption({ label: 'Bears' });
  await adds('keeps').click();
  assert.deepEqual([await offers(own.nth(1).locator('.rule-this')), await offers(own.nth(1).locator('.rule-that'))], [['What?', 'Open war', 'Truce'], ['Which way to win?', 'Siege']]);
  await own.nth(1).locator('.rule-this').selectOption({ label: 'Truce' });
  await own.nth(1).locator('.rule-that').selectOption({ label: 'Siege' });
  assert.equal(await overflow(page), 0);
  // With an expansion: what it brings, and what's the only one it can be is filled in.
  await box('Tides').locator('> summary').click();
  assert.deepEqual(await box('Tides').locator('[data-action="box-rule"]').allTextContents(), ['+ not in a game with…', '+ needs someone playing…']);
  await box('Tides').locator('[data-kind="needs"]').click();
  assert.deepEqual(await rules(box('Tides')), ['Sea needs someone playing Which house?']);
  await box('Tides').locator('.rule-that').selectOption({ label: 'Sailors' });
  await box('Tides').locator('[data-kind="needs"]').click(); // either of two
  await box('Tides').locator('.rule-that').nth(1).selectOption({ label: 'Divers' });
  await box('Pacts').locator('> summary').click();
  await box('Pacts').locator('[data-kind="keeps"]').click();
  assert.deepEqual(await rules(box('Pacts')), ['Long truce lets them keep their points for Siege']);
  assert.deepEqual(await rules(page.locator('#way-rules')), ['Land needs someone playing Bears', 'Truce lets them keep their points for Siege']);
  // By another name it's still that one.
  await page.locator('.way-choice .setup-options li:visible input').fill('Overland');
  const win = { noPoints: true, only: { Overland: 'Bears', Sea: ['Sailors', 'Divers'] }, keeps: ['Truce', 'Long truce'] };
  const now = await saved();
  assert.deepEqual(now, [start[0], { label: 'Siege', options: ['Overland', 'Sea'], win }]);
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
  assert.match(await row(page, 'Ben').locator('.aim-slot').innerText(), /Kept their points \(Long truce\)\? Type them/);
  await points(page, 'Ben').fill('22');
  assert.deepEqual(await places(page), { Ada: 1, Ben: 2, Cleo: 3 });
  page.answer = false;
  await page.click('#record-form button[type=submit]');
  assert.deepEqual(page.dialogs, ['Ben went for Siege (Sea), but nobody is noted as Sailors or Divers.\n\nSave it anyway?']);
  await house('Cleo', 'Divers');
  await save(page);
  assert.equal(page.dialogs.length, 1);
  assert.deepEqual((await latest()).results.Ben, [2, 22, { way: 'Siege', picks: ['Sea'] }]);

  // Taken off, or without points to keep: gone from the game too.
  await edit();
  await page.locator('#way-rules .rule:visible').first().locator('[data-action="remove-rule"]').click();
  await page.locator('.way-points').uncheck();
  assert.equal(await adds('keeps').isVisible(), false);
  assert.deepEqual((await saved())[1].win, { only: { Sea: ['Sailors', 'Divers'] } });
  assert.deepEqual(page.errors, []);
});
