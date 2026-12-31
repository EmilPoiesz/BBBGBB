// The site on the shared database (?db=test), answered by a local database. Signing in and who sees what: visitors, sign-in and sign-out, Google, invites, starting as a player, finding friends,
// Player view, and nothing flashing up while the page loads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, ada, ben, server, browser, as, playCount, addPlayer, recordRows } from '../helpers/site-db.mjs';
import { openPage, go, overflow, toast, recordGame } from '../helpers/site.mjs';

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
  assert.equal(await page.locator('h1:visible').textContent(), 'Cleo’s games library');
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
  assert.deepEqual(await page.locator('.pf-actions button').allTextContents(), ['Unlink login', 'Remove friend']);

  const again = await as(null, path);
  await again.waitForSelector('.claim h1');
  await again.waitForTimeout(300);
  assert.equal(await again.locator('.claim h1').textContent(), 'This invite has been used');
  assert.deepEqual([...page.errors, ...cleo.errors], []);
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

test('player view: an admin taps their name to see the site as a player does, and back', async () => {
  await db.as(ben.id, `insert into public.people (id, name) values ('p-kim', 'Kim')`);
  await db.as(ben.id, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', 'p-kim')`);
  const page = await as(ada, '?db=test#home');
  // The pickers (here Game night's Who's coming) have the admin's whole group; Friends is hers alone either way.
  const picker = async () => {
    await go(page, '#tonight');
    const names = await page.locator('.tn-who .owner-opt').allInnerTexts();
    await go(page, '#home');
    return names.map((t) => t.trim());
  };
  const friends = () => page.locator('.pf-friend > span:last-child').allTextContents();
  assert.equal((await picker()).some((n) => n.includes('Kim')), true, 'the admin sees Ben’s Kim');
  assert.equal((await friends()).includes('Kim'), false, 'but not among her friends');
  assert.equal(await page.locator('#pf-view').isVisible(), false);
  await page.click('.pf-name-btn');
  assert.equal(await page.locator('#pf-view').isVisible(), true);
  await page.locator('[data-role="player-view"]').check();
  await page.waitForSelector('.pf-mode');
  assert.match(await toast(page), /Player view: the site as a player sees it\./);
  assert.equal((await picker()).some((n) => n.includes('Kim')), false, 'as a player: they never played');
  await go(page, '#player/p-ben');
  assert.deepEqual(await page.locator('.pf-actions button').allTextContents(), ['Remove friend'], 'no admin buttons: no Unlink login');
  await go(page, '#player/p-cleo');
  assert.deepEqual(await page.locator('.pf-actions button').allTextContents(), ['Edit', 'Invite', 'Merge…', 'Remove'], 'she added Cleo: hers to look after, as a player too');
  await page.reload();
  await page.waitForSelector('.pf-head');
  await go(page, '#home');
  assert.equal(await page.locator('.pf-mode').textContent(), 'Player view', 'remembered on this device');
  await page.click('.pf-mode');
  await page.locator('[data-role="player-view"]').uncheck();
  await page.waitForFunction(() => !document.querySelector('.pf-mode'));
  assert.equal((await picker()).some((n) => n.includes('Kim')), true, 'the admin view again');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);

  const member = await as(ben, '?db=test#home');
  await member.click('.pf-name-btn');
  assert.equal(await member.locator('[data-role="player-view"]').count(), 0, 'no switch for players');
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
  await page.selectOption('#record-game', { index: 1 });
  assert.equal(await page.locator('.who-opt', { hasText: 'Ben' }).count(), 1, 'Ben, to pick for a game');
  await page.fill('#add-player-name', 'ad');
  await page.waitForSelector('#add-player-found .find-row');
  assert.match(await page.locator('#add-player-found').innerText(), /Ada\s+Ask to be friends/, 'Ada: ask first');
  assert.equal(await overflow(page), 0);
  assert.deepEqual([...page.errors, ...benPage.errors], []);
});

test('in Player view an admin still edits their own history: games from before the move count as theirs', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { REPO } = await import('../helpers/database.mjs');
  const page = await as(ada, '?db=test#home');
  await page.click('.pf-name-btn');
  await page.locator('[data-role="player-view"]').check();
  await page.waitForSelector('.pf-mode');
  await go(page, '#mygames');
  assert.equal(await page.locator('.pf-editable').count(), 0, 'before: recorded by nobody, so only for an admin (not in Player view)');
  await db.exec(readFileSync(join(REPO, 'supabase/migrations/20261231000008_imported_plays.sql'), 'utf8'));
  await page.reload();
  await page.waitForSelector('.pf-games');
  assert.equal(await page.locator('.pf-editable').count(), 5, 'after: all five are hers, in Player view too');
  assert.deepEqual(page.errors, []);
});
