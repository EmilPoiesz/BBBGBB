// The site on the shared database: your games library and your friends'. Favorites, adding a game and taking one off, sharing a
// box, suggesting a game to a friend, and the two of you head to head.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ada, adminVotesToo, as, ben, db } from '../helpers/site-db.mjs';
import { gamePage, go, newGame, openCopy, overflow, saveCopy, settled, shelf, toast, toList } from '../helpers/site.mjs';

test('My games library: the board games you own, most played first, and the card games you know', async () => {
  // Three games of Wingspan, so most played (Wingspan 3, Azul 2) differs from A–Z, and one of the card game Amerikaner.
  for (const [id, game, date] of [['r-w1', 'g-wing', '2026-12-21'], ['r-w2', 'g-wing', '2026-12-22'], ['r-w3', 'g-wing', '2026-12-23'], ['r-am', 'g-cards', '2026-12-24']]) {
    await db.query(`insert into public.plays (id, group_id, game_id, date) values ($1, 'grp-bbbgbb', $2, $3)`, [id, game, date]);
    await db.query(`insert into public.results (play_id, person_id, rank) values ($1, 'p-ada', 1), ($1, 'p-dev', 2)`, [id]);
  }
  const page = await as(ada, '?db=test#home');
  await page.click('.pf-library-all');
  await settled(page);
  assert.equal(await page.evaluate(() => location.hash), '#mylibrary');
  assert.equal(await page.locator('h1:visible').textContent(), 'My games library');
  assert.equal(await page.locator('#lib-sort').inputValue(), 'favorites', 'favorites first, then most played');
  const listed = (p = page) => p.locator('.shelf-name').allTextContents();
  assert.deepEqual(await listed(), ['Wingspan', 'Azul', 'Amerikaner'], 'the games she owns, and the card game she knows: she played it');
  assert.equal(await page.locator('#lib-search').getAttribute('placeholder'), 'Search 3 games…');
  assert.equal(await page.locator('#lib-mine').count(), 0, 'no Mine switch');
  assert.equal(await page.locator('text=Everyone’s games').count(), 0, 'only your own games: no link to everyone’s');

  // Its page leads to adding another: she knows it, though nobody has played it yet. Two of them are a family, and share a box.
  await page.locator('.shelf-game', { hasText: 'Amerikaner' }).click();
  await page.waitForSelector('.lib-page');
  assert.equal(await page.locator('h1:visible').textContent(), 'Amerikaner');
  assert.equal(await page.locator('.lib-page > .add-tile').textContent(), '+ Add a card game');
  await page.click('.lib-page > .add-tile');
  await page.waitForSelector('#game-page:not([hidden])');
  assert.equal(await page.evaluate(() => document.activeElement?.name), 'name', 'a new game starts with its name');
  assert.equal(await page.locator('#game-form input[name="kind"][value="cards"]').isChecked(), true, 'a card game');
  await newGame(page, 'President');
  await page.click('#game-page button[type="submit"]');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  await page.waitForSelector('.lib-page');
  assert.equal(await page.locator('h1:visible').textContent(), 'Card games', 'on their page');
  assert.deepEqual(await page.locator('.lib-page .lib-name').allTextContents(), ['Amerikaner', 'President']);
  assert.equal(await page.locator('.lib-page .lib-thumb:visible').count(), 0, 'one deck for all of them: no picture on each');
  await toList(page);
  assert.deepEqual(await listed(), ['Wingspan', 'Azul', 'Card games']);
  assert.match(await page.locator('.shelf-game', { hasText: 'Card games' }).innerText(), /2 games/);
  await page.reload();
  await page.waitForSelector('.shelf-game');
  // Looking for one of them: it's in there, and the way there is to that one.
  await page.fill('#lib-search', 'pres');
  assert.match(await page.locator('.shelf-game').innerText(), /^Card games\s+President$/);
  await page.locator('.shelf-game').click();
  await page.waitForSelector('.lib-page');
  assert.notEqual(await page.evaluate(() => location.hash), '#mylibrary/g-cards', 'President’s address');
  const top = await page.locator('.lib-card', { hasText: 'President' }).evaluate((el) => [el.getBoundingClientRect().top, innerHeight]);
  assert.ok(top[0] >= 0 && top[0] < top[1], 'on the screen');
  assert.equal(await overflow(page), 0);

  // A friend's games library: Dev played Amerikaner with Ada, Cleo has played no card games with her.
  await go(page, '#library/p-dev');
  assert.equal((await listed()).includes('Amerikaner'), false, 'still looking for “pres”');
  await page.fill('#lib-search', '');
  assert.equal((await listed()).includes('Amerikaner'), true);
  await go(page, '#library/p-cleo');
  assert.equal((await listed()).includes('Amerikaner'), false);
  assert.deepEqual(page.errors, []);
});

test('favorites: the heart fills, favorites sort first, and your page lists them first', async () => {
  const page = await as(ada, '?db=test#mylibrary');
  const heart = async (id) => (await gamePage(page, id)).locator('.fav-btn');
  assert.deepEqual(await page.locator('.shelf-name').allTextContents(), ['Azul', 'Wingspan'], 'no favorites yet: most played first');
  assert.equal(await (await heart('g-wing')).getAttribute('aria-pressed'), 'false');
  // Beside what's on the first line there, not over it; also on a narrow phone.
  for (const width of [320, 345, 390, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    const over = await page.locator('.lib-card').evaluate((card) => {
      const h = card.querySelector('.fav-btn svg').getBoundingClientRect();
      return [...card.querySelectorAll('.chip, .lib-info .avatar, .lib-info li')].filter((el) => {
        const b = el.getBoundingClientRect();
        return b.right > h.left && b.left < h.right && b.bottom > h.top && b.top < h.bottom;
      }).map((el) => el.textContent.trim());
    });
    assert.deepEqual([over, await overflow(page)], [[], 0], `${width} wide`);
  }
  await page.setViewportSize({ width: 345, height: 700 });
  await (await heart('g-wing')).click();
  await settled(page);
  assert.equal(await (await heart('g-wing')).getAttribute('aria-pressed'), 'true');
  assert.equal(await (await heart('g-wing')).evaluate((b) => getComputedStyle(b.querySelector('path')).fill), 'rgb(224, 79, 57)', 'filled red');
  assert.deepEqual((await db.loadAll(ada.id)).favorites, [{ person_id: 'p-ada', game_id: 'g-wing' }], 'saved');
  await page.reload();
  await page.waitForSelector('.shelf-game, .lib-page');
  await toList(page);
  assert.deepEqual(await page.locator('.shelf-game').evaluateAll((els) => els.map((el) => Boolean(el.querySelector('.shelf-heart')))), [true, false], 'a small heart on its card');
  assert.deepEqual(await page.locator('.shelf-name').allTextContents(), ['Wingspan', 'Azul'], 'the favorite first');
  await go(page, '#home');
  assert.deepEqual(await shelf(page), ['Wingspan', 'Azul'], 'on your page too');
  await (await heart('g-wing')).click();
  await settled(page);
  assert.deepEqual((await db.loadAll(ada.id)).favorites, [], 'un-hearted');
  const visitor = await as(null, '?db=test#library');
  assert.equal(await visitor.locator('.fav-btn').count(), 0, 'no hearts for visitors');
  assert.deepEqual([...page.errors, ...visitor.errors], []);
});

test('adding a game someone already added: it shows as you type, and adds a copy of the same game; Recently added', async () => {
  const page = await as(ben, '?db=test#mylibrary');
  await page.waitForSelector('.shelf-game, .lib-page');
  await page.click('[data-action="add-game"]');
  await page.waitForSelector('#game-page:not([hidden])');
  await page.fill('#game-form [name="name"]', 'p');
  await page.waitForTimeout(300); // (the site itself waits 250 ms for more)
  assert.equal(await page.locator('#game-found').isVisible(), false, 'one letter: nothing yet');
  await page.fill('#game-form [name="name"]', 'pai');
  await page.waitForSelector('#game-found .gf-row');
  assert.match(await page.locator('#game-found').innerText(), /Pairs Game\s+4–8 players\s+In the library/, 'his already');
  await page.fill('#game-form [name="name"]', 'wing');
  await page.waitForSelector('#game-found .gf-row:has-text("Wingspan")');
  assert.match(await page.locator('#game-found .gf-row').innerText(), /Wingspan\s+1–5 players · ~70 min/);
  await page.click('#game-found [data-action="own-game"]');
  await page.waitForSelector('#toast.show:has-text("Wingspan is in your library now.")');
  await toList(page);
  assert.equal(Number((await db.query(`select count(*) n from public.games where name = 'Wingspan'`)).rows[0].n), 1, 'the same Wingspan, not a second one');
  await page.selectOption('#lib-sort', 'added');
  assert.equal(await page.locator('.shelf-name').first().textContent(), 'Wingspan', 'Recently added: Wingspan first');

  // A new player sees nobody's games yet, but finds them.
  const zoe = { id: await db.login('zoe@example.test'), email: 'zoe@example.test' };
  await db.value(zoe.id, 'select public.start_player($1)', ['Zoe']);
  const fresh = await as(zoe, '?db=test#mylibrary');
  await fresh.waitForSelector('.view-head');
  await fresh.click('[data-action="add-game"]');
  await fresh.fill('#game-form [name="name"]', 'azu');
  await fresh.waitForSelector('#game-found .gf-row');
  await fresh.click('#game-found [data-action="own-game"]');
  await fresh.waitForSelector('.lib-page');
  await toList(fresh);
  assert.deepEqual(await fresh.locator('.shelf-name').allTextContents(), ['Azul']);
  assert.equal(await overflow(fresh), 0);
  assert.deepEqual([...page.errors, ...fresh.errors], []);
});

test('a friend’s games library, browsed like your own', async () => {
  await adminVotesToo();
  const page = await as(ada, '?db=test#player/p-cleo');
  await page.waitForSelector('.pf-head');
  await page.click('.pf-library-all');
  await settled(page);
  assert.equal(await page.evaluate(() => location.hash), '#library/p-cleo');
  assert.equal(await page.locator('h1:visible').textContent(), 'Cleo’s games library');
  assert.equal(await page.title(), 'Cleo’s games library · BBBGBB');
  assert.equal(await page.locator('#lib-sort').inputValue(), 'favorites');
  assert.deepEqual(await page.locator('.shelf-name').allTextContents(), ['Al Cabohne', 'Root']);
  // Cleo has no login, so Ada looks after her library: a new game is Cleo's copy (no asking).
  await page.click('[data-action="add-game"]');
  await page.waitForSelector('#game-page:not([hidden])');
  await page.fill('#game-form [name="name"]', 'wing');
  assert.equal(await page.locator('#game-found [data-action="own-game"]').textContent(), 'Cleo has it');
  await page.click('#game-page [data-action="close-form"]');
  await openCopy(page, 'g-root');
  assert.equal(await page.locator('#copy-title').textContent(), 'Cleo’s copy of Root');
  assert.equal(await page.locator('#owner-options').count(), 0, 'no giving it to just anyone');
  assert.equal(await page.locator('#copy-form .own-pic:visible').count(), 0, 'pictures are on a copy of your own');
  assert.equal(await page.locator('#copy-remove').textContent(), 'Remove from Cleo’s library');
  await page.click('#copy-page [data-action="close-form"]');
  await page.waitForSelector('.lib-page');
  assert.equal(await page.locator('button.fav-btn').count(), 0, 'no hearts of yours to tap on someone else’s library');

  // Ben has joined: his library is his. Games are suggested to him, changes too; nothing is edited or added for him.
  const ben = await as(ada, '?db=test#library/p-ben');
  await ben.waitForSelector('.shelf-game, .lib-page');
  assert.deepEqual(await ben.locator('.shelf-name').allTextContents(), ['Azul', 'Pairs Game']);
  assert.equal(await ben.locator('[data-action="add-game"]').count(), 0);
  assert.equal(await ben.locator('[data-action="suggest-game"]').textContent(), '+ Suggest a game');
  for (const id of ['g-azul', 'g-pairs']) {
    await gamePage(ben, id);
    assert.deepEqual(await ben.locator('.lib-actions button').allTextContents(), ['How it’s played'], 'his library is his, also the copy they share; what the game is, is for everyone');
    assert.equal(await ben.locator('[data-action="add-relative"], .lib-boxes .add-tile').count(), 0);
    assert.equal(await overflow(ben), 0);
  }
  // Back to his library, to Ben's page from there, and to your own page from yours.
  assert.equal(await ben.locator('.back-link:visible').textContent(), '‹ Ben’s games library');
  await toList(ben);
  assert.equal(await ben.evaluate(() => location.hash), '#library/p-ben');
  assert.equal(await ben.locator('.back-link:visible').textContent(), '‹ Ben’s page');
  await ben.click('.back-link');
  await ben.waitForSelector('.pf-head');
  assert.equal(await ben.evaluate(() => location.hash), '#player/p-ben');
  await go(ben, '#mylibrary');
  assert.equal(await ben.locator('.back-link:visible').textContent(), '‹ Your page');
  await ben.click('.back-link');
  await ben.waitForSelector('.pf-head');
  assert.equal(await ben.evaluate(() => location.hash), '#home');
  assert.deepEqual([...page.errors, ...ben.errors], []);
});

test('a friend’s games library shows their favorites, not yours, and you can’t change them', async () => {
  await db.value(ben.id, 'select public.set_favorite($1, true)', ['g-pairs']); // Ben's favorite
  await db.value(ada.id, 'select public.set_favorite($1, true)', ['g-azul']); // Ada's, not to be shown on Ben's
  const page = await as(ada, '?db=test#player/p-ben');
  await page.waitForSelector('.pf-head');
  assert.deepEqual(await shelf(page), ['Pairs Game', 'Azul'], 'Ben’s favorite first');
  await page.click('.pf-library-all');
  await settled(page);
  assert.deepEqual(await page.locator('.shelf-name').allTextContents(), ['Pairs Game', 'Azul'], 'Ben’s favorite first, though Azul is played more');
  assert.deepEqual(await page.locator('.shelf-game:has(.shelf-heart) .shelf-name').allTextContents(), ['Pairs Game'], 'Ada’s favorite isn’t on Ben’s library');
  const heartOn = async (id) => (await gamePage(page, id)).locator('.fav-btn');
  assert.equal(await (await heartOn('g-pairs')).getAttribute('aria-label'), 'Ben’s favorite');
  assert.equal(await (await heartOn('g-pairs')).evaluate((el) => el.tagName), 'SPAN', 'to look at, not a button');
  assert.equal(await (await heartOn('g-azul')).count(), 0);
  await go(page, '#mylibrary');
  assert.equal(await (await heartOn('g-azul')).getAttribute('aria-pressed'), 'true', 'Ada’s own, on hers');
  assert.deepEqual(page.errors, []);
});

test('a shared box: your copy, co-owned with a friend who has joined once they say yes; then only they take themselves off', async () => {
  const page = await as(ben, '?db=test#mylibrary');
  await page.waitForSelector('.view-head');
  await page.click('[data-action="add-game"]');
  await page.waitForSelector('#game-page:not([hidden])');
  await newGame(page, 'Catan');
  await page.click('#game-save');
  await page.waitForSelector('.lib-page');
  const catan = (await db.query(`select id from public.games where name = 'Catan'`)).rows[0].id;
  await openCopy(page, catan);
  assert.equal(await page.locator('#copy-title').textContent(), 'My copy of Catan');
  const adaOpt = page.locator('#own-copy label.owner-opt', { hasText: 'Ada' });
  assert.match(await adaOpt.innerText(), /asks them/i);
  await adaOpt.locator('input').check();
  await saveCopy(page);
  assert.match(await toast(page), /Your copy of Catan is saved\. Asked Ada to confirm\./);
  const owners = async () => (await db.query(`select array_agg(o.person_id order by o.person_id) owners from public.copies c
      join public.copy_owners o on o.copy_id = c.id join public.games g on g.id = c.game_id where g.name = 'Catan' group by c.id`)).rows.map((c) => c.owners);
  assert.deepEqual(await owners(), [['p-ben']], 'his copy; Ada not yet');
  await openCopy(page, catan);
  assert.match(await page.locator('#own-copy label.owner-opt', { hasText: 'Ada' }).innerText(), /asked/i);
  await page.click('#copy-page [data-action="close-form"]');

  // Ada says yes, on her page: now it's one box, shared.
  const adas = await as(ada, '?db=test#updates');
  await adas.waitForSelector('.pf-request');
  assert.match((await adas.locator('.pf-request', { hasText: 'Catan' }).innerText()).replace(/\s+/g, ' '), /Ben says you co-own a copy of Catan with them\. Yes, we do No/);
  await adas.locator('.pf-request', { hasText: 'Catan' }).locator('[data-action="request-yes"]').click();
  await settled(adas);
  assert.match(await toast(adas), /You and Ben co-own Catan now\./);
  assert.deepEqual(await owners(), [['p-ada', 'p-ben']]);
  await page.reload();
  await page.waitForSelector('.shelf-game, .lib-page');
  await openCopy(page, catan);
  assert.equal(await page.locator('#own-copy label.owner-opt', { hasText: 'Ada' }).locator('input').isDisabled(), true, 'on it: hers to take off');
  assert.deepEqual([...page.errors, ...adas.errors], []);
});

test('requests: ask to share someone’s copy, they say yes; a change suggested in words (from before votes), they mark it done', async () => {
  await db.value(ben.id, 'select public.own_game($1)', ['g-wing']); // Ben added his own Wingspan, but it's Ada's box too
  const page = await as(ben, '?db=test#mylibrary');
  const wing = await gamePage(page, 'g-wing');
  await page.evaluate(() => (window.prompt = () => 'We bought it together'));
  await wing.locator('[data-action="ask-share"]').click(); // on Ada's copy (Dev hasn't joined: Ben looks after his)
  await page.waitForSelector('.pf-asked, .lib-card :text("asked to share")');
  assert.match(await toast(page), /Asked Ada to share Wingspan\./);
  await go(page, '#updates');
  assert.match(await page.locator('.pf-section', { hasText: 'Waiting for others' }).innerText(), /Asked Ada to share Wingspan\. Cancel/);

  const ada2 = await as(ada, '?db=test#updates');
  const req = ada2.locator('.pf-request', { hasText: 'asks to share' });
  assert.match(await req.innerText(), /Ben asks to share your copy of Wingspan\.\s+“We bought it together”/);
  await req.locator('[data-action="request-yes"]').click();
  await ada2.waitForFunction(() => !document.querySelector('.pf-request'));
  assert.match(await toast(ada2), /You and Ben share Wingspan now\./);
  const owners = (await db.query(`select array_agg(o.person_id order by o.person_id) who from public.copies c join public.copy_owners o on o.copy_id = c.id
      where c.game_id = 'g-wing' group by c.id order by 1`)).rows.map((r) => r.who.join('+'));
  assert.deepEqual(owners, ['p-ada+p-ben', 'p-dev'], 'one box for Ada and Ben');

  // A game only Ada owns: Ben can't edit it, but can suggest a change.
  await db.as(ada.id, `insert into public.games (id, name) values ('g-hive', 'Hive')`);
  await db.as(ada.id, `insert into public.copies (id, game_id) values ('cp-hive', 'g-hive')`);
  await db.as(ada.id, `insert into public.copy_owners (copy_id, person_id) values ('cp-hive', 'p-ada')`);
  await go(page, '#library/p-ada');
  await page.reload();
  await page.waitForSelector('.shelf-game, .lib-page');
  const hive = await gamePage(page, 'g-hive');
  assert.deepEqual(await hive.locator('.lib-actions > *').allTextContents(), ['How it’s played']);
  await db.value(ben.id, 'select public.suggest_change($1, $2)', ['g-hive', 'It’s for 2 players']); // the site before votes
  await ada2.reload();
  const sug = ada2.locator('.pf-request', { hasText: 'suggests a change' });
  assert.match(await sug.innerText(), /Ben suggests a change to Hive:\s+“It’s for 2 players”/);
  assert.equal(await sug.locator('[data-action="edit-game"]').textContent(), 'Edit Hive');
  await sug.locator('[data-action="request-yes"]').click();
  await ada2.waitForFunction(() => !document.querySelector('.pf-request'));
  assert.equal(await overflow(ada2), 0);
  assert.deepEqual([...page.errors, ...ada2.errors], []);
});

test('suggest a game for a friend who has joined: one on BBBGBB, or a new one; they add it, or say no', async () => {
  const page = await as(ada, '?db=test#library/p-ben');
  await page.waitForSelector('.shelf-game, .lib-page');
  await page.click('[data-action="suggest-game"]');
  await page.waitForSelector('#game-page:not([hidden])');
  assert.equal(await page.locator('#game-title').textContent(), 'Suggest a game for Ben');
  assert.match(await page.locator('#suggest-note').textContent(), /Ben gets it on their page/);
  assert.equal(await page.locator('#game-save').textContent(), 'Send suggestion');
  // One already on BBBGBB: Suggest it, from what turns up as you type.
  await page.fill('#game-form [name="name"]', 'roo');
  await page.waitForSelector('#game-found [data-action="suggest-found"]');
  await page.click('#game-found [data-action="suggest-found"]');
  await settled(page);
  assert.match(await toast(page), /Suggested Root for Ben’s library\./);
  // A new one: added to BBBGBB, then suggested.
  await page.click('[data-action="suggest-game"]');
  await page.waitForSelector('#game-page:not([hidden])');
  await newGame(page, 'Everdell');
  await page.click('#game-form button[type="submit"]');
  await settled(page);
  assert.match(await toast(page), /Suggested Everdell for Ben’s library\./);

  const bens = await as(ben, '?db=test#updates');
  await bens.waitForSelector('.pf-request');
  const request = (game) => bens.locator('.pf-request', { hasText: game });
  assert.match((await request('Root').innerText()).replace(/\s+/g, ' '), /Ada suggests Root for your library\. Add it No thanks/);
  await request('Root').locator('[data-action="request-yes"]').click();
  await settled(bens);
  assert.match(await toast(bens), /Root is in your library now\./);
  assert.deepEqual([await bens.evaluate(() => location.hash), await bens.locator('h1:visible').textContent()], ['#mylibrary/g-root', 'Root'], 'on to its page in his library');
  await openCopy(bens, 'g-root');
  await bens.fill('#copy-form [name="notes"]', 'A present');
  await saveCopy(bens);
  await go(bens, '#updates');
  assert.equal(Number((await db.query(`select count(*) n from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = 'g-root' and o.person_id = 'p-ben'`)).rows[0].n), 1);
  await request('Everdell').locator('[data-action="request-no"]').click();
  await settled(bens);
  assert.equal(Number((await db.query(`select count(*) n from public.games where name = 'Everdell'`)).rows[0].n), 0, 'made just for it, owned by nobody: gone');
  assert.match(await page.reload().then(() => page.waitForSelector('.shelf-game')).then(() => page.locator('#lib-grid').innerText()), /Root/, 'in Ben’s library');
  assert.deepEqual([...page.errors, ...bens.errors], []);
});

test('a friend who has joined: their library is theirs (only how it’s played); Remove in yours takes your copy off', async () => {
  await adminVotesToo();
  // Ada (an admin) and Ben both own Azul; Ben has Pairs Game alone.
  const page = await as(ada, '?db=test#library/p-ben');
  await page.waitForSelector('.shelf-game, .lib-page');
  for (const [id, says] of [['g-azul', /^How it’s played, the same for everyone who has it\. My copy ›$/], ['g-pairs', /^You don’t have it yourself: what you change goes to a vote among those who do\.$/]]) {
    const card = await gamePage(page, id);
    assert.deepEqual(await card.locator('.lib-actions > *').allTextContents(), ['How it’s played'], `${id}: Ben’s copy is his`);
    await card.locator('[data-action="edit-game"]').click();
    assert.match(await page.locator('#game-note').textContent(), says);
    await page.click('#game-page [data-action="close-form"]');
  }
  // In her own library: Remove takes her copy off; Ben keeps his, and Azul stays on BBBGBB.
  await go(page, '#mylibrary');
  await openCopy(page, 'g-azul');
  assert.equal(await page.locator('#copy-remove').textContent(), 'Remove from my library');
  await page.click('#copy-remove');
  await settled(page);
  assert.equal(await page.evaluate(() => location.hash), '#mylibrary', 'its page is gone with it: the list');
  assert.match(page.dialogs.at(-1), /^Remove Azul from your library\? Ben gets a note and chooses whether to keep it\.$/);
  assert.match(await toast(page), /Azul is off your library\. Ben gets a note\./);
  assert.deepEqual(await page.locator('.shelf-name').allTextContents(), ['Wingspan']);
  const azul = async () => (await db.query(`select o.person_id from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = 'g-azul' order by 1`)).rows.map((r) => r.person_id);
  assert.deepEqual(await azul(), ['p-ben']);
  assert.equal(Number((await db.query(`select count(*) n from public.games where id = 'g-azul'`)).rows[0].n), 1, 'the game stays');
  // Ben's note: keep it, or remove it too.
  const bens = await as(ben, '?db=test#updates');
  await bens.waitForSelector('.pf-request');
  const note = bens.locator('.pf-request', { hasText: 'Azul' });
  assert.match((await note.innerText()).replace(/\s+/g, ' '), /Ada removed Azul from their games library\. You share the box: keep it in yours\? Keep it Remove it/);
  await note.locator('[data-action="request-yes"]').click();
  await settled(bens);
  assert.match(await toast(bens), /Azul is off your library too\./);
  assert.deepEqual(await azul(), []);
  assert.deepEqual([...page.errors, ...bens.errors], []);
});

test('a friend’s library counts only the games you played together: head to head on top, everyone in them folded under it', async () => {
  // Ben also played Azul and the card game with Cleo, without Ada.
  await db.as(ben.id, `insert into public.plays (id, group_id, game_id, date) values ('r-bens', 'grp-bbbgbb', 'g-azul', '2026-12-26'), ('r-cards', 'grp-bbbgbb', 'g-cards', '2026-12-26')`);
  await db.as(ben.id, `insert into public.results (play_id, person_id, rank) values ('r-bens', 'p-ben', 1), ('r-bens', 'p-cleo', 2), ('r-cards', 'p-ben', 1), ('r-cards', 'p-cleo', 2)`);
  const page = await as(ada, '?db=test#library/p-ben');
  await page.waitForSelector('.shelf-game, .lib-page');
  // Each row: place (empty under the crown), name, then its numbers.
  const rows = (board) =>
    board.locator('li').evaluateAll((lis) => lis.map((li) => [...li.querySelectorAll('.gb-pos, .gb-name, .gb-num')].map((x) => x.textContent.trim()).filter(Boolean).join(' ')));
  // Azul: Ada won both games with Ben; the one Ben won without her isn't counted.
  const azul = await gamePage(page, 'g-azul');
  assert.equal(await azul.locator('.gb-title').first().textContent(), 'You and Ben');
  assert.deepEqual(await rows(azul.locator('.h2h')), ['You 2 2', '2 Ben 0 0']);
  assert.equal(await azul.locator('.h2h li.top .crown-sm').count(), 1, 'Ada on top, crowned');
  assert.match(await azul.locator('.h2h .gb-foot').textContent(), /^Played together 2× · last on /);
  assert.equal(await azul.locator('.gb-more').getAttribute('open'), null, 'everyone in those games: folded');
  await azul.locator('.gb-more summary').click();
  assert.deepEqual(await rows(azul.locator('.gb-more')), ['Ada 2 1.0', '2 Ben 0 3.3', '3 Cleo 0 4.0'], 'Ben’s win without her isn’t here');
  assert.equal(await page.getByText('All-time leaderboard').count(), 0);
  // Pairs Game: Ada and Ben won it as a team: one line for the two of them, not a win each and a tie.
  const pairs = await gamePage(page, 'g-pairs');
  assert.deepEqual(await rows(pairs.locator('.h2h')), ['As a team 1']);
  assert.equal(await pairs.locator('.h2h .crown-sm').count(), 0);
  assert.match(await pairs.locator('.h2h .gb-foot').textContent(), /^Played together 1× · last on /);
  // The card game Ben played without Ada isn't in his card games here.
  await go(page, '#library/p-ben');
  const cardGame = (p) => p.locator('.shelf-name', { hasText: 'Amerikaner' }).count();
  assert.equal(await cardGame(page), 0);
  assert.equal(await overflow(page), 0);

  // In her own library: every game of it she played (Ben’s game without her isn’t one).
  await go(page, '#mylibrary/g-azul');
  assert.equal(await page.locator('.game-board').count(), 0, 'about you: no leaderboard');
  const mine = async (p) => {
    await (await gamePage(p, 'g-azul')).locator('a', { hasText: 'My stats' }).click();
    await p.waitForSelector('.st-game');
    return (await p.locator('.stat').allInnerTexts()).slice(0, 2).map((t) => t.replace(/\s+/g, ' ').trim().split(' ').slice(0, 2).join(' '));
  };
  assert.deepEqual(await mine(page), ['PLAYED 2', 'WON 2']);
  // Ben’s own library: all of his.
  const bens = await as(ben, '?db=test#mylibrary');
  await bens.waitForSelector('.shelf-game, .lib-page');
  assert.equal(await cardGame(bens), 1);
  assert.deepEqual(await mine(bens), ['PLAYED 3', 'WON 1']);
  assert.deepEqual([...page.errors, ...bens.errors], []);
});

test('the library of a player who hasn’t joined counts only the games you played together too, and is still yours to look after', async () => {
  const page = await as(ada, '?db=test#library/p-cleo');
  await page.waitForSelector('.shelf-game, .lib-page');
  const card = (id) => gamePage(page, id);
  // Cleo played Root with Dev and Al Cabohne solo, both without Ada.
  assert.equal(await (await card('g-root')).locator('.gb-none').textContent(), 'Not played together yet');
  assert.equal(await (await card('g-cab')).locator('.gb-none').last().textContent(), 'Not played together yet');
  for (const id of ['g-root', 'g-cab']) {
    await card(id);
    assert.equal(await page.locator('.game-board, .role-stats').count(), 0, 'nothing of what she played without Ada');
    assert.deepEqual(await page.locator('.lib-actions > *').allTextContents(), ['Cleo’s copy', 'How it’s played'], 'still Ada’s to edit');
  }
  // Once they've played it together: head to head, and the roles in that game only.
  await db.query(`insert into public.plays (id, group_id, game_id, date) values ('r-both', 'grp-bbbgbb', 'g-root', '2026-12-26')`);
  await db.query(`insert into public.results (play_id, person_id, rank, role) values ('r-both', 'p-cleo', 1, 'Alliance'), ('r-both', 'p-ada', 2, 'Eyrie')`);
  await page.reload();
  await page.waitForSelector('.shelf-game, .lib-page');
  assert.equal(await (await card('g-root')).locator('.gb-title').first().textContent(), 'You and Cleo');
  assert.match(await (await card('g-root')).locator('.h2h .gb-foot').textContent(), /^Played together 1× · last on /);
  await (await card('g-root')).locator('.role-stats summary', { hasText: 'By faction' }).click();
  const roles = (await card('g-root')).locator('.role-stats[open] tr');
  assert.deepEqual(await roles.evaluateAll((trs) => trs.map((tr) => [...tr.cells].map((c) => c.textContent).join(' '))), ['Faction Played Wins', 'Alliance 1 1', 'Eyrie 1 0']);
  assert.equal(await page.getByText('All-time leaderboard').count(), 0);
  // Missions: the groups they're both in. A group that played without Ada isn't here; a game without any group is, to tick off.
  await go(page, '#library/p-eli');
  assert.deepEqual(await (await card('g-bomb')).locator('.sc-group-name .fact-value').allTextContents(), ['Crew']);
  await db.query(`insert into public.scenario_groups (id, game_id, name, players) values ('c-eli', 'g-bomb', 'Without Ada', '{p-eli,p-fay}')`);
  await db.query(`insert into public.plays (id, group_id, game_id, date, coop_won, scenarios, scenario_group_id) values ('r-eli', 'grp-bbbgbb', 'g-bomb', '2026-12-26', true, '{1}', 'c-eli')`);
  await db.query(`insert into public.results (play_id, person_id) values ('r-eli', 'p-eli'), ('r-eli', 'p-fay')`);
  await db.query(`insert into public.games (id, name, coop, scenario_count) values ('g-crew', 'The Crew', true, 50)`);
  await db.query(`insert into public.copies (id, game_id) values ('cp-crew', 'g-crew')`);
  await db.query(`insert into public.copy_owners (copy_id, person_id) values ('cp-crew', 'p-eli')`);
  await page.reload();
  await page.waitForSelector('.shelf-game, .lib-page');
  assert.deepEqual(await (await card('g-bomb')).locator('.sc-group-name .fact-value').allTextContents(), ['Crew'], 'not the group without Ada');
  assert.equal(await (await card('g-crew')).locator('.sc-num[data-n]').count(), 50, 'no group yet: its numbers to tick off');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});
