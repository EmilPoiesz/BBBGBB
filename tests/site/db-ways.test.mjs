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
  assert.deepEqual(await asked(page, 'Ben'), { what: 'Dominance', offers: ['Mouse', 'Rabbit', 'Fox', 'Bird'] }, 'the only way for the Marquise; no frogs without the Diaspora');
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

test('Root: who can go for what: nobody with two players, the Vagabond only a coalition with four, frogs only with the Diaspora', async () => {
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
  assert.deepEqual((await asked(page, 'Cleo')).offers, ['Dominance', 'Coalition', 'Mouse', 'Rabbit', 'Fox', 'Bird']);
  await faction(page, 'Cleo', 'Vagabond');
  assert.deepEqual(await asked(page, 'Cleo'), { what: 'Coalition with', offers: ['Ada', 'Ben', 'Dev'] }, 'then it can only have been a coalition');
  await faction(page, 'Cleo', 'Eyrie');
  await faction(page, 'Dev', 'Lilypad Diaspora');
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

test('any game: a way to win is added in its dialog, asked when it’s recorded, and a new name goes for the games before', async () => {
  const page = await open('?db=test#mylibrary');
  const edit = async (game) => {
    await go(page, '#mylibrary');
    await page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: game }) }).locator('[data-action="edit-game"]').click();
    await page.waitForSelector('#game-dialog[open]');
  };
  const saved = async () => {
    await page.click('#game-save');
    await page.waitForSelector('#game-dialog', { state: 'hidden' });
  };
  await edit('Azul');
  await page.click('#ways-section .plus');
  assert.match(await page.evaluate(() => document.activeElement.className), /setup-label/, 'straight away adding the first');
  assert.equal(await page.locator('.way-for').isVisible(), false, 'no roles: nothing to pick there');
  await page.click('#game-save');
  await page.waitForSelector('#game-dialog', { state: 'hidden' }); // left empty: not saved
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
  assert.equal(await page.locator('.way-note').textContent(), 'Frog: only when someone plays Lilypad Diaspora. With Squires & Disciples they may keep their points.');
  assert.equal(await overflow(page), 0);
  await saved();
  assert.deepEqual(await ways(), before);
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
