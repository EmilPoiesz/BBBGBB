// The site on the shared database: adding or changing a game is a page of its own (#game, #game/<id>). Where it goes back to, what
// happens to what you typed, and what it looks like with more room. (Shared setup: helpers/site-db.mjs.)
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { go, overflow, whoPlayed } from '../helpers/site.mjs';
import { db, ada, ben, as } from '../helpers/site-db.mjs';

/** Root is Ada's, with something under most headings. */
beforeEach(async () => {
  await db.value(ada.id, `select public.own_game('g-root')`);
  await db.query(
    `update public.games set role_label = 'Faction', roles = '{Marquise,Eyrie,Vagabond}', scores_points = true, boxes = '[{"id":"xh","name":"Homeland"}]',
     setup = '[{"label":"Map","options":["Autumn","Winter"]},{"label":"Deck","options":["Standard"]},{"label":"Dominance","options":["Fox"],"win":{"noPoints":true}}]' where id = 'g-root'`
  );
});
const shown = (page) => page.evaluate(() => [location.hash, !document.querySelector('#game-page').hidden, !document.querySelector('#view').hidden]);
const title = (page) => page.locator('h1:visible').textContent();
const formShown = (page) => page.waitForSelector('#game-page:not([hidden])');
const formGone = (page) => page.waitForSelector('#game-page', { state: 'hidden' });
const editButton = (page, id = 'g-root') => page.locator(`[data-action="edit-game"][data-id="${id}"]`);
const notes = '#game-form [name="notes"]';
async function open(path) {
  const page = await as(ada, path);
  page.setDefaultTimeout(5000);
  return page;
}

test('Edit opens a page with its own address; Cancel, Back and saving take you back to where you were in the list', async () => {
  const page = await open('?db=test#mylibrary');
  await page.setViewportSize({ width: 390, height: 500 });
  await editButton(page).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const y = await page.evaluate(() => scrollY);
  assert.ok(y > 50, 'somewhere down the list');
  await editButton(page).click();
  assert.deepEqual(await shown(page), ['#game/g-root', true, false], 'instead of the library, not on top of it');
  assert.equal(await page.evaluate(() => scrollY), 0, 'from the top');
  assert.equal(await title(page), 'Edit Root');
  assert.equal(await page.title(), 'Edit Root · BBBGBB');
  assert.equal(await page.locator('#game-back').textContent(), '‹ My games library');
  assert.equal(await overflow(page), 0);
  const saveInView = () => page.locator('#game-save').evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight);
  assert.equal(await saveInView(), true, 'saving is at hand without scrolling');

  await page.click('#game-page [data-action="close-game"]');
  assert.deepEqual(await shown(page), ['#mylibrary', false, true]);
  assert.equal(await page.evaluate(() => scrollY), y);
  // Back in the browser: the same, and not into the form again after it's been closed.
  await editButton(page).click();
  await page.goBack();
  await formGone(page);
  assert.deepEqual([(await shown(page))[0], await page.evaluate(() => scrollY)], ['#mylibrary', y]);
  await editButton(page).click();
  await page.fill(notes, 'The otter is missing');
  await page.click('#game-save');
  await page.waitForSelector('#toast.show:has-text("Root updated.")');
  assert.deepEqual([(await shown(page))[0], await page.evaluate(() => scrollY)], ['#mylibrary', y]);
  assert.match(await page.locator('.lib-card', { has: editButton(page) }).innerText(), /The otter is missing/);
  await page.goBack();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#game-page').isVisible(), false);
  assert.deepEqual([page.dialogs, page.errors], [[], []]);
});

test('leaving with something typed asks first; what’s only been looked at doesn’t', async () => {
  const page = await open('?db=test#mylibrary');
  await editButton(page).click();
  for (const id of ['rules', 'ways', 'roles', 'setup', 'exp', 'scenario', 'family']) await page.click(`#${id}-section > summary`);
  await page.click('.brand');
  await formGone(page);
  assert.deepEqual([await page.evaluate(() => location.hash), page.dialogs], ['#home', []], 'headings opened, nothing changed');

  await go(page, '#mylibrary');
  await editButton(page).click();
  await page.fill(notes, 'Half a sentence');
  page.answer = false;
  await page.click('.brand');
  await page.waitForTimeout(150);
  assert.deepEqual(page.dialogs, ['Leave without saving? What you changed here will be lost.']);
  assert.deepEqual(await shown(page), ['#game/g-root', true, false]);
  assert.equal(await page.inputValue(notes), 'Half a sentence', 'still there');
  await page.goBack(); // home, which was asked about: again
  await page.waitForTimeout(150);
  assert.equal(page.dialogs.length, 2);
  assert.equal(await page.inputValue(notes), 'Half a sentence');
  page.answer = true;
  await page.click('#game-back');
  await formGone(page);
  assert.equal(page.dialogs.length, 3);
  assert.equal(await page.evaluate(() => location.hash), '#mylibrary');
  await editButton(page).click();
  assert.equal(await page.inputValue(notes), '', 'gone');
  await page.click('#game-page [data-action="close-game"]'); // Cancel says so itself: no question
  assert.equal(page.dialogs.length, 3);
  assert.deepEqual(page.errors, []);
});

test('its address works by itself: reloaded, for a game you don’t have, and for one that’s gone', async () => {
  const page = await open('?db=test#game/g-root');
  await formShown(page);
  assert.equal(await title(page), 'Edit Root');
  assert.equal(await page.locator('#game-back').textContent(), '‹ Your page');
  assert.equal(await page.locator('#copy-head').isVisible(), true, 'your copy');
  await page.fill(notes, 'Two cats');
  await page.click('#game-save');
  await formGone(page);
  assert.equal(await page.evaluate(() => location.hash), '#home');
  await go(page, '#game');
  assert.equal(await title(page), 'Add a game');
  await go(page, '#game/g-nothing');
  await page.waitForFunction(() => location.hash === '#mylibrary');
  await formGone(page);
  // Ben can edit it while Cleo, who hasn't joined, has one (anyone looks after hers). With only Ada's left, he can suggest something.
  const his = await as(ben, '?db=test#game/g-root');
  await formShown(his);
  assert.equal(await title(his), 'Edit Root');
  await db.query(`delete from public.copies where game_id = 'g-root' and id in (select copy_id from public.copy_owners where person_id = 'p-cleo')`);
  await his.reload();
  await formShown(his);
  assert.equal(await title(his), 'Suggest a change to Root');
  assert.equal(await his.locator('.copy-part').isVisible(), false);
  const visitor = await as(null, '?db=test#game/g-root');
  assert.equal(await visitor.locator('#game-page').isVisible(), false);
  assert.deepEqual([page.errors, his.errors, visitor.errors], [[], [], []]);
});

test('someone else saving something meanwhile leaves the form alone; it shows once you’re done', async () => {
  const page = await open('?db=test#mylibrary');
  await editButton(page).click();
  await page.fill(notes, 'Typing…');
  await page.locator('#game-title').focus(); // no longer in a field
  await db.query(`update public.games set name = 'Azul (new)' where id = 'g-azul'`);
  const refreshed = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await refreshed();
  await page.waitForTimeout(300);
  assert.deepEqual([await shown(page), await page.inputValue(notes)], [['#game/g-root', true, false], 'Typing…']);
  await page.click('#game-page [data-action="close-game"]');
  await page.locator('.lib-name', { hasText: 'Azul (new)' }).waitFor();
  assert.deepEqual(page.errors, []);
});

test('adding a game while you record one: back to the form with the new game picked, and who played still there', async () => {
  const page = await open('?db=test#record');
  await page.waitForSelector('#record-form');
  await page.click('[data-action="add-game-from-record"]');
  assert.deepEqual(await shown(page), ['#game', true, false]);
  assert.equal(await page.locator('#game-back').textContent(), '‹ Record a game');
  assert.equal(await page.evaluate(() => document.activeElement.name), 'name', 'starting with its name');
  await page.fill('#game-form [name="name"]', 'Heat');
  await page.click('#game-save');
  await formGone(page);
  assert.equal(await page.evaluate(() => location.hash), '#record');
  assert.equal(await page.locator('#record-game option:checked').textContent(), 'Heat');
  assert.ok((await whoPlayed(page)).length > 0);
  assert.equal(Number((await db.query(`select count(*) n from public.copies c join public.games g on g.id = c.game_id where g.name = 'Heat'`)).rows[0].n), 1, 'in Ada’s library');
  assert.deepEqual([page.dialogs, page.errors], [[], []]);
});

test('a card for each part, one below the other; with room for it what’s filled in is open; on a phone the headings say what’s there', async () => {
  const page = await open('?db=test#mylibrary');
  const openOnes = () => page.locator('.plus-section[open]').evaluateAll((els) => els.map((el) => el.id.replace('-section', '')));
  await editButton(page).click();
  assert.deepEqual(await openOnes(), []);
  assert.deepEqual(await page.locator('.sum-count').evaluateAll((els) => els.map((el) => el.textContent).filter(Boolean)), [' · 1 way', ' · 3 factions', ' · 2 choices', ' · 2']);
  await page.click('#game-page [data-action="close-game"]');
  for (const width of [900, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await editButton(page).click();
    assert.deepEqual(await openOnes(), ['ways', 'roles', 'setup', 'exp']);
    const cards = await page.locator('#game-form > .form-part').evaluateAll((els) => els.map((el) => ({ title: el.querySelector('h2').firstChild.textContent.trim(), ...el.getBoundingClientRect().toJSON() })));
    assert.deepEqual(cards.map((c) => c.title), ['The game', 'How it’s played and won', 'Setting up a game', 'Expansions', 'This copy']);
    const wide = (await page.locator('#game-form').boundingBox()).width;
    for (const [i, c] of cards.entries()) assert.ok(Math.abs(c.width - wide) < 1 && (!i || c.top > cards[i - 1].bottom), `${c.title}: all of the width, under the one before`);
    const [name, picture] = await Promise.all(['.part-game [name="name"]', '.part-game .own-pic'].map((s) => page.locator(s).boundingBox()));
    assert.ok(picture.x > name.x + name.width, 'the picture beside the name');
    assert.equal(await overflow(page), 0);
    await page.click('#game-page [data-action="close-game"]');
  }
  assert.deepEqual([page.dialogs, page.errors], [[], []]);
});
