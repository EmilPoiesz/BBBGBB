// The site on the shared database (?db=test), answered by a local database. Editing a game more than one person has:
// your copy's notes, expansions and colour are yours; what the game is, is everyone's: you fill in what's missing, and
// changing what's there goes to a vote (supabase/migrations/20261231000017_game_votes.sql).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, ada, ben, as } from '../helpers/site-db.mjs';
import { boxesThere, fillNew, gamePage, go, openCopy, overflow, playing, saveCopy, settled, setupSaid, toast, toList, wonOn } from '../helpers/site.mjs';

// Zoe joined on her own, is friends with Ben, and added Hive. Ben has it too, a box of his own.
let zoe, z;
beforeEach(async () => {
  zoe = { id: await db.login('zoe@example.test'), email: 'zoe@example.test' };
  z = (await db.value(zoe.id, 'select public.start_player($1)', ['Zoe'])).person;
  await db.as(zoe.id, `insert into public.games (id, name, max_players, roles, role_label) values ('g-hive', 'Hive', 2, '{Queen,Ant}', 'Bug')`);
  await db.value(zoe.id, `select public.own_game('g-hive')`);
  await db.value(ben.id, `select public.own_game('g-hive')`);
  await db.value(ben.id, 'select public.request_friend($1)', [z]);
  await db.value(zoe.id, `select public.answer_friend('p-ben', true)`);
});
const hive = async () => (await db.query(`select * from public.games where id = 'g-hive'`)).rows[0];
const copyOf = async (person) => ({
  ...(await db.query(`select c.notes, c.color from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = 'g-hive' and c.box is null and o.person_id = $1`, [person])).rows[0],
  expansions: await db.boxesOf(person, 'g-hive'),
});
const IDS = { Hive: 'g-hive', 'Pairs Game': 'g-pairs', President: 'g-pres', Amerikaner: 'g-cards' };
/** A game on its page in the library you're in. */
const card = (page, name = 'Hive') => gamePage(page, IDS[name]);
const edit = async (page, name = 'Hive') => {
  await (await card(page, name)).locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-page:not([hidden])');
};
const saveDialog = async (page) => {
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  await settled(page);
};
/** What the form starts with: its page's title, and everything showing down to the name's label. */
const topOf = (page) =>
  page.locator('#game-title, .part-game > *').evaluateAll((els) => {
    const shown = els.filter((el) => el.checkVisibility()).map((el) => el.textContent.trim());
    return shown.slice(0, shown.indexOf('Name') + 1);
  });
const text = async (loc) => (await loc.innerText()).replace(/\s+/g, ' ').trim();

test('your copy: its notes, expansions and colour are yours, and nobody else’s library changes with them', async () => {
  const page = await as(ben, '?db=test#mylibrary');
  await card(page);
  await edit(page);
  assert.notEqual(await page.evaluate(() => document.activeElement?.name), 'name', 'no keyboard popping up');
  assert.deepEqual(await topOf(page), ['Hive', 'The game', 'Name'], 'no text above the fields');
  assert.equal(await page.locator('.game-kind').isVisible(), false, 'it stays a board game');
  await page.click('#game-page [data-action="close-form"]');
  await openCopy(page, 'g-hive');
  assert.match(await text(page.locator('#own-copy')), /^Shared with [\s\S]*Also: Zoe’s copy$/);
  await page.fill('#copy-form [name="notes"]', 'One ant is missing');
  await page.click('#color-options label[title="#1f9e89"]');
  await saveCopy(page);
  assert.equal(await toast(page), 'Your copy of Hive is saved.');
  await fillNew(page.locator('.lib-boxes .list-new'), 'Mosquito');
  await page.click('[data-action="box-new-have"]');
  await page.waitForSelector('#toast.show:has-text("Mosquito is in your library now.")');
  assert.deepEqual((await hive()).boxes.map((b) => b.name), ['Mosquito'], 'one more expansion of Hive: for everyone, and nothing to ask anyone');
  assert.equal(Number((await db.query('select count(*) n from public.game_changes')).rows[0].n), 0);
  assert.deepEqual(await copyOf('p-ben'), { notes: 'One ant is missing', expansions: ['Mosquito'], color: '#1f9e89' });
  assert.deepEqual(await copyOf(z), { notes: null, expansions: [], color: null });
  assert.match(await text(await card(page)), /One ant is missing My copy How it’s played Expansions Mo Mosquito \+ Add an expansion/i);

  // In Zoe's library: her copy, without his notes. She sees his in his library.
  const hers = await as(zoe, '?db=test#mylibrary');
  await card(hers);
  assert.doesNotMatch(await text(await card(hers)), /ant is missing/);
  assert.deepEqual(await boxesThere(hers), { Expansions: ['+ Mosquito'] }, 'there is one now, but it isn’t in her box');
  await go(hers, '#library/p-ben');
  assert.match(await text(await card(hers)), /One ant is missing[\s\S]*Mosquito/);
  assert.equal(await (await card(hers)).locator('[data-action="edit-copy"]').count(), 0, 'his copy is his');

  // Taking it off your library says what goes with it.
  await openCopy(page, 'g-hive');
  await page.click('#copy-remove');
  await settled(page);
  assert.equal(page.dialogs.at(-1), 'Remove Hive and Mosquito from your library? Your notes for them go too.');
  assert.deepEqual([await overflow(page), await overflow(hers), ...page.errors, ...hers.errors], [0, 0]);
});

const request = (page, name = 'Hive') => page.locator('.pf-request[data-vote]', { hasText: name });
/** Someone else who joined on their own and has Hive. */
async function owner(name) {
  const who = { id: await db.login(`${name.toLowerCase()}@example.test`), email: `${name.toLowerCase()}@example.test` };
  await db.value(who.id, 'select public.start_player($1)', [name]);
  await db.value(who.id, `select public.own_game('g-hive')`);
  return who;
}
const change = async (who, changes, note = null) => db.value(who.id, `select public.propose_change('g-hive', $1, $2)`, [JSON.stringify(changes), note]);

test('what the game is: what’s missing is saved, the rest goes to a vote; yes makes it live for everyone', async () => {
  const page = await as(ben, '?db=test#mylibrary');
  await card(page);
  await edit(page);
  await page.fill('#game-form [name="playTime"]', '20');
  assert.equal(await page.locator('#vote-note').isVisible(), false, 'missing: just saved');
  await page.fill('#game-form [name="maxPlayers"]', '4');
  await page.click('#roles-section summary');
  await fillNew(page.locator('#role-new'), 'Spider');
  await settled(page);
  assert.equal(await text(page.locator('#vote-note')), 'Goes to a vote: Max players 2 → 4 Player roles + Spider');
  await page.fill('#game-form [name="changeNote"]', 'It says so on the box');
  await saveDialog(page);
  assert.equal(await toast(page), 'Saved. Your change to Hive goes to a vote: 1 person is asked.');
  let game = await hive();
  assert.deepEqual([game.play_time, game.max_players, game.roles], [20, 2, ['Queen', 'Ant']]);
  await edit(page);
  assert.equal(await text(page.locator('#vote-note')), 'Being voted on now: Max players 2 → 4 Player roles + Spider');
  assert.equal(await page.locator('#vote-why').isVisible(), false);
  // The same again: the dialog stays open and says why not.
  await page.fill('#game-form [name="maxPlayers"]', '5');
  await page.click('#game-save');
  await settled(page);
  assert.equal(await toast(page), 'That’s being voted on already. Wait for the answers first.');
  assert.equal(await page.locator('#game-page').isVisible(), true);
  await page.click('#game-page [data-action="close-form"]');
  await go(page, '#updates');
  assert.match(await text(request(page)), /Your change to Hive is being voted on: Max players 2 → 4 Player roles \+ Spider “It says so on the box” 0 of 1 answered\. It’s decided by \d+ \w+ at the latest\. Take it back$/);

  const hers = await as(zoe, '?db=test#updates');
  assert.match(await text(request(hers)), /^B Ben suggests a change to Hive, for everyone who has it: Max players 2 → 4 Player roles \+ Spider “It says so on the box” If nobody says no by \d+ \w+, it goes live\. Yes, change it No$/);
  await request(hers).locator('[data-action="vote-yes"]').click();
  await hers.waitForFunction(() => !document.querySelector('[data-vote]'));
  assert.equal(await toast(hers), 'Hive is changed, for everyone who has it.');
  game = await hive();
  assert.deepEqual([game.max_players, game.roles], [4, ['Queen', 'Ant', 'Spider']]);
  await page.reload();
  assert.match(await text(request(page)), /Your change to Hive is live, for everyone who has it \(1 yes, 0 no\): Max players 2 → 4 Player roles \+ Spider “It says so on the box” OK$/);
  assert.deepEqual([await overflow(page), await overflow(hers)], [0, 0]);
  await request(page).locator('[data-action="vote-seen"]').click();
  await page.waitForFunction(() => !document.querySelector('[data-vote]'));
  assert.deepEqual([...page.errors, ...hers.errors], []);
});

test('a week’s silence makes it live; whoever disagrees objects, and the others vote on changing it back', async () => {
  const [yan, una] = [await owner('Yan'), await owner('Una')];
  await change(ben, { max_players: 4 });
  await db.query(`update public.game_changes set created_at = created_at - interval '7 days'`);
  const hers = await as(zoe, '?db=test#updates'); // opening a page settles it
  assert.match(await text(request(hers)), /Hive has changed, for everyone who has it \(nobody said no\): Max players 2 → 4 OK Object$/);
  assert.equal((await hive()).max_players, 4);
  assert.equal(await overflow(hers), 0);
  hers.answer = 'It’s for two';
  await request(hers).locator('[data-action="vote-object"]').click();
  await hers.waitForFunction(() => /is being voted on/.test(document.querySelector('[data-vote]')?.innerText));
  assert.match(hers.dialogs.at(-1), /^Object to this change to Hive\? Others who have it are asked about changing it back\. You can do this once\. Say why \(optional\):$/);
  assert.equal(await toast(hers), '3 people are asked about changing it back.');
  assert.match(await text(request(hers)), /Your objection to a change to Hive is being voted on: Max players 4 → 2 .*0 of 3 answered/);

  const his = await as(yan, '?db=test#updates');
  const ask = his.locator('[data-vote="vote"]');
  assert.match(await text(ask), /Someone objects to a change to Hive, and wants it back: Max players 4 → 2 .*it changes back\. Yes, change it back No, keep it$/, 'he doesn’t know her: no name');
  assert.match(await text(his.locator('[data-vote="news"]')), /Someone objected: it’s being voted on again\. OK$/);
  await ask.locator('[data-action="vote-yes"]').click();
  await his.waitForFunction(() => !document.querySelector('[data-vote="vote"]'));
  assert.equal(await toast(his), 'Thanks. Others still have to answer.');
  await db.value(una.id, `select public.vote_change((select max((c ->> 'id')::bigint) from jsonb_array_elements(public.load_all() -> 'game_changes') c), true)`);
  assert.equal((await hive()).max_players, 2);
  await his.reload();
  assert.match(await text(request(his)), /After an objection, Hive is changed back \(2 yes, 0 no\): Max players 4 → 2 .*OK$/);
  assert.deepEqual([await overflow(his), ...hers.errors, ...his.errors], [0]);
});

test('turned down: it stays, and the admin can settle it; not in Player view; and a vote you take back is gone', async () => {
  await change(ben, { max_players: 4 });
  const hers = await as(zoe, '?db=test#updates');
  await request(hers).locator('[data-action="vote-no"]').click();
  await hers.waitForFunction(() => !document.querySelector('[data-vote]'));
  assert.equal(await toast(hers), 'Hive stays as it is.');
  const page = await as(ben, '?db=test#updates');
  assert.match(await text(request(page)), /Your change to Hive was turned down \(0 yes, 1 no\): Max players 2 → 4 OK$/);
  const admin = await as(ada, '?db=test#updates');
  assert.match(await text(request(admin)), /A change to Hive was turned down \(0 yes, 1 no\): Max players 2 → 4 OK Make it live anyway$/);
  const bell = (n) => admin.waitForFunction((x) => document.querySelector('#updates-link b').textContent === x, n);
  await bell('1');
  await go(admin, '#home');
  await admin.click('.pf-name-btn');
  await admin.click('[data-role="player-view"]');
  await bell('');
  await go(admin, '#updates');
  assert.equal(await request(admin).count(), 0);
  await go(admin, '#home');
  await admin.click('.pf-mode');
  await admin.click('[data-role="player-view"]');
  await bell('1');
  await go(admin, '#updates');
  await request(admin).locator('[data-action="vote-live"]').click();
  await admin.waitForFunction(() => !document.querySelector('[data-vote]'));
  assert.equal(await toast(admin), 'Hive is changed, for everyone who has it.');
  assert.equal((await hive()).max_players, 4);
  await page.reload();
  assert.match(await text(request(page)), /is live, for everyone who has it \(settled by the admin\)/);
  await request(page).locator('[data-action="vote-seen"]').click();
  await page.waitForFunction(() => !document.querySelector('[data-vote]'));

  // An objection the admin settles while it's going.
  await db.value(zoe.id, `select public.object_change((select max(id) from (select (c ->> 'id')::bigint id from jsonb_array_elements(public.load_all() -> 'game_changes') c) x))`);
  await admin.reload();
  assert.match(await text(request(admin)), /Zoe objects to a change to Hive, and wants it back: Max players 4 → 2 0 of 1 answered \(nobody said no\)\. It’s decided by \d+ \w+, or you settle it now, as the admin\. Change it back Turn it down$/);
  assert.equal(await overflow(admin), 0);
  await request(admin).locator('[data-action="vote-down"]').click();
  await admin.waitForFunction(() => !document.querySelector('[data-vote]'));
  assert.equal(await toast(admin), 'Hive stays as it is.');

  await change(ben, { family: 'Hive' });
  await page.reload();
  await request(page).locator('[data-action="vote-back"]').click();
  await page.waitForFunction(() => !document.querySelector('[data-vote]'));
  assert.equal(await toast(page), 'Took it back.');
  assert.deepEqual([...page.errors, ...hers.errors, ...admin.errors], []);
});

/** What a change is, as it's shown: what it's about, then each line, with the expansion something is with behind a bar. */
const diffOf = (loc) =>
  loc.locator('.diff > li').evaluateAll((lis) =>
    lis.map((li) => [
      li.querySelector('.d-title').textContent,
      ...[...li.querySelectorAll('.d-line')].map((x) => [x.querySelector('b')?.textContent, x.querySelector('span').firstChild.nodeType === 3 ? x.querySelector('span').firstChild.textContent.trim() : x.textContent, x.querySelector('small') && `| ${x.querySelector('small').textContent}`].filter(Boolean).join(' ')),
    ])
  );

test('a change is shown like a diff: only what comes and goes, under what it’s about, and nothing that stays as it was', async () => {
  const roles = ['Queen', 'Ant', 'Beetle'];
  const setup = [
    { label: 'Map', options: ['Garden', 'Forest', 'Attic'] },
    { label: 'Weather', options: ['Sun', 'Rain'], several: true },
    { label: 'Egg', options: ['Small', 'Big'], for: 'Queen', pick: 1 },
    { label: 'Siege', options: ['North', 'South'], win: { players: 3, not: ['Ant'] } }, // kept the old way: read as restrictions
    { label: 'Not together', options: ['Queen', 'Beetle'], apart: true },
  ];
  const boxes = [
    { id: 'b-pond', name: 'Pond', roles: ['Beetle'], setup: { Map: ['Forest'] } },
    { id: 'b-sky', name: 'Sky', type: 'Extras' },
  ];
  await db.query(`update public.games set roles = $1, setup = $2, boxes = $3 where id = 'g-hive'`, [roles, JSON.stringify(setup), JSON.stringify(boxes)]);
  const page = await as(ben, '?db=test#updates');
  const shown = async (changes) => {
    await change(ben, changes);
    await page.reload();
    const list = await diffOf(request(page));
    await request(page).locator('[data-action="vote-back"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-vote]'));
    return list;
  };
  const now = { roles, setup: structuredClone(setup), boxes: structuredClone(boxes) };
  // One restriction, in the new form: that's all that's said, and not how the rest is kept now.
  now.setup = [
    ...setup.slice(0, 3),
    { label: 'Siege', options: ['North', 'South'], win: {} },
    { label: 'From', options: ['Siege'], from: 3, of: ['Siege'] },
    { label: 'Not together', options: ['Ant', 'Siege'], apart: true, of: ['', 'Siege'] }, // either way round
    { label: 'Not together', options: ['Queen', 'Beetle'], apart: true },
    { label: 'Requires', options: ['North', 'Ant'], needs: true, of: ['Siege', ''] },
  ];
  assert.deepEqual(await shown({ setup: now.setup }), [['Restrictions', '+ North requires Ant']]);
  const sizes = { label: 'Players in a team', options: ['Queens'], size: { 2: 1, 3: 2 }, of: ['Teams'] };
  assert.deepEqual(await shown({ setup: [...now.setup, sizes] }), [['Players in a team', '+ Queens: 1 with 2 players, 2 with 3'], ['Restrictions', '+ North requires Ant']]);
  // Names come and go with the expansion they're with; a list with another name is still that list; how many someone picks.
  assert.deepEqual(
    await shown({
      max_players: 5,
      roles: ['Ant', 'Queen', 'Wasp'],
      setup: [
        { label: 'Board', options: ['Garden', 'Forest', 'Attic', 'Lake'] },
        { label: 'Egg', options: ['Small', 'Big'], for: 'Queen', pick: 2 },
        { label: 'Season', options: ['Spring', 'Fall'] },
        { label: 'Swarm', options: [], win: { shares: true } },
      ],
      boxes: [
        { id: 'b-moon', name: 'Moon', players: 6, setup: { Board: ['Lake', 'Attic'] } },
        { id: 'b-pond', name: 'Big Pond', setup: { Board: ['Forest'] }, roles: ['Wasp'] },
      ],
      can_lose: true,
    }),
    [
      ['Max players', '2 → 5'],
      ['Player roles', '− Beetle | Pond', '+ Wasp | Big Pond', '~ In another order'],
      ['Board', '~ Was called Map', '+ Lake | Moon', '~ Attic | now with Moon'],
      ['Queen egg', '− Queen picks 1', '+ Queen picks 2'],
      ['Season · new', '+ Spring, Fall'],
      ['Weather · gone', '− Sun, Rain'],
      ['Ways to win', '− Siege', '+ Swarm (joins another player), The game beats you all'],
      ['Siege · gone', '− North, South'],
      ['Expansions', '− Sky | Extras', '+ Moon (up to 6 players)', '~ Pond: now called Big Pond'],
      ['Restrictions', '− Siege from 3 players', '− Siege excludes Ant', '− Queen excludes Beetle'],
    ].map(([title, ...lines]) => [title.replace(' · ', ' '), ...lines])
  );
  assert.equal(await overflow(page), 0);
  // A lot at once: each list folded, with how many.
  await change(ben, {
    roles: [...roles, 'Wasp', 'Fly'],
    setup: [...setup.slice(1), ...['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'].map((x) => ({ label: `List ${x}`, options: ['One', 'Two', 'Three'] }))],
  });
  await page.reload();
  const list = request(page).locator('.diff > li');
  assert.deepEqual((await list.locator('summary').allInnerTexts()).slice(0, 2).map((t) => t.replace(/\s+/g, ' ')), ['Player roles +2 ›', 'List A new +3 ›']);
  assert.equal(await list.locator('.d-line:visible').count(), 0);
  await list.locator('summary').first().click();
  assert.deepEqual(await list.locator('.d-line:visible').allInnerTexts().then((all) => all.map((t) => t.replace(/\s+/g, ' '))), ['+ Wasp, Fly']);
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('a friend’s game you don’t have: suggest changes to what it is, not to their copy; one you have too, you edit', async () => {
  const page = await as(zoe, '?db=test#library/p-ben');
  await card(page, 'Pairs Game');
  await edit(page, 'Pairs Game');
  assert.deepEqual(await topOf(page), ['Pairs Game', 'The game', 'Name']);
  assert.equal(await page.locator('#game-note').textContent(), 'You don’t have it yourself: what you change goes to a vote among those who do.');
  await page.click('#game-save');
  assert.equal(await text(page.locator('#game-error')), 'Change what should be different first.');
  await page.fill('#game-form [name="playTime"]', '45'); // missing, but it isn't her game: a vote too
  await page.fill('#game-form [name="changeNote"]', 'It took us that long');
  await saveDialog(page);
  assert.equal(await toast(page), 'Your change to Pairs Game goes to a vote: 1 person is asked.');
  const his = await as(ben, '?db=test#updates');
  assert.match(await text(request(his, 'Pairs Game')), /Zoe suggests a change to Pairs Game, for everyone who has it: Play time \+ 45 min “It took us that long” .* Yes, change it No$/);

  // The admin, while testing: no vote.
  const admin = await as(ada, '?db=test#library/p-ben');
  await card(admin, 'Pairs Game');
  await edit(admin, 'Pairs Game');
  await admin.fill('#game-form [name="maxPlayers"]', '10');
  assert.equal(await admin.locator('#vote-note').isVisible() && /Goes to a vote/.test(await text(admin.locator('#vote-note'))), false);
  await saveDialog(admin);
  assert.equal(await toast(admin), 'Pairs Game updated.');
  assert.equal((await db.query(`select max_players from public.games where id = 'g-pairs'`)).rows[0].max_players, 10);
  // Hive, which she has too, from his library: just as from her own.
  await edit(page);
  assert.match(await page.locator('#game-note').textContent(), /My copy ›$/, 'hers, not his');
  await page.fill('#game-form [name="playTime"]', '25');
  await saveDialog(page);
  assert.equal(await toast(page), 'Hive updated.');
  assert.equal((await hive()).play_time, 25);
  assert.deepEqual([await overflow(page), await overflow(his), await overflow(admin), ...page.errors, ...his.errors, ...admin.errors], [0, 0, 0]);
});

test('card games: you know them, and play them your way: no votes, and nobody else’s changes', async () => {
  await db.as(ben.id, `insert into public.games (id, name, kind, decks, max_players, notes) values ('g-pres', 'President', 'cards', 1, 6, 'Twos are high')`);
  await db.query(`insert into public.plays (id, group_id, game_id, date) values ('r-pres', 'grp-bbbgbb', 'g-pres', '2026-12-24')`);
  await db.query(`insert into public.results (play_id, person_id, rank) values ('r-pres', 'p-ben', 1), ('r-pres', $1, 2)`, [z]);
  const cards = (page) => card(page, 'President');
  const page = await as(zoe, '?db=test#mylibrary');
  await cards(page);
  assert.match(await text(await card(page, 'President')), /Also known by Ben .*Twos are high/);
  assert.equal(await (await card(page, 'President')).locator('[data-action="remove-game"]').count(), 0, 'she has played it: she knows it');
  await edit(page, 'President');
  assert.deepEqual(await topOf(page), ['President', 'The game', 'Name'], 'no text above the fields');
  assert.equal(await page.locator('#vote-note').isVisible(), false);
  // Taking the note off, and a few more of her own.
  await page.fill('#game-form [name="notes"]', '');
  await page.fill('#game-form [name="maxPlayers"]', '7');
  await page.fill('#game-form [name="decks"]', '2');
  await wonOn(page, 'Fewest points');
  await page.click('#color-options label[title="#1f9e89"]');
  await settled(page);
  assert.equal(await text(page.locator('#vote-note')), 'Your own version: the others keep theirs.');
  assert.equal(await page.locator('#vote-why').isVisible(), false, 'nothing to vote on');
  await saveDialog(page);
  assert.equal(await toast(page), 'Your version of President is saved.');
  const row = (await db.query(`select * from public.games where id = 'g-pres'`)).rows[0];
  assert.deepEqual([row.notes, row.max_players, row.decks, row.low_wins, row.extra], ['Twos are high', 6, 1, false, {}], 'the game itself: as Ben added it');
  assert.equal(Number((await db.query('select count(*) n from public.game_changes')).rows[0].n), 0);
  const hers = await text(await card(page, 'President'));
  assert.match(hers, /up to 7 players 2 decks/);
  assert.doesNotMatch(hers, /Twos are high/);
  assert.equal(await (await card(page, 'President')).evaluate((el) => el.style.getPropertyValue('--accent')), '#1f9e89');
  // It's how she records it, and how it still is next time.
  await page.reload();
  await cards(page);
  await edit(page, 'President');
  assert.deepEqual([await page.inputValue('#game-form [name="maxPlayers"]'), await page.inputValue('#game-form [name="notes"]'), await page.locator('#way-list .points-row input').inputValue()], ['7', '', 'Fewest points']);
  assert.equal(await page.locator('#vote-note').isVisible(), true, 'still her own');

  // Ben sees his own in his library, and hers in hers.
  const his = await as(ben, '?db=test#mylibrary');
  await cards(his);
  assert.match(await text(await card(his, 'President')), /up to 6 players 1 deck Z Also known by Zoe Twos are high/);
  await go(his, `#library/${z}`);
  await card(his, 'President');
  assert.match(await text(await card(his, 'President')), /7 players 2 decks/);
  assert.equal(await (await card(his, 'President')).locator('.lib-actions').count(), 0, 'nothing to suggest: it’s how she plays it');

  // Back to how it was added: no version of her own any more.
  await page.fill('#game-form [name="notes"]', 'Twos are high');
  await page.fill('#game-form [name="maxPlayers"]', '6');
  await page.fill('#game-form [name="decks"]', '1');
  await page.click('[aria-label="Remove Fewest points"]');
  await page.locator('#color-options label').first().click();
  await saveDialog(page);
  assert.deepEqual((await db.query(`select house_rules from public.copies where game_id = 'g-pres'`)).rows, [{ house_rules: null }]);
  assert.deepEqual([await overflow(page), await overflow(his), ...page.errors, ...his.errors], [0, 0]);
});

test('a card game someone already added: “I know it” puts it in your games, and Remove takes it off again', async () => {
  const page = await as(zoe, '?db=test#mylibrary');
  await page.locator('.lib-kind label', { hasText: 'Card games' }).click();
  assert.match(await text(page.locator('#lib-grid')), /The card games you know go here/);
  await page.click('[data-action="add-game"]');
  await page.waitForSelector('#game-page:not([hidden])');
  await page.fill('#game-form [name="name"]', 'amerikaner');
  await page.press('#game-form [name="name"]', 'Enter');
  assert.equal(await text(page.locator('#game-error')), 'Amerikaner is here already: tap it under the name.');
  assert.match(await text(page.locator('#game-found')), /Amerikaner 3–4 players · ~45 min I know it/);
  await page.click('#game-found [data-action="own-game"]');
  await page.waitForSelector('#toast.show:has-text("Amerikaner is in your library now.")');
  await page.reload();
  await page.waitForSelector('.lib-page');
  await toList(page);
  assert.deepEqual(await page.locator('.shelf-name').allTextContents(), ['Amerikaner'], 'back to the card games');
  await page.click('[data-action="add-game"]');
  await page.fill('#game-form [name="name"]', 'amer');
  assert.match(await text(page.locator('#game-found')), /You know it/);
  await page.click('#game-page [data-action="close-form"]');
  await (await card(page, 'Amerikaner')).locator('[data-action="remove-game"]').click();
  await page.waitForSelector('#toast.show:has-text("Amerikaner is off your library.")');
  await page.waitForSelector('#lib-grid');
  assert.equal(await page.evaluate(() => location.hash), '#mylibrary', 'its page is gone: the list');
  assert.equal(await page.locator('.shelf-game, .lib-page').count(), 0);
  assert.equal(Number((await db.query(`select count(*) n from public.games where id = 'g-cards'`)).rows[0].n), 1, 'it stays for others');
  assert.deepEqual([await overflow(page), ...page.errors], [0]);
});

test('Record a game: expansions that add nothing to pick start unticked; someone else’s can be put on the table, and editing keeps what was recorded', async () => {
  await db.giveBoxes('p-ben', 'g-hive', ['Mosquito']);
  await db.giveBoxes(z, 'g-hive', ['Mosquito', 'Ladybug']);
  const page = await as(ben, '?db=test#record');
  await page.waitForSelector('#record-form');
  await page.selectOption('#record-form [name="gameId"]', 'g-hive');
  const ticks = () => page.locator('[data-role="expansion"]').evaluateAll((els) => els.map((el) => [el.value, el.checked]));
  await playing(page, ['Ben', 'Ada']);
  assert.deepEqual(await ticks(), [['Mosquito', false]], 'Zoe isn’t playing, so hers isn’t there');
  await page.click('[data-action="box-on-table"][data-id="Ladybug"]');
  assert.deepEqual((await ticks()).sort(), [['Ladybug', true], ['Mosquito', false]]);
  // One recorded with an expansion nobody has any more: it's still there to edit.
  await db.as(ben.id, `insert into public.plays (id, group_id, game_id, date, expansions) values ('r-hive', 'grp-bbbgbb', 'g-hive', '2026-12-28', '{Pillbug}')`);
  await db.as(ben.id, `insert into public.results (play_id, person_id, rank) values ('r-hive', 'p-ben', 1), ('r-hive', $1, 2)`, [z]);
  await go(page, '#home');
  await page.reload();
  await go(page, '#mygames');
  const row = page.locator('.pf-game[data-accent="g-hive"]');
  await row.locator('summary').first().click();
  await row.locator('[data-action="edit-result"]').click();
  await page.waitForSelector('#record-form');
  assert.deepEqual(await setupSaid(page), ['Expansions: Pillbug']);
  await page.locator('.setup-said .chip').click();
  assert.deepEqual((await ticks()).sort(), [['Ladybug', false], ['Mosquito', false], ['Pillbug', true]], 'Zoe played: hers is there');
  assert.deepEqual([await overflow(page), ...page.errors], [0]);
});

test('renaming a role renames it in the recorded games that are yours to change; the save isn’t lost over the others', async () => {
  await db.value(ben.id, `select public.leave_copy('g-hive')`); // Zoe’s only: no vote needed
  await db.as(zoe.id, `insert into public.plays (id, group_id, game_id, date) values ('r-zoes', 'grp-bbbgbb', 'g-hive', '2026-12-27')`);
  await db.as(zoe.id, `insert into public.results (play_id, person_id, rank, role) values ('r-zoes', $1, 1, 'Ant'), ('r-zoes', 'p-ben', 2, 'Queen')`, [z]);
  await db.as(ben.id, `insert into public.plays (id, group_id, game_id, date) values ('r-bens', 'grp-bbbgbb', 'g-hive', '2026-12-28')`);
  await db.as(ben.id, `insert into public.results (play_id, person_id, rank, role) values ('r-bens', $1, 1, 'Ant'), ('r-bens', 'p-ben', 2, 'Queen')`, [z]);
  const page = await as(zoe, '?db=test#mylibrary');
  await card(page);
  await edit(page);
  await page.click('#roles-section summary');
  await page.locator('#role-list input').nth(1).fill('Soldier Ant');
  await page.fill('#game-form [name="maxPlayers"]', '4');
  await settled(page);
  assert.equal(await page.locator('#vote-note').isVisible(), false, 'nobody else has it: nothing to vote on');
  await saveDialog(page);
  assert.equal(await toast(page), 'Hive updated.');
  assert.equal((await hive()).max_players, 4);
  assert.deepEqual((await hive()).roles, ['Queen', 'Soldier Ant']);
  const roles = (await db.query(`select play_id, role from public.results where play_id in ('r-zoes', 'r-bens') and person_id = $1 order by 1`, [z])).rows.map((r) => r.role);
  assert.deepEqual(roles, ['Ant', 'Soldier Ant'], 'Ben’s recorded game is his');
  assert.deepEqual(page.errors, []);
});
