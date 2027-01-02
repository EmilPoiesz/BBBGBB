// The site on the shared database (?db=test), answered by a local database: expansions you own by themselves. Each one you have is a copy of
// its own, with a page of its own, with or without the game; and the rest of a family, in grey. (What an expansion adds: db-expansions.test.mjs.)
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { db, ada, ben, as, givePictures } from '../helpers/site-db.mjs';
import { boxesThere, gamePage, go, haveBox, openCopy, overflow, playing, saveCopy, toast } from '../helpers/site.mjs';

const WOODS = [
  { id: 'xr', name: 'Riverfolk', roles: ['Lizards'], players: 6 },
  { id: 'xh', name: 'Homeland', roles: ['Frogs'], setup: { Map: ['Marsh'] } },
  { id: 'xm', name: 'Landmarks', type: 'Extras' },
];
/** Woods is Ada's, with Riverfolk; Ben has nothing of it. */
beforeEach(async () => {
  await db.query(`insert into public.games (id, name, min_players, max_players, role_label, roles, setup, boxes) values ('g-w', 'Woods', 2, 4, 'Faction', '{Cats,Birds,Lizards,Frogs}', $1, $2)`, [
    JSON.stringify([{ label: 'Map', options: ['Autumn', 'Winter', 'Marsh'] }]), JSON.stringify(WOODS)]);
  await db.value(ada.id, `select public.own_game('g-w')`);
  await db.giveBoxes('p-ada', 'g-w', ['Riverfolk']);
});
async function open(who, path) {
  const page = await as(who, `?db=test${path}`);
  page.setDefaultTimeout(5000);
  return page;
}
const hash = (page) => page.evaluate(() => location.hash);
const title = (page) => page.locator('h1:visible').textContent();
const text = async (loc) => (await loc.innerText()).replace(/\s+/g, ' ').trim();
const entry = (page, name) => page.locator('.shelf-game', { has: page.locator('.shelf-name', { hasText: name }) });
/** Who has what of Woods: { game: ['p-ada'], Homeland: ['p-ada+p-ben'] }. */
async function copies(game = 'g-w') {
  const { rows } = await db.query(`select coalesce((select b ->> 'name' from jsonb_array_elements(g.boxes) b where b ->> 'id' = c.box), 'game') as what,
      (select string_agg(o.person_id, '+' order by o.person_id) from public.copy_owners o where o.copy_id = c.id) as whose
    from public.copies c join public.games g on g.id = c.game_id where g.id = $1 order by 2, 1`, [game]);
  const out = {};
  for (const r of rows) (out[r.what] ??= []).push(r.whose);
  return out;
}

test('only an expansion: found by its name; the game is there in grey, with just that one yours; a page of its own; and off again', async () => {
  const page = await open(ben, '#mylibrary');
  await page.click('[data-action="add-game"]');
  await page.locator('#game-form [name="name"]').pressSequentially('homel');
  await page.waitForSelector('.gf-row [data-box]');
  assert.deepEqual(await page.locator('.gf-row').evaluateAll((els) => els.map((el) => el.innerText.replace(/\s+/g, ' ').trim())), ['H Homeland Expansion for Woods I have it'], 'the game isn’t called that');
  await page.click('.gf-row [data-box]');
  await page.waitForSelector('.lib-page');
  assert.equal(await toast(page), 'Homeland is in your library now.');
  assert.deepEqual([await hash(page), await title(page), await copies()], ['#mylibrary/g-w', 'Woods', { game: ['p-ada'], Homeland: ['p-ben'], Riverfolk: ['p-ada'] }]);
  const card = await gamePage(page, 'g-w');
  assert.match(await card.getAttribute('class'), /not-had/);
  assert.deepEqual(await boxesThere(page), { Expansions: ['Homeland', '+ Riverfolk'], Extras: ['+ Landmarks'] });
  assert.deepEqual(await card.locator('.lib-actions button').allTextContents(), ['I have it', 'How it’s played']);
  assert.equal(await card.locator('.heart').count(), 0);
  // In the list it says so; and it's a game in his library, here and on his page.
  await page.click('#view .back-link');
  assert.equal(await entry(page, 'Woods').locator('.shelf-fact').textContent(), 'Only Homeland');
  // Its own page: what it brings to have pictures of, who shares it, notes.
  await openCopy(page, 'g-w', 'Homeland');
  assert.deepEqual([await hash(page), await title(page), await page.title()], ['#copy/g-w/xh', 'My copy of Homeland', 'My copy of Homeland · BBBGBB']);
  assert.match(await text(page.locator('#copy-facts')), /^Expansion for Woods · What it adds ›$/);
  assert.equal(await page.locator('#color-field').isVisible(), false, 'it’s in its own colour everywhere');
  assert.equal(await page.locator('#copy-remove-boxes').isVisible(), false);
  await page.reload();
  await page.waitForSelector('#copy-page:not([hidden])');
  assert.equal(await title(page), 'My copy of Homeland', 'an address of its own');
  await go(page, '#mylibrary/g-w');
  await openCopy(page, 'g-w', 'Homeland');
  await page.click('#copy-pictures summary');
  assert.deepEqual(await page.locator('#picture-tiles .tile > span:last-child').allTextContents(), ['Frogs']);
  await page.fill('#copy-form [name="notes"]', 'One card is missing');
  await page.locator('#own-copy label', { hasText: 'Ada' }).click();
  assert.equal(await overflow(page), 0);
  await saveCopy(page);
  assert.equal(await toast(page), 'Your copy of Homeland is saved. Asked Ada to confirm.');
  assert.match(await text(page.locator('#box-panel')), /Owned by Ben One card is missing My copy Change what it adds$/, 'still tapped');
  const asked = (await db.loadAll(ada.id)).requests;
  assert.deepEqual(asked.map((r) => [r.kind, r.box, r.game_name]), [['coown', 'xh', 'Homeland (Woods)']]);
  // Woods itself too, and then not any more: Homeland stays.
  await card.locator('[data-action="have-game"]').click();
  await page.waitForSelector('#toast.show:has-text("Woods is in your library now.")');
  assert.doesNotMatch(await card.getAttribute('class'), /not-had/);
  await openCopy(page, 'g-w');
  assert.equal(await text(page.locator('#copy-remove-boxes')), 'And Homeland');
  await page.click('#copy-remove-boxes');
  await page.click('#copy-remove');
  await page.waitForSelector('.lib-page .not-had');
  assert.equal(page.dialogs.at(-1), 'Remove Woods from your library?');
  assert.deepEqual((await copies()).Homeland, ['p-ben']);
  // The last of it: then the game isn't in his library.
  await openCopy(page, 'g-w', 'Homeland');
  await page.click('#copy-remove');
  await page.waitForSelector('#toast.show:has-text("Homeland is off your library.")');
  await page.waitForSelector('#lib-grid');
  assert.equal(page.dialogs.at(-1), 'Remove Homeland from your library? Your notes for it go too.');
  assert.deepEqual([await hash(page), await entry(page, 'Woods').count(), await copies()], ['#mylibrary', 0, { game: ['p-ada'], Riverfolk: ['p-ada'] }]);
  assert.deepEqual(page.errors, []);
});

test('sharing the game: its expansions as well, or not; each can be shared with someone else; a new one is for everyone who shares the game', async () => {
  const page = await open(ada, '#mylibrary/g-w');
  await haveBox(page, 'g-w', 'Homeland');
  const cleo = page.locator('#own-copy label', { hasText: 'Cleo' });
  const same = page.locator('.same-boxes');
  // Only the game.
  await openCopy(page, 'g-w');
  assert.equal(await text(same), 'The same for its 2 expansions');
  await cleo.click();
  await same.click();
  await saveCopy(page);
  assert.deepEqual(await copies(), { game: ['p-ada+p-cleo'], Homeland: ['p-ada'], Riverfolk: ['p-ada'] });
  await page.locator('.exp-tap[aria-label="Homeland"]').click();
  assert.match(await text(page.locator('#box-panel')), /Owned by Ada/, 'not the same as the game: it says so');
  // It's not the same now, so it isn't ticked; ticked, it is.
  await openCopy(page, 'g-w');
  assert.equal(await same.locator('input').isChecked(), false);
  await same.click();
  await saveCopy(page);
  assert.deepEqual(await copies(), { game: ['p-ada+p-cleo'], Homeland: ['p-ada+p-cleo'], Riverfolk: ['p-ada+p-cleo'] });
  assert.doesNotMatch(await text(page.locator('#box-panel')), /wned by/);
  // One of them only hers again.
  await openCopy(page, 'g-w', 'Homeland');
  assert.equal(await same.count(), 0);
  await cleo.click();
  await saveCopy(page);
  assert.deepEqual(await copies(), { game: ['p-ada+p-cleo'], Homeland: ['p-ada'], Riverfolk: ['p-ada+p-cleo'] });
  // A new one.
  await haveBox(page, 'g-w', 'Landmarks');
  assert.deepEqual((await copies()).Landmarks, ['p-ada+p-cleo']);
  // Off, with all of it: what she shared stays with Cleo.
  await openCopy(page, 'g-w');
  assert.equal(await text(page.locator('#copy-remove-boxes')), 'And its 3 expansions');
  await page.click('#copy-remove');
  await page.waitForSelector('#toast.show:has-text("Woods and its 3 expansions are off your library.")');
  assert.equal(page.dialogs.at(-1), 'Remove Woods and its 3 expansions from your library? Cleo keeps what’s shared.');
  assert.deepEqual(await copies(), { game: ['p-cleo'], Landmarks: ['p-cleo'], Riverfolk: ['p-cleo'] });
  assert.deepEqual([await overflow(page), ...page.errors], [0]);
});

test('a friend’s expansion: ask to share just that one; they say yes on Updates', async () => {
  const page = await open(ben, '#library/p-ada/g-w');
  await page.waitForSelector('.lib-page');
  await page.evaluate(() => (window.prompt = () => 'Shall we?'));
  await page.locator('.lib-page [data-action="ask-share"]').click();
  await page.waitForSelector('#toast.show:has-text("Asked Ada to share")');
  const hers = await open(ada, '#updates');
  await hers.waitForSelector('.pf-request');
  assert.match(await text(hers.locator('.pf-request').first()), /Ben[\s\S]*Woods and Riverfolk/, 'the game, with what she has for it');
  await hers.locator('.pf-request [data-action="request-yes"]').first().click();
  await hers.waitForFunction(() => !document.querySelector('.pf-request'));
  assert.deepEqual(await copies(), { game: ['p-ada+p-ben'], Riverfolk: ['p-ada+p-ben'] });
  // One she has by herself: in its panel.
  await haveBox(hers, 'g-w', 'Landmarks');
  await db.query(`delete from public.requests`);
  await page.reload();
  await page.waitForSelector('.lib-page');
  await page.locator('.exp-tap[aria-label="Landmarks"]').click();
  await page.evaluate(() => (window.prompt = () => ''));
  await page.locator('#box-panel [data-action="ask-share"]').click();
  await page.waitForSelector('#toast.show:has-text("Asked Ada to share Landmarks.")');
  await page.waitForSelector('#box-panel :text("Asked")');
  assert.deepEqual((await db.loadAll(ada.id)).requests.map((r) => [r.kind, r.box, r.game_name]), [['share', 'xm', 'Landmarks (Woods)']]);
  assert.deepEqual([...page.errors, ...hers.errors], []);
});

test('the rest of a family is there in grey, after yours: I have it; only in your own library, and only what your friends have', async () => {
  const add = async (id, name, who) => {
    await db.query(`insert into public.games (id, name, family) values ($1, $2, 'Woods')`, [id, name]);
    if (who) await db.value(who.id, 'select public.own_game($1)', [id]);
  };
  await add('g-w2', 'Woods: the Second Edition', ben);
  await add('g-w3', 'Woods for Two', null); // nobody's
  const page = await open(ada, '#mylibrary');
  await page.waitForSelector('.shelf-game, .lib-page');
  assert.deepEqual(await entry(page, 'Woods').locator('.shelf-fact').allTextContents(), ['2–6 players', '1 expansion'], 'one game here');
  await entry(page, 'Woods').click();
  await page.waitForSelector('.lib-page');
  const there = () => page.locator('.lib-page .lib-card').evaluateAll((els) => els.map((el) => `${el.matches('.not-had') ? '+ ' : ''}${el.querySelector('.lib-name')?.textContent ?? 'alone'}`));
  const all = await there();
  assert.deepEqual([all[0], all.includes('+ Woods: the Second Edition')], ['Woods', true]);
  const second = await gamePage(page, 'g-w2');
  assert.match(await text(second), /Owned by Ben Ask to share I have it How it’s played/);
  await second.locator('[data-action="have-game"]').click();
  await page.waitForSelector('#toast.show:has-text("Woods: the Second Edition is in your library now.")');
  assert.ok((await there()).includes('Woods: the Second Edition'));
  assert.deepEqual(await copies('g-w2'), { game: ['p-ada', 'p-ben'] }, 'a copy of her own');
  assert.equal(await overflow(page), 0);
  // In Ben's library just his.
  await go(page, '#library/p-ben/g-w2');
  await page.waitForSelector('.lib-page');
  assert.deepEqual([await there(), await title(page)], [['alone'], 'Woods: the Second Edition']);
  assert.deepEqual(page.errors, []);
});

test('who brings what: on game night, and when you record one; also an expansion from someone without the game', async () => {
  await db.giveBoxes('p-ben', 'g-w', ['Homeland']);
  const page = await open(ada, '#tonight');
  await page.waitForSelector('.tn-who');
  if (await page.locator('[data-action="tonight-none"]').count()) await page.click('[data-action="tonight-none"]');
  const pick = (who) => page.locator('.tn-who label.owner-opt', { hasText: who }).locator('input').check();
  const card = page.locator('.tn-card', { hasText: 'Woods' }).first();
  for (const who of ['Ada', 'Cleo']) await pick(who);
  assert.match(await text(card), /Brought by Ada(?! ·)/i);
  await pick('Ben');
  assert.match(await text(card), /Brought by Ada · Homeland by Ben/i);
  // Recording: what Homeland adds is there once Ben plays.
  await go(page, '#record');
  await page.waitForSelector('#record-form');
  await page.selectOption('#record-game', 'g-w');
  const factions = () => page.locator('#place-grid [data-role="player-role"]').first().locator('option').evaluateAll((els) => els.map((el) => el.value).filter(Boolean));
  await playing(page, ['Ada', 'Cleo']);
  assert.deepEqual(await factions(), ['Cats', 'Birds', 'Lizards']);
  await playing(page, ['Ada', 'Ben']);
  assert.deepEqual(await factions(), ['Cats', 'Birds', 'Lizards', 'Frogs']);
  // Ben alone with his expansion: nobody brings the game.
  await go(page, '#tonight');
  await page.click('[data-action="tonight-none"]');
  await pick('Ben');
  await pick('Cleo');
  assert.doesNotMatch(await page.locator('#view').innerText(), /Brought by[^\n]*Homeland/i);
  assert.deepEqual([await overflow(page), ...page.errors], [0]);
});

test('one expansion taken off with what’s on it: it says what goes, and who’s told', async () => {
  await db.query(`insert into public.copy_owners (copy_id, person_id) select id, 'p-ben' from public.copies where game_id = 'g-w' and box = 'xr'`);
  await givePictures(ada, 'g-w', { 'name:Lizards': 'data:image/png;base64,iVBORw0KGgo=' });
  const page = await open(ada, '#mylibrary/g-w');
  await openCopy(page, 'g-w', 'Riverfolk');
  await page.click('#copy-remove');
  await page.waitForSelector('#toast.show:has-text("Riverfolk is off your library. Ben gets a note.")');
  assert.equal(page.dialogs.at(-1), 'Remove Riverfolk from your library? Ben gets a note and chooses whether to keep it.', 'the pictures stay with him');
  assert.deepEqual(await boxesThere(page), { Expansions: ['+ Riverfolk', '+ Homeland'], Extras: ['+ Landmarks'] });
  const his = await open(ben, '#updates');
  await his.waitForSelector('.pf-request');
  assert.match(await text(his.locator('.pf-request')), /Ada removed Riverfolk \(Woods\) from their games library/);
  assert.deepEqual([...page.errors, ...his.errors], []);
});

test('the site on a database from before this: no expansions of anyone’s, and everything else works', async () => {
  await db.exec(`alter function public.load_all() rename to load_all_now;
    create function public.load_all() returns jsonb language sql stable set search_path = '' as $$ select public.load_all_now() - 'box_copies' $$;
    grant execute on function public.load_all() to anon, authenticated;`);
  const page = await open(ada, '#mylibrary/g-w');
  assert.deepEqual(await boxesThere(page), { Expansions: ['+ Riverfolk', '+ Homeland'], Extras: ['+ Landmarks'] });
  await openCopy(page, 'g-w');
  await page.fill('#copy-form [name="notes"]', 'Sleeved');
  await saveCopy(page);
  assert.equal(await toast(page), 'Your copy of Woods is saved.');
  assert.deepEqual(await copies(), { game: ['p-ada'], Riverfolk: ['p-ada'] }, 'nothing lost');
  assert.deepEqual(page.errors, []);
});
