// The site on the shared database (?db=test), answered by a local database with the real SQL: visitors, signing in,
// recording, the duplicate warning, editing, conflicts, buttons that follow the rules, invites and Game night.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../helpers/database.mjs';
import { startServer, launch, openPage, go, overflow, toast, recordGame } from '../helpers/site.mjs';

let server, browser, db, ada, ben;
before(async () => {
  server = await startServer();
  browser = await launch();
});
after(async () => {
  await browser.close();
  await server.close();
});
beforeEach(async () => {
  db = await createDatabase(); // Ada is the group's admin, Ben a plain member
  ada = { id: await db.login('ada@example.test'), email: 'ada@example.test' };
  ben = { id: await db.login('ben@example.test'), email: 'ben@example.test' };
  await db.link(ada.id, 'Ada');
  await db.link(ben.id, 'Ben');
});
const as = (login, path) => openPage(browser, server.url, { db, login, path });
const playCount = async (game) => Number((await db.query('select count(*) n from public.plays where game_id = $1', [game])).rows[0].n);

test('a visitor sees only the sign-in page, whichever page the link is to', async () => {
  const page = await as(null);
  for (const view of ['#home', '#record', '#history', '#tournaments', '#library', '#library/p-cleo', '#tonight', '#players', '#player/p-cleo', '#mygames']) {
    await go(page, view);
    assert.equal(await page.locator('.welcome #email-form').count(), 1, view);
    assert.equal(await page.locator('.lib-card, .standings, .pf-head').count(), 0, view);
  }
  assert.equal(await page.locator('.needs-edit:visible').count(), 0);
  assert.equal(await page.locator('.welcome-more').count(), 0, 'no links to the tournaments or the library');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('signing in from a link carries on to the page it was for', async () => {
  const page = await openPage(browser, server.url, { db, login: ada, path: '?db=test#library/p-cleo' });
  await page.waitForSelector('.lib-card');
  assert.equal(await page.locator('h1').textContent(), 'Cleo’s games library');
});

test('Sign out at the bottom of every page, while signed in', async () => {
  const visitor = await as(null);
  assert.equal(await visitor.locator('#footer-account').isVisible(), false, 'nothing to sign out of');
  const page = await as(ada, '?db=test#library/p-cleo');
  const button = page.locator('.site-footer [data-action="sign-out"]');
  assert.equal(await button.isVisible(), true);
  await go(page, '#home');
  assert.equal(await button.isVisible(), true, 'on your page too');
  await button.click();
  await page.waitForSelector('.welcome');
  assert.match(page.dialogs.at(-1), /Sign out on this device\?/);
  assert.equal(await button.isVisible(), false, 'signed out: the sign-in page, and no button');
  assert.equal(await overflow(page), 0);
  assert.deepEqual([...visitor.errors, ...page.errors], []);
});

test('Continue with Google, once Google sign-in is switched on for the project', async () => {
  const off = await as(null);
  assert.equal(await off.locator('[data-action="sign-in-google"]').count(), 0, 'switched off: email only');
  assert.match(await off.locator('.welcome').innerText(), /No password: we email you a code\./);
  const page = await openPage(browser, server.url, { db, google: true });
  const button = page.locator('[data-action="sign-in-google"]');
  assert.equal(await button.textContent(), 'Continue with Google');
  assert.match(await page.locator('.welcome').innerText(), /continue with Google, or we email you a code/);
  assert.equal(await page.locator('#email-form').count(), 1, 'email as well');
  assert.equal(await overflow(page), 0);
  await button.click();
  await page.waitForURL(/\/auth\/v1\/authorize/);
  const to = new URL(page.url());
  assert.equal(to.searchParams.get('provider'), 'google');
  assert.equal(to.searchParams.get('redirect_to'), `${server.url}?db=test`, 'back to this site, on the same database');
  assert.equal(to.searchParams.get('code_challenge_method'), 's256');
  // Back from Google without signing in (Cancel): say why, and tidy the address.
  const back = await openPage(browser, server.url, { db, google: true, path: '?db=test&error=access_denied&error_description=The+user+said+no#home' });
  await back.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('Not signed in'));
  assert.equal(await toast(back), 'Not signed in: The user said no');
  assert.equal(new URL(back.url()).search, '?db=test');
  assert.deepEqual([...off.errors, ...page.errors, ...back.errors], []);
});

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
  assert.deepEqual(await rows(), ['Weekend Tournament · 2nd of 5 · avg 1.75 ›', 'Season Season · 1st of 4 · avg 1.00 ›'], 'running ones');
  assert.equal(await page.locator('.pf-done summary').textContent(), 'Completed tournaments (1)');
  await page.locator('.pf-done summary').click();
  assert.deepEqual((await rows()).at(-1), 'Old cup Tournament · 1st of 2 · avg 1.00 ›');
  const friends = page.locator('.pf-section', { hasText: 'Friends' });
  assert.match(await friends.innerText(), /Joined\s+B\s+Ben\s+Not joined yet\s+C\s+Cleo\s+D\s+Dev\s+E\s+Eli\s+F\s+Fay/i);
  const games = await page.locator('.pf-game .pf-game-text strong').allTextContents();
  assert.deepEqual(games, ['Pairs Game', 'Skibbo', 'Bomb Busters', 'Azul', 'Azul'], 'the five latest, newest first');
  assert.match(await page.locator('.pf-all').innerText(), /See all 5 games/);
  assert.match(await page.locator('.pf-game', { hasText: 'Bomb Busters' }).innerText(), /Completed missions 1–3/);
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('My games library: only the board games you own, most played first, no switches', async () => {
  // Three games of Wingspan, so most played (Wingspan 3, Azul 2) differs from A–Z.
  for (const n of [1, 2, 3]) {
    await db.query(`insert into public.plays (id, group_id, game_id, date) values ('r-w${n}', 'grp-bbbgbb', 'g-wing', '2026-12-2${n}')`);
    await db.query(`insert into public.results (play_id, person_id, rank) values ('r-w${n}', 'p-ada', 1), ('r-w${n}', 'p-dev', 2)`);
  }
  const page = await as(ada, '?db=test#home');
  await page.click('.pf-library');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '#mylibrary');
  assert.equal(await page.locator('h1').textContent(), 'My games library');
  assert.equal(await page.locator('#lib-sort').inputValue(), 'favorites', 'favorites first, then most played');
  assert.deepEqual(await page.locator('.lib-card .lib-name').allTextContents(), ['Wingspan', 'Azul']);
  assert.equal(await page.locator('.lib-kind').count(), 0, 'no card games here');
  assert.equal(await page.locator('#lib-mine').count(), 0, 'no Mine switch');
  await page.click('text=Everyone’s games and the card games');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '#library');
  assert.equal(await page.locator('h1').textContent(), 'Game library');
  assert.equal(await page.locator('.lib-card').count(), 7, 'everyone’s board games');
  assert.equal(await page.locator('.lib-kind').count(), 1, 'board and card games');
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
  const page = await as(ada, '?db=test#player/p-cleo');
  await page.waitForSelector('.pf-head');
  await page.click('.pf-library');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '#library/p-cleo');
  assert.equal(await page.locator('h1').textContent(), 'Cleo’s games library');
  assert.equal(await page.title(), 'Cleo’s games library · BBBGBB');
  assert.equal(await page.locator('#lib-sort').inputValue(), 'favorites');
  assert.deepEqual(await page.locator('.lib-card .lib-name').allTextContents(), ['Al Cabohne', 'Root']);
  assert.equal(await page.locator('.lib-kind').count(), 0, 'board games only');
  assert.equal(await page.locator('.lib-card button.fav-btn').count(), 0, 'no hearts of yours to tap on someone else’s library');
  // Cleo has no login, so Ada looks after her library: a new game is Cleo's.
  await page.click('[data-action="add-game"]');
  await page.waitForSelector('#game-dialog[open]');
  const ticked = await page.locator('#owner-options input:checked').evaluateAll((els) => els.map((e) => e.closest('label').innerText.trim()));
  assert.deepEqual(ticked.map((t) => t.replace(/\s+/g, ' ').replace(/^\S+ /, '')), ['Cleo']);
  await page.click('#game-dialog [data-action="close-dialog"]');

  // Ben has joined: only the copy he shares with Ada can be edited, and nothing can be added for him.
  const ben = await as(ada, '?db=test#library/p-ben');
  await ben.waitForSelector('.lib-card');
  assert.deepEqual(await ben.locator('.lib-card .lib-name').allTextContents(), ['Azul', 'Pairs Game']);
  assert.equal(await ben.locator('[data-action="add-game"]').count(), 0);
  assert.equal(await ben.locator('.lib-card', { hasText: 'Azul' }).locator('[data-action="edit-game"]').count(), 1);
  assert.equal(await ben.locator('.lib-card', { hasText: 'Pairs Game' }).locator('[data-action="edit-game"]').count(), 0);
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
  await page.locator('.pf-friend', { hasText: 'Cleo' }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '#player/p-cleo');
  await page.goBack();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '#home', 'back to your page');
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
  assert.deepEqual(games, ['Pairs Game Cleo 2nd, you 1st 22 Dec · Weekend', 'Azul Cleo 3rd, you 1st 20 Dec · Weekend & Season']);
  assert.equal(await overflow(page), 0);

  const ben = await as(ada, '?db=test#player/p-ben');
  await ben.waitForSelector('.pf-head');
  assert.match(await ben.locator('.pf-sum').textContent(), /^Joined · 5 games together · head to head: you 2, Ben 0$/);
  assert.match(await ben.locator('.pf-library').innerText(), /2 games\s+Azul & Pairs Game/);
  const lines = await ben.locator('.pf-together').allTextContents();
  assert.deepEqual(lines, ['Same team, 1st', 'Fay won', 'Completed missions 1–3 · Crew', 'Ben 2nd, you 1st', 'Ben 2nd, you 1st']);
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

test('a tournament’s page: its games, players and what you may do; old Leaderboard and History links open it', async () => {
  const page = await as(ada, '?db=test#home');
  await page.locator('.pf-row', { hasText: 'Season' }).click();
  await page.waitForTimeout(300);
  assert.deepEqual((await page.locator('.tp-games .game-card .game-title').allTextContents()).sort(), ['Azul', 'Root']);
  assert.equal(await page.locator('.tp-players input[data-role="roster"]:checked').count(), 4);
  assert.equal(await page.inputValue('.tp-manage [data-role="rename-tournament"]'), 'Season');
  assert.deepEqual(await page.locator('.tp-manage button').allTextContents(), ['Finish the season', 'Delete']);
  await page.click('[data-action="record-for-tournament"]');
  await page.waitForSelector('#record-form');
  assert.equal(await page.locator('[data-role="tournament"][value="s-season"]').isChecked(), true, 'Record a game counts for it');
  await go(page, '#history');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '#tournament/s-season', 'History opens the tournament');
  await db.as(ada.id, `insert into public.plays (id, group_id, game_id, date) values ('r-w6', 'grp-bbbgbb', 'g-azul', '2026-12-23')`);
  await db.as(ada.id, `insert into public.play_tournaments (play_id, tournament_id) values ('r-w6', 't-weekend')`);
  await db.as(ada.id, `insert into public.results (play_id, person_id, rank) values ('r-w6', 'p-ada', 1), ('r-w6', 'p-ben', 2)`);
  await page.reload();
  await go(page, '#tournaments');
  await page.locator('.tourney-row', { hasText: 'Weekend' }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '#tournament/t-weekend', 'All tournaments opens it too');
  assert.equal(await page.locator('.tp-games .game-card').count(), 5, 'the latest 5 of its 6 games');
  await page.click('[data-action="tournament-all"]');
  assert.equal(await page.locator('.tp-games .game-card').count(), 6);
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('the front page for visitors and logins that aren’t a player: sign in, or how to join', async () => {
  const visitor = await as(null, '?db=test#home');
  assert.equal(await visitor.locator('h1').textContent(), 'Welcome');
  assert.equal(await visitor.locator('#email-form').count(), 1);
  const newcomer = await as({ id: await db.login('new@example.test'), email: 'new@example.test' }, '?db=test#home');
  assert.match(await newcomer.locator('.welcome').innerText(), /signed in as new@example\.test, but not as a player yet/);
});

test('recording: saved as Ada’s, logged, and a second identical one is questioned', async () => {
  const page = await as(ada);
  const before = await playCount('g-root');
  await recordGame(page, { tournament: 'Weekend', game: 'Root', places: { Cleo: 1, Dev: 2 }, others: ['Ada', 'Ben', 'Eli', 'Fay'] });
  assert.match(await toast(page), /Saved! Cleo wins Root/);
  assert.equal(await playCount('g-root'), before + 1);
  const mine = (await db.query(`select recorded_by = $1 as mine from public.plays where game_id = 'g-root' order by created_at desc limit 1`, [ada.id])).rows[0];
  assert.equal(mine.mine, true);
  assert.match((await db.query('select summary from public.changes order by id desc limit 1')).rows[0].summary, /^Record Root .* Cleo wins$/);

  page.answer = false; // "Record it again anyway?" → no
  await recordGame(page, { tournament: 'Weekend', game: 'Root', places: { Cleo: 1, Dev: 2 }, others: ['Ada', 'Ben', 'Eli', 'Fay'] });
  assert.match(page.dialogs.at(-1), /You recorded Root with the same players \d+ minutes? ago\. Record it again anyway\?/);
  assert.equal(await playCount('g-root'), before + 1);
  assert.deepEqual(page.errors, []);
});

test('editing in History, and a stale edit refused', async () => {
  const page = await as(ada);
  await go(page, '#tournament/s-season');
  const editRoot = () => page.locator('.game-card', { hasText: 'Root' }).first().locator('[data-action="edit-result"]').click();
  await editRoot();
  await page.fill('#record-form textarea', 'Close game');
  await page.click('#record-form button[type=submit]');
  await page.waitForTimeout(800);
  assert.match(await toast(page), /Saved changes to Root/);
  assert.deepEqual((await db.query(`select notes, version from public.plays where id = 'r-2'`)).rows[0], { notes: 'Close game', version: 2 });

  await db.query(`update public.plays set notes = 'Changed on another phone' where id = 'r-2'`); // someone else, meanwhile
  assert.equal(await page.evaluate(() => location.hash), '#tournament/s-season', 'back on the tournament after saving');
  await editRoot(); // this page hasn't seen the other change yet
  await page.fill('#record-form textarea', 'Mine');
  await page.click('#record-form button[type=submit]');
  await page.waitForTimeout(800);
  assert.match(await toast(page), /Someone else changed this just now/);
  assert.equal((await db.query(`select notes from public.plays where id = 'r-2'`)).rows[0].notes, 'Changed on another phone');
  assert.deepEqual(page.errors, []);
});

test('buttons follow the rules: a member edits only their own games and players without a login', async () => {
  const page = await as(ben);
  await go(page, '#tournament/t-weekend');
  assert.equal(await page.locator('.game-card .gc-actions').count(), 0, 'imported games are for admins');
  const actions = (p) => p.locator('.pf-actions button').allTextContents();
  await go(page, '#player/p-ada');
  assert.deepEqual(await actions(page), [], 'Ada has joined: hers to change');
  await go(page, '#player/p-cleo');
  assert.deepEqual(await actions(page), ['Edit', 'Invite'], 'no Merge: Ben didn’t add Cleo');

  const admin = await as(ada);
  await go(admin, '#player/p-cleo');
  assert.deepEqual(await actions(admin), ['Edit', 'Invite', 'Merge…', 'Remove']);
  await go(admin, '#player/p-ben');
  assert.deepEqual(await actions(admin), ['Unlink login']);
  await go(admin, '#library');
  await admin.locator('.lib-card', { hasText: 'Azul' }).locator('[data-action="edit-game"]').click();
  const benChip = admin.locator('#owner-options label.owner-opt', { hasText: 'Ben' }).locator('input');
  assert.equal(await benChip.isChecked(), true);
  assert.equal(await benChip.isDisabled(), true, 'Ben looks after his own library');
  assert.deepEqual([...page.errors, ...admin.errors], []);
});

test('a login that isn’t a player yet sees nothing but how to join, on any page', async () => {
  const page = await as({ id: await db.login('new@example.test'), email: 'new@example.test' });
  for (const view of ['#players', '#record', '#library', '#tournaments']) {
    await go(page, view);
    assert.match(await page.locator('.welcome').innerText(), /not as a player yet/, view);
  }
  assert.equal(await page.locator('.needs-edit:visible').count(), 0);
});

test('invites: Ada invites Cleo, Cleo signs in and claims, the link is then used up', async () => {
  const page = await as(ada);
  await go(page, '#player/p-cleo');
  await page.locator('.pf-actions [data-action="invite-player"]').click();
  await page.waitForSelector('#invite-dialog[open]');
  const link = new URL(await page.inputValue('#invite-link'));
  assert.match(await page.locator('#invite-note').textContent(), /It works once, until/);
  const path = `?db=test&invite=${link.searchParams.get('invite')}`;

  const visitor = await as(null, path);
  await visitor.waitForSelector('.claim h1');
  await visitor.waitForTimeout(300);
  assert.equal(await visitor.locator('.claim h1').textContent(), 'Hi Cleo!');
  assert.match(await visitor.locator('.claim').innerText(), /Ada invited you to BBBGBB/);
  assert.equal(await visitor.locator('#email-form').count(), 1, 'asks her to sign in first');

  const cleo = await as({ id: await db.login('cleo@example.test'), email: 'cleo@example.test' }, path);
  await cleo.waitForSelector('[data-action="claim-invite"]');
  await cleo.click('[data-action="claim-invite"]');
  await cleo.waitForTimeout(800);
  assert.match(await toast(cleo), /Welcome, Cleo!/);
  await cleo.waitForSelector('.pf-head');
  assert.equal(await cleo.locator('.pf-head h1').textContent(), 'Cleo', 'on her own page');
  assert.equal((await db.loadAll(ada.id)).people.find((p) => p.name === 'Cleo').claimed, true);

  await page.reload();
  await page.waitForSelector('.pf-head');
  assert.match(await page.locator('.pf-sum').textContent(), /^Joined/);
  assert.deepEqual(await page.locator('.pf-actions button').allTextContents(), ['Unlink login']);

  const again = await as(null, path);
  await again.waitForSelector('.claim h1');
  await again.waitForTimeout(300);
  assert.equal(await again.locator('.claim h1').textContent(), 'This invite has been used');
  assert.deepEqual([...page.errors, ...cleo.errors], []);
});

test('Game night, signed in: who brings what', async () => {
  const page = await as(ada);
  await go(page, '#tonight');
  await page.click('[data-action="tonight-none"]');
  for (const who of ['Ada', 'Ben', 'Cleo']) await page.locator('.tn-who label.owner-opt', { hasText: who }).locator('input').check();
  await page.waitForTimeout(200);
  assert.deepEqual((await page.locator('.tn-card .tn-name').allTextContents()).sort(), ['Amerikaner', 'Azul', 'Root', 'Wingspan']);
  assert.match(await page.locator('.tn-card', { hasText: 'Root' }).innerText(), /Brought by\s+Cleo/i);
});

test('signing out', async () => {
  const page = await as(ada);
  await go(page, '#home');
  await page.click('.site-footer [data-action="sign-out"]');
  await page.waitForTimeout(1000);
  await page.waitForSelector('.view-head');
  await go(page, '#players');
  assert.equal(await page.locator('.welcome #email-form').count(), 1, 'signed out: the sign-in page');
});

/** Merging: someone adds a player, and records a game outside any tournament (rows as the site would save them). */
async function addPlayer(who, id, name) {
  await db.as(who, `insert into public.people (id, name) values ($1, $2)`, [id, name]);
  await db.as(who, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', $1)`, [id]);
}
async function recordRows(who, id, people) {
  await db.as(who, `insert into public.plays (id, group_id, game_id, date) values ($1, 'grp-bbbgbb', 'g-azul', '2026-12-24')`, [id]);
  for (const [i, p] of people.entries()) await db.as(who, `insert into public.results (play_id, person_id, rank) values ($1, $2, $3)`, [id, p, i + 1]);
}

test('merging: Ben and Cleo each added Xavier; after a game all three, Ben’s page says so, and he merges them', async () => {
  const cleo = await db.login('cleo@example.test');
  await db.link(cleo, 'Cleo');
  await addPlayer(ben.id, 'p-x1', 'Xavier');
  await recordRows(ben.id, 'r-b1', ['p-ben', 'p-x1']);
  await addPlayer(cleo, 'p-x2', 'Xavier');
  await recordRows(cleo, 'r-c1', ['p-cleo', 'p-ben', 'p-x2']);

  const page = await as(ben, '?db=test#home');
  const hint = page.locator('.pf-dupe');
  assert.match(await hint.innerText(), /Xavier is here twice\. The same person\?/);
  await hint.locator('[data-action="merge-player"]').click();
  await page.waitForSelector('#merge-dialog[open]');
  assert.equal(await page.locator('#merge-title').textContent(), 'Merge Xavier');
  const options = await page.locator('#merge-options .merge-opt').allInnerTexts();
  assert.match(options[0].replace(/\s+/g, ' '), /Xavier Same name 1 game/i, 'the other Xavier first, picked');
  assert.equal(options.some((o) => /Cleo/.test(o)), false, 'not Cleo or Ben: they played with this Xavier');
  assert.equal(await page.locator('#merge-names').isHidden(), true, 'one name, nothing to choose');
  assert.equal(await overflow(page), 0);
  await page.click('#merge-form button[type="submit"]');
  await page.waitForSelector('#merge-dialog', { state: 'hidden' });
  await page.waitForTimeout(300);
  assert.match(page.dialogs.at(-1), /Merge Xavier into Xavier\? This can’t be undone here\./);
  assert.match(await toast(page), /Merged: Xavier now has 2 games\./);
  assert.equal(await page.locator('.pf-dupe').count(), 0, 'one Xavier now');
  assert.equal(Number((await db.query(`select count(*) n from public.people where name = 'Xavier'`)).rows[0].n), 1);
  assert.deepEqual(page.errors, []);
});

test('merging: Xavier has joined; Cleo’s Xavier is him too, so he opens her invite and adds it to his', async () => {
  const cleo = await db.login('cleo@example.test');
  await db.link(cleo, 'Cleo');
  await addPlayer(ben.id, 'p-x1', 'Xavier');
  await recordRows(ben.id, 'r-b1', ['p-ben', 'p-x1']);
  const xavier = { id: await db.login('xavier@example.test'), email: 'xavier@example.test' };
  await db.query(`update public.people set account_id = $1 where id = 'p-x1'`, [xavier.id]);
  await addPlayer(cleo, 'p-x2', 'Xavier');
  await recordRows(cleo, 'r-c1', ['p-cleo', 'p-x2']);
  const { token } = await db.value(cleo, 'select public.create_invite($1)', ['p-x2']);

  const page = await as(xavier, `?db=test&invite=${token}`);
  await page.waitForSelector('[data-action="merge-invite"]');
  assert.match(await page.locator('.claim').innerText(), /You already play as Xavier\. Is Xavier you as well, added twice\? Then Xavier’s 1 recorded game joins yours\./);
  await page.click('[data-action="merge-invite"]');
  await page.waitForSelector('.pf-head');
  assert.match(page.dialogs.at(-1), /Add Xavier’s games and library to yours\?/);
  assert.match(await toast(page), /Done: Xavier’s games are yours now\. You have 2 games\./);
  assert.equal(await page.locator('.pf-games > li').count(), 2, 'his game with Ben and the one with Cleo');
  assert.equal(Number((await db.query(`select count(*) n from public.people where name = 'Xavier'`)).rows[0].n), 1);
  assert.deepEqual(page.errors, []);
});

test('merging: the Merge button on a player’s page, and the name to keep', async () => {
  await addPlayer(ben.id, 'p-x1', 'Xav');
  await addPlayer(ben.id, 'p-x2', 'Xavier');
  const page = await as(ben, '?db=test#player/p-x1');
  await page.waitForSelector('.pf-head');
  await page.click('[data-action="merge-player"]');
  await page.waitForSelector('#merge-dialog[open]');
  await page.locator('#merge-options .merge-opt', { hasText: 'Xavier' }).click();
  assert.equal(await page.locator('#merge-names').isVisible(), true);
  assert.deepEqual(await page.locator('#merge-name-options label').allInnerTexts(), ['Xavier', 'Xav']);
  await page.locator('#merge-name-options label', { hasText: /^Xav$/ }).click();
  await page.click('#merge-form button[type="submit"]');
  await page.waitForFunction(() => location.hash === '#player/p-x2');
  await page.waitForSelector('.pf-head');
  assert.equal(await page.locator('h1').first().textContent(), 'Xav', 'the kept player, with the name picked');
  assert.deepEqual(page.errors, []);
});

test('a game for no tournament: untick them all, pick who played (or add someone new), and it’s saved on its own', async () => {
  const page = await as(ada, '?db=test#record');
  await page.waitForSelector('#tournament-picker');
  while (await page.locator('[data-role="tournament"]:checked').count()) {
    await page.locator('[data-role="tournament"]:checked').first().click();
    await page.waitForTimeout(100);
  }
  const who = page.locator('.casual-pick');
  assert.match(await page.locator('.tourney-pick').innerText(), /Nothing ticked: it counts for no tournament/);
  assert.deepEqual(await who.locator('input:checked').evaluateAll((els) => els.map((e) => e.closest('label').innerText.trim().replace(/^\S+\s+/, ''))), ['Ada (you)']);
  for (const name of ['Ben', 'Cleo']) await who.locator('label', { hasText: name }).locator('input').check();
  await page.fill('#casual-new-player', 'Gus');
  await page.press('#casual-new-player', 'Enter'); // adds Gus, doesn't save the game
  await page.waitForSelector('#place-grid .place-row:has-text("Gus")');
  assert.deepEqual(await page.locator('#place-grid .player-cell').allInnerTexts().then((t) => t.map((x) => x.replace(/^\S+\s+/, ''))), ['Ada', 'Ben', 'Cleo', 'Gus']);
  assert.equal(await page.locator('#place-grid [data-role="sat-out"]').count(), 0, 'untick instead of “Sat out”');
  assert.equal(await overflow(page), 0);

  await page.selectOption('#record-game', { label: 'Azul' });
  for (const [name, place] of Object.entries({ Ada: 1, Ben: 2, Cleo: 3, Gus: 4 })) {
    await page.locator('#place-grid .place-row', { hasText: name }).locator(`label.place-opt:has(input[value="${place}"])`).click();
  }
  await page.click('#record-form button[type=submit]');
  await page.waitForTimeout(800);
  assert.match(await toast(page), /Saved! Ada wins Azul/);
  const play = (await db.query(`select p.id, (select count(*)::int from public.play_tournaments t where t.play_id = p.id) n,
      (select string_agg(q.name, ',' order by r.rank) from public.results r join public.people q on q.id = r.person_id where r.play_id = p.id) who
    from public.plays p order by p.created_at desc limit 1`)).rows[0];
  assert.deepEqual([play.n, play.who], [0, 'Ada,Ben,Cleo,Gus'], 'no tournament; Gus is a new player');
  await go(page, '#mygames');
  assert.match(await page.locator('.pf-games li').first().innerText(), /Azul/, 'in My games');
  assert.deepEqual(page.errors, []);
});

test('the same name twice: asked first, told apart, and merged from your page when it was a mistake', async () => {
  const page = await as(ada, '?db=test#record');
  await page.waitForSelector('#tournament-picker');
  while (await page.locator('[data-role="tournament"]:checked').count()) {
    await page.locator('[data-role="tournament"]:checked').first().click();
    await page.waitForTimeout(100);
  }
  for (let i = 0; i < 2; i++) {
    await page.fill('#casual-new-player', 'Gus');
    await page.press('#casual-new-player', 'Enter');
    await page.waitForTimeout(600);
  }
  assert.match(page.dialogs.at(-1), /There’s already a player called Gus\. Add Gus anyway, as someone else with the same name\?/);
  const guses = page.locator('.casual-pick label', { hasText: 'Gus' });
  assert.equal(await guses.count(), 2);
  assert.deepEqual(await guses.locator('.twin-tag').allTextContents(), ['no games yet', 'no games yet'], 'told apart (both new, so alike)');
  assert.equal(Number((await db.query(`select count(*) n from public.people where name = 'Gus'`)).rows[0].n), 2, 'two players, each with their own id');

  await go(page, '#home');
  await page.locator('.pf-dupe', { hasText: 'Gus is here twice' }).locator('[data-action="merge-player"]').click();
  await page.waitForSelector('#merge-dialog[open]');
  await page.click('#merge-form button[type="submit"]');
  await page.waitForSelector('#merge-dialog', { state: 'hidden' });
  await page.waitForTimeout(300);
  assert.match(await toast(page), /Merged: Gus now has 0 games\./);
  assert.equal(Number((await db.query(`select count(*) n from public.people where name = 'Gus'`)).rows[0].n), 1);
  assert.equal(await page.locator('.pf-dupe').count(), 0);
  assert.deepEqual(page.errors, []);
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

test('while the page loads, no tabs and no + New flash up', async () => {
  const page = await as(ada, '?db=test#home');
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route('**/rest/v1/rpc/load_all', async (route) => {
    await held; // the database answers only when the test says so
    await route.fallback();
  });
  await page.reload({ waitUntil: 'domcontentloaded' }); // a fresh load (the same address with a # wouldn't reload)
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.tabs').isVisible(), false, 'no History/Tournaments/Library/Players tabs while loading');
  assert.equal(await page.locator('.new-btn:visible').count(), 0, 'no + New before it knows who you are');
  release();
  await page.waitForSelector('.pf-head');
  assert.equal(await page.locator('.pf-head .new-btn').isVisible(), true, 'then + New by your name, for a player');
  assert.equal(await page.locator('.tabs').isVisible(), false, 'and never the tabs on the shared database');
  assert.deepEqual(page.errors, []);
});

test('scenario groups nobody has played: Remove group (groups with recorded games stay)', async () => {
  await db.as(ada.id, `insert into public.scenario_groups (id, game_id, name, players) values ('c-empty', 'g-bomb', 'Old', '{p-ada,p-cleo}')`);
  await db.as(ada.id, `insert into public.scenario_groups (id, game_id, name, players, done) values ('c-ticked', 'g-bomb', 'Kids', '{p-ben,p-cleo}', '{4}')`);
  const page = await as(ada, '?db=test#library/p-eli');
  await page.waitForSelector('.lib-card');
  const bomb = page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: 'Bomb Busters' }) });
  const box = (name) => bomb.locator('.sc-campaign-box', { hasText: name });
  assert.equal(await box('Crew').locator('[data-action="remove-group"]').count(), 0, 'Crew has a recorded game');
  assert.equal(await box('Old').locator('[data-action="remove-group"]').count(), 1);
  await box('Old').locator('[data-action="remove-group"]').click();
  await page.waitForTimeout(600);
  assert.match(page.dialogs.at(-1), /^Remove the group Old from Bomb Busters\?$/);
  assert.match(await toast(page), /Removed the group Old\./);
  assert.equal(await box('Old').count(), 0);
  await box('Kids').locator('[data-action="remove-group"]').click();
  await page.waitForTimeout(600);
  assert.match(page.dialogs.at(-1), /Its 1 mission ticked off by hand go with it\./);
  const left = (await db.query(`select id from public.scenario_groups where game_id = 'g-bomb' order by id`)).rows.map((r) => r.id);
  assert.deepEqual(left, ['c-crew']);
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('player view: an admin taps their name to see the site as a player does, and back', async () => {
  await db.as(ben.id, `insert into public.people (id, name) values ('p-kim', 'Kim')`);
  await db.as(ben.id, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', 'p-kim')`);
  const page = await as(ada, '?db=test#home');
  const friends = () => page.locator('.pf-friend > span:last-child').allTextContents();
  assert.equal((await friends()).includes('Kim'), true, 'the admin sees Ben’s Kim');
  assert.equal(await page.locator('#pf-view').isVisible(), false);
  await page.click('.pf-name-btn');
  assert.equal(await page.locator('#pf-view').isVisible(), true);
  await page.locator('[data-role="player-view"]').check();
  await page.waitForSelector('.pf-mode');
  assert.match(await toast(page), /Player view: the site as a player sees it\./);
  assert.equal((await friends()).includes('Kim'), false, 'as a player: they never played');
  await go(page, '#player/p-cleo');
  assert.deepEqual(await page.locator('.pf-actions button').allTextContents(), ['Edit', 'Invite'], 'no admin buttons');
  await page.reload();
  await page.waitForSelector('.pf-head');
  await go(page, '#home');
  assert.equal(await page.locator('.pf-mode').textContent(), 'Player view', 'remembered on this device');
  await page.click('.pf-mode');
  await page.locator('[data-role="player-view"]').uncheck();
  await page.waitForFunction(() => !document.querySelector('.pf-mode'));
  assert.equal((await friends()).includes('Kim'), true, 'the admin view again');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);

  const member = await as(ben, '?db=test#home');
  await member.click('.pf-name-btn');
  assert.equal(await member.locator('[data-role="player-view"]').count(), 0, 'no switch for players');
});

test('a player’s lists: themselves, players they added, and joined players they play with', async () => {
  await db.as(ben.id, `insert into public.people (id, name) values ('p-zed', 'Zed')`);
  await db.as(ben.id, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', 'p-zed')`);
  const page = await as(ben, '?db=test#home');
  const friends = async () => (await page.locator('.pf-friend > span:last-child').allTextContents()).map((t) => t.trim()).sort();
  assert.deepEqual(await friends(), ['Ada', 'Zed'], 'Ada joined and plays with him; Zed he added; not Cleo, Dev, Eli or Fay (not joined, not his)');
  await go(page, '#record');
  while (await page.locator('[data-role="tournament"]:checked').count()) {
    await page.locator('[data-role="tournament"]:checked').first().click();
    await page.waitForTimeout(100);
  }
  const who = (await page.locator('.casual-pick label').allInnerTexts()).map((t) => t.replace(/^\S+\s+/, '').trim());
  assert.deepEqual(who, ['Ben (you)', 'Ada', 'Zed']);
  await go(page, '#tournament/t-weekend');
  assert.match(await page.locator('.game-card').first().innerText(), /Cleo|Dev|Eli|Fay/, 'shared games still show everyone in them');

  const admin = await as(ada, '?db=test#home');
  const adminFriends = async () => (await admin.locator('.pf-friend > span:last-child').allTextContents()).map((t) => t.trim()).sort();
  assert.deepEqual(await adminFriends(), ['Ben', 'Cleo', 'Dev', 'Eli', 'Fay', 'Zed'], 'the admin lists everyone');
  await admin.click('.pf-name-btn');
  await admin.locator('[data-role="player-view"]').check();
  await admin.waitForSelector('.pf-mode');
  assert.deepEqual(await adminFriends(), ['Ben'], 'in player view: only Ben, who joined and plays with her');
  assert.deepEqual([...page.errors, ...admin.errors], []);
});

test('no All players page: your name opens your box (edit yourself, signed in as, backup), and + Add player is by Friends', async () => {
  const page = await as(ben, '?db=test#players');
  await page.waitForSelector('.pf-head');
  assert.equal(await page.locator('.player-card').count(), 0, '#players is your page now');
  assert.equal(await page.locator('a[href="#players"]:visible').count(), 0, 'no link to it');
  await page.click('.pf-name-btn');
  const box = page.locator('#pf-view');
  assert.match(await box.innerText(), /Signed in as ben@example\.test\./);
  assert.deepEqual(await box.locator('button').allTextContents(), ['Edit your player', 'Download a backup']);
  await box.locator('[data-action="edit-player"]').click();
  await page.waitForSelector('#player-dialog[open]');
  assert.equal(await page.inputValue('#player-form [name="name"]'), 'Ben');
  await page.click('#player-dialog [data-action="close-dialog"]');
  await page.click('.pf-section-head [data-action="find-friends"]');
  await page.waitForSelector('#find-dialog[open]');
  await page.fill('#find-q', 'Gus');
  await page.click('[data-action="find-add-new"]');
  await page.waitForSelector('#player-dialog[open]');
  assert.equal(await page.inputValue('#player-form [name="name"]'), 'Gus', 'not joined: add them as a player');
  await page.click('#player-dialog [data-action="close-dialog"]');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('finding friends: start as a player without an invite, search joined players, ask, and they accept', async () => {
  const zoe = { id: await db.login('zoe@example.test'), email: 'zoe@example.test' };
  const page = await as(zoe, '?db=test#home');
  assert.match(await page.locator('.welcome').innerText(), /not as a player yet/);
  await page.fill('#start-form [name="name"]', 'Zoe');
  await page.click('#start-form button');
  await page.waitForSelector('.pf-head');
  assert.equal(await page.locator('.pf-head h1').textContent(), 'Zoe');
  assert.match(await toast(page), /Welcome, Zoe!/);

  await page.click('[data-action="find-friends"]');
  await page.fill('#find-q', 'c');
  await page.waitForTimeout(400);
  assert.match(await page.locator('#find-results').innerText(), /at least 2 letters/);
  await page.fill('#find-q', 'cle');
  await page.waitForTimeout(500);
  assert.match(await page.locator('#find-results').innerText(), /Nobody who has joined has that name/, 'Cleo hasn’t joined');
  await page.fill('#find-q', 'be');
  await page.waitForSelector('#find-results .find-row');
  assert.deepEqual(await page.locator('#find-results .find-name').allTextContents(), ['Ben']);
  await page.click('#find-results [data-action="friend-ask"]');
  await page.waitForSelector('#find-results :text("Asked")');
  assert.match(await toast(page), /Asked Ben\. You’re friends once they accept\./);
  await page.click('#find-dialog button[value="done"]');
  assert.match(await page.locator('.pf-asked').innerText(), /Asked Ben to be friends \(waiting\)/);

  const benPage = await as(ben, '?db=test#home');
  const request = benPage.locator('.pf-request');
  assert.match(await request.innerText(), /Zoe wants to be friends\./);
  await request.locator('[data-action="friend-accept"]').click();
  await benPage.waitForFunction(() => !document.querySelector('.pf-request'));
  assert.match(await toast(benPage), /You and Zoe are friends now\./);
  assert.equal((await benPage.locator('.pf-friend > span:last-child').allTextContents()).includes('Zoe'), true);

  await page.reload();
  await page.waitForSelector('.pf-head');
  assert.deepEqual(await page.locator('.pf-friend > span:last-child').allTextContents(), ['Ben'], 'Zoe’s friends: Ben');
  await go(page, '#record');
  assert.equal(await page.locator('.casual-pick label', { hasText: 'Ben' }).count(), 1, 'Ben, to pick for a game');
  await page.fill('#casual-new-player', 'ad');
  await page.waitForSelector('#casual-found .find-row');
  assert.match(await page.locator('#casual-found').innerText(), /Ada\s+Ask to be friends/, 'Ada: ask first');
  assert.equal(await overflow(page), 0);
  assert.deepEqual([...page.errors, ...benPage.errors], []);
});

test('Finish & crown the winner (and Reopen): for whoever started the tournament, and admins', async () => {
  await db.as(ben.id, `insert into public.tournaments (id, group_id, name) values ('t-bens', 'grp-bbbgbb', 'Ben’s night')`);
  await db.as(ben.id, `insert into public.roster (tournament_id, person_id) values ('t-bens', 'p-ben'), ('t-bens', 'p-ada')`);
  const page = await as(ben, '?db=test#tournament/t-weekend');
  await page.waitForSelector('.tp-players');
  assert.equal(await page.locator('.finish-row').count(), 0, 'not his: no Finish & crown the winner');
  assert.equal(await page.locator('.tp-manage button').count(), 0, 'nor Delete');
  await go(page, '#tournament/t-bens');
  assert.equal(await page.locator('.finish-row [data-action="finish-tournament"]').count(), 1, 'his own');

  const admin = await as(ada, '?db=test#tournament/t-weekend');
  await admin.waitForSelector('.tp-players');
  assert.equal(await admin.locator('.finish-row [data-action="finish-tournament"]').count(), 1, 'an admin may');
  assert.deepEqual(await admin.locator('.tp-manage button').allTextContents(), ['Delete']);
  assert.deepEqual([...page.errors, ...admin.errors], []);
});

test('deleting a tournament keeps the games that count for no tournament', async () => {
  await db.as(ada.id, `insert into public.plays (id, group_id, game_id, date) values ('r-casual', 'grp-bbbgbb', 'g-azul', '2026-12-24')`);
  await db.as(ada.id, `insert into public.results (play_id, person_id, rank) values ('r-casual', 'p-ada', 1), ('r-casual', 'p-ben', 2)`);
  const page = await as(ada, '?db=test#tournament/t-old');
  await page.waitForSelector('.tp-manage');
  await page.click('.tp-manage [data-action="delete-tournament"]');
  await page.waitForFunction(() => location.hash === '#home');
  const left = (await db.query(`select id from public.plays where id in ('r-7', 'r-casual') order by id`)).rows.map((r) => r.id);
  assert.deepEqual(left, ['r-casual'], 'Old cup’s own game went; the game for no tournament stayed');
  assert.deepEqual(page.errors, []);
});
