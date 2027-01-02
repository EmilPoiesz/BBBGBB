// The site on the shared database: tournaments. Their page, players and summary, what a game counts for, ranking, finishing and
// deleting; and Game night. (Leagues and their seasons: db-leagues.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ada, as, ben, db, server } from '../helpers/site-db.mjs';
import { addPlayer as putIn, countFor, go, overflow, settled, takeOut, toast, whoPlayed } from '../helpers/site.mjs';

test('a tournament’s page: its games, players and what you may do; old Leaderboard and History links open it', async () => {
  const page = await as(ada, '?db=test#home');
  await page.locator('.pf-row', { hasText: 'Season' }).click();
  await settled(page);
  assert.deepEqual((await page.locator('.tp-games .tp-game .game-title').allTextContents()).sort(), ['Azul', 'Root']);
  assert.equal(await page.locator('.tp-players .tp-player').count(), 4, 'the league’s players');
  assert.equal(await page.locator('h1 [data-action="rename-tournament"]').count(), 1, 'the pencil to rename it');
  assert.equal(await page.locator('.tp-manage h2').textContent(), 'League settings');
  assert.deepEqual(await page.locator('.tp-manage button').allTextContents(), ['End Season 1 & crown the champion', 'Delete Season 1', 'Delete league'], 'ending the season at the bottom, in its settings');
  assert.equal(await page.locator('.board-section .finish-row').count(), 0, 'not under the leaderboard');
  assert.equal(await page.locator('.finish-row button').textContent(), 'End Season 1 & crown the champion', 'the old season is a league now');
  await page.click('[data-action="record-for-tournament"]');
  await page.waitForSelector('#record-form');
  assert.equal(await page.locator('[data-role="tournament"][value="s-season-s1"]').isChecked(), true, 'Record a game counts for its season');
  await go(page, '#history');
  await settled(page);
  assert.equal(await page.evaluate(() => location.hash), '#tournament/s-season', 'History opens the tournament');
  await db.as(ada.id, `insert into public.plays (id, group_id, game_id, date) values ('r-w6', 'grp-bbbgbb', 'g-azul', '2026-12-23')`);
  await db.as(ada.id, `insert into public.play_tournaments (play_id, tournament_id) values ('r-w6', 't-weekend')`);
  await db.as(ada.id, `insert into public.results (play_id, person_id, rank) values ('r-w6', 'p-ada', 1), ('r-w6', 'p-ben', 2)`);
  await page.reload();
  await go(page, '#home');
  assert.equal(await page.locator('text=All tournaments').count(), 0, 'no list of every tournament: yours are on your page');
  await page.locator('.pf-row', { hasText: 'Weekend' }).click();
  await settled(page);
  assert.equal(await page.evaluate(() => location.hash), '#tournament/t-weekend', 'your page opens it');
  assert.equal(await page.locator('.tp-games .tp-game').count(), 5, 'the latest 5 of its 6 games');
  await page.click('[data-action="tournament-all"]');
  assert.equal(await page.locator('.tp-games .tp-game').count(), 6);
  // Closed: your place (on the game's box), the game, who played, when and its number; opened: how it went for everyone,
  // and the leader table after it. A game you weren't in has no place: its initials, without a picture.
  assert.deepEqual(await page.locator('.tp-game summary .pf-boxed').allInnerTexts(), await page.locator('.tp-game').evaluateAll((all) =>
    all.map((el) => (/\byou\b/i.test(el.querySelector('.pf-together').textContent) ? el.querySelector('.pf-boxed .place').textContent : 'AC'))));
  assert.equal(await page.locator('.tp-game .pf-box', { hasText: 'AC' }).count(), 1, 'Cleo’s solo game of Al Cabohne');
  const azul = page.locator('.tp-game', { hasText: 'game 6' });
  assert.equal((await azul.locator('summary .muted').first().innerText()).trim(), '23 Dec · game 6');
  assert.equal(await azul.locator('.pf-together').innerText(), 'You vs Ben');
  await azul.locator(':scope > details > summary').click();
  assert.deepEqual((await azul.locator('.result-list li').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()), ['1 A Ada', '2 B Ben']);
  assert.equal(await azul.locator('.snapshot summary').textContent(), 'Leader table after this game');
  assert.doesNotMatch(await azul.locator('.pf-game-more').innerText(), /For\s+Weekend/, 'it’s on Weekend’s page already');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('a tournament lists only its players; whoever started it (or an admin) adds, takes out and renames with the pencil', async () => {
  const page = await as(ada, '?db=test#tournament/t-old');
  await page.waitForSelector('.tp-players');
  const players = async () => (await page.locator('.tp-player > span:not(.avatar)').allInnerTexts()).map((t) => t.trim());
  assert.deepEqual(await players(), ['Ada', 'Ben']);
  assert.equal(await page.locator('.tp-players input[type="checkbox"]').count(), 0, 'no tick boxes for everyone');
  await page.click('[data-action="players-add-open"]');
  await page.click('.tp-add-opt:has-text("Cleo")');
  await settled(page);
  assert.deepEqual(await players(), ['Ada', 'Ben', 'Cleo']);
  await page.click('.tp-player:has-text("Cleo") .chip-x');
  await settled(page);
  assert.deepEqual(await players(), ['Ada', 'Ben']);
  await page.click('h1 [data-action="rename-tournament"]');
  await page.fill('#tp-rename input', 'Old cup 2025');
  await page.press('#tp-rename input', 'Enter');
  await settled(page);
  assert.equal((await page.locator('h1:visible').textContent()).trim(), 'Old cup 2025');
  assert.equal((await db.query(`select name from public.tournaments where id = 't-old'`)).rows[0].name, 'Old cup 2025');
  assert.deepEqual(await page.locator('.tp-manage button').allTextContents(), ['Reopen', 'Delete tournament']);
  assert.equal(await page.locator('.tp-manage input').count(), 0, 'no name box at the bottom');
  assert.equal(await overflow(page), 0);

  // Ben plays in Weekend, which he didn't start: he sees its players, and changes nothing about them or its name.
  const theirs = await as(ben, '?db=test#tournament/t-weekend');
  await theirs.waitForSelector('.tp-players');
  assert.equal(await theirs.locator('.tp-player').count(), 6);
  assert.equal(await theirs.locator('[data-action="players-add-open"], .chip-x, h1 [data-action="rename-tournament"], .finish-row, .tp-manage button').count(), 0);
  // Finishing and deleting it: whoever started it, and admins.
  await db.as(ben.id, `insert into public.tournaments (id, group_id, name) values ('t-bens', 'grp-bbbgbb', 'Ben’s night')`);
  await db.as(ben.id, `insert into public.roster (tournament_id, person_id) values ('t-bens', 'p-ben'), ('t-bens', 'p-ada')`);
  await theirs.reload();
  await go(theirs, '#tournament/t-bens');
  await go(page, '#tournament/t-weekend');
  for (const at of [theirs, page]) {
    assert.equal(await at.locator('.finish-row [data-action="finish-tournament"]').count(), 1);
    assert.deepEqual(await at.locator('.tp-manage button').allTextContents(), ['Finish & crown the winner', 'Delete tournament']);
  }
  assert.equal(await theirs.locator('.tp-manage h2').textContent(), 'Tournament settings');
  assert.deepEqual([...page.errors, ...theirs.errors], []);
});

test('what a new game counts for: nothing by itself; the tournament whose page it’s recorded from; and ticking one keeps who played', async () => {
  const page = await as(ada, '?db=test#tournament/t-weekend');
  const says = () => page.locator('#when-for-now').textContent();
  const rows = () => whoPlayed(page);
  // Looked at a tournament, then recorded a game from the menu: it isn't for that one.
  await page.waitForSelector('[data-action="record-for-tournament"]');
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Azul' });
  assert.deepEqual([await says(), await rows()], ['Today · counts for no tournament', ['Ada']]);
  await page.selectOption('#record-game', { label: 'Choose a game…' });
  assert.equal(await page.locator('#record-rest').isVisible(), false, 'back at the start');
  // From its page: for that one, with everyone in it. Nothing chosen and gone again: the next is for none.
  await go(page, '#tournament/t-weekend');
  await page.click('[data-action="record-for-tournament"]');
  await go(page, '#home');
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Azul' });
  assert.equal(await says(), 'Today · counts for no tournament');
  await go(page, '#tournament/t-weekend');
  await page.click('[data-action="record-for-tournament"]');
  await page.waitForSelector('#record-form');
  assert.equal(await says(), 'Today · counts for Weekend');
  assert.equal((await rows()).length, 6);
  await countFor(page, null);
  assert.deepEqual(await rows(), ['Ada']);
  // Picked by hand first: they stay who played, and the rest of the tournament isn't put in.
  await putIn(page, 'Ben', 'Cleo');
  await countFor(page, 'Weekend');
  assert.deepEqual([await says(), (await rows()).sort()], ['Today · counts for Weekend', ['Ada', 'Ben', 'Cleo']]);
  assert.equal(await page.locator('.who-step').count(), 0, 'nothing to ask again');
  // No date: it says so, with the date there to see.
  await page.locator('.when-for summary').click();
  await page.fill('#record-form [name="date"]', '');
  await page.locator('.when-for summary').click();
  await page.click('#record-form button[type=submit]');
  assert.equal(await page.locator('#record-error').textContent(), 'Pick a date.');
  assert.equal(await page.locator('#record-form [name="date"]').isVisible(), true);
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('a tournament game: everyone in it played, to tap out; and someone dropping in (yours, or someone new); the tournament’s players stay as they are', async () => {
  await db.as(ada.id, `insert into public.tournaments (id, group_id, name) values ('t-duo', 'grp-bbbgbb', 'Duo')`);
  await db.as(ada.id, `insert into public.roster (tournament_id, person_id) values ('t-duo', 'p-ada'), ('t-duo', 'p-ben')`);
  const page = await as(ada, '?db=test#record');
  await page.waitForSelector('#record-form');
  await page.selectOption('#record-game', { label: 'Azul' });
  await countFor(page, 'Duo');
  assert.equal(await page.locator('#when-for-now').textContent(), 'Today · counts for Duo');
  const rows = async () => (await page.locator('#place-grid .player-cell > span:last-child').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  // Its own players first, all in; then the others, to drop in. One of hers, then someone new: it says they won't be on the leaderboard.
  const lists = () => page.locator('.who-step .owner-options').evaluateAll((all) => all.map((el) => [...el.querySelectorAll('.who-opt')].map((x) => x.children[1].textContent + (x.ariaPressed === 'true' ? ' ✓' : ''))));
  assert.deepEqual(await page.locator('.who-step .exp-label').allTextContents(), ['In Duo', 'Dropping in']);
  assert.deepEqual((await lists())[0], ['Ada (you) ✓', 'Ben ✓']);
  assert.equal(await page.locator('.drop-note').count(), 0);
  await page.click('.who-opt:has-text("Cleo")');
  assert.equal(await page.locator('.drop-note').innerText(), 'Dropping in is for this game only: not on the leaderboard. To have them on it, add them on Duo’s page.');
  assert.equal(await page.locator('.drop-note a').getAttribute('href'), '#tournament/t-duo');
  await page.fill('#add-player-name', 'Gus');
  await page.press('#add-player-name', 'Enter');
  await page.waitForSelector('.who-opt:has-text("Gus")');
  assert.deepEqual((await lists())[1].filter((x) => x.includes('✓')), ['Cleo ✓', 'Gus ✓']);
  assert.equal(await overflow(page), 0);
  await page.click('[data-action="who-done"]');
  assert.deepEqual(await rows(), ['Ada', 'Ben', 'Cleo dropped in', 'Gus dropped in']);
  // Someone from the tournament who didn't play: out, and back in after all.
  await takeOut(page, 'Gus', 'Ben');
  assert.deepEqual(await rows(), ['Ada', 'Cleo dropped in']);
  await putIn(page, 'Ben');
  assert.deepEqual(await rows(), ['Ada', 'Ben', 'Cleo dropped in']);
  assert.equal(await overflow(page), 0);

  for (const [name, place] of [['Cleo', 1], ['Ada', 2], ['Ben', 3]]) {
    await page.locator('#place-grid .place-row', { hasText: name }).locator(`label.place-opt:has(input[value="${place}"])`).click();
  }
  await page.click('#record-form button[type=submit]');
  await settled(page);
  assert.match(await toast(page), /Saved! Cleo wins Azul/);
  const play = (await db.query(`select play_id from public.play_tournaments where tournament_id = 't-duo'`)).rows[0].play_id;
  const results = (await db.query(`select person_id, rank from public.results where play_id = $1 order by rank`, [play])).rows;
  assert.deepEqual(results, [{ person_id: 'p-cleo', rank: 1 }, { person_id: 'p-ada', rank: 2 }, { person_id: 'p-ben', rank: 3 }]);
  const roster = (await db.query(`select person_id from public.roster where tournament_id = 't-duo' order by person_id`)).rows.map((r) => r.person_id);
  assert.deepEqual(roster, ['p-ada', 'p-ben'], 'Duo’s players stay as they were');
  // The next game starts with her still in, for a game or two.
  await page.click('[data-action="record-for-tournament"]');
  await page.selectOption('#record-game', { label: 'Azul' });
  assert.equal(await page.locator('#when-for-now').textContent(), 'Today · counts for Duo', 'recorded from its page: for it');
  await page.click('[data-action="who-done"]');
  assert.deepEqual(await rows(), ['Ada', 'Ben', 'Cleo dropped in']);

  // Duo's leaderboard: not Cleo; Ada and Ben as they finished (2nd and 3rd of 3). The game shows she dropped in.
  await go(page, '#tournament/t-duo');
  const board = async () => (await page.locator('.board-section .standings tbody tr').evaluateAll((trs) =>
    trs.map((tr) => `${tr.querySelector('.pos').textContent} ${tr.querySelector('.player-cell > span:last-child').textContent} ${tr.querySelector('.pts-big').textContent}`)));
  assert.deepEqual(await board(), ['1 Ada 2.50', '2 Ben 4.00']);
  assert.equal(await page.locator('.tp-game .pf-together').first().innerText(), 'Ben, Cleo & you', 'closed: who played');
  await page.locator('.tp-game > details > summary').first().click();
  assert.match(await page.locator('.tp-game .result-list').innerText(), /Cleo dropped in/);
  // On Duo's page, add her to its players: now she's on the leaderboard, with that game.
  await page.click('[data-action="players-add-open"]');
  await page.click('.tp-add-opt:has-text("Cleo")');
  await settled(page);
  assert.deepEqual(await board(), ['1 Cleo 1.00', '2 Ada 2.50', '3 Ben 4.00']);
  assert.deepEqual(page.errors, []);
});

test('you see only the tournaments you’re part of, an admin too; Start makes one and opens it', async () => {
  // Ben starts one for himself and Cleo: Ada (the admin) isn't part of it.
  await db.as(ben.id, `insert into public.tournaments (id, group_id, name) values ('t-two', 'grp-bbbgbb', 'Ben & Cleo')`);
  await db.as(ben.id, `insert into public.roster (tournament_id, person_id) values ('t-two', 'p-ben'), ('t-two', 'p-cleo')`);
  const page = await as(ada, '?db=test#home');
  await page.waitForSelector('.pf-head');
  assert.equal(await page.locator('.pf-row', { hasText: 'Ben & Cleo' }).count(), 0, 'not on her page');
  await go(page, '#record');
  assert.equal(await page.locator('#tournament-picker label', { hasText: 'Ben & Cleo' }).count(), 0, 'not in Counts for');
  await go(page, '#tonight');
  assert.equal(await page.locator('[data-action="tonight-roster"]', { hasText: 'Ben & Cleo' }).count(), 0, 'nor at Game night');
  const bens = await as(ben, '?db=test#home');
  await bens.waitForSelector('.pf-head');
  assert.equal(await bens.locator('.pf-row', { hasText: 'Ben & Cleo' }).count(), 1, 'Ben’s, on his page');

  // The tournaments page only starts one now, and opens it.
  await go(page, '#tournaments');
  assert.equal(await page.locator('h1:visible').textContent(), 'New tournament');
  assert.equal(await page.locator('.tourney-row, .tourney-card').count(), 0, 'no list');
  await page.fill('input[name="tourney-name"]', 'Quiz night');
  for (const id of ['p-ada', 'p-dev']) await page.check(`[data-role="new-player"][value="${id}"]`);
  await page.click('#new-tournament-form button.primary');
  await settled(page);
  assert.match(await page.evaluate(() => location.hash), /^#tournament\/t-/);
  assert.equal((await page.locator('h1:visible').textContent()).trim(), 'Quiz night');
  assert.deepEqual([...page.errors, ...bens.errors], []);
});

test('ranking a leaderboard: Rank by looks another way (just for you); Ranked by (whoever started it, or an admin) decides the winner', async () => {
  const page = await as(ada, '?db=test#tournament/t-weekend');
  await page.waitForSelector('.board-section');
  const board = async () => (await page.locator('.board-section .standings tbody tr').evaluateAll((trs) =>
    trs.map((tr) => `${tr.querySelector('.pos').textContent} ${tr.querySelector('.player-cell > span:last-child').textContent} ${tr.querySelector('.pts-big').textContent}`)));
  const picked = () => page.locator('[data-role="rank-view"] option:checked').textContent();
  assert.equal(await picked(), 'Average place 👑', 'Weekend’s own way has the crown');
  assert.equal(await page.locator('[data-role="rank-view"] option', { hasText: '👑' }).count(), 1);
  assert.equal((await board())[0], '1 Fay 1.00');

  // Rank by: just a look. The table, its number and the line under it follow; nothing is saved.
  await page.selectOption('[data-role="rank-view"]', 'beaten');
  await settled(page);
  assert.deepEqual(await board(), ['1 Ada 4', '2 Ben 3', '3 Fay 2', '4 Cleo 0', '5 Dev 0']);
  assert.equal(await page.locator('.board-section th.c-num').first().textContent(), 'Beaten');
  assert.match(await page.locator('.rule-note').textContent(), /^A point for every player finished ahead of/);
  assert.equal((await db.query(`select ranking from public.tournaments where id = 't-weekend'`)).rows[0].ranking, null);
  assert.equal(await page.locator('.rank-by button').count(), 0, 'no Back button: the crowned one is in the menu');
  await page.selectOption('[data-role="rank-view"]', 'avg');
  await settled(page);
  assert.equal(await picked(), 'Average place 👑');

  // Ranked by: Weekend's own way, saved; it decides the winner, and your page goes by it.
  await page.selectOption('[data-role="rank-set"]', 'wins');
  await settled(page);
  assert.match(await toast(page), /Weekend is now ranked by most wins\./);
  assert.equal((await db.query(`select ranking from public.tournaments where id = 't-weekend'`)).rows[0].ranking, 'wins');
  assert.equal(await picked(), 'Most wins 👑');
  assert.equal((await board())[0], '1 Ada 2');
  page.answer = false; // just the question: not finishing it
  await page.click('.finish-row button');
  await settled(page);
  assert.match(page.dialogs.at(-1), /^Finish Weekend\? Ada wins after 5 games\./, 'the winner by most wins');
  page.answer = true;
  await go(page, '#home');
  assert.match((await page.locator('.pf-row', { hasText: 'Weekend' }).innerText()).replace(/\s+/g, ' '), /1st of 5 · 2 wins/);
  assert.equal(await overflow(page), 0);

  // Ben plays in Weekend but didn't start it: he can look another way, not change Weekend's.
  const bens = await as(ben, '?db=test#tournament/t-weekend');
  await bens.waitForSelector('.board-section');
  assert.equal(await bens.locator('[data-role="rank-view"]').count(), 1);
  assert.equal(await bens.locator('[data-role="rank-set"]').count(), 0);
  assert.deepEqual([...page.errors, ...bens.errors], []);
});

test('a league’s ranking goes for its running season; finished seasons keep the way they were played', async () => {
  const page = await as(ada, '?db=test#tournament/s-season');
  await page.waitForSelector('.lg-season');
  await page.click('.finish-row button'); // end Season 1 (average place)
  await settled(page);
  await go(page, '#tournament/s-season');
  await page.selectOption('[data-role="rank-set"]', 'points');
  await settled(page);
  const rows = (await db.query(`select id, ranking from public.tournaments where id like 's-season%' order by id`)).rows;
  assert.deepEqual(rows.map((r) => [r.id, r.ranking]), [['s-season', 'points'], ['s-season-s1', 'avg']], 'Season 1 keeps average place');
  assert.equal(await page.locator('[data-role="rank-set"]').inputValue(), 'points');
  assert.deepEqual(page.errors, []);
});

test('two players against each other: "You vs Ben", and "Ben vs Cleo" when you weren’t in it', async () => {
  for (const [id, date, people] of [['r-d1', '2026-12-28', ['p-cleo', 'p-ben']], ['r-d2', '2026-12-27', ['p-ben', 'p-ada']]]) {
    await db.query(`insert into public.plays (id, group_id, game_id, date) values ($1, 'grp-bbbgbb', 'g-azul', $2)`, [id, date]);
    await db.query(`insert into public.play_tournaments (play_id, tournament_id) values ($1, 't-weekend')`, [id]);
    for (const [i, p] of people.entries()) await db.query(`insert into public.results (play_id, person_id, rank) values ($1, $2, $3)`, [id, p, i + 1]);
  }
  const page = await as(ada, '?db=test#tournament/t-weekend');
  await page.waitForSelector('.tp-game');
  assert.deepEqual((await page.locator('.tp-game .pf-together').allInnerTexts()).slice(0, 2), ['Ben vs Cleo', 'You vs Ben'], 'by name, not who won');
  await go(page, '#player/p-ben');
  await page.waitForSelector('.pf-together');
  assert.equal(await page.evaluate(() => location.hash), '#player/p-ben');
  assert.equal(await page.locator('.pf-together').first().innerText(), 'You vs Ben');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('share a tournament’s summary: a picture to copy (or send, on a phone), or text', async () => {
  const page = await as(ada, '?db=test#tournament/t-weekend');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(server.url).origin });
  await page.waitForSelector('.board-section');
  // Share sits at the top, beside + Record a game.
  assert.deepEqual(await page.locator('.tp-head .tp-actions button').allTextContents(), ['+ Record a game', 'Share']);
  await page.click('[data-action="share-summary"]');
  await page.waitForSelector('#share-dialog[open]');
  await page.waitForFunction(() => document.querySelector('#share-preview').naturalWidth > 0);
  assert.equal(await page.locator('#share-preview').evaluate((img) => img.naturalWidth), 1080, 'the summary picture');
  assert.match(await page.locator('#share-preview').getAttribute('src'), /^data:image\/png;base64,/);
  assert.equal(await overflow(page), 0);

  const said = async (pattern) => {
    await page.waitForFunction((p) => new RegExp(p).test(document.querySelector('#toast').textContent), pattern.source, { timeout: 5000 });
    return toast(page);
  };
  // Picture first: its preview and Copy picture. Text: the text as it'll be sent, and Copy text.
  assert.equal(await page.locator('#share-text').isVisible(), false);
  assert.equal(await page.locator('[data-action="share-copy-text"]').isVisible(), false);
  await page.click('.share-kind label:has-text("Text")');
  assert.equal(await page.locator('#share-preview').isVisible(), false);
  assert.equal(await page.locator('[data-action="share-copy-picture"]').isVisible(), false);
  const preview = await page.locator('#share-text').textContent();
  await page.click('[data-action="share-copy-text"]');
  assert.match(await said(/Copied|copy/), /Copied: paste it in the chat\./);
  const text = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(text, preview, 'what the preview shows is what’s copied');
  assert.equal(
    text,
    ['🎲 Weekend · 5 games', '🥇 Fay 1.00 🟩', '🥈 Ada 1.75 🟩⬛🟩', '🥉 Ben 2.25 🟨⬛🟩', '4️⃣ Cleo 4.00 ⬛⬛', '5️⃣ Dev 4.00 ⬛', 'Average place · BBBGBB'].join('\n'),
    'Wordle-style: a medal, the name, the number, a square for each of the last five games'
  );
  await page.click('.share-kind label:has-text("Picture")');
  await page.click('[data-action="share-copy-picture"]');
  assert.match(await said(/Picture|pictures/), /Picture copied: paste it in the chat\./);
  const types = await page.evaluate(async () => (await navigator.clipboard.read()).flatMap((item) => item.types));
  assert.deepEqual(types, ['image/png']);

  // It shares the leaderboard as you're looking at it.
  await page.click('#share-dialog button[value="done"]');
  await page.selectOption('[data-role="rank-view"]', 'beaten');
  await settled(page);
  await page.click('[data-action="share-summary"]');
  await page.waitForSelector('#share-dialog[open]');
  await page.click('.share-kind label:has-text("Text")');
  await page.click('[data-action="share-copy-text"]');
  await settled(page);
  const beaten = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(beaten, /^🎲 Weekend · 5 games\n🥇 Ada 4 .*\n🥈 Ben 3 .*\n[\s\S]*Players beaten · BBBGBB$/);
  // A finished one: 🏁, and its winner crowned.
  await page.click('#share-dialog button[value="done"]');
  await go(page, '#tournament/t-old');
  await page.click('[data-action="share-summary"]');
  await page.waitForSelector('#share-dialog[open]');
  assert.equal(await page.locator('#share-text').isVisible(), true, 'Text, as picked last time');
  await page.click('[data-action="share-copy-text"]');
  await settled(page);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), ['🏁 Old cup · 1 game', '👑 Ada 1.00 🟩', '🥈 Ben 4.00 ⬛', 'Average place · BBBGBB'].join('\n'));
  assert.deepEqual(page.errors, []);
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

test('Game night, signed in: who brings what', async () => {
  const page = await as(ada);
  await go(page, '#tonight');
  await page.click('[data-action="tonight-none"]');
  for (const who of ['Ada', 'Ben', 'Cleo']) await page.locator('.tn-who label.owner-opt', { hasText: who }).locator('input').check();
  await settled(page);
  assert.deepEqual((await page.locator('.tn-card .tn-name').allTextContents()).sort(), ['Amerikaner', 'Azul', 'Root', 'Wingspan']);
  assert.match(await page.locator('.tn-card', { hasText: 'Root' }).innerText(), /Brought by\s+Cleo/i);
  assert.match(await page.locator('.tn-card', { hasText: 'Amerikaner' }).innerText(), /Needs\s+2 decks of cards, with jokers/i, 'nobody coming knows it');
  await db.value(ben.id, `select public.own_game('g-cards')`);
  await page.reload();
  await page.waitForSelector('.tn-card');
  assert.match(await page.locator('.tn-card', { hasText: 'Amerikaner' }).innerText(), /Known by\s+Ben · 2 decks of cards, with jokers/i);
});
