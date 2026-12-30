// The site on the shared database (?db=test), answered by a local database. Merging players: the same person added twice, merged from your page, a player’s page, or an invite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, ada, ben, server, browser, as, playCount, addPlayer, recordRows } from '../helpers/site-db.mjs';
import { openPage, go, overflow, toast, recordGame } from '../helpers/site.mjs';

test('merging: Ben and Cleo each added Xavier; after a game all three, Ben’s page says so, and he merges them', async () => {
  const cleo = await db.login('cleo@example.test');
  await db.link(cleo, 'Cleo');
  await addPlayer(ben.id, 'p-x1', 'Xavier');
  await recordRows(ben.id, 'r-b1', ['p-ben', 'p-x1']);
  await addPlayer(cleo, 'p-x2', 'Xavier');
  await recordRows(cleo, 'r-c1', ['p-cleo', 'p-ben', 'p-x2']);

  const page = await as(ben, '?db=test#home');
  // Your page says there's a possible duplicate; Not joined yet says which, with Merge.
  assert.match(await page.locator('.pf-notjoined').innerText(), /1 possible duplicate/);
  await page.click('.pf-notjoined');
  await page.waitForSelector('.nj-row');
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

test('the same name twice: asked first, told apart, and merged from your page when it was a mistake', async () => {
  const page = await as(ada, '?db=test#record');
  await page.waitForSelector('#tournament-picker');
  while (await page.locator('[data-role="tournament"]:checked').count()) {
    await page.locator('[data-role="tournament"]:checked').first().click();
    await page.waitForTimeout(100);
  }
  for (let i = 0; i < 2; i++) {
    await page.fill('#add-player-name', 'Gus');
    await page.press('#add-player-name', 'Enter');
    await page.waitForTimeout(600);
  }
  assert.match(page.dialogs.at(-1), /There’s already a player called Gus\. Add Gus anyway, as someone else with the same name\?/);
  const guses = page.locator('#place-grid .place-row', { hasText: 'Gus' });
  assert.equal(await guses.count(), 2);
  assert.deepEqual(await guses.locator('.twin-tag').allTextContents(), ['no games yet', 'no games yet'], 'told apart (both new, so alike)');
  assert.equal(Number((await db.query(`select count(*) n from public.people where name = 'Gus'`)).rows[0].n), 2, 'two players, each with their own id');

  await go(page, '#notjoined');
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
