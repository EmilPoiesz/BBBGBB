// The site on the shared database (?db=test), answered by a local database. Your page and friends’ pages: libraries, favorites, friends, My games history, + New and your lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, ada, ben, server, browser, as, playCount, addPlayer, recordRows, adminVotesToo } from '../helpers/site-db.mjs';
import { openPage, go, overflow, toast, recordGame, friendNames } from '../helpers/site.mjs';

test('the front page is your page: library, tournaments with your place, friends, your games newest first', async () => {
  const page = await as(ada, '?db=test#home');
  assert.equal(await page.locator('h1').first().textContent(), 'Ada');
  assert.equal(await page.locator('.pf-sum').count(), 0, 'no games and wins line');
  // + New by your name, not in the top bar; its menu opens under it, on the screen.
  assert.equal(await page.locator('.site-header .new-btn').isVisible(), false);
  await page.click('.pf-head .new-btn');
  await page.waitForSelector('#new-menu:popover-open');
  await page.waitForTimeout(100);
  const [button, menu] = await Promise.all(['.pf-head .new-btn', '#new-menu'].map((sel) => page.locator(sel).boundingBox()));
  assert.ok(menu.y >= button.y + button.height && menu.x >= 0 && menu.x + menu.width <= 345, 'under the button, on the screen');
  await page.keyboard.press('Escape');
  await go(page, '#mylibrary');
  assert.equal(await page.locator('.new-btn:visible').count(), 0, 'no + New on other pages');
  await go(page, '#home');
  assert.match(await page.locator('.pf-library').innerText(), /2 games\s+Azul & Wingspan/);
  const rows = async () => (await page.locator('.pf-list:visible .pf-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  assert.match(await page.locator('.pf-library').innerText(), /My games library/i);
  assert.deepEqual(await rows(), ['Weekend Tournament · 2nd of 5 · avg 1.75 ›', 'Season League · Season 1 · 1st of 4 · avg 1.00 ›'], 'running ones');
  assert.equal(await page.locator('.pf-done summary').textContent(), 'Completed tournaments (1)');
  await page.locator('.pf-done summary').click();
  assert.deepEqual((await rows()).at(-1), 'Old cup Tournament · 1st of 2 · avg 1.00 ›');
  // Friends: the ones who joined; the ones who haven't are a tap away, on a page of their own.
  const friends = page.locator('.pf-section', { hasText: 'Friends' });
  assert.deepEqual(await friends.locator('.pf-friend > span:last-child').allTextContents(), ['Ben']);
  assert.match(await friends.locator('.pf-notjoined').innerText(), /^Not joined yet\s+4 players\s+›$/);
  await friends.locator('.pf-notjoined').click();
  await page.waitForSelector('.nj-row');
  assert.equal(await page.evaluate(() => location.hash), '#notjoined');
  assert.equal(await page.title(), 'Not joined yet · BBBGBB');
  const notYet = (await page.locator('.nj-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  assert.deepEqual(notYet, ['C Cleo 2 games together Invite', 'D Dev 1 game together Invite', 'E Eli 1 game together Invite', 'F Fay 1 game together Invite']);
  assert.equal(await overflow(page), 0);
  await page.click('.back-link');
  await page.waitForSelector('.pf-head');
  const games = await page.locator('.pf-game .pf-game-text strong').allTextContents();
  assert.deepEqual(games, ['Pairs Game', 'Skibbo', 'Bomb Busters', 'Azul', 'Azul'], 'the five latest, newest first');
  assert.match(await page.locator('.pf-all').innerText(), /See all 5 games/);
  // A co-op session: closed, just when and what for; the missions completed and the crew are in the details.
  const bomb = page.locator('.pf-game', { hasText: 'Bomb Busters' });
  assert.equal((await bomb.locator('summary .muted').innerText()).trim(), '21 Dec · Weekend');
  await bomb.locator('summary').first().click();
  assert.match(await bomb.locator('.session-facts').innerText(), /Completed missions: 1–3\s*Group: Crew/);
  assert.equal(await bomb.locator('.coop-list li').count(), 3, 'and who was in it');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('My games history, closed: your place on the corner of the game’s box, who played and when; two cards for a card game, just the place without a picture', async () => {
  const page = await as(ada, '?db=test#home');
  const pictures = await page.evaluate(() => {
    const make = (box) => {
      const c = document.createElement('canvas');
      c.width = c.height = 200;
      const x = c.getContext('2d');
      x.fillStyle = '#fff';
      x.fillRect(0, 0, 200, 200);
      x.fillStyle = '#c33';
      x.fillRect(...box);
      return c.toDataURL('image/png');
    };
    return { 'g-azul': make([0, 50, 200, 100]), 'g-pairs': make([0, 0, 200, 200]) }; // Azul: a wide box on a white square
  });
  for (const [id, image] of Object.entries(pictures)) await db.query('update public.games set image = $1 where id = $2', [image, id]);
  await db.query(`insert into public.plays (id, group_id, game_id, date) values ('r-fourth', 'grp-bbbgbb', 'g-azul', '2026-12-26')`);
  await db.query(`insert into public.results (play_id, person_id, rank) values ('r-fourth', 'p-ben', 1), ('r-fourth', 'p-cleo', 2), ('r-fourth', 'p-dev', 3), ('r-fourth', 'p-ada', 4)`);
  await db.query(`insert into public.plays (id, group_id, game_id, date) values ('r-cards', 'grp-bbbgbb', 'g-cards', '2026-12-25')`);
  await db.query(`insert into public.results (play_id, person_id, rank) values ('r-cards', 'p-ada', 1), ('r-cards', 'p-dev', 2)`);
  await page.goto(page.url().replace('#home', '#mygames'));
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('.pf-box .lib-img').length === 4 && [...document.querySelectorAll('.pf-box .lib-img')].every((i) => i.complete && i.dataset.trimmed));
  await page.waitForTimeout(150);
  const cards = await page.locator('.pf-game > details > summary').evaluateAll((all) => all.map((el) => [el.innerText.replace(/\s+/g, ' ').trim(), Boolean(el.querySelector('.pf-box'))]));
  assert.deepEqual(cards.map(([text, box]) => `${text.replace(/ ›$/, '')}${box ? ' [box]' : ''}`), [
    '4th Azul Ben, Cleo, Dev & you 26 Dec [box]',
    '1st Amerikaner You vs Dev 25 Dec [box]',
    '1st Pairs Game Ben & you vs Cleo & Dev 22 Dec · Weekend [box]',
    '– Skibbo Ben, Fay & you 22 Dec · Weekend',
    '✓ Bomb Busters Ben, Eli & you 21 Dec · Weekend',
    '1st Azul Ben, Cleo & you 20 Dec · Weekend & Season · Season 1 [box]',
    '1st Azul You vs Ben 15 Dec · Old cup [box]',
  ]);
  assert.equal(await page.locator('.pf-game', { hasText: 'Amerikaner' }).locator('.pf-box .cards-pic').count(), 1, 'two cards');
  const boxes = page.locator('.pf-game', { hasText: 'Azul' }).locator('.pf-box');
  for (const box of await boxes.all()) {
    const { width, height } = await box.boundingBox();
    assert.ok(width / height > 1.6, `every Azul without its white margins (${width}×${height})`);
  }
  const lefts = await page.locator('.pf-game-text').evaluateAll((all) => new Set(all.map((el) => Math.round(el.getBoundingClientRect().left))).size);
  assert.equal(lefts, 1, 'the names line up, picture or not');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('My games library: the board games you own, most played first, and the card games you know', async () => {
  // Three games of Wingspan, so most played (Wingspan 3, Azul 2) differs from A–Z, and one of the card game Amerikaner.
  for (const [id, game, date] of [['r-w1', 'g-wing', '2026-12-21'], ['r-w2', 'g-wing', '2026-12-22'], ['r-w3', 'g-wing', '2026-12-23'], ['r-am', 'g-cards', '2026-12-24']]) {
    await db.query(`insert into public.plays (id, group_id, game_id, date) values ($1, 'grp-bbbgbb', $2, $3)`, [id, game, date]);
    await db.query(`insert into public.results (play_id, person_id, rank) values ($1, 'p-ada', 1), ($1, 'p-dev', 2)`, [id]);
  }
  const page = await as(ada, '?db=test#home');
  await page.click('.pf-library');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '#mylibrary');
  assert.equal(await page.locator('h1').textContent(), 'My games library');
  assert.equal(await page.locator('#lib-sort').inputValue(), 'favorites', 'favorites first, then most played');
  assert.deepEqual(await page.locator('.lib-card .lib-name').allTextContents(), ['Wingspan', 'Azul']);
  assert.deepEqual(await page.locator('.lib-kind label').allInnerTexts(), ['Board games 2', 'Card games 1'], 'the games you own, the card games you know');
  assert.equal(await page.locator('#lib-mine').count(), 0, 'no Mine switch');
  assert.equal(await page.locator('text=Everyone’s games').count(), 0, 'only your own games: no link to everyone’s');

  // The Card games tab: Amerikaner, played. A card game added here: she knows it, though nobody has played it yet.
  await page.click('.lib-kind label:has-text("Card games")');
  await page.waitForTimeout(200);
  assert.deepEqual(await page.locator('.lib-card .lib-name').allTextContents(), ['Amerikaner']);
  assert.equal(await page.locator('[data-action="add-game"]').textContent(), '+ Add card game');
  await page.click('[data-action="add-game"]');
  await page.waitForSelector('#game-dialog[open]');
  assert.equal(await page.evaluate(() => document.activeElement?.name), 'name', 'a new game starts with its name');
  assert.equal(await page.locator('#game-form input[name="kind"][value="cards"]').isChecked(), true, 'a card game');
  await page.fill('#game-form input[name="name"]', 'President');
  await page.click('#game-dialog button[type="submit"]');
  await page.waitForSelector('#game-dialog', { state: 'hidden' });
  await page.waitForTimeout(300);
  assert.deepEqual(await page.locator('.lib-card .lib-name').allTextContents(), ['Amerikaner', 'President']);
  assert.match(await page.locator('.lib-kind').innerText(), /Card games\s+2/);
  await page.reload();
  await page.waitForSelector('.lib-card');
  await page.click('.lib-kind label:has-text("Card games")');
  await page.waitForTimeout(200);
  assert.deepEqual(await page.locator('.lib-card .lib-name').allTextContents(), ['Amerikaner', 'President'], 'next time too');
  assert.equal(await overflow(page), 0);

  // A friend's games library has the tab too: Dev played Amerikaner with Ada, Cleo has played no card games.
  await go(page, '#library/p-dev');
  await page.click('.lib-kind label:has-text("Card games")');
  await page.waitForTimeout(200);
  assert.deepEqual(await page.locator('.lib-card .lib-name').allTextContents(), ['Amerikaner']);
  await go(page, '#library/p-cleo');
  assert.equal(await page.locator('.lib-kind input[value="cards"]').isChecked(), true, 'the tab stays while you browse');
  assert.match(await page.locator('#lib-grid').innerText(), /No card games with Cleo yet/);
  assert.deepEqual(page.errors, []);
});

test('favorites: the heart fills, favorites sort first, and your page lists them first', async () => {
  const page = await as(ada, '?db=test#mylibrary');
  const heart = (game) => page.locator('.lib-card', { hasText: game }).locator('.fav-btn');
  assert.deepEqual(await page.locator('.lib-card .lib-name').allTextContents(), ['Azul', 'Wingspan'], 'no favorites yet: most played first');
  assert.equal(await heart('Wingspan').getAttribute('aria-pressed'), 'false');
  await heart('Wingspan').click();
  await page.waitForTimeout(300);
  assert.equal(await heart('Wingspan').getAttribute('aria-pressed'), 'true');
  assert.equal(await heart('Wingspan').evaluate((b) => getComputedStyle(b.querySelector('path')).fill), 'rgb(224, 79, 57)', 'filled red');
  assert.deepEqual((await db.loadAll(ada.id)).favorites, [{ person_id: 'p-ada', game_id: 'g-wing' }], 'saved');
  await page.reload();
  await page.waitForSelector('.lib-card');
  assert.deepEqual(await page.locator('.lib-card .lib-name').allTextContents(), ['Wingspan', 'Azul'], 'the favorite first');
  await go(page, '#home');
  assert.match(await page.locator('.pf-library').innerText(), /Wingspan & Azul/);
  await go(page, '#mylibrary');
  await heart('Wingspan').click();
  await page.waitForTimeout(300);
  assert.deepEqual((await db.loadAll(ada.id)).favorites, [], 'un-hearted');
  const visitor = await as(null, '?db=test#library');
  assert.equal(await visitor.locator('.fav-btn').count(), 0, 'no hearts for visitors');
  assert.deepEqual([...page.errors, ...visitor.errors], []);
});

test('a friend’s games library, browsed like your own', async () => {
  await adminVotesToo();
  const page = await as(ada, '?db=test#player/p-cleo');
  await page.waitForSelector('.pf-head');
  await page.click('.pf-library');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '#library/p-cleo');
  assert.equal(await page.locator('h1').textContent(), 'Cleo’s games library');
  assert.equal(await page.title(), 'Cleo’s games library · BBBGBB');
  assert.equal(await page.locator('#lib-sort').inputValue(), 'favorites');
  assert.deepEqual(await page.locator('.lib-card .lib-name').allTextContents(), ['Al Cabohne', 'Root']);
  assert.match(await page.locator('.lib-kind').innerText(), /Board games\s+2\s+Card games\s+0/, 'her board games; no card games played together');
  assert.equal(await page.locator('.lib-card button.fav-btn').count(), 0, 'no hearts of yours to tap on someone else’s library');
  // Cleo has no login, so Ada looks after her library: a new game is Cleo's copy (no asking).
  await page.click('[data-action="add-game"]');
  await page.waitForSelector('#game-dialog[open]');
  assert.equal((await page.locator('#own-copy .own-copy-who').innerText()).replace(/^\S+\s+/, ''), 'Cleo’s copy');
  assert.equal(await page.locator('#owner-options').isVisible(), false, 'no giving it to just anyone');
  await page.click('#game-dialog [data-action="close-dialog"]');

  // Ben has joined: his library is his. Games are suggested to him, changes too; nothing is edited or added for him.
  const ben = await as(ada, '?db=test#library/p-ben');
  await ben.waitForSelector('.lib-card');
  assert.deepEqual(await ben.locator('.lib-card .lib-name').allTextContents(), ['Azul', 'Pairs Game']);
  assert.equal(await ben.locator('[data-action="add-game"]').count(), 0);
  assert.equal(await ben.locator('[data-action="suggest-game"]').textContent(), '+ Suggest a game');
  assert.equal(await ben.locator('.lib-card [data-action="edit-game"]').count(), 0, 'his library is his: not even the copy they share is edited here');
  assert.deepEqual([await ben.locator('.lib-card [data-action="edit-facts"]').count(), await ben.locator('.lib-card [data-action="suggest-change"]').count()], [1, 1], 'what Azul is: she has it too');
  assert.equal(await overflow(ben), 0);
  // Back to Ben's page from his library, and to your own page from yours.
  assert.equal(await ben.locator('.back-link').textContent(), '‹ Ben’s page');
  await ben.click('.back-link');
  await ben.waitForSelector('.pf-head');
  assert.equal(await ben.evaluate(() => location.hash), '#player/p-ben');
  await go(ben, '#mylibrary');
  assert.equal(await ben.locator('.back-link').textContent(), '‹ Your page');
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
  assert.match(await page.locator('.pf-library').innerText(), /Pairs Game & Azul/, 'Ben’s favorite first');
  await page.click('.pf-library');
  await page.waitForTimeout(300);
  assert.deepEqual(await page.locator('.lib-card .lib-name').allTextContents(), ['Pairs Game', 'Azul'], 'Ben’s favorite first, though Azul is played more');
  const heartOn = (game) => page.locator('.lib-card', { hasText: game }).locator('.fav-btn');
  assert.equal(await heartOn('Pairs Game').getAttribute('aria-label'), 'Ben’s favorite');
  assert.equal(await heartOn('Pairs Game').evaluate((el) => el.tagName), 'SPAN', 'to look at, not a button');
  assert.equal(await heartOn('Azul').count(), 0, 'Ada’s favorite isn’t on Ben’s library');
  await go(page, '#mylibrary');
  assert.equal(await page.locator('.lib-card', { hasText: 'Azul' }).locator('button.fav-btn').getAttribute('aria-pressed'), 'true', 'Ada’s own, on hers');
  assert.deepEqual(page.errors, []);
});

test('a tournament on your page opens its own page; a friend opens theirs', async () => {
  const page = await as(ada, '?db=test#home');
  await page.locator('.pf-row', { hasText: 'Season' }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '#tournament/s-season');
  assert.equal((await page.locator('h1').first().textContent()).trim(), 'Season');
  assert.equal(await page.title(), 'Season · BBBGBB');
  assert.equal(await page.locator('[data-role="board-filter"]').count(), 0, 'no menu to switch tournaments');
  assert.equal(await page.locator('.standings tbody tr').count(), 4);
  await page.click('.back-link');
  await page.waitForSelector('.pf-head');
  await go(page, '#home');
  await page.locator('.pf-friend', { hasText: 'Ben' }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '#player/p-ben');
  await page.goBack();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '#home', 'back to your page');
  await go(page, '#notjoined');
  await page.locator('.nj-open', { hasText: 'Cleo' }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '#player/p-cleo', 'one who hasn’t joined, from Not joined yet');
});

test('a friend’s page: their games library, tournaments you’re both in, games together, head to head', async () => {
  const page = await as(ada, '?db=test#player/p-cleo');
  await page.waitForSelector('.pf-head');
  assert.equal(await page.locator('h1').textContent(), 'Cleo');
  assert.equal(await page.title(), 'Cleo · BBBGBB');
  assert.equal(await page.locator('.pf-sum').textContent(), 'Not joined yet · 2 games together · head to head: you 2, Cleo 0');
  assert.deepEqual(await page.locator('.pf-actions button').allTextContents(), ['Edit', 'Invite', 'Merge…', 'Remove'], 'what Ada (an admin) may do');
  const section = (title) => page.locator('.pf-section', { hasText: title });
  assert.match(await page.locator('.pf-library').innerText(), /Cleo’s games library\s+2 games\s+Al Cabohne & Root/i);
  const rows = (await section('both in').locator('.pf-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  assert.deepEqual(rows, ['Weekend Cleo 4th · you 2nd ›', 'Season Cleo 2nd · you 1st ›']);
  const games = (await section('Games together').locator('.pf-game').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  assert.deepEqual(games, ['1st Pairs Game Ben & you vs Cleo & Dev 22 Dec · Weekend C 2nd ›', '1st Azul Cleo, Ben & you 20 Dec · Weekend & Season · Season 1 C 3rd ›'], 'your place, who played, and hers');
  // Tap one for everything about it, as in My games history.
  const pairs = section('Games together').locator('.pf-game', { hasText: 'Pairs Game' });
  await pairs.locator('summary').first().click();
  const results = (await pairs.locator('.team-list > li').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  assert.deepEqual(results, ['1 A Ada B Ben', '2 C Cleo D Dev'], 'a block per team, its players together');
  assert.match(await pairs.locator('.pf-facts').innerText(), /^For\s+Weekend$/);
  assert.deepEqual(await pairs.locator('.pf-game-actions button').allTextContents(), ['Edit', 'Delete'], 'Ada is admin');
  assert.equal(await overflow(page), 0);

  const ben = await as(ada, '?db=test#player/p-ben');
  await ben.waitForSelector('.pf-head');
  assert.match(await ben.locator('.pf-sum').textContent(), /^Joined · 5 games together · head to head: you 2, Ben 0$/);
  assert.match(await ben.locator('.pf-library').innerText(), /2 games\s+Azul & Pairs Game/);
  const lines = await ben.locator('.pf-together').allTextContents();
  assert.deepEqual(lines, ['Ben & you vs Cleo & Dev', 'Ben, Fay & you', 'Ben, Eli & you', 'Ben, Cleo & you', 'You vs Ben'], 'who played');
  const places = await ben.locator('.pf-game').evaluateAll((all) => all.map((el) => [...el.querySelectorAll('summary .place')].map((p) => p.textContent).join(' ')));
  assert.deepEqual(places, ['1st 1st', '– –', '✓', '1st 2nd', '1st 2nd'], 'your place and his; once for a co-op game');
  // How it went is in the details: here the missions Ben's crew completed.
  const bomb = ben.locator('.pf-game', { hasText: 'Bomb Busters' });
  assert.doesNotMatch(await bomb.innerText(), /Crew|missions/);
  await bomb.locator('summary').first().click();
  assert.match(await bomb.locator('.session-facts').innerText(), /Completed missions: 1–3\s*Group: Crew/);
  assert.equal(await ben.locator('.pf-done summary').textContent(), 'Completed tournaments (1)');
  assert.deepEqual([...page.errors, ...ben.errors], []);
});

test('+ New: record a game, plan a game night, start a tournament; no tabs', async () => {
  const page = await as(ada, '?db=test#home');
  assert.equal(await page.locator('.tabs').isVisible(), false, 'the tabs are only for local test mode');
  const pick = async (item) => {
    await go(page, '#home'); // + New is on your page only
    await page.click('.new-btn:visible');
    await page.locator('#new-menu [role="menuitem"]', { hasText: item }).click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#new-menu:popover-open').count(), 0, 'the menu closes');
    return page.evaluate(() => location.hash);
  };
  await page.click('.new-btn:visible');
  assert.deepEqual(await page.locator('#new-menu [role="menuitem"] strong').allTextContents(), ['Record a game', 'Plan a game night', 'Start a new tournament']);
  const box = await page.locator('#new-menu').boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 345, 'the menu is on screen');
  await page.keyboard.press('Escape');
  assert.equal(await pick('Record a game'), '#record');
  assert.equal(await pick('Plan a game night'), '#tonight');
  assert.equal(await pick('Start a new tournament'), '#tournaments');
  assert.equal(await page.evaluate(() => document.activeElement?.name), 'tourney-name', 'straight to the name of the new one');
  const visitor = await as(null, '?db=test#home');
  assert.equal(await visitor.locator('.new-btn').isVisible(), false, 'nothing to make for visitors');
});

test('See all: every game you played, with Edit and Delete where you may', async () => {
  const page = await as(ada, '?db=test#home');
  await page.click('.pf-all');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '#mygames');
  assert.equal(await page.locator('.pf-game').count(), 5);
  assert.equal(await page.locator('.pf-game [data-action="edit-result"]').count(), 5, 'Ada is admin');
  const mine = await as(ben, '?db=test#mygames');
  assert.equal(await mine.locator('.pf-game').count(), 5);
  assert.equal(await mine.locator('.pf-game [data-action="edit-result"]').count(), 0, 'imported games are for admins');
  assert.equal(await overflow(mine), 0);
});

test('My games history: edit (and delete) from your page or the full list, and back to where you were', async () => {
  const page = await as(ada, '?db=test#home');
  const section = page.locator('.pf-section', { hasText: 'My games history' });
  assert.equal(await section.locator('h2').first().textContent(), 'My games history');
  assert.equal(await section.locator('.pf-editable').count(), 5, 'Ada runs the group: every game of hers');
  assert.equal(await section.locator('[data-action="edit-result"]:visible').count(), 0, 'no buttons until a game is tapped');
  await section.locator('.pf-editable summary').first().click();
  assert.deepEqual(await section.locator('.pf-game-actions:visible button').allTextContents(), ['Edit', 'Delete'], 'only that game’s');
  assert.equal(await overflow(page), 0);
  await section.locator('[data-action="edit-result"]:visible').click();
  await page.waitForSelector('#record-form');
  assert.equal(await page.locator('h1').first().textContent(), 'Edit game');
  await page.click('#record-form button[type=submit]');
  await page.waitForFunction(() => location.hash === '#home');
  await page.waitForSelector('.pf-head');
  assert.match(await toast(page), /Saved changes to/);

  await go(page, '#mygames');
  assert.equal(await page.locator('h1').first().textContent(), 'My games history');
  assert.equal(await page.title(), 'My games history · BBBGBB');
  await page.locator('.pf-editable summary').first().click();
  await page.locator('[data-action="edit-result"]:visible').click();
  await page.waitForSelector('#record-form');
  await page.click('[data-action="cancel-edit"]');
  await page.waitForFunction(() => location.hash === '#mygames');
  assert.deepEqual(page.errors, []);
});

test('a player’s lists: themselves, players they added, and joined players they play with', async () => {
  await db.as(ben.id, `insert into public.people (id, name) values ('p-zed', 'Zed')`);
  await db.as(ben.id, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', 'p-zed')`);
  const page = await as(ben, '?db=test#home');
  const friends = () => friendNames(page);
  assert.deepEqual(await friends(), ['Ada', 'Zed'], 'Ada joined and plays with him; Zed he added; not Cleo, Dev, Eli or Fay (not joined, not his)');
  await go(page, '#record');
  while (await page.locator('[data-role="tournament"]:checked').count()) {
    await page.locator('[data-role="tournament"]:checked').first().click();
    await page.waitForTimeout(100);
  }
  assert.deepEqual(await page.locator('#place-grid .player-cell > span:last-child').allInnerTexts(), ['Ben']);
  assert.deepEqual(await page.locator('#add-player .tp-add-opt > span:nth-child(2)').allInnerTexts(), ['Ada', 'Zed']);
  await go(page, '#tournament/t-weekend');
  assert.match(await page.locator('.tp-game').first().innerText(), /Cleo|Dev|Eli|Fay/, 'shared games still show everyone in them');

  const admin = await as(ada, '?db=test#home');
  const adminFriends = () => friendNames(admin);
  const adminPicker = async () => {
    await go(admin, '#tonight');
    const names = (await admin.locator('.tn-who .owner-opt').allInnerTexts()).map((t) => t.trim());
    await go(admin, '#home');
    return names;
  };
  assert.deepEqual(await adminFriends(), ['Ben', 'Cleo', 'Dev', 'Eli', 'Fay'], 'her friends: Ben joined and plays with her; the rest she added; not Ben’s Zed');
  assert.equal((await adminPicker()).some((n) => n.includes('Zed')), true, 'the admin’s pickers list everyone');
  await admin.click('.pf-name-btn');
  await admin.locator('[data-role="player-view"]').check();
  await admin.waitForSelector('.pf-mode');
  assert.deepEqual(await adminFriends(), ['Ben', 'Cleo', 'Dev', 'Eli', 'Fay'], 'the same friends in player view');
  assert.equal((await adminPicker()).some((n) => n.includes('Zed')), false, 'in player view the pickers don’t');
  assert.deepEqual([...page.errors, ...admin.errors], []);
});

test('a shared box: your copy, co-owned with a friend who has joined once they say yes; then only they take themselves off', async () => {
  const page = await as(ben, '?db=test#mylibrary');
  await page.waitForSelector('.view-head');
  await page.click('[data-action="add-game"]');
  await page.waitForSelector('#game-dialog[open]');
  await page.fill('#game-form [name="name"]', 'Catan');
  assert.equal((await page.locator('#own-copy .own-copy-who').innerText()).replace(/^\S+\s+/, ''), 'Your copy');
  const adaOpt = page.locator('#own-copy label.owner-opt', { hasText: 'Ada' });
  assert.match(await adaOpt.innerText(), /asks them/i);
  await adaOpt.locator('input').check();
  await page.click('#game-form button[type="submit"]');
  await page.waitForSelector('#game-dialog', { state: 'hidden' });
  assert.match(await toast(page), /Catan added to the library\. Asked Ada to confirm\./);
  const owners = async () => (await db.query(`select array_agg(o.person_id order by o.person_id) owners from public.copies c
      join public.copy_owners o on o.copy_id = c.id join public.games g on g.id = c.game_id where g.name = 'Catan' group by c.id`)).rows.map((c) => c.owners);
  assert.deepEqual(await owners(), [['p-ben']], 'his copy; Ada not yet');
  await page.locator('.lib-card', { hasText: 'Catan' }).locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-dialog[open]');
  assert.match(await page.locator('#own-copy label.owner-opt', { hasText: 'Ada' }).innerText(), /asked/i);
  await page.click('#game-dialog [data-action="close-dialog"]');

  // Ada says yes, on her page: now it's one box, shared.
  const adas = await as(ada, '?db=test#home');
  await adas.waitForSelector('.pf-request');
  assert.match((await adas.locator('.pf-request', { hasText: 'Catan' }).innerText()).replace(/\s+/g, ' '), /Ben says you co-own a copy of Catan with them\. Yes, we do No/);
  await adas.locator('.pf-request', { hasText: 'Catan' }).locator('[data-action="request-yes"]').click();
  await adas.waitForTimeout(500);
  assert.match(await toast(adas), /You and Ben co-own Catan now\./);
  assert.deepEqual(await owners(), [['p-ada', 'p-ben']]);
  await page.reload();
  await page.waitForSelector('.lib-card');
  await page.locator('.lib-card', { hasText: 'Catan' }).locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-dialog[open]');
  assert.equal(await page.locator('#own-copy label.owner-opt', { hasText: 'Ada' }).locator('input').isDisabled(), true, 'on it: hers to take off');
  assert.deepEqual([...page.errors, ...adas.errors], []);
});

test('suggest a game for a friend who has joined: one on BBBGBB, or a new one; they add it, change it first, or say no', async () => {
  const page = await as(ada, '?db=test#library/p-ben');
  await page.waitForSelector('.lib-card');
  await page.click('[data-action="suggest-game"]');
  await page.waitForSelector('#game-dialog[open]');
  assert.equal(await page.locator('#game-dialog-title').textContent(), 'Suggest a game for Ben');
  assert.equal(await page.locator('#owner-fieldset').isVisible(), false);
  assert.match(await page.locator('#suggest-note').textContent(), /Ben gets it on their page/);
  assert.equal(await page.locator('#game-save').textContent(), 'Send suggestion');
  // One already on BBBGBB: Suggest it, from what turns up as you type.
  await page.fill('#game-form [name="name"]', 'roo');
  await page.waitForSelector('#game-found [data-action="suggest-found"]');
  await page.click('#game-found [data-action="suggest-found"]');
  await page.waitForTimeout(500);
  assert.match(await toast(page), /Suggested Root for Ben’s library\./);
  // A new one: added to BBBGBB, then suggested.
  await page.click('[data-action="suggest-game"]');
  await page.waitForSelector('#game-dialog[open]');
  await page.fill('#game-form [name="name"]', 'Everdell');
  await page.click('#game-form button[type="submit"]');
  await page.waitForTimeout(600);
  assert.match(await toast(page), /Suggested Everdell for Ben’s library\./);

  const bens = await as(ben, '?db=test#home');
  await bens.waitForSelector('.pf-request');
  const request = (game) => bens.locator('.pf-request', { hasText: game });
  assert.match((await request('Root').innerText()).replace(/\s+/g, ' '), /Ada suggests Root for your library\. Add it Change & add No thanks/);
  await request('Root').locator('[data-action="request-yes"]').click();
  await bens.waitForTimeout(500);
  assert.match(await toast(bens), /Root is in your library now\./);
  assert.equal(Number((await db.query(`select count(*) n from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = 'g-root' and o.person_id = 'p-ben'`)).rows[0].n), 1);
  await request('Everdell').locator('[data-action="request-no"]').click();
  await bens.waitForTimeout(500);
  // Change & add: in his library, then open to fit his.
  await db.value(ada.id, 'select public.suggest_game($1, $2)', ['g-wing', 'p-ben']);
  await bens.reload();
  await bens.waitForSelector('.pf-request');
  await request('Wingspan').locator('[data-action="request-change-add"]').click();
  await bens.waitForSelector('#game-dialog[open]');
  assert.equal(await bens.locator('#game-dialog-title').textContent(), 'Edit Wingspan');
  assert.equal((await bens.locator('#own-copy .own-copy-who').innerText()).replace(/^\S+\s+/, ''), 'Your copy');
  await bens.click('#game-dialog [data-action="close-dialog"]');
  assert.equal(Number((await db.query(`select count(*) n from public.games where name = 'Everdell'`)).rows[0].n), 0, 'made just for it, owned by nobody: gone');
  assert.match(await page.reload().then(() => page.waitForSelector('.lib-card')).then(() => page.locator('.lib-grid').innerText()), /Root/, 'in Ben’s library');
  assert.deepEqual([...page.errors, ...bens.errors], []);
});

test('Remove from my library: the copy goes from yours; whoever shares it keeps it', async () => {
  const page = await as(ada, '?db=test#mylibrary');
  await page.waitForSelector('.lib-card');
  await page.locator('.lib-card', { hasText: 'Wingspan' }).locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-dialog[open]');
  assert.match(await page.locator('#own-copy').innerText(), /Also: Dev’s copy/, 'others’ copies: theirs');
  await page.click('[data-action="remove-from-library"]');
  await page.waitForTimeout(500);
  assert.match(page.dialogs.at(-1), /^Remove Wingspan from your library\?/);
  assert.deepEqual(await page.locator('.lib-card .lib-name').allTextContents(), ['Azul']);
  const owners = (await db.query(`select o.person_id from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = 'g-wing'`)).rows.map((r) => r.person_id);
  assert.deepEqual(owners, ['p-dev'], 'Dev keeps his');
  assert.deepEqual(page.errors, []);
});

test('adding a game someone already added: it shows as you type, and adds a copy of the same game; Recently added', async () => {
  const page = await as(ben, '?db=test#mylibrary');
  await page.waitForSelector('.lib-card');
  await page.click('[data-action="add-game"]');
  await page.waitForSelector('#game-dialog[open]');
  await page.fill('#game-form [name="name"]', 'p');
  await page.waitForTimeout(400);
  assert.equal(await page.locator('#game-found').isVisible(), false, 'one letter: nothing yet');
  await page.fill('#game-form [name="name"]', 'pai');
  await page.waitForSelector('#game-found .gf-row');
  assert.match(await page.locator('#game-found').innerText(), /Pairs Game\s+4–8 players\s+In the library/, 'his already');
  await page.fill('#game-form [name="name"]', 'wing');
  await page.waitForSelector('#game-found .gf-row:has-text("Wingspan")');
  assert.match(await page.locator('#game-found .gf-row').innerText(), /Wingspan\s+1–5 players · ~70 min/);
  await page.click('#game-found [data-action="own-game"]');
  await page.waitForSelector('#game-dialog', { state: 'hidden' });
  await page.waitForSelector('#toast.show:has-text("Wingspan is in your library now.")'); // (after the reload that follows the dialog)
  assert.equal(Number((await db.query(`select count(*) n from public.games where name = 'Wingspan'`)).rows[0].n), 1, 'the same Wingspan, not a second one');
  await page.selectOption('#lib-sort', 'added');
  assert.equal(await page.locator('.lib-card .lib-name').first().textContent(), 'Wingspan', 'Recently added: Wingspan first');

  // A new player sees nobody's games yet, but finds them.
  const zoe = { id: await db.login('zoe@example.test'), email: 'zoe@example.test' };
  await db.value(zoe.id, 'select public.start_player($1)', ['Zoe']);
  const fresh = await as(zoe, '?db=test#mylibrary');
  await fresh.waitForSelector('.view-head');
  await fresh.click('[data-action="add-game"]');
  await fresh.fill('#game-form [name="name"]', 'azu');
  await fresh.waitForSelector('#game-found .gf-row');
  await fresh.click('#game-found [data-action="own-game"]');
  await fresh.waitForSelector('.lib-card');
  assert.deepEqual(await fresh.locator('.lib-card .lib-name').allTextContents(), ['Azul']);
  assert.equal(await overflow(fresh), 0);
  assert.deepEqual([...page.errors, ...fresh.errors], []);
});

test('requests: ask to share someone’s copy, they say yes; a change suggested in words (from before votes), they mark it done', async () => {
  await db.value(ben.id, 'select public.own_game($1)', ['g-wing']); // Ben added his own Wingspan, but it's Ada's box too
  const page = await as(ben, '?db=test#mylibrary');
  const wing = page.locator('.lib-card', { hasText: 'Wingspan' });
  await wing.waitFor();
  await page.evaluate(() => (window.prompt = () => 'We bought it together'));
  await wing.locator('[data-action="ask-share"]').click(); // on Ada's copy (Dev hasn't joined: Ben looks after his)
  await page.waitForSelector('.pf-asked, .lib-card :text("asked to share")');
  assert.match(await toast(page), /Asked Ada to share Wingspan\./);
  await go(page, '#home');
  assert.match(await page.locator('.pf-requests').innerText(), /Asked Ada to share Wingspan \(waiting\)/);

  const ada2 = await as(ada, '?db=test#home');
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
  const hive = page.locator('.lib-card', { hasText: 'Hive' });
  await hive.waitFor();
  assert.equal(await hive.locator('[data-action="edit-game"]').count(), 0);
  assert.equal(await hive.locator('[data-action="suggest-change"]').count(), 1);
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

test('box pictures show whole and at their own shape: white margins trimmed, the frame follows the box', async () => {
  const page = await as(ada, '?db=test#library');
  await page.waitForSelector('.lib-card');
  const [banded, tall] = await page.evaluate(() => {
    const make = (w, h, box) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const x = c.getContext('2d');
      x.fillStyle = '#fff';
      x.fillRect(0, 0, w, h);
      x.fillStyle = '#c33';
      x.fillRect(...box);
      return c.toDataURL('image/png');
    };
    return [make(200, 200, [0, 50, 200, 100]), make(100, 200, [0, 0, 100, 200])]; // a wide box on a white square; a tall box
  });
  await db.query(`update public.games set image = $1 where id = 'g-azul'`, [banded]);
  await db.query(`update public.games set image = $1 where id = 'g-root'`, [tall]);
  await page.reload();
  await page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll('.lib-img')];
    return imgs.length >= 2 && imgs.every((i) => i.complete && i.dataset.trimmed);
  });
  await page.waitForTimeout(100);
  const frame = (name) => page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: new RegExp(`^${name}$`) }) }).locator('.lib-thumb').first().boundingBox();
  const azul = await frame('Azul');
  const root = await frame('Root');
  assert.ok(azul.width / azul.height > 1.6, `the white bands are gone: a wide frame (${azul.width}×${azul.height})`);
  assert.ok(root.height / root.width > 1.4, `the tall box shows tall, uncut (${root.width}×${root.height})`);
  const card = (name) => page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: new RegExp(`^${name}$`) }) }).first();
  assert.equal(await card('Azul').evaluate((el) => el.classList.contains('wide-pic')), true, 'a wide box gets the wide layout');
  const area = (b) => b.width * b.height;
  assert.ok(area(azul) > area(root) * 0.7 && area(azul) < area(root) * 1.5, `about as big as a tall one (${azul.width}×${azul.height} vs ${root.width}×${root.height})`);
  const name = await card('Azul').locator('.lib-name').boundingBox();
  assert.ok(name.x > azul.x + azul.width && name.y < azul.y + azul.height, 'the name beside it');
  const chips = await card('Azul').locator('.chips').boundingBox();
  assert.ok(chips.y >= azul.y + azul.height, 'the chips below both');
  assert.equal(await card('Root').evaluate((el) => el.classList.contains('wide-pic')), false, 'a tall box stays beside the name');
  await page.reload();
  await page.waitForFunction(() => document.querySelector('.lib-card.wide-pic'));
  assert.equal(await card('Azul').evaluate((el) => el.classList.contains('wide-pic')), true, 'and again after a reload');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('remove a player you added: their games stay, with their name; Remove friend takes someone who joined off your lists', async () => {
  await addPlayer(ben.id, 'p-xav', 'Xavier');
  await recordRows(ben.id, 'r-xav', ['p-xav', 'p-ben']);
  const page = await as(ben, '?db=test#home');
  const friends = () => friendNames(page);
  assert.deepEqual(await friends(), ['Ada', 'Xavier']);

  // Remove Xavier: the game stays in Ben's history, with Xavier in it; Xavier is on no list any more.
  await go(page, '#player/p-xav');
  assert.deepEqual(await page.locator('.pf-actions button').allTextContents(), ['Edit', 'Invite', 'Merge…', 'Remove']);
  await page.click('[data-action="remove-player"]');
  await page.waitForTimeout(500);
  assert.match(page.dialogs.at(-1), /^Remove Xavier\?\n\nXavier played in 1 recorded game\. Those games stay as they are, with Xavier’s name in them, so nobody’s history or standings change\./);
  assert.equal(await page.evaluate(() => location.hash), '#home');
  assert.deepEqual(await friends(), ['Ada']);
  const azul = page.locator('.pf-game', { hasText: 'Azul' }).first();
  await azul.locator('summary').first().click();
  assert.match(await azul.locator('.result-list').innerText(), /Xavier/, 'still in the game, by name');
  assert.equal((await db.query(`select removed from public.people where id = 'p-xav'`)).rows[0].removed, true);
  await go(page, '#record');
  while (await page.locator('[data-role="tournament"]:checked').count()) {
    await page.locator('[data-role="tournament"]:checked').first().click();
    await page.waitForTimeout(100);
  }
  assert.equal(await page.locator('#add-player .tp-add-opt', { hasText: 'Xavier' }).count(), 0, 'not in the pickers');

  // Remove friend: Ada leaves his lists (their games together stay); Ask to be friends brings her back.
  await go(page, '#player/p-ada');
  await page.click('[data-action="friend-remove"]');
  await page.waitForTimeout(500);
  assert.match(page.dialogs.at(-1), /^Remove Ada from your friends\?\n\nAda leaves your Friends and the pickers\. Your games together stay, for both of you\./);
  assert.deepEqual(await page.locator('.pf-actions button').allTextContents(), ['Ask to be friends']);
  await go(page, '#home');
  assert.deepEqual(await friends(), []);
  assert.ok((await page.locator('.pf-game').count()) > 0, 'his games with her are still in his history');
  await go(page, '#player/p-ada');
  await page.click('[data-action="friend-ask"]');
  await page.waitForTimeout(500);
  assert.match(await page.locator('.pf-actions').innerText(), /Remove friend/, 'back on his lists');
  await go(page, '#home');
  assert.deepEqual(await friends(), ['Ada']);
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('as admin, Friends is your own friends (and you can ask anyone who joined)', async () => {
  await addPlayer(ben.id, 'p-kim', 'Kim');
  const page = await as(ada, '?db=test#home');
  const friends = () => friendNames(page);
  assert.deepEqual(await friends(), ['Ben', 'Cleo', 'Dev', 'Eli', 'Fay'], 'not Ben’s Kim');
  await page.click('[data-action="find-friends"]');
  await page.fill('#find-q', 'Be');
  await page.waitForTimeout(600);
  assert.match(await page.locator('#find-results').innerText(), /Ben\s+In your friends/);
  assert.deepEqual(page.errors, []);
});

test('a game in My games history opens to everything about it: everyone’s place, what it counted for, who recorded it', async () => {
  // An imported game of Azul (Ada 1st, Ben 2nd, Cleo 3rd, with turn order) for Weekend and the league, given a note.
  await db.as(ada.id, `update public.plays set notes = 'A close one' where id = 'r-1'`);
  const page = await as(ada, '?db=test#mygames');
  await page.waitForSelector('.pf-expandable');
  const row = page.locator('.pf-game', { hasText: '20 Dec' }).filter({ hasText: 'Azul' });
  // Closed: her place, the game, who played, when and what for (as on a friend's or a tournament's page).
  assert.equal(await row.locator('summary .pf-together').innerText(), 'Ben, Cleo & you');
  assert.equal((await row.locator('summary .muted').innerText()).trim(), '20 Dec · Weekend & Season · Season 1');
  assert.equal(await row.locator('.pf-game-more').isVisible(), false);
  await row.locator('summary').first().click();
  const results = (await row.locator('.result-list li').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  assert.deepEqual(results, ['1 2 A Ada', '2 1 B Ben', '3 3 C Cleo'], 'everyone (place, turn)');
  const facts = Object.fromEntries(
    await row.locator('.pf-facts > div').evaluateAll((divs) => divs.map((d) => [d.querySelector('dt').textContent, d.querySelector('dd').innerText.replace(/\s+/g, ' ').trim()]))
  );
  assert.deepEqual(facts, {
    For: 'Weekend & Season · Season 1',
  });
  // When it was played; who recorded it only once you open that.
  const played = row.locator('.pl-history');
  assert.equal((await played.locator('.pl-line').innerText()).replace(/\s+/g, ' ').trim(), 'Played Sun, 20 Dec 2026 ›');
  assert.equal(await played.locator('.pl-log').isVisible(), false);
  await played.locator('summary').click();
  assert.match(await played.locator('.pl-log').innerText(), /^Recorded, from the old data file/); // (on the live site: by the admin, as its migration made them)
  assert.equal(await row.locator('.pf-facts a').first().getAttribute('href'), '#tournament/t-weekend');
  assert.equal(await row.locator('.notes').innerText(), '“A close one”');
  assert.deepEqual(await row.locator('.pf-game-actions button').allTextContents(), ['Edit', 'Delete']);

  // A game recorded on the site: who and when.
  await recordGame(page, { tournament: 'Weekend', game: 'Root', places: { Ada: 1, Dev: 2 }, others: ['Ben', 'Cleo', 'Eli', 'Fay'] });
  await go(page, '#mygames');
  const root = page.locator('.pf-game', { hasText: 'Root' }).first();
  await root.locator('summary').first().click();
  await root.locator('.pl-line').click();
  assert.match(await root.locator('.pl-log').innerText(), /^Recorded by you, \d{1,2} \w{3} \d{4}, \d{2}:\d{2}$/);
  // Ben opens a game he played but didn't record: everything, but no Edit or Delete.
  const bens = await as(ben, '?db=test#mygames');
  await bens.waitForSelector('.pf-expandable');
  const his = bens.locator('.pf-game', { hasText: 'Azul' }).first();
  await his.locator('summary').first().click();
  assert.ok((await his.locator('.result-list li').count()) >= 2);
  assert.equal(await his.locator('.pf-game-actions').count(), 0);
  assert.equal(await overflow(page), 0);
  assert.deepEqual([...page.errors, ...bens.errors], []);
});

test('back links go where you came from: a friend’s page back to yours; their tournament back to them', async () => {
  const page = await as(ada, '?db=test#home');
  await page.waitForSelector('.pf-head');
  const back = () => page.locator('.back-link').first();
  // Your page → Cleo (from Not joined yet) → back to Not joined yet; from your page → back to your page.
  await go(page, '#notjoined');
  await page.locator('.nj-open', { hasText: 'Cleo' }).click();
  await page.waitForSelector('.pf-head');
  assert.equal(await back().textContent(), '‹ Not joined yet');
  await go(page, '#home');
  await page.locator('.pf-friend', { hasText: 'Ben' }).click();
  await page.waitForSelector('.pf-head');
  assert.equal(await back().textContent(), '‹ Your page');
  assert.equal(await back().getAttribute('href'), '#home');
  // Ben's page → Weekend → back to Ben's page; and so it stays while you look around the tournament.
  await page.locator('.pf-section', { hasText: 'both in' }).locator('.pf-row', { hasText: 'Weekend' }).click();
  await page.waitForSelector('.tp-head');
  assert.equal(await back().textContent(), '‹ Ben’s page');
  await back().click();
  await page.waitForSelector('.pf-head');
  assert.equal(await page.evaluate(() => location.hash), '#player/p-ben');
  // A tournament from your own page goes back to yours.
  await go(page, '#home');
  await page.locator('.pf-row', { hasText: 'Weekend' }).click();
  await page.waitForSelector('.tp-head');
  assert.equal(await back().textContent(), '‹ Your page');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('a game’s colour: its box’s own by default (from the picture), or one picked in its edit dialog', async () => {
  const page = await as(ada, '?db=test#mylibrary');
  await page.waitForSelector('.lib-card');
  // A red box on white, as a picture.
  const red = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 60;
    c.height = 80;
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff';
    x.fillRect(0, 0, 60, 80);
    x.fillStyle = '#d03020';
    x.fillRect(8, 8, 44, 64);
    x.fillStyle = '#ffffff';
    x.fillRect(20, 30, 20, 10); // a white title on it
    return c.toDataURL('image/png');
  });
  await db.query(`update public.games set image = $1 where id = 'g-azul'`, [red]);
  await page.reload();
  await page.waitForSelector('.lib-card');
  const accent = (sel) => page.locator(sel).first().evaluate((el) => getComputedStyle(el).getPropertyValue('--accent').trim());
  await page.waitForFunction(() => /^#d|^#c/.test(getComputedStyle(document.querySelector('.lib-card[data-accent="g-azul"]')).getPropertyValue('--accent').trim()));
  const boxRed = await accent('.lib-card[data-accent="g-azul"]');
  assert.match(boxRed, /^#[cd][0-9a-f][23][0-9a-f][12][0-9a-f]$/, `the box’s red: ${boxRed}`);
  const set = ['#e04f39', '#1f9e89', '#3a6ea5', '#f2b632', '#7b4fa0', '#e07a9a', '#5a8f3c', '#d9822b'];
  assert.ok(set.includes(await accent('.lib-card[data-accent="g-wing"]')), 'Wingspan (no picture): one of the set colours');

  // Edit: From the box (its red) is picked; choose a set colour instead. (No keyboard popping up: the name isn't focused.)
  await page.locator('.lib-card[data-accent="g-azul"] [data-action="edit-game"]').click();
  await page.waitForSelector('#game-dialog[open]');
  assert.notEqual(await page.evaluate(() => document.activeElement?.name), 'name', 'editing: the name isn’t focused');
  await page.waitForFunction(() => document.querySelector('#color-options .color-label')?.textContent === 'From the box');
  assert.equal(await page.locator('#color-options input[value=""]').isChecked(), true);
  await page.click('#color-options label[title="#1f9e89"]');
  await page.click('#game-form button[type="submit"]');
  await page.waitForSelector('#game-dialog', { state: 'hidden' });
  await page.waitForTimeout(400);
  assert.equal((await db.query(`select color c from public.copies where game_id = 'g-azul'`)).rows[0].c, '#1f9e89');
  assert.equal(await accent('.lib-card[data-accent="g-azul"]'), '#1f9e89');
  await go(page, '#mygames');
  assert.equal(await accent('.pf-game[data-accent="g-azul"]'), '#1f9e89', 'its rows in My games history too');

  // Any colour (the rainbow).
  await go(page, '#mylibrary');
  await page.locator('.lib-card[data-accent="g-azul"] [data-action="edit-game"]').click();
  await page.waitForSelector('#game-dialog[open]');
  await page.locator('#color-custom').fill('#123456');
  assert.equal(await page.locator('#color-options .color-custom.is-picked').count(), 1);
  await page.click('#game-form button[type="submit"]');
  await page.waitForSelector('#game-dialog', { state: 'hidden' });
  await page.waitForTimeout(400);
  assert.equal((await db.query(`select color c from public.copies where game_id = 'g-azul'`)).rows[0].c, '#123456');
  assert.equal(await accent('.lib-card[data-accent="g-azul"]'), '#123456');

  // Back to From the box.
  await page.locator('.lib-card[data-accent="g-azul"] [data-action="edit-game"]').click();
  await page.waitForSelector('#game-dialog[open]');
  await page.click('#color-options .color-auto');
  await page.click('#game-form button[type="submit"]');
  await page.waitForSelector('#game-dialog', { state: 'hidden' });
  await page.waitForTimeout(400);
  assert.equal((await db.query(`select color c from public.copies where game_id = 'g-azul'`)).rows[0].c, null);
  assert.equal(await accent('.lib-card[data-accent="g-azul"]'), boxRed);
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('editing a game: its picture shows whole, at its own shape; a wide one is bigger, above its buttons', async () => {
  const page = await as(ada, '?db=test#mylibrary');
  await page.waitForSelector('.lib-card');
  const pic = (w, h) => page.evaluate(([w, h]) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const x = c.getContext('2d');
    x.fillStyle = '#2b6cb0';
    x.fillRect(0, 0, w, h);
    return c.toDataURL('image/png');
  }, [w, h]);
  await db.query(`update public.games set image = $1 where id = 'g-azul'`, [await pic(240, 120)]);
  await db.query(`update public.games set image = $1 where id = 'g-wing'`, [await pic(100, 170)]);
  await page.reload();
  await page.waitForSelector('.lib-card');
  const shape = async (id) => {
    await page.locator(`.lib-card[data-accent="${id}"] [data-action="edit-game"]`).click();
    await page.waitForSelector('#game-dialog[open]');
    await page.waitForFunction(() => document.querySelector('#image-preview img')?.complete);
    await page.waitForTimeout(100);
    const got = await page.evaluate(() => {
      const img = document.querySelector('#image-preview img');
      const r = img.getBoundingClientRect();
      return { ratio: +(r.width / r.height).toFixed(2), wide: document.querySelector('#image-preview').classList.contains('is-wide'), width: Math.round(r.width) };
    });
    await page.click('#game-dialog [data-action="close-dialog"]');
    return got;
  };
  const wide = await shape('g-azul');
  assert.equal(wide.ratio, 2, 'the whole wide box: 2 to 1, uncut');
  assert.equal(wide.wide, true);
  assert.ok(wide.width > 150, `bigger than a tall one’s column: ${wide.width}px`);
  const tall = await shape('g-wing');
  assert.equal(tall.ratio, 0.59, 'the whole tall box, uncut');
  assert.equal(tall.wide, false);
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('editing a game: its lists are kept, folded, each heading saying what’s in it; a problem opens its section', async () => {
  await db.query(`update public.copies set expansions = '{Riverfolk,Underworld}' where game_id = 'g-wing' and id in (select copy_id from public.copy_owners where person_id = 'p-ada')`);
  await db.query(`update public.games set family = 'Woodland', roles = '{Marquise de Cat,Eyrie,Woodland Alliance}', role_label = 'Faction',
    setup = '[{"label":"Map","options":["Autumn","Winter"]}]'::jsonb where id = 'g-wing'`);
  const page = await as(ada, '?db=test#mylibrary');
  await page.waitForSelector('.lib-card');
  await page.locator('.lib-card[data-accent="g-wing"] [data-action="edit-game"]').click();
  await page.waitForSelector('#game-dialog[open]');
  const sections = ['#rules-section', '#family-section', '#exp-section', '#roles-section', '#setup-section', '#scenario-section'];
  for (const sel of sections) assert.equal(await page.locator(sel).getAttribute('open'), null, `${sel}: folded`);
  const counts = await page.locator('#game-form .sum-count').evaluateAll((els) => Object.fromEntries(els.map((el) => [el.dataset.count, el.textContent])));
  assert.deepEqual(counts, { rules: '', family: ' · Woodland', expansions: ' · 2', roles: ' · 3 factions', setup: ' · 1 choice', scenarios: '' });
  // Adding one keeps the count right.
  await page.click('#exp-section summary');
  await page.fill('#exp-new', 'Marauders');
  await page.click('[data-action="add-to-list"][data-list="expansion"]');
  await page.waitForTimeout(50);
  assert.equal(await page.locator('#exp-section .sum-count').textContent(), ' · 3');
  // A problem inside a folded section opens it.
  await page.fill('#exp-new', 'Riverfolk'); // typed again…
  await page.click('#exp-section summary'); // …and folded away
  await page.click('#game-form button[type="submit"]');
  await page.waitForTimeout(200);
  assert.match(await page.locator('#game-error').textContent(), /Riverfolk/);
  assert.equal(await page.locator('#exp-section').getAttribute('open'), '', 'opened, to fix it');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('editing a game: + opens roles, setup, scenarios, family and expansions; with nothing there you’re adding the first straight away', async () => {
  const page = await as(ada, '?db=test#mylibrary');
  await page.waitForSelector('.lib-card');
  const open = async () => {
    await page.locator('.lib-card[data-accent="g-wing"] [data-action="edit-game"]').click();
    await page.waitForSelector('#game-dialog[open]');
  };
  const focused = () => page.evaluate(() => document.activeElement.id || document.activeElement.className || document.activeElement.name);
  await open();
  assert.deepEqual(await page.locator('.plus-section .plus').evaluateAll((els) => els.map((el) => el.closest('details').id)), ['rules-section', 'roles-section', 'setup-section', 'exp-section', 'scenario-section', 'family-section']);
  await page.click('#roles-section .plus');
  assert.equal(await focused(), 'role-new');
  await page.keyboard.type('Red');
  await page.keyboard.press('Enter');
  await page.click('#setup-section .plus');
  assert.match(await focused(), /setup-label/);
  await page.keyboard.type('Map');
  await page.fill('.setup-new', 'Autumn');
  await page.click('.setup-choice [data-action="add-to-list"]');
  await page.click('#scenario-section .plus');
  assert.equal(await focused(), 'scenarioLabel');
  assert.equal(await overflow(page), 0);
  await page.click('#scenario-section .plus');
  assert.equal(await page.locator('#scenario-section').getAttribute('open'), null, '− closes it again');
  await page.click('#family-section .plus');
  assert.equal(await focused(), 'family');
  await page.click('#exp-section .plus');
  assert.equal(await focused(), 'exp-new');
  await page.click('#game-save');
  await page.waitForSelector('#game-dialog', { state: 'hidden' });
  const saved = (await db.query(`select roles, setup, scenario_count from public.games where id = 'g-wing'`)).rows[0];
  assert.deepEqual(saved, { roles: ['Red'], setup: [{ label: 'Map', options: ['Autumn'] }], scenario_count: null });
  // With something there: opened to look at, and no keyboard popping up; and an empty choice left behind isn't saved.
  await open();
  await page.click('#roles-section .plus');
  assert.notEqual(await focused(), 'role-new');
  await page.focus('#setup-section summary');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('.setup-choice').count(), 1);
  assert.deepEqual(page.errors, []);
});

test('a friend who has joined: their library is theirs (only what the game is, no Edit or Remove); Remove in yours takes your copy off', async () => {
  await adminVotesToo();
  // Ada (an admin) and Ben both own Azul; Ben has Pairs Game alone.
  const page = await as(ada, '?db=test#library/p-ben');
  await page.waitForSelector('.lib-card');
  for (const [game, action, label] of [['Azul', 'edit-facts', 'Edit details'], ['Pairs Game', 'suggest-change', 'Suggest a change']]) {
    const card = page.locator('.lib-card', { hasText: game });
    assert.equal(await card.locator('[data-action="edit-game"], [data-action="remove-game"]').count(), 0, `${game}: not Ada’s to change here`);
    assert.equal(await card.locator(`[data-action="${action}"]`).textContent(), label, 'what the game is: Azul is hers too');
  }
  // In her own library: Remove takes her copy off; Ben keeps his, and Azul stays on BBBGBB.
  await go(page, '#mylibrary');
  await page.locator('.lib-card', { hasText: 'Azul' }).locator('[data-action="remove-game"]').click();
  await page.waitForTimeout(500);
  assert.match(page.dialogs.at(-1), /^Remove Azul from your library\? Ben gets a note and chooses whether to keep it\.$/);
  assert.match(await toast(page), /Azul is off your library\. Ben gets a note\./);
  assert.deepEqual(await page.locator('.lib-card .lib-name').allTextContents(), ['Wingspan']);
  const azul = async () => (await db.query(`select o.person_id from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = 'g-azul' order by 1`)).rows.map((r) => r.person_id);
  assert.deepEqual(await azul(), ['p-ben']);
  assert.equal(Number((await db.query(`select count(*) n from public.games where id = 'g-azul'`)).rows[0].n), 1, 'the game stays');
  // Ben's note: keep it, or remove it too.
  const bens = await as(ben, '?db=test#home');
  await bens.waitForSelector('.pf-request');
  const note = bens.locator('.pf-request', { hasText: 'Azul' });
  assert.match((await note.innerText()).replace(/\s+/g, ' '), /Ada removed Azul from their games library\. You share the box: keep it in yours\? Keep it Remove it/);
  await note.locator('[data-action="request-yes"]').click();
  await bens.waitForTimeout(500);
  assert.match(await toast(bens), /Azul is off your library too\./);
  assert.deepEqual(await azul(), []);
  assert.deepEqual([...page.errors, ...bens.errors], []);
});

test('a friend’s library counts only the games you played together: head to head on top, everyone in them folded under it', async () => {
  // Ben also played Azul and the card game with Cleo, without Ada.
  await db.as(ben.id, `insert into public.plays (id, group_id, game_id, date) values ('r-bens', 'grp-bbbgbb', 'g-azul', '2026-12-26'), ('r-cards', 'grp-bbbgbb', 'g-cards', '2026-12-26')`);
  await db.as(ben.id, `insert into public.results (play_id, person_id, rank) values ('r-bens', 'p-ben', 1), ('r-bens', 'p-cleo', 2), ('r-cards', 'p-ben', 1), ('r-cards', 'p-cleo', 2)`);
  const page = await as(ada, '?db=test#library/p-ben');
  await page.waitForSelector('.lib-card');
  const card = (game) => page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: game }) });
  // Each row: place (empty under the crown), name, then its numbers.
  const rows = (board) =>
    board.locator('li').evaluateAll((lis) => lis.map((li) => [...li.querySelectorAll('.gb-pos, .gb-name, .gb-num')].map((x) => x.textContent.trim()).filter(Boolean).join(' ')));
  // Azul: Ada won both games with Ben; the one Ben won without her isn't counted.
  const azul = card('Azul');
  assert.equal(await azul.locator('.gb-title').first().textContent(), 'You and Ben');
  assert.deepEqual(await rows(azul.locator('.h2h')), ['You 2 2', '2 Ben 0 0']);
  assert.equal(await azul.locator('.h2h li.top .crown-sm').count(), 1, 'Ada on top, crowned');
  assert.match(await azul.locator('.h2h .gb-foot').textContent(), /^Played together 2× · last on /);
  assert.equal(await azul.locator('.gb-more').getAttribute('open'), null, 'everyone in those games: folded');
  await azul.locator('.gb-more summary').click();
  assert.deepEqual(await rows(azul.locator('.gb-more')), ['Ada 2 1.0', '2 Ben 0 3.3', '3 Cleo 0 4.0'], 'Ben’s win without her isn’t here');
  assert.equal(await page.getByText('All-time leaderboard').count(), 0);
  // Pairs Game: Ada and Ben won it as a team: one line for the two of them, not a win each and a tie.
  const pairs = card('Pairs Game');
  assert.deepEqual(await rows(pairs.locator('.h2h')), ['As a team 1']);
  assert.equal(await pairs.locator('.h2h .crown-sm').count(), 0);
  assert.match(await pairs.locator('.h2h .gb-foot').textContent(), /^Played together 1× · last on /);
  // The card game Ben played without Ada isn't in his card games here.
  assert.match(await page.locator('.lib-kind').innerText(), /Card games\s+0/);
  assert.equal(await overflow(page), 0);

  // In her own library: every game of it she played (Ben’s game without her isn’t one).
  await go(page, '#mylibrary');
  assert.equal(await page.locator('.game-board').count(), 0, 'about you: no leaderboard');
  const mine = async (p) => {
    await p.locator('.lib-card', { hasText: 'Azul' }).locator('a', { hasText: 'My stats' }).click();
    await p.waitForSelector('.st-game');
    return (await p.locator('.stat').allInnerTexts()).slice(0, 2).map((t) => t.replace(/\s+/g, ' ').trim().split(' ').slice(0, 2).join(' '));
  };
  assert.deepEqual(await mine(page), ['PLAYED 2', 'WON 2']);
  // Ben’s own library: all of his.
  const bens = await as(ben, '?db=test#mylibrary');
  await bens.waitForSelector('.lib-card');
  assert.match(await bens.locator('.lib-kind').innerText(), /Card games\s+1/);
  assert.deepEqual(await mine(bens), ['PLAYED 3', 'WON 1']);
  assert.deepEqual([...page.errors, ...bens.errors], []);
});

test('the library of a player who hasn’t joined counts only the games you played together too, and is still yours to look after', async () => {
  const page = await as(ada, '?db=test#library/p-cleo');
  await page.waitForSelector('.lib-card');
  const card = (game) => page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: game }) });
  // Cleo played Root with Dev and Al Cabohne solo, both without Ada.
  assert.equal(await card('Root').locator('.gb-none').textContent(), 'Not played together yet');
  assert.equal(await card('Al Cabohne').locator('.gb-none').last().textContent(), 'Not played together yet');
  assert.equal(await page.locator('.game-board, .role-stats').count(), 0, 'nothing of what she played without Ada');
  assert.equal(await page.locator('.lib-card [data-action="edit-game"]').count(), 2, 'still Ada’s to edit');
  // Once they've played it together: head to head, and the roles in that game only.
  await db.query(`insert into public.plays (id, group_id, game_id, date) values ('r-both', 'grp-bbbgbb', 'g-root', '2026-12-26')`);
  await db.query(`insert into public.results (play_id, person_id, rank, role) values ('r-both', 'p-cleo', 1, 'Alliance'), ('r-both', 'p-ada', 2, 'Eyrie')`);
  await page.reload();
  await page.waitForSelector('.lib-card');
  assert.equal(await card('Root').locator('.gb-title').first().textContent(), 'You and Cleo');
  assert.match(await card('Root').locator('.h2h .gb-foot').textContent(), /^Played together 1× · last on /);
  await card('Root').locator('.role-stats summary', { hasText: 'By faction' }).click();
  const roles = card('Root').locator('.role-stats[open] tr');
  assert.deepEqual(await roles.evaluateAll((trs) => trs.map((tr) => [...tr.cells].map((c) => c.textContent).join(' '))), ['Faction Played Wins', 'Alliance 1 1', 'Eyrie 1 0']);
  assert.equal(await page.getByText('All-time leaderboard').count(), 0);
  // Missions: the groups they're both in. A group that played without Ada isn't here; a game without any group is, to tick off.
  await go(page, '#library/p-eli');
  assert.deepEqual(await card('Bomb Busters').locator('.sc-group-name .fact-value').allTextContents(), ['Crew']);
  await db.query(`insert into public.scenario_groups (id, game_id, name, players) values ('c-eli', 'g-bomb', 'Without Ada', '{p-eli,p-fay}')`);
  await db.query(`insert into public.plays (id, group_id, game_id, date, coop_won, scenarios, scenario_group_id) values ('r-eli', 'grp-bbbgbb', 'g-bomb', '2026-12-26', true, '{1}', 'c-eli')`);
  await db.query(`insert into public.results (play_id, person_id) values ('r-eli', 'p-eli'), ('r-eli', 'p-fay')`);
  await db.query(`insert into public.games (id, name, coop, scenario_count) values ('g-crew', 'The Crew', true, 50)`);
  await db.query(`insert into public.copies (id, game_id) values ('cp-crew', 'g-crew')`);
  await db.query(`insert into public.copy_owners (copy_id, person_id) values ('cp-crew', 'p-eli')`);
  await page.reload();
  await page.waitForSelector('.lib-card');
  assert.deepEqual(await card('Bomb Busters').locator('.sc-group-name .fact-value').allTextContents(), ['Crew'], 'not the group without Ada');
  assert.equal(await card('The Crew').locator('.sc-num[data-n]').count(), 50, 'no group yet: its numbers to tick off');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});
