// The site on the shared database: other ways to win than on points (dominance and the Vagabond's coalition in Root, four mermaids):
// who can go for one, what it does to the places, how it's shown, and setting them on a game. (Shared setup: helpers/site-db.mjs.)
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { answer, fillNew, gamePage, go, overflow, playing, setupPick, skipSetup, wonOn } from '../helpers/site.mjs';
import { REPO } from '../helpers/database.mjs';
import { db, ada, ben, as } from '../helpers/site-db.mjs';

const ROOT_SQL = readFileSync(join(REPO, 'supabase/extras/root_expansions.sql'), 'utf8');
/** Root as the script fills it in, and Ada has every expansion. */
beforeEach(async () => {
  await db.value(ada.id, `select public.own_game('g-root')`);
  await db.exec(ROOT_SQL);
  await db.giveBoxes('p-ada', 'g-root', (await db.query(`select b ->> 'name' as name from public.games g, jsonb_array_elements(g.boxes) b where g.id = 'g-root'`)).rows.map((b) => b.name));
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
/** The restrictions shown there, each as it reads. */
const restrictions = (loc) =>
  loc.locator('.restriction:visible').evaluateAll((els) => els.map((el) => [...el.querySelectorAll('select, .restriction-from')].map((x) => (x.matches('select') ? x.selectedOptions[0].textContent : `${x.querySelector('input').value} ${x.textContent}`)).join(' ')));
/** Something on an expansion's lists: tapped, what goes with it opens under it. */
const goTo = async (loc, name) => {
  const line = loc.locator(`.has-panel:has(> .row-line > [aria-label="Remove ${name}"])`).first();
  await line.locator('> .row-line > input').click();
  await line.locator('> .row-panel').waitFor();
  return line.locator('> .row-panel');
};
/** A way to win's panel, open, by which one it is; and another restriction on it, or on something else (loc: its panel). */
const wayPanel = async (page, i) => {
  const way = page.locator('.way-choice').nth(i);
  const panel = way.locator('> .row-panel');
  if (!(await panel.isVisible())) await way.locator('.setup-label').click();
  await panel.waitFor();
  return panel;
};
const restrict = async (loc, kind, other) => {
  await loc.locator('[data-action="row-restriction"]').first().click();
  await loc.locator('.restriction-kind').last().selectOption({ label: kind });
  if (kind === 'from') await loc.locator('.restriction-players').last().fill(other);
  else await loc.locator('.restriction-that').last().selectOption({ label: other });
};
/** A restriction, as it's saved. */
const entry = (kind, options, of, what = true) => ({ label: { apart: 'Not together', needs: 'Requires', from: 'From' }[kind], options, [kind]: what, ...(of.some(Boolean) && { of }) });
const noPoints = (way) => entry('apart', [way, 'Most points'], [way, 'Most points']);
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

test('Root: someone who kept their points after all (the Squires & Disciples deck) just has points, like everyone', async () => {
  const page = await open('?db=test#home');
  await record(page, ['Ada', 'Ben', 'Cleo'], 'Squires & Disciples');
  await points(page, 'Ada').fill('30');
  await points(page, 'Cleo').fill('15');
  await faction(page, 'Ben', 'Eyrie');
  await link(page, 'Ben').click();
  assert.equal(await points(page, 'Ben').isVisible(), false, 'the same with any deck');
  assert.deepEqual(await places(page), { Ada: 1, Ben: 3, Cleo: 2 });
  await link(page, 'Ben').click(); // on points after all
  await points(page, 'Ben').fill('22');
  assert.deepEqual(await places(page), { Ada: 1, Ben: 2, Cleo: 3 });
  await save(page);
  assert.deepEqual((await latest()).results.Ben, [2, 22, null]);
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

test('any game: who can go for a way to win is a restriction on it, with one faction or more; who can’t isn’t offered it, and saving asks who it was', async () => {
  const roles = '{Bears,Wolves,Otters,Foxes}';
  const setup = [
    { label: 'Treaty', options: ['Open war', 'Truce'] },
    { label: 'Siege', options: [], win: { noPoints: true } },
    { label: 'Alliance', options: [], win: { shares: true, for: 'Bears' } }, // as it was kept before
    { label: 'Escape', options: [], win: { not: 'Foxes' } },
  ];
  await db.query(`update public.games set role_label = 'House', roles = $1, boxes = '[]', setup = $2, scores_points = true where id = 'g-root'`, [roles, JSON.stringify(setup)]);
  const page = await open('?db=test#home');
  /** What Ada could go for, with each house, and with none noted. (Just one: its name is above it, with nothing to pick.) */
  const offered = async () => {
    await record(page, ['Ada', 'Ben', 'Cleo', 'Dev']);
    await link(page, 'Ada').click();
    const all = {};
    for (const house of ['', 'Bears', 'Wolves', 'Otters', 'Foxes']) {
      await faction(page, 'Ada', house);
      const { what, offers } = await asked(page, 'Ada');
      all[house || 'none'] = offers.length ? offers : [what];
    }
    return all;
  };
  assert.deepEqual(await offered(), { none: ['Siege', 'Alliance', 'Escape'], Bears: ['Siege', 'Alliance', 'Escape'], Wolves: ['Siege', 'Escape'], Otters: ['Siege', 'Escape'], Foxes: ['Siege'] });
  // In the form it's a restriction like any other. Two more: Siege for neither of two, an Alliance for either.
  await (await gamePage(page, 'g-root')).locator('[data-action="edit-game"]').click();
  assert.deepEqual([await restrictions(await wayPanel(page, 0)), await restrictions(await wayPanel(page, 1)), await restrictions(await wayPanel(page, 2))], [['excludes Most points'], ['requires Bears'], ['excludes Foxes']]);
  await restrict(await wayPanel(page, 0), 'excludes', 'Wolves');
  await page.click('#roles-section > summary');
  await restrict(await goTo(page.locator('#roles-section'), 'Otters'), 'excludes', 'Siege (way to win)'); // from the other side
  await restrict(await wayPanel(page, 1), 'requires', 'Wolves');
  assert.deepEqual(await restrictions(await wayPanel(page, 0)), ['excludes Most points', 'excludes Wolves', 'excludes Otters']);
  assert.equal(await overflow(page), 0);
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  const both = (kind, ...options) => entry(kind, options, options.map((o) => (['Siege', 'Alliance', 'Escape'].includes(o) ? o : '')));
  assert.deepEqual((await db.query(`select setup from public.games where id = 'g-root'`)).rows[0].setup, [
    setup[0], { ...setup[1], win: {} }, { ...setup[2], win: { shares: true } }, { ...setup[3], win: {} },
    noPoints('Siege'), both('needs', 'Alliance', 'Bears'), both('apart', 'Escape', 'Foxes'), both('apart', 'Siege', 'Wolves'),
    both('apart', 'Otters', 'Siege'), both('needs', 'Alliance', 'Wolves'),
  ]);
  assert.deepEqual(await offered(), { none: ['Siege', 'Alliance', 'Escape'], Bears: ['Siege', 'Alliance', 'Escape'], Wolves: ['Alliance', 'Escape'], Otters: ['Escape'], Foxes: ['Siege'] });
  // It's about who goes for it, not about who else is there: the Bears can, with the Wolves in the game. Without a house noted, saving asks.
  await faction(page, 'Ada', 'Bears');
  await pick(page, 'Ada', 'Siege');
  await faction(page, 'Ben', 'Wolves');
  await link(page, 'Cleo').click();
  await pick(page, 'Cleo', 'Alliance');
  await pick(page, 'Cleo', 'Ben');
  await points(page, 'Dev').fill('30');
  await tapPlace(page, 'Ada', 1);
  for (const name of ['Ben', 'Cleo']) if (await points(page, name).isVisible()) await points(page, name).fill('10');
  page.answer = false;
  await page.click('#record-form button[type=submit]');
  assert.deepEqual(page.dialogs, ['Cleo went for Alliance, but isn’t noted as Bears or Wolves.\n\nSave it anyway?']);
  assert.deepEqual(page.errors, []);
});

test('a restriction on a way to win itself: with something in the setup, and what requires it; saving asks', async () => {
  await db.query(`update public.games set role_label = 'House', roles = '{Bears,Wolves}', boxes = '[]', setup = $1, scores_points = true where id = 'g-root'`, [JSON.stringify([
    { label: 'Treaty', options: ['Open war', 'Truce'] },
    { label: 'Siege', options: ['Land', 'Sea'], win: { noPoints: true } },
    { label: 'Alliance', options: [], win: { shares: true } },
  ])]);
  const page = await open('?db=test#mylibrary');
  await (await gamePage(page, 'g-root')).locator('[data-action="edit-game"]').click();
  await page.click('#setup-section > summary');
  await restrict(await wayPanel(page, 0), 'excludes', 'Truce (treaty)');
  const war = await goTo(page.locator('#setup-section'), 'Open war');
  await restrict(war, 'requires', 'Siege (way to win)');
  await restrict(war, 'requires', 'Alliance (way to win)');
  await page.locator('.way-choice .setup-label').first().fill('Blockade'); // by another name it's still that one
  assert.deepEqual(await restrictions(await goTo(page.locator('#setup-section'), 'Open war')), ['requires Blockade (way to win)', 'requires Alliance (way to win)']);
  assert.deepEqual(await restrictions(await wayPanel(page, 0)), ['excludes Most points', 'excludes Truce (treaty)']);
  assert.deepEqual(await restrictions(await goTo(page.locator('#setup-section'), 'Truce')), ['excludes Blockade (way to win)']);
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  const { setup } = (await db.query(`select setup from public.games where id = 'g-root'`)).rows[0];
  assert.deepEqual(setup.slice(3), [
    noPoints('Blockade'),
    { label: 'Not together', options: ['Blockade', 'Truce'], apart: true, of: ['Blockade', 'Treaty'] },
    { label: 'Requires', options: ['Open war', 'Blockade'], needs: true, of: ['Treaty', 'Blockade'] },
    { label: 'Requires', options: ['Open war', 'Alliance'], needs: true, of: ['Treaty', 'Alliance'] },
  ]);
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Root' });
  await playing(page, ['Ada', 'Ben', 'Cleo']);
  await setupPick(page, 'Open war');
  await skipSetup(page);
  await points(page, 'Ada').fill('30');
  await points(page, 'Cleo').fill('15');
  await points(page, 'Ben').fill('10');
  page.answer = false;
  await page.click('#record-form button[type=submit]');
  assert.deepEqual(page.dialogs, ['Open war is in play, but nobody went for Blockade or Alliance.\n\nSave it anyway?']);
  await link(page, 'Ben').click();
  await pick(page, 'Ben', 'Blockade');
  await save(page);
  assert.equal(page.dialogs.length, 1);
  assert.equal((await latest()).results.Ben[2].way, 'Blockade');
  assert.deepEqual(page.errors, []);
});

/** The form of Root, as it's set here to be a game nothing like it. */
async function editRoot(page) {
  await (await gamePage(page, 'g-root')).locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-page:not([hidden])');
}
async function saveRoot(page) {
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  return (await db.query(`select setup, can_lose, scores_points from public.games where id = 'g-root'`)).rows[0];
}

test('any game: joining another player is what you pick for a way to win, from how many players is a restriction, and the game beating you all is on the list', async () => {
  await db.query(`update public.games set role_label = 'House', roles = '{Bears,Wolves}', boxes = '[]', setup = '[{"label":"Map","options":["Plains","Peaks"]}]', scores_points = true where id = 'g-root'`);
  const page = await open('?db=test#mylibrary');
  await editRoot(page);
  const list = () => page.locator('#way-list > li:not(.add-row)').evaluateAll((els) => els.map((el) => el.querySelector('input').value));
  await wonOn(page, 'The game beats you all');
  for (const name of ['Pact', 'Heist']) {
    await fillNew(page.locator('#way-new'), name);
    await page.keyboard.press('Enter');
  }
  assert.deepEqual(await list(), ['Most points', 'Pact', 'Heist', 'The game beats you all'], 'that’s the last one');
  assert.equal(await page.locator('#way-taps').isVisible(), false, 'nothing left to tap');
  // A pact: with another player, and then there's nothing else to pick for it.
  const pact = await wayPanel(page, 0);
  await pact.locator('.add-tile').click();
  await pact.locator('[data-action="way-joins"]').click();
  assert.deepEqual([await pact.locator('.joins-row input').inputValue(), await pact.locator('.add-row').isVisible()], ['Joins another player', false]);
  await restrict(pact, 'from', '4');
  // A heist has options instead: with one there, joining isn't offered.
  const heist = await wayPanel(page, 1);
  await fillNew(heist.locator('.setup-new'), 'Vault');
  await page.keyboard.press('Enter');
  assert.equal(await heist.locator('[data-action="way-joins"]').isVisible(), false);
  await restrict(heist, 'excludes', 'Most points');
  await restrict(heist, 'from', '9');
  await heist.locator('.restriction-players').fill('3');
  assert.deepEqual(await restrictions(heist), ['excludes Most points', 'from 3 players']);
  // Anything can be from some number of players; not filled in, it says so.
  await page.click('#setup-section > summary');
  const peaks = await goTo(page.locator('#setup-section'), 'Peaks');
  await restrict(peaks, 'from', '');
  await page.click('#game-save');
  assert.equal(await page.locator('#game-error').textContent(), 'Finish “Peaks from … players”, or remove it.');
  await peaks.locator('.restriction-kind').selectOption({ label: 'excludes' });
  assert.deepEqual(await restrictions(peaks), ['excludes Which one?']);
  await peaks.locator('.restriction-kind').selectOption({ label: 'from' });
  await peaks.locator('.restriction-players').fill('4');
  assert.equal(await overflow(page), 0);
  const ways = [{ label: 'Pact', options: [], win: { shares: true } }, { label: 'Heist', options: ['Vault'], win: {} }];
  const now = await saveRoot(page);
  assert.deepEqual(now, { can_lose: true, scores_points: true, setup: [
    { label: 'Map', options: ['Plains', 'Peaks'] }, ...ways, entry('from', ['Pact'], ['Pact'], 4), noPoints('Heist'), entry('from', ['Heist'], ['Heist'], 3), entry('from', ['Peaks'], ['Map'], 4),
  ] });
  await editRoot(page);
  assert.deepEqual(await page.locator('#way-list .row-has').evaluateAll((els) => els.map((el) => el.title)), ['Most points: 1 restriction', 'Pact: joins another player, 1 restriction', 'Heist: 1 option, 2 restrictions']);
  assert.deepEqual(await saveRoot(page), now, 'opened and saved: the same');

  // Recording: with three, no pact; the map asks when it's saved.
  await record(page, ['Ada', 'Ben', 'Cleo'], null);
  await link(page, 'Ada').click();
  assert.deepEqual(await asked(page, 'Ada'), { what: 'Heist', offers: ['Vault'] });
  await record(page, ['Ada', 'Ben']);
  assert.equal(await page.locator('.aim-link:visible').count(), 0, 'nor a heist with two');
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Root' });
  await playing(page, ['Ada', 'Ben', 'Cleo']);
  await setupPick(page, 'Peaks');
  for (const [name, n] of [['Ada', 9], ['Ben', 12], ['Cleo', 4]]) await points(page, name).fill(String(n));
  page.answer = false;
  await page.click('#record-form button[type=submit]');
  assert.deepEqual(page.dialogs, ['Peaks is in play, but that’s from 4 players.\n\nSave it anyway?']);
  // Who joined someone has no points of their own: it's their place.
  await record(page, ['Ada', 'Ben', 'Cleo', 'Dev']);
  await link(page, 'Dev').click();
  await pick(page, 'Dev', 'Pact');
  assert.equal(await points(page, 'Dev').isVisible(), false);
  await pick(page, 'Dev', 'Ben');
  assert.equal(await status(page), 'Type the points of Ada, Ben & Cleo, or pick a place.', 'not Dev’s');
  for (const [name, n] of [['Ada', 9], ['Ben', 12], ['Cleo', 4]]) await points(page, name).fill(String(n));
  assert.equal(await status(page), 'Ben & Dev share the win!');
  await save(page);
  assert.deepEqual((await latest()).results.Dev, [1, null, { way: 'Pact', with: 'p-ben' }]);
  // Taken off: it's points again, and the game can't win.
  await editRoot(page);
  await (await wayPanel(page, 0)).locator('[data-action="remove-joins"]').click();
  await page.click('[data-action="remove-nobody"]');
  const after = await saveRoot(page);
  assert.deepEqual([after.can_lose, after.setup[1].win], [false, {}]);
  assert.deepEqual(page.errors, []);
});

test('a game others have too, with its ways to win kept as they were before: nothing to vote on until you change something', async () => {
  const setup = [
    { label: 'Map', options: ['Plains'] },
    { label: 'Siege', options: ['Land'], win: { players: 3, noPoints: true, not: 'Bears', only: { Land: 'Wolves' } } },
    { label: 'Pact', options: [], win: { players: 4, noPoints: true, shares: true, for: 'Bears' } },
  ];
  await db.query(`update public.games set roles = '{Bears,Wolves}', boxes = '[]', setup = $1, scores_points = true, max_players = null where id = 'g-root'`, [JSON.stringify(setup)]);
  await db.value(ben.id, `select public.own_game('g-root')`);
  const page = await as(ben, '?db=test#mylibrary');
  page.setDefaultTimeout(5000);
  const now = async () => (await db.query(`select setup, max_players from public.games where id = 'g-root'`)).rows[0];
  await editRoot(page);
  assert.deepEqual([await restrictions(await wayPanel(page, 0)), await restrictions(await wayPanel(page, 1))], [['from 3 players', 'excludes Most points', 'excludes Bears'], ['from 4 players', 'requires Bears']]);
  assert.equal(await page.locator('#vote-note').isVisible(), false);
  await page.fill('#game-form [name="maxPlayers"]', '6'); // (that was missing: it's just filled in)
  assert.equal(await page.locator('#vote-note').isVisible(), false);
  await saveRoot(page);
  assert.deepEqual(await now(), { setup, max_players: 6 }, 'as it was kept');
  await editRoot(page);
  await (await wayPanel(page, 1)).locator('.restriction-players').fill('5');
  await page.locator('#vote-note').waitFor();
  assert.equal(flat(await page.locator('#vote-note').innerText()), 'Goes to a vote: Restrictions − Pact from 4 players + Pact from 5 players', 'only that');
  await page.click('#game-save');
  await page.waitForSelector('#toast.show:has-text("goes to a vote")');
  assert.deepEqual((await now()).setup, setup);
  const asked = (await db.query(`select changes from public.game_changes order by created_at desc limit 1`)).rows[0].changes;
  assert.deepEqual([Object.keys(asked), asked.setup.find((c) => c.from === 5).options], [['setup'], ['Pact']]);
  assert.deepEqual(page.errors, []);
});

test('any game: what one player can’t have both of is about each player; what requires more, from two lists, needs one of each', async () => {
  // Like Scythe: a mat for everyone beside their faction. The Nomads never score, and nobody does on the Steppe.
  const setup = [
    { label: 'Player mat', options: ['Industrial', 'Patriotic'], each: true, pick: 1 },
    { label: 'Map', options: ['Plains', 'Steppe', 'Peaks'] },
    { label: 'Uprising', options: ['Red', 'Black'], win: {} },
    entry('apart', ['Rusviet', 'Industrial'], ['', 'Player mat']),
    entry('apart', ['Most points', 'Nomads'], ['Most points', '']),
    entry('apart', ['Most points', 'Steppe'], ['Most points', 'Map']),
    entry('apart', ['Uprising', 'Most points'], ['Uprising', 'Most points']),
    entry('apart', ['Uprising', 'Patriotic'], ['Uprising', 'Player mat']),
    entry('apart', ['Black', 'Crimea'], ['Uprising', '']),
    entry('needs', ['Peaks', 'Crimea'], ['Map', '']),
    entry('needs', ['Peaks', 'Rusviet'], ['Map', '']),
    entry('needs', ['Peaks', 'Patriotic'], ['Map', 'Player mat']),
  ];
  await db.query(`update public.games set roles = '{Rusviet,Crimea,Nomads,Saxony}', boxes = '[]', setup = $1, scores_points = true where id = 'g-root'`, [JSON.stringify(setup)]);
  const page = await open('?db=test#home');
  page.answer = false;
  const mat = (name, to) => row(page, name).locator('[data-role="player-pick"]').selectOption(to);
  const asks = async () => {
    page.dialogs.length = 0;
    await page.click('#record-form button[type=submit]');
    return page.dialogs.map((x) => x.replace('\n\nSave it anyway?', '').split('\n')).flat();
  };
  await record(page, ['Ada', 'Ben', 'Cleo']);
  // The Nomads have no points: last, unless you say so.
  await points(page, 'Ada').fill('40');
  await points(page, 'Ben').fill('20');
  await faction(page, 'Cleo', 'Nomads');
  assert.equal(await points(page, 'Cleo').isVisible(), false);
  assert.deepEqual(await places(page), { Ada: 1, Ben: 2, Cleo: 3 });
  // Rusviet and Industrial: fine with two players, not with one.
  await faction(page, 'Ada', 'Rusviet');
  await mat('Ben', 'Industrial');
  await mat('Ada', 'Industrial');
  assert.deepEqual(await asks(), ['Ada is noted as Rusviet and Industrial (player mat), but those can’t go together.']);
  await mat('Ada', 'Patriotic');
  assert.equal(await link(page, 'Ada').isVisible(), false, 'no uprising with that mat');
  await faction(page, 'Ben', 'Crimea');
  await link(page, 'Ben').click();
  await pick(page, 'Ben', 'Black');
  assert.deepEqual(await asks(), ['Ben went for Uprising (Black) and is noted as Crimea, but those can’t go together.']);
  await pick(page, 'Ben', 'Red');
  assert.deepEqual(await places(page), { Ada: 1, Ben: 2, Cleo: 2 }, 'both without points');
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [1, 40, null], Ben: [2, null, { way: 'Uprising', picks: ['Red'] }], Cleo: [2, null, null] });
  // And back in the form: the same.
  await go(page, '#mygames');
  await page.locator('.pf-game summary').first().click();
  await page.locator('[data-action="edit-result"]:visible').first().click();
  await page.waitForSelector('#record-form');
  assert.deepEqual(await places(page), { Ada: 1, Ben: 2, Cleo: 2 });
  assert.equal(flat(await page.locator('#points-note').innerText()), '', 'nothing by hand');
  // Peaks requires one of two factions, and a mat.
  const onPeaks = async (house, its) => {
    await go(page, '#record');
    await page.selectOption('#record-game', { label: 'Root' });
    await playing(page, ['Ada', 'Ben']);
    await setupPick(page, 'Peaks');
    await points(page, 'Ada').fill('40');
    await points(page, 'Ben').fill('20');
    await faction(page, 'Ben', house);
    await mat('Ben', its);
    return asks();
  };
  assert.deepEqual(await onPeaks('Saxony', 'Industrial'), ['Peaks is in play, but nobody is noted as Crimea or Rusviet.', 'Peaks is in play, but nobody is noted as Patriotic (player mat).']);
  assert.deepEqual(await onPeaks('Crimea', 'Industrial'), ['Peaks is in play, but nobody is noted as Patriotic (player mat).']);
  await mat('Ben', 'Patriotic');
  await save(page);
  assert.deepEqual(page.dialogs.length, 1, 'then it adds up');
  // On the Steppe there are no points at all: places, by hand.
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Root' });
  await playing(page, ['Ada', 'Ben', 'Cleo']);
  await setupPick(page, 'Steppe');
  assert.equal(await page.locator('#place-grid .points-in:visible').count(), 0);
  assert.equal(await status(page), 'Pick a place for Ada, Ben & Cleo.');
  // Everyone for an uprising: nobody has won yet.
  await record(page, ['Ada', 'Ben', 'Cleo']);
  for (const name of ['Ada', 'Ben', 'Cleo']) {
    await faction(page, name, '');
    await mat(name, '');
    await link(page, name).click();
    await pick(page, name, 'Red');
  }
  assert.deepEqual(await places(page), { Ada: 0, Ben: 0, Cleo: 0 });
  assert.equal(await status(page), 'Pick a place for Ada, Ben & Cleo.');
  await tapPlace(page, 'Ben', 1);
  assert.deepEqual(await places(page), { Ada: 2, Ben: 1, Cleo: 2 });
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

/** In a game played in teams: a team's row, and the form of the game it's about. */
const teamRow = (page, team) => page.locator(`.team-row[data-team="${team}"]`);
const teamAsks = (page) => page.locator('.team-row').evaluateAll((rows) => Object.fromEntries(rows.map((el) => [el.dataset.team, el.querySelector('.aim-link').hidden ? '' : el.querySelector('.aim-link').textContent])));
const editWing = async (page, fill) => {
  await go(page, '#mylibrary');
  await (await gamePage(page, 'g-wing')).locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-page:not([hidden])');
  await fill();
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
};
const wingSetup = async () => (await db.query(`select setup, sides from public.games where id = 'g-wing'`)).rows[0];

test('in teams: points for both sides, and a way to win for each of its own; asked in the team’s row, shown, counted and edited', async () => {
  const page = await open('?db=test#mylibrary');
  await editWing(page, async () => {
    await answer(page, 'In teams');
    for (const team of ['Shadow', 'Free Peoples']) {
      await fillNew(page.locator('#team-new'), team);
      await page.keyboard.press('Enter');
    }
    await wonOn(page, 'Most points');
    for (const [i, [way, team]] of [['Ring victory', 'Free Peoples'], ['Corruption', 'Shadow']].entries()) {
      await fillNew(page.locator('#way-new'), way);
      await page.keyboard.press('Enter');
      const panel = await wayPanel(page, i);
      assert.equal(await panel.locator('[data-action="way-joins"]').isVisible(), false, 'a team joins nobody');
      await panel.locator('[data-action="row-restriction"]').click();
      await panel.locator('.restriction-that').selectOption({ label: `${team} (team)` });
      assert.deepEqual(await restrictions(panel), [`requires ${team} (team)`], 'whose it is, for a start');
    }
    // Looked at the other answers, and back: still there.
    await answer(page, 'Everyone for themselves');
    assert.doesNotMatch(await (await wayPanel(page, 0)).locator('.restriction-that').evaluate((el) => [...el.options].filter((x) => !x.selected).map((x) => x.textContent).join()), /team/);
    await answer(page, 'In teams');
    assert.equal(await overflow(page), 0);
  });
  const needs = (way, team) => entry('needs', [way, team], [way, 'Teams']);
  assert.deepEqual(await wingSetup(), { sides: ['Shadow', 'Free Peoples'], setup: [{ label: 'Ring victory', options: [], win: {} }, { label: 'Corruption', options: [], win: {} }, needs('Ring victory', 'Free Peoples'), needs('Corruption', 'Shadow')] });

  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Wingspan' });
  await playing(page, ['Ada', 'Ben', 'Cleo']);
  for (const [name, team] of [['Ada', 'Free Peoples'], ['Ben', 'Shadow'], ['Cleo', 'Free Peoples']]) await tapPlace(page, name, team);
  assert.equal(await page.locator('#place-grid .aim-link:visible').count(), 0, 'it’s the team’s, not each player’s');
  assert.deepEqual(await teamAsks(page), { Shadow: 'Not on points?', 'Free Peoples': 'Not on points?' });
  await teamRow(page, 'Shadow').locator('.points-in').fill('6');
  await teamRow(page, 'Free Peoples').locator('.points-in').fill('2');
  assert.equal(await status(page), 'The win goes to Shadow: Ben!');
  // One tap: what it was, and that they won.
  await teamRow(page, 'Free Peoples').locator('.aim-link').click();
  assert.equal(flat(await teamRow(page, 'Free Peoples').locator('.aim-slot').innerText()).toLowerCase(), 'ring victory', 'the only one of theirs');
  assert.equal(await status(page), 'The win goes to Free Peoples: Ada & Cleo!');
  assert.equal(await teamRow(page, 'Free Peoples').locator('.points-in').inputValue(), '2', 'their points stay');
  await teamRow(page, 'Free Peoples').locator('.aim-link').click();
  assert.equal(await status(page), 'The win goes to Shadow: Ben!', 'after all: by the points again');
  // Or the other way round: who won, and it asks how.
  await teamRow(page, 'Shadow').locator('.win-opt').click();
  await teamRow(page, 'Free Peoples').locator('.win-opt').click();
  assert.match(flat(await page.locator('#points-note').innerText()), /How did Free Peoples win\? Ring victory/i);
  await page.locator('#points-note button', { hasText: 'Ring victory' }).click();
  assert.equal(flat(await page.locator('#points-note').innerText()), '');
  assert.equal(await overflow(page), 0);
  await save(page);
  const ring = { way: 'Ring victory' };
  assert.deepEqual((await latest()).results, { Ada: [1, 2, ring], Ben: [2, 6, null], Cleo: [1, 2, ring] });

  await go(page, '#stats/g-wing');
  const table = page.locator('.role-stats', { hasText: 'By way to win' });
  await table.locator('summary').click();
  const before = await table.locator('tr').evaluateAll((trs) => trs.map((tr) => [...tr.cells].map((c) => c.textContent).join(' ')));
  assert.equal(before.at(-1), 'Ring victory 1 1', 'a team’s counts once');
  await page.locator('.pf-games details summary').first().click();
  assert.match(flat(await page.locator('.pf-games .team-list').first().innerText()), /Free Peoples .*Ada.* Cleo Ring victory · 2 points/);
  // Editing: as it was. And then it was the Shadow, by its own.
  await page.locator('.pf-game-more [data-action="edit-result"]').first().click();
  await page.waitForSelector('#record-form');
  assert.deepEqual([await status(page), await teamAsks(page)], ['The win goes to Free Peoples: Ada & Cleo!', { Shadow: 'Not on points?', 'Free Peoples': 'On points after all' }]);
  await teamRow(page, 'Free Peoples').locator('.aim-link').click();
  await teamRow(page, 'Shadow').locator('.aim-link').click();
  await save(page);
  assert.deepEqual((await latest()).results, { Ada: [2, 2, null], Ben: [1, 6, { way: 'Corruption' }], Cleo: [2, 2, null] });
  // Another name for a team: its way to win goes along.
  await editWing(page, () => page.locator('#team-list input').first().fill('The Shadow'));
  assert.deepEqual((await wingSetup()).setup.at(-1), needs('Corruption', 'The Shadow'));
  // Not in teams after all: then nothing about them is kept.
  await editWing(page, () => answer(page, 'Everyone for themselves'));
  assert.deepEqual((await wingSetup()).setup.map((c) => c.label), ['Ring victory', 'Corruption']);
  assert.deepEqual([...page.errors, ...page.dialogs], []);
});

test('in teams, more than two: a way that excludes points comes last unless it worked; what a faction or a team requires', async () => {
  const setup = [
    { label: 'Dominance', options: [], win: {} },
    { label: 'Coalition', options: [], win: { shares: true } },
    noPoints('Dominance'),
    entry('needs', ['Dominance', 'Wolves'], ['Dominance', '']),
  ];
  await db.query(`update public.games set team_size = 2, scores_points = true, roles = '{Wolves,Bears}', setup = $1 where id = 'g-wing'`, [JSON.stringify(setup)]);
  const page = await open('?db=test#record');
  await page.selectOption('#record-game', { label: 'Wingspan' });
  await playing(page, ['Ada', 'Ben', 'Cleo', 'Dev']);
  await page.locator('#team-count label', { hasText: '3' }).click();
  for (const [name, team] of [['Ada', 'A'], ['Ben', 'B'], ['Cleo', 'C'], ['Dev', 'A']]) await tapPlace(page, name, team);
  await faction(page, 'Ada', 'Bears');
  await faction(page, 'Dev', 'Wolves');
  await faction(page, 'Ben', 'Bears');
  const chips = (team) => teamRow(page, team).locator('.aim-slot .owner-opt').allTextContents();
  await teamRow(page, 'B').locator('.aim-link').click();
  assert.match(flat(await teamRow(page, 'B').locator('.aim-slot').innerText()), /^coalition$/i, 'no Wolves in it, so only that, and with nobody');
  await teamRow(page, 'B').locator('.aim-link').click();
  await teamRow(page, 'A').locator('.aim-link').click();
  assert.deepEqual(await chips('A'), ['Dominance', 'Coalition'], 'one of them is');
  await teamRow(page, 'A').locator('.aim-slot .owner-opt', { hasText: 'Dominance' }).click();
  assert.equal(await teamRow(page, 'A').locator('.points-in').isVisible(), false);
  await teamRow(page, 'B').locator('.points-in').fill('10');
  await teamRow(page, 'C').locator('.points-in').fill('20');
  const teamPlaces = () => page.locator('.team-row').evaluateAll((rows) => rows.map((el) => Number(el.querySelector('.place-opt input:checked')?.value ?? 0)));
  assert.deepEqual(await teamPlaces(), [3, 2, 1], 'last');
  await teamRow(page, 'A').locator('label.place-opt').first().click();
  assert.deepEqual(await teamPlaces(), [1, 3, 2], 'it worked');
  assert.equal(await overflow(page), 0);
  await save(page);
  const dominance = { way: 'Dominance' };
  assert.deepEqual((await latest()).results, { Ada: [1, null, dominance], Ben: [3, 10, null], Cleo: [2, 20, null], Dev: [1, null, dominance] });
  // A faction that's only for one of the teams: saving asks.
  await db.query(`update public.games set sides = '{Shadow,Free Peoples}', setup = $1 where id = 'g-wing'`, [JSON.stringify([entry('needs', ['Wolves', 'Shadow'], ['', 'Teams']), entry('apart', ['Bears', 'Shadow'], ['', 'Teams'])])]);
  await page.reload();
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Wingspan' });
  await playing(page, ['Ada', 'Ben']);
  await tapPlace(page, 'Ada', 'Free Peoples');
  await tapPlace(page, 'Ben', 'Shadow');
  await faction(page, 'Ada', 'Wolves');
  await faction(page, 'Ben', 'Bears');
  await teamRow(page, 'Shadow').locator('.win-opt').click();
  await save(page);
  assert.equal(page.dialogs.at(-1), 'Ben is noted as Bears and is in Shadow, but those can’t go together.\nAda is noted as Wolves, but isn’t in Shadow.\n\nSave it anyway?');
  assert.deepEqual(page.errors, []);
});
