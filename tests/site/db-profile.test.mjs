// The site on the shared database (?db=test), answered by a local database. Your page and friends' pages: tournaments, friends and
// players you added, My games history, + New, and the links between them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ada, addPlayer, as, ben, db, givePictures, recordRows } from '../helpers/site-db.mjs';
import { friendNames, go, overflow, recordGame, settled, shelf, toast, whoPlayed } from '../helpers/site.mjs';

test('the front page is your page: library, tournaments with your place, friends, your games newest first', async () => {
  const page = await as(ada, '?db=test#home');
  assert.equal(await page.locator('h1:visible').first().textContent(), 'Ada');
  assert.equal(await page.locator('.pf-sum').count(), 0, 'no games and wins line');
  // + New by your name, not in the top bar; its menu opens under it, on the screen.
  assert.equal(await page.locator('.site-header .new-btn').isVisible(), false);
  await page.click('.pf-head .new-btn');
  await page.waitForSelector('#new-menu:popover-open');
  await settled(page);
  const [button, menu] = await Promise.all(['.pf-head .new-btn', '#new-menu'].map((sel) => page.locator(sel).boundingBox()));
  assert.ok(menu.y >= button.y + button.height && menu.x >= 0 && menu.x + menu.width <= 345, 'under the button, on the screen');
  await page.keyboard.press('Escape');
  await go(page, '#mylibrary');
  assert.equal(await page.locator('.new-btn:visible').count(), 0, 'no + New on other pages');
  await go(page, '#home');
  assert.match(await page.locator('.pf-library').innerText(), /^My games library\s+2 games ›/);
  assert.deepEqual(await shelf(page), ['Azul', 'Wingspan']);
  const rows = async () => (await page.locator('.pf-list:visible .pf-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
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

test('the library’s card: the first games in it, two rows of them, a family as one; each opens its own page, the rest of the card the library', async () => {
  for (const [id, name, family] of [['g-1', 'Bohnanza'], ['g-2', 'Ladybohn', 'Bohnanza'], ['g-3', 'Catan'], ['g-4', 'Dixit'], ['g-5', 'Everdell'], ['g-6', 'Fresco'], ['g-7', 'Hive']]) {
    await db.query('insert into public.games (id, name, family) values ($1, $2, $3)', [id, name, family ?? null]);
    await db.value(ada.id, 'select public.own_game($1)', [id]);
  }
  const page = await as(ada, '?db=test#home');
  assert.match(await page.locator('.pf-library').innerText(), /9 games ›/);
  assert.deepEqual(await shelf(page), ['Azul', 'Bohnanza', 'Catan', 'Dixit', 'Everdell', 'Fresco'], 'as the library has them: most played, then A–Z');
  const tiles = await page.locator('.shelf .lib-thumb:visible').evaluateAll((els) => els.map((el) => [Math.round(el.offsetWidth), Math.round(el.offsetHeight)].join()));
  assert.equal(new Set(tiles).size, 1, 'all as big');
  assert.equal(await overflow(page), 0);
  await page.setViewportSize({ width: 1280, height: 800 });
  assert.equal((await shelf(page)).length, 8, 'all of them on a wide screen');
  await page.locator('.shelf-game', { hasText: 'Catan' }).click();
  await page.waitForSelector('.lib-page');
  assert.equal(await page.evaluate(() => location.hash), '#mylibrary/g-3');
  await go(page, '#home');
  await page.locator('.pf-library').click({ position: { x: 300, y: 20 } });
  await page.waitForSelector('.shelf-game');
  assert.equal(await page.evaluate(() => location.hash), '#mylibrary');
  assert.deepEqual(page.errors, []);
});

test('the boxes on the library’s card: each in its own shape, all of it, about as big as the others, standing on one line', async () => {
  const page = await as(ada, '?db=test#home');
  const draw = ([w, h]) => page.evaluate(([w, h]) => {
    const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const x = c.getContext('2d');
    for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) { x.fillStyle = `hsl(${(i * 7 + j) * 31} 70% 50%)`; x.fillRect((i * w) / 12, (j * h) / 12, w / 12, h / 12); }
    return c.toDataURL('image/png');
  }, [w, h]);
  for (const [id, size] of [['g-azul', [240, 180]], ['g-wing', [180, 260]]]) await givePictures(ada, id, { game: await draw(size) });
  await db.query(`insert into public.games (id, name) values ('g-catan', 'Catan')`);
  await db.value(ada.id, `select public.own_game('g-catan')`);
  await page.reload();
  await page.waitForFunction(() => [...document.querySelectorAll('.shelf .lib-img')].filter((i) => i.complete && i.dataset.trimmed).length === 2);
  await settled(page);
  const boxes = await page.locator('.shelf-game').evaluateAll((all) =>
    all.map((el) => {
      const box = el.querySelector('.lib-thumb');
      return { name: el.querySelector('.shelf-name').textContent, w: box.clientWidth, h: box.clientHeight, foot: Math.round(box.getBoundingClientRect().bottom), text: Math.round(el.querySelector('.shelf-name').getBoundingClientRect().top) };
    })
  );
  assert.deepEqual(boxes.map((b) => b.name), ['Azul', 'Catan', 'Wingspan']);
  const near = (x, y) => Math.abs(x / y - 1) < 0.08;
  for (const [i, shape] of [240 / 180, 1, 180 / 260].entries()) assert.ok(near(boxes[i].w / boxes[i].h, shape), `${boxes[i].name}: ${boxes[i].w}×${boxes[i].h}`);
  for (const b of boxes) assert.ok(near(b.w * b.h, boxes[1].w * boxes[1].h), `${b.name}: about as big as a square one`);
  assert.deepEqual([new Set(boxes.map((b) => b.foot)).size, new Set(boxes.map((b) => b.text)).size], [1, 1], 'on one line, their names too');
  assert.deepEqual([await overflow(page), page.errors], [0, []]);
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
  for (const [id, image] of Object.entries(pictures)) await givePictures(ada, id, { game: image });
  await db.query(`insert into public.plays (id, group_id, game_id, date) values ('r-fourth', 'grp-bbbgbb', 'g-azul', '2026-12-26')`);
  await db.query(`insert into public.results (play_id, person_id, rank) values ('r-fourth', 'p-ben', 1), ('r-fourth', 'p-cleo', 2), ('r-fourth', 'p-dev', 3), ('r-fourth', 'p-ada', 4)`);
  await db.query(`insert into public.plays (id, group_id, game_id, date) values ('r-cards', 'grp-bbbgbb', 'g-cards', '2026-12-25')`);
  await db.query(`insert into public.results (play_id, person_id, rank) values ('r-cards', 'p-ada', 1), ('r-cards', 'p-dev', 2)`);
  await page.goto(page.url().replace('#home', '#mygames'));
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('.pf-box .lib-img').length === 4 && [...document.querySelectorAll('.pf-box .lib-img')].every((i) => i.complete && i.dataset.trimmed));
  await settled(page);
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

test('a tournament on your page opens its own page; a friend opens theirs', async () => {
  const page = await as(ada, '?db=test#home');
  await page.locator('.pf-row', { hasText: 'Season' }).click();
  await settled(page);
  assert.equal(await page.evaluate(() => location.hash), '#tournament/s-season');
  assert.equal((await page.locator('h1:visible').first().textContent()).trim(), 'Season');
  assert.equal(await page.title(), 'Season · BBBGBB');
  assert.equal(await page.locator('[data-role="board-filter"]').count(), 0, 'no menu to switch tournaments');
  assert.equal(await page.locator('.standings tbody tr').count(), 4);
  await page.click('.back-link');
  await page.waitForSelector('.pf-head');
  await go(page, '#home');
  await page.locator('.pf-friend', { hasText: 'Ben' }).click();
  await settled(page);
  assert.equal(await page.evaluate(() => location.hash), '#player/p-ben');
  await page.goBack();
  await settled(page);
  assert.equal(await page.evaluate(() => location.hash), '#home', 'back to your page');
  await go(page, '#notjoined');
  await page.locator('.nj-open', { hasText: 'Cleo' }).click();
  await settled(page);
  assert.equal(await page.evaluate(() => location.hash), '#player/p-cleo', 'one who hasn’t joined, from Not joined yet');
});

test('a friend’s page: their games library, tournaments you’re both in, games together, head to head', async () => {
  const page = await as(ada, '?db=test#player/p-cleo');
  await page.waitForSelector('.pf-head');
  assert.equal(await page.locator('h1:visible').textContent(), 'Cleo');
  assert.equal(await page.title(), 'Cleo · BBBGBB');
  assert.equal(await page.locator('.pf-sum').textContent(), 'Not joined yet · 2 games together · head to head: you 2, Cleo 0');
  assert.deepEqual(await page.locator('.pf-actions button').allTextContents(), ['Edit', 'Invite', 'Merge…', 'Remove'], 'what Ada (an admin) may do');
  const section = (title) => page.locator('.pf-section', { hasText: title });
  assert.match(await page.locator('.pf-library').innerText(), /^Cleo’s games library\s+2 games ›/);
  assert.deepEqual(await shelf(page), ['Al Cabohne', 'Root']);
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
  assert.deepEqual(await shelf(ben), ['Azul', 'Pairs Game']);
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
    await settled(page);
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
  assert.equal(await page.locator('h1:visible').first().textContent(), 'Edit game');
  await page.click('#record-form button[type=submit]');
  await page.waitForFunction(() => location.hash === '#home');
  await page.waitForSelector('.pf-head');
  assert.match(await toast(page), /Saved changes to/);

  await page.click('.pf-all');
  await page.waitForSelector('h1:visible:has-text("My games history")');
  assert.equal(await page.evaluate(() => location.hash), '#mygames');
  assert.equal(await page.locator('h1:visible').first().textContent(), 'My games history');
  assert.equal(await page.title(), 'My games history · BBBGBB');
  assert.equal(await page.locator('.pf-game').count(), 5);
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
  await page.selectOption('#record-game', { index: 1 });
  assert.deepEqual(await page.locator('.who-opt > span:nth-child(2)').allInnerTexts(), ['Ben (you)', 'Ada', 'Zed']);
  assert.deepEqual(await whoPlayed(page), ['Ben']);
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
  await settled(page);
  assert.match(page.dialogs.at(-1), /^Remove Xavier\?\n\nXavier played in 1 recorded game\. Those games stay as they are, with Xavier’s name in them, so nobody’s history or standings change\./);
  assert.equal(await page.evaluate(() => location.hash), '#home');
  assert.deepEqual(await friends(), ['Ada']);
  const azul = page.locator('.pf-game', { hasText: 'Azul' }).first();
  await azul.locator('summary').first().click();
  assert.match(await azul.locator('.result-list').innerText(), /Xavier/, 'still in the game, by name');
  assert.equal((await db.query(`select removed from public.people where id = 'p-xav'`)).rows[0].removed, true);
  await go(page, '#record');
  await page.selectOption('#record-game', { index: 1 });
  assert.equal(await page.locator('.who-opt', { hasText: 'Xavier' }).count(), 0, 'not in the pickers');

  // Remove friend: Ada leaves his lists (their games together stay); Ask to be friends brings her back.
  await go(page, '#player/p-ada');
  await page.click('[data-action="friend-remove"]');
  await settled(page);
  assert.match(page.dialogs.at(-1), /^Remove Ada from your friends\?\n\nAda leaves your Friends and the pickers\. Your games together stay, for both of you\./);
  assert.deepEqual(await page.locator('.pf-actions button').allTextContents(), ['Ask to be friends']);
  await go(page, '#home');
  assert.deepEqual(await friends(), []);
  assert.ok((await page.locator('.pf-game').count()) > 0, 'his games with her are still in his history');
  await go(page, '#player/p-ada');
  await page.click('[data-action="friend-ask"]');
  await settled(page);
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
  await page.waitForSelector('#find-results .find-row');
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
  assert.deepEqual(await his.locator('.pf-game-actions > *').allTextContents(), ['My stats']);
  assert.equal(await overflow(page), 0);
  assert.deepEqual([...page.errors, ...bens.errors], []);
});

test('back links go where you came from: a friend’s page back to yours; their tournament back to them', async () => {
  const page = await as(ada, '?db=test#home');
  await page.waitForSelector('.pf-head');
  const back = () => page.locator('.back-link:visible').first();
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
