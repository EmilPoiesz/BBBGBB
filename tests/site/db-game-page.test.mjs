// The site on the shared database: how a game is played is a page of its own (#game/<id>, or #game to add one), and so is your copy of it
// (#copy/<id>). Where they go back to, what happens to what you typed, and what they look like with more room. (Shared setup: helpers/site-db.mjs.)
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { ada, as, ben, db } from '../helpers/site-db.mjs';
import { boxesThere, fillNew, gamePage, go, haveBox, newGame, openCopy, overflow, saveCopy, settled, toast, whoPlayed } from '../helpers/site.mjs';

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
const maxPlayers = '#game-form [name="maxPlayers"]';
const notes = '#copy-form [name="notes"]';
/** Take Ada's copy of a game away. */
const notAdas = (game) =>
  db.query(`delete from public.copies where game_id = $1 and id in (select copy_id from public.copy_owners where person_id = 'p-ada')`, [game]);
async function open(path) {
  const page = await as(ada, path);
  page.setDefaultTimeout(5000);
  return page;
}

test('How it’s played opens a page with its own address; Cancel, Back and saving take you back to where you were', async () => {
  const page = await open('?db=test#mylibrary/g-root');
  await page.setViewportSize({ width: 390, height: 500 });
  await editButton(page).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const y = await page.evaluate(() => scrollY);
  assert.ok(y > 50, 'somewhere down its page in the library');
  await editButton(page).click();
  assert.deepEqual(await shown(page), ['#game/g-root', true, false], 'instead of the library, not on top of it');
  assert.equal(await page.evaluate(() => scrollY), 0, 'from the top');
  assert.equal(await title(page), 'Root');
  assert.equal(await page.title(), 'Root · BBBGBB');
  assert.equal(await page.locator('#game-note').textContent(), 'How it’s played, the same for everyone who has it. My copy ›');
  assert.equal(await page.locator('#game-back').textContent(), '‹ Root');
  assert.equal(await overflow(page), 0);
  const saveInView = () => page.locator('#game-save').evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight);
  assert.equal(await saveInView(), true, 'saving is at hand without scrolling');

  await page.click('#game-page [data-action="close-form"]');
  assert.deepEqual(await shown(page), ['#mylibrary/g-root', false, true]);
  assert.equal(await page.evaluate(() => scrollY), y);
  // Back in the browser: the same, and not into the form again after it's been closed.
  await editButton(page).click();
  await page.goBack();
  await formGone(page);
  assert.deepEqual([(await shown(page))[0], await page.evaluate(() => scrollY)], ['#mylibrary/g-root', y]);
  const copies = async () => (await db.query(`select id, box, notes, color from public.copies where game_id = 'g-root' order by id`)).rows;
  const were = await copies();
  await editButton(page).click();
  await page.fill('#game-form [name="playTime"]', '95'); // it had none
  await page.click('#game-save');
  await page.waitForSelector('#toast.show:has-text("Root updated.")');
  assert.deepEqual(await copies(), were, 'nothing about anyone’s copy');
  assert.deepEqual([(await shown(page))[0], await page.evaluate(() => scrollY)], ['#mylibrary/g-root', y]);
  assert.match(await page.locator('.lib-card').innerText(), /~95 min/);
  await page.goBack();
  await settled(page);
  assert.equal(await page.locator('#game-page').isVisible(), false);
  assert.deepEqual([page.dialogs, page.errors], [[], []]);
});

test('leaving with something typed asks first; what’s only been looked at doesn’t', async () => {
  const page = await open('?db=test#mylibrary/g-root');
  await editButton(page).click();
  for (const id of ['roles', 'setup', 'exp', 'family']) await page.click(`#${id}-section > summary`);
  await page.click('.brand');
  await formGone(page);
  assert.deepEqual([await page.evaluate(() => location.hash), page.dialogs], ['#home', []], 'headings opened, nothing changed');

  await go(page, '#mylibrary/g-root');
  await openCopy(page, 'g-root');
  await page.click('#copy-pictures summary');
  await page.click('#image-preview');
  await page.click('.brand');
  await page.waitForSelector('#copy-page', { state: 'hidden' });
  assert.deepEqual(page.dialogs, [], 'the same for your copy');

  for (const [view, open, field] of [['game', () => editButton(page).click(), maxPlayers], ['copy', () => openCopy(page, 'g-root'), notes]]) {
    page.dialogs.length = 0;
    await go(page, '#mylibrary/g-root');
    await open();
    const was = await page.inputValue(field);
    await page.fill(field, '5');
    page.answer = false;
    await page.click('.brand');
    await settled(page);
    assert.deepEqual(page.dialogs, ['Leave without saving? What you changed here will be lost.']);
    assert.equal(await page.evaluate(() => location.hash), `#${view}/g-root`);
    assert.equal(await page.inputValue(field), '5', 'still there');
    await page.goBack(); // home, which was asked about: again
    await settled(page);
    assert.equal(page.dialogs.length, 2);
    assert.equal(await page.inputValue(field), '5');
    page.answer = true;
    await page.click(`#${view}-back`);
    await page.waitForSelector(`#${view}-page`, { state: 'hidden' });
    assert.equal(page.dialogs.length, 3);
    assert.equal(await page.evaluate(() => location.hash), '#mylibrary/g-root');
    await open();
    assert.equal(await page.inputValue(field), was, 'gone');
    await page.click(`#${view}-page [data-action="close-form"]`); // Cancel says so itself: no question
    assert.equal(page.dialogs.length, 3);
  }
  assert.deepEqual(page.errors, []);
});

test('their addresses work by themselves: reloaded, for a game you don’t have, and for one that’s gone', async () => {
  const page = await open('?db=test#game/g-root');
  await formShown(page);
  assert.equal(await title(page), 'Root');
  assert.equal(await page.locator('#game-back').textContent(), '‹ Your page');
  await page.click('#game-note a');
  await page.waitForSelector('#copy-page:not([hidden])');
  assert.deepEqual([(await shown(page))[0], await title(page), await page.title()], ['#copy/g-root', 'My copy of Root', 'My copy of Root · BBBGBB']);
  await page.reload();
  await page.waitForSelector('#copy-page:not([hidden])');
  await page.fill(notes, 'Two cats');
  await saveCopy(page);
  assert.equal(await toast(page), 'Your copy of Root is saved.');
  assert.equal(await page.evaluate(() => location.hash), '#home');
  await go(page, '#game');
  assert.equal(await title(page), 'Add a game');
  for (const gone of ['#game/g-nothing', '#copy/g-nothing']) {
    await go(page, gone);
    await page.waitForFunction(() => location.hash === '#mylibrary');
    await formGone(page);
    assert.equal(await page.locator('#copy-page').isVisible(), false);
  }
  // Ben can change it while Cleo, who hasn't joined, has one (anyone looks after hers). With only Ada's left, he can suggest something.
  const his = await as(ben, '?db=test#game/g-root');
  await formShown(his);
  assert.equal(await his.locator('#game-note').textContent(), 'How it’s played, the same for everyone who has it. Cleo’s copy ›');
  await db.query(`delete from public.copies where game_id = 'g-root' and id in (select copy_id from public.copy_owners where person_id = 'p-cleo')`);
  await his.reload();
  await formShown(his);
  assert.equal(await his.locator('#game-note').textContent(), 'You don’t have it yourself: what you change goes to a vote among those who do.');
  await go(his, '#copy/g-root');
  await his.waitForFunction(() => location.hash === '#game/g-root');
  await formShown(his);
  assert.equal(await his.locator('#copy-page').isVisible(), false, 'no copy of his to show');
  for (const path of ['game', 'copy']) {
    const visitor = await as(null, `?db=test#${path}/g-root`);
    assert.equal(await visitor.locator('#game-page, #copy-page').evaluateAll((els) => els.some((el) => !el.hidden)), false);
    assert.deepEqual(visitor.errors, []);
  }
  assert.deepEqual([page.errors, his.errors], [[], []]);
});

test('someone else saving something meanwhile leaves the form alone; it shows once you’re done', async () => {
  const page = await open('?db=test#mylibrary');
  await go(page, '#game/g-root');
  await page.fill(maxPlayers, '6');
  await page.locator('#game-title').focus(); // no longer in a field
  await db.query(`update public.games set name = 'Azul (new)' where id = 'g-azul'`);
  const refreshed = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await refreshed();
  await settled(page);
  assert.deepEqual([await shown(page), await page.inputValue(maxPlayers)], [['#game/g-root', true, false], '6']);
  await page.click('#game-page [data-action="close-form"]');
  await page.locator('.shelf-name', { hasText: 'Azul (new)' }).waitFor();
  assert.deepEqual(page.errors, []);
});

test('adding a game while you record one: back to the form with the new game picked, and who played still there', async () => {
  await notAdas('g-wing');
  const page = await open('?db=test#record');
  await page.waitForSelector('#record-form');
  await page.click('[data-action="add-game-from-record"]');
  assert.deepEqual(await shown(page), ['#game', true, false]);
  assert.equal(await page.locator('#game-back').textContent(), '‹ Record a game');
  assert.equal(await page.evaluate(() => document.activeElement.name), 'name', 'starting with its name');
  await newGame(page, 'Heat');
  await page.click('#game-save');
  await formGone(page);
  assert.equal(await page.evaluate(() => location.hash), '#record');
  assert.equal(await page.locator('#record-game option:checked').textContent(), 'Heat');
  assert.ok((await whoPlayed(page)).length > 0);
  assert.equal(Number((await db.query(`select count(*) n from public.copies c join public.games g on g.id = c.game_id where g.name = 'Heat'`)).rows[0].n), 1, 'in Ada’s library');
  // One that's on the site already, the same: you were recording a game, not filling in your copy.
  await go(page, '#record');
  await page.selectOption('#record-game', '');
  await page.click('[data-action="add-game-from-record"]');
  await page.fill('#game-form [name="name"]', 'wing');
  await page.click('#game-found [data-action="own-game"]');
  await formGone(page);
  assert.deepEqual([await page.evaluate(() => location.hash), await page.locator('#record-game option:checked').textContent()], ['#record', 'Wingspan']);
  assert.deepEqual([page.dialogs, page.errors], [[], []]);
});

test('a card for each part, one below the other; with room for it what’s filled in is open; on a phone the headings say what’s there; nothing about who has it', async () => {
  const page = await open('?db=test#mylibrary/g-root');
  const openOnes = () => page.locator('.plus-section[open]').evaluateAll((els) => els.map((el) => el.id.replace('-section', '')));
  await editButton(page).click();
  assert.deepEqual(await openOnes(), []);
  assert.deepEqual(await page.locator('.sum-count').evaluateAll((els) => els.map((el) => el.textContent).filter(Boolean)), [' · 3 factions', ' · 2 choices', ' · 1']);
  await page.click('#game-page [data-action="close-form"]');
  for (const width of [900, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await editButton(page).click();
    assert.deepEqual(await openOnes(), ['roles', 'setup', 'exp']);
    const cards = await page.locator('#game-form > .form-part').evaluateAll((els) => els.filter((el) => el.offsetParent).map((el) => ({ title: el.querySelector('h2').firstChild.textContent.trim(), ...el.getBoundingClientRect().toJSON() })));
    assert.deepEqual(cards.map((c) => c.title), ['The game', 'How it’s played and won', 'Setting up a game', 'Expansions']);
    const wide = (await page.locator('#game-form').boundingBox()).width;
    for (const [i, c] of cards.entries()) assert.ok(Math.abs(c.width - wide) < 1 && (!i || c.top > cards[i - 1].bottom), `${c.title}: all of the width, under the one before`);
    assert.equal(await page.locator('#game-form :is([name="notes"], input[type="file"], .color-field, [name="coowners"]):visible').count(), 0);
    assert.equal(await overflow(page), 0);
    await page.click('#game-page [data-action="close-form"]');
  }
  assert.deepEqual([page.dialogs, page.errors], [[], []]);
});

test('adding one starts with which game: one that’s here goes in your library, and you’re on its page there, to say what you have of it', async () => {
  await db.query(`update public.games set boxes = '[{"id":"xe","name":"European Expansion"},{"id":"xo","name":"Oceania"}]' where id = 'g-wing'`);
  await notAdas('g-wing');
  const page = await open('?db=test#mylibrary');
  await page.waitForSelector('[data-action="add-game"]');
  await page.click('[data-action="add-game"]');
  const fields = () => page.locator('#game-form :is(input, select, textarea):visible').evaluateAll((els) => els.map((el) => el.name));
  assert.deepEqual(await fields(), ['kind', 'kind', 'name'], 'only which');
  assert.equal(await page.locator('#name-label').textContent(), 'Which game?');
  assert.equal(await page.locator('#game-save').isVisible(), false, 'nothing to save yet');
  await page.fill('#game-form [name="name"]', 'wing');
  const row = page.locator('#game-found .gf-row');
  await row.waitFor();
  assert.match(await row.innerText(), /Wingspan[\s\S]*I have it/);
  assert.equal(await page.locator('#game-found [data-action="new-game"]').textContent(), '+ None of these: add a new game called “wing”');
  assert.equal(await overflow(page), 0);
  await row.locator('button').click();
  await page.waitForSelector('.lib-page');
  assert.equal(await toast(page), 'Wingspan is in your library now.');
  assert.deepEqual([await page.evaluate(() => location.hash), await title(page), await page.title()], ['#mylibrary/g-wing', 'Wingspan', 'Wingspan · BBBGBB']);
  assert.deepEqual(await boxesThere(page), { Expansions: ['+ European Expansion', '+ Oceania'] });
  assert.equal(await page.locator('.box-ask').innerText(), 'Which ones do you have?\nDone', 'asked straight away: it’s only just here');
  await haveBox(page, 'g-wing', 'Oceania');
  assert.equal(await toast(page), 'Oceania is in your library now.');
  await openCopy(page, 'g-wing');
  await page.fill(notes, 'Birds');
  await saveCopy(page);
  assert.equal(await page.evaluate(() => location.hash), '#mylibrary/g-wing');
  assert.match(await page.locator('.lib-card').innerText(), /Birds/);
  assert.deepEqual(await boxesThere(page), { Expansions: ['Oceania', '+ European Expansion'] }, 'her notes leave the expansions alone');
  await page.goBack();
  await settled(page);
  assert.equal(await page.locator('#game-page, #copy-page').evaluateAll((els) => els.some((el) => !el.hidden)), false, 'Back doesn’t add it again');

  // Searching for one you have says so, and a new one can't have its name.
  await go(page, '#game');
  await page.fill('#game-form [name="name"]', 'Wingspan');
  await row.waitFor();
  assert.match(await row.innerText(), /In the library/);
  await page.press('#game-form [name="name"]', 'Enter');
  assert.equal(await page.locator('#game-error').textContent(), 'Wingspan is here already: tap it under the name.');
  // Searching is nothing to lose; what you've typed about a new one is.
  await page.click('.brand');
  await formGone(page);
  assert.deepEqual([page.dialogs, page.errors], [[], []]);
});

test('a game that isn’t here yet: how it’s played first, then its page in your library; an expansion added there is the game’s and yours', async () => {
  const page = await open('?db=test#mylibrary');
  await page.waitForSelector('[data-action="add-game"]');
  await page.click('[data-action="add-game"]');
  await page.press('#game-form [name="name"]', 'Enter');
  assert.equal(await page.locator('#game-error').textContent(), 'Type its name first.');
  await newGame(page, 'Nova Luna');
  assert.deepEqual([await page.locator('#name-label').textContent(), await page.inputValue('#game-form [name="name"]')], ['Name', 'Nova Luna']);
  assert.equal(await page.locator('#game-found').isVisible(), false);
  await page.fill(maxPlayers, '4');
  await page.click('#game-save');
  await page.waitForSelector('.lib-page');
  assert.equal(await toast(page), 'Nova Luna added to the library.');
  assert.equal(await title(page), 'Nova Luna');
  const field = page.locator('.lib-boxes .list-new');
  await page.click('.lib-boxes .add-tile');
  assert.equal(await field.evaluate((el) => el === document.activeElement), true, 'straight to typing it');
  await page.locator('h1:visible').click();
  await field.waitFor({ state: 'hidden' }); // nothing typed: a button again
  await fillNew(field, 'Moon Phases');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#toast.show:has-text("Moon Phases is in your library now.")');
  assert.deepEqual(await boxesThere(page), { Expansions: ['Moon Phases'] });
  const { rows } = await db.query(`select g.id, g.boxes from public.games g where g.name = 'Nova Luna'`);
  assert.deepEqual([rows.length, rows[0].boxes.map((b) => b.name), await db.boxesOf('p-ada', rows[0].id)], [1, ['Moon Phases'], ['Moon Phases']]);
  assert.deepEqual(await page.locator('.lib-actions > *').allTextContents(), ['My copy', 'How it’s played']);
  assert.deepEqual([page.dialogs, page.errors], [[], []]);
});

test('editing a game: its lists are kept, folded, each heading saying what’s in it; a problem opens its section', async () => {
  await db.giveBoxes('p-ada', 'g-wing', ['Riverfolk', 'Underworld']);
  await db.query(`update public.games set family = 'Woodland', roles = '{Marquise de Cat,Eyrie,Woodland Alliance}', role_label = 'Faction',
    setup = '[{"label":"Map","options":["Autumn","Winter"]}]'::jsonb where id = 'g-wing'`);
  const page = await as(ada, '?db=test#mylibrary');
  await page.waitForSelector('.shelf-game, .lib-page');
  await (await gamePage(page, 'g-wing')).locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-page:not([hidden])');
  const sections = ['#family-section', '#exp-section', '#roles-section', '#setup-section'];
  for (const sel of sections) assert.equal(await page.locator(sel).getAttribute('open'), null, `${sel}: folded`);
  const counts = await page.locator('#game-form .sum-count').evaluateAll((els) => Object.fromEntries(els.map((el) => [el.dataset.count, el.textContent])));
  assert.deepEqual(counts, { family: ' · Woodland', expansions: ' · 2', roles: ' · 3 factions', setup: ' · 1 choice' });
  // Adding one keeps the count right.
  await page.click('#exp-section summary');
  await fillNew(page.locator('#exp-new'), 'Marauders');
  await page.click('[data-action="add-to-list"][data-list="expansion"]');
  await settled(page);
  assert.equal(await page.locator('#exp-section .sum-count').textContent(), ' · 3');
  // A problem inside a folded section opens it.
  await fillNew(page.locator('#exp-new'), 'Riverfolk'); // typed again…
  await page.click('#exp-section summary'); // …and folded away
  await page.click('#game-form button[type="submit"]');
  await settled(page);
  assert.match(await page.locator('#game-error').textContent(), /Riverfolk/);
  assert.equal(await page.locator('#exp-section').getAttribute('open'), '', 'opened, to fix it');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('editing a game: + opens roles, setup, family and expansions; with nothing there you’re adding the first straight away', async () => {
  const page = await as(ada, '?db=test#mylibrary');
  await page.waitForSelector('.shelf-game, .lib-page');
  const open = async () => {
    await (await gamePage(page, 'g-wing')).locator('[data-action="edit-game"]').click();
    await page.waitForSelector('#game-page:not([hidden])');
  };
  const focused = () => page.evaluate(() => document.activeElement.id || document.activeElement.className || document.activeElement.name);
  await open();
  assert.deepEqual(await page.locator('#game-form .plus-section .plus').evaluateAll((els) => els.map((el) => el.closest('details').id)), ['family-section', 'roles-section', 'setup-section', 'exp-section']);
  await page.click('#roles-section .plus');
  assert.equal(await focused(), 'role-new');
  await page.keyboard.type('Red');
  await page.keyboard.press('Enter');
  await page.click('#setup-section .plus');
  assert.match(await focused(), /setup-label/);
  await page.keyboard.type('Map');
  await fillNew(page.locator('.setup-new'), 'Autumn');
  await page.click('.setup-choice [data-action="add-to-list"]');
  await page.click('#family-section .plus');
  assert.equal(await focused(), 'family');
  assert.equal(await overflow(page), 0);
  await page.click('#family-section .plus');
  assert.equal(await page.locator('#family-section').getAttribute('open'), null, '− closes it again');
  await page.click('#exp-section .plus');
  assert.equal(await focused(), 'exp-new');
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  const saved = (await db.query(`select roles, setup from public.games where id = 'g-wing'`)).rows[0];
  assert.deepEqual(saved, { roles: ['Red'], setup: [{ label: 'Map', options: ['Autumn'] }] });
  // With something there: opened to look at, and no keyboard popping up; and an empty choice left behind isn't saved.
  await open();
  await page.click('#roles-section .plus');
  assert.notEqual(await focused(), 'role-new');
  await page.focus('#setup-section summary');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('.setup-choice').count(), 1);
  assert.deepEqual(page.errors, []);
});
