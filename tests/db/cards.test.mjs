// Card games: you know them, you don't have them, and everyone may play them their own way
// (supabase/migrations/20261231000020_card_games_known.sql). Nothing about them goes to a vote.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase, REPO } from '../helpers/database.mjs';
import { changesFor, documentFromRows, houseRulesOf, withHouseRules } from '../../js/dbshape.js';

let db, ada, ben, zoe, z;
beforeEach(async () => {
  db = await createDatabase();
  ada = await db.login('ada@example.test');
  ben = await db.login('ben@example.test');
  zoe = await db.login('zoe@example.test');
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
  z = (await db.value(zoe, 'select public.start_player($1)', ['Zoe'])).person;
  await db.as(ben, `insert into public.games (id, name, kind, decks, notes) values ('g-pres', 'President', 'cards', 1, 'Twos are high')`);
});
const game = async (id = 'g-pres') => (await db.query('select * from public.games where id = $1', [id])).rows[0];
const know = (who, person = null, id = 'g-pres') => db.value(who, 'select public.own_game($1, $2)', [id, person]);
const rulesOf = async (person, id = 'g-pres') =>
  (await db.query('select c.house_rules from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = $1 and o.person_id = $2', [id, person])).rows[0]?.house_rules;
const setRules = (who, person, rules) =>
  db.as(who, `update public.copies c set house_rules = $1 from public.copy_owners o where o.copy_id = c.id and c.game_id = 'g-pres' and o.person_id = $2`, [rules, person]);

test('nobody else knows it: you just change it. Once others do, it stays as it is, for an admin too', async () => {
  const set = (who, sql) => db.as(who, `update public.games set ${sql} where id = 'g-pres'`);
  assert.equal((await set(ben, `notes = 'Threes are high'`)).affectedRows, 1, 'he added it');
  await know(zoe);
  for (const who of [ben, zoe, ada]) {
    for (const sql of [`notes = null`, 'max_players = 7', 'decks = 2', `name = 'x'`, `extra = '{"color":"#112233"}'`, `kind = 'board'`]) {
      await assert.rejects(set(who, sql), /own version|in someone else’s library too/, sql);
    }
  }
  assert.equal((await db.loadAll(ben)).games.find((g) => g.id === 'g-pres').may_change, false);
  assert.equal((await db.as(ben, `delete from public.games where id = 'g-pres'`)).affectedRows, 0, 'Zoe knows it');
  assert.equal((await game()).notes, 'Threes are high');
});

test('house rules: on your own copy, only a card game’s details, and only ones that make sense', async () => {
  await know(ben);
  await know(zoe);
  await setRules(zoe, z, { decks: 2, notes: null, low_wins: true, color: '#1f9e89', roles: ['x'], image: 'http://x', created_by: 'x', id: 'x' });
  assert.deepEqual(await rulesOf(z), { decks: 2, notes: null, low_wins: true, color: '#1f9e89' });
  assert.equal(await rulesOf('p-ben'), null);
  assert.equal((await setRules(zoe, 'p-ben', { decks: 9 })).affectedRows, 0, 'not on his');
  for (const bad of [{ decks: 'many' }, { name: ' ' }, { color: 'red' }, { setup: { a: 1 } }, { setup: [{ label: 1 }] }, { sides: ['A'] }, { notes: 'x'.repeat(1001) }]) {
    await assert.rejects(setRules(zoe, z, bad), JSON.stringify(bad));
  }
  await setRules(zoe, z, { name: 5 });
  assert.deepEqual(await rulesOf(z), { name: '5' }, 'as the type it is');
  await db.as(ada, `update public.copies c set house_rules = '{"decks":2}' from public.copy_owners o where o.copy_id = c.id and c.game_id = 'g-azul' and o.person_id = 'p-ada'`);
  assert.equal(await rulesOf('p-ada', 'g-azul'), null, 'a board game has none');
});

test('who sees it: the game, everyone signed in; who knows it and how they play it, only people who see them', async () => {
  await know(ben);
  await setRules(ben, 'p-ben', { notes: 'Jokers skip' });
  const seen = async (who) => documentFromRows(await db.loadAll(who)).library.find((g) => g.id === 'g-pres');
  assert.deepEqual((await seen(ada)).copyDetails, [{ owners: ['p-ben'], houseRules: { notes: 'Jokers skip' } }], 'they play together');
  const stranger = await seen(zoe);
  assert.deepEqual([stranger.name, stranger.notes, stranger.owners, stranger.copyDetails], ['President', 'Twos are high', undefined, undefined]);
});

test('no votes: suggesting a change is refused, and the site saves your own version instead', async () => {
  await know(zoe);
  await assert.rejects(db.value(ben, 'select public.propose_change($1, $2)', ['g-pres', { decks: 2 }]), /Card games aren’t voted on/);
  const loaded = await db.loadAll(zoe);
  const doc = documentFromRows(loaded);
  doc.library.find((g) => g.id === 'g-pres').copyDetails = [{ owners: [z], houseRules: { decks: 2 } }];
  const ops = changesFor(loaded, doc, { groupId: 'grp-bbbgbb', newId: (p) => `${p}-new` });
  assert.deepEqual(ops.map((o) => [o.table, o.op, o.row]), [['copies', 'update', { house_rules: { decks: 2 } }]]);
  await db.applyChanges(zoe, ops);
  assert.deepEqual([await rulesOf(z), (await game()).decks], [{ decks: 2 }, 1]);
});

test('taking it off your games: it stays for others; one you added yourself that nobody knows or has played goes altogether', async () => {
  const leave = (who, id = 'g-pres') => db.value(who, 'select public.leave_copy($1)', [id]);
  await know(zoe, null, 'g-cards');
  await leave(zoe, 'g-cards');
  assert.ok(await game('g-cards'), 'not hers to delete, though nobody else knows it');
  await know(ben);
  await know(zoe);
  await leave(ben);
  assert.ok(await game(), 'Zoe knows it');
  await know(ben);
  await leave(zoe);
  await db.as(ben, `insert into public.plays (id, group_id, game_id, date) values ('r-pres', 'grp-bbbgbb', 'g-pres', '2026-12-20')`);
  await leave(ben);
  assert.ok(await game(), 'it’s been played');
  await db.as(ben, `delete from public.plays where id = 'r-pres'`);
  await know(ben);
  await leave(ben);
  assert.equal(await game(), undefined);
  await know(ben, null, 'g-azul');
  await leave(ben, 'g-azul');
  assert.ok(await game('g-azul'), 'a board game stays on BBBGBB');
});

test('merging two players who both know it keeps the house rules of both', async () => {
  for (const id of ['p-x1', 'p-x2']) {
    await db.as(ben, `insert into public.people (id, name) values ($1, 'Xavier')`, [id]);
    await db.as(ben, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', $1)`, [id]);
    await know(ben, id);
  }
  await setRules(ben, 'p-x1', { decks: 2, notes: 'First' });
  await setRules(ben, 'p-x2', { notes: 'Second', max_players: 8 });
  await db.value(ben, 'select public.merge_players($1, $2, $3)', ['p-x1', 'p-x2', 'Xavier']);
  assert.deepEqual(await rulesOf('p-x1'), { decks: 2, notes: 'First', max_players: 8 });
});

test('votes that were going when this came: over, and what was suggested is the suggester’s own version', async () => {
  const sql = readFileSync(join(REPO, 'supabase/migrations/20261231000020_card_games_known.sql'), 'utf8');
  await db.query('drop trigger game_changes_no_cards on public.game_changes'); // as it was before
  await db.query(`insert into public.game_changes (game_id, person_id, changes, was) values ('g-pres', $1, '{"notes":null,"decks":2}', '{"notes":"Twos are high","decks":1}')`, [z]);
  await db.query(`insert into public.game_changes (game_id, person_id, changes, was, status, decided_at) values ('g-pres', $1, '{"max_players":7}', '{"max_players":null}', 'live', now())`, [z]);
  await db.query(`insert into public.game_change_people (change_id, person_id, asked, news) select id, 'p-ben', status = 'voting', status = 'live' from public.game_changes`);
  assert.deepEqual((await db.loadAll(ben)).game_changes.map((c) => c.role).sort(), ['news', 'vote']);
  await db.exec(sql);
  await db.exec(sql); // twice changes nothing more
  assert.deepEqual(await rulesOf(z), { notes: null, decks: 2 });
  assert.deepEqual((await db.query('select status from public.game_changes order by id')).rows.map((r) => r.status), ['withdrawn', 'live']);
  assert.deepEqual([(await db.loadAll(ben)).game_changes, (await db.loadAll(zoe)).game_changes], [[], []]);
  assert.deepEqual([(await game()).notes, (await game()).decks], ['Twos are high', 1]);
});

test('the site’s side: what differs is yours, the rest follows the game', () => {
  const pres = { id: 'g', kind: 'cards', name: 'President', decks: 1, jokers: true, notes: 'Twos are high', color: '#112233' };
  assert.equal(houseRulesOf(pres, { ...pres, playTime: undefined, setup: [], coop: undefined, family: '' }), null, 'nothing changed');
  const rules = houseRulesOf(pres, { ...pres, notes: '', jokers: undefined, maxPlayers: 7, color: undefined });
  assert.deepEqual(rules, { max_players: 7, jokers: false, notes: null, color: null });
  assert.deepEqual(withHouseRules(pres, rules), { id: 'g', kind: 'cards', name: 'President', decks: 1, maxPlayers: 7 });
  assert.deepEqual(withHouseRules({ ...pres, decks: 3 }, rules).decks, 3);
  assert.equal(withHouseRules(pres, null), pres);
});
