// Finding friends: starting as a player without an invite, searching joined players, friend requests
// (supabase/migrations/20261231000003_friends.sql).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../helpers/database.mjs';

let db, ada, ben;
beforeEach(async () => {
  db = await createDatabase(); // Ada is the group's admin; Ben a member; Cleo, Dev, Eli and Fay haven't joined
  [ada, ben] = [await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
});
const call = (who, sql, params) => db.value(who, sql, params);
const start = (who, name) => call(who, 'select public.start_player($1)', [name]);
const search = (who, q) => call(who, 'select public.search_players($1)', [q]);
const ask = (who, person) => call(who, 'select public.request_friend($1)', [person]);
const answer = (who, person, yes) => call(who, 'select public.answer_friend($1, $2)', [person, yes]);
const names = async (who) => (await db.loadAll(who)).people.map((p) => p.name).sort();

test('signed in without an invite: start as a new player, once', async () => {
  const zoe = await db.login('zoe@example.test');
  const { person, name } = await start(zoe, '  Zoe ');
  assert.equal(name, 'Zoe');
  const all = await db.loadAll(zoe);
  assert.equal(all.me.person, person);
  assert.deepEqual(all.memberships.filter((m) => m.person_id === person).map((m) => [m.group_id, m.role]), [['grp-bbbgbb', 'member']]);
  assert.deepEqual(await names(zoe), ['Zoe'], 'she sees only herself so far');
  await assert.rejects(start(zoe, 'Zoe again'), /already plays as Zoe/);
  await assert.rejects(start(await db.login(), ' '), /Type your name/);
  await assert.rejects(start(null, 'Nobody'), /permission denied/);
});

test('search: joined players only, from 2 letters, at most 10, never yourself', async () => {
  const zoe = await db.login();
  await start(zoe, 'Zoe');
  assert.deepEqual(await search(zoe, 'a'), [], 'one letter: nothing');
  assert.deepEqual((await search(zoe, 'ad')).map((p) => [p.name, p.status]), [['Ada', 'none']]);
  assert.deepEqual(await search(zoe, 'cle'), [], 'Cleo hasn’t joined: not findable');
  assert.deepEqual(await search(zoe, 'zo'), [], 'not yourself');
  for (let i = 0; i < 12; i++) await start(await db.login(), `Sam ${String(i).padStart(2, '0')}`);
  assert.equal((await search(zoe, 'sam')).length, 10);
  assert.deepEqual(Object.keys((await search(zoe, 'ben'))[0]).sort(), ['color', 'id', 'name', 'status'], 'only name and colour');
  await assert.rejects(search(null, 'ada'), /permission denied/);
  assert.deepEqual(await search(await db.login(), 'ada'), [], 'a login that isn’t a player finds nobody');
});

test('ask, accept: friends see each other (and their libraries); before that, they don’t', async () => {
  const zoe = await db.login();
  const { person: z } = await start(zoe, 'Zoe');
  assert.equal(await ask(zoe, 'p-ben'), 'requested');
  assert.equal((await search(zoe, 'ben'))[0].status, 'requested');
  assert.equal((await names(zoe)).includes('Ben'), false, 'not before he accepts');
  const benSees = await db.loadAll(ben);
  assert.deepEqual(benSees.friendships, [{ person: z, name: 'Zoe', color: null, direction: 'in', accepted: false }], 'Ben sees her request, with her name');
  assert.equal(benSees.people.some((p) => p.id === z), false, 'but not her yet');

  assert.equal(await answer(ben, z, true), 'friends');
  assert.deepEqual(await names(zoe), ['Ben', 'Zoe']);
  assert.equal((await names(ben)).includes('Zoe'), true);
  assert.equal((await db.loadAll(zoe)).games.some((g) => g.id === 'g-pairs'), true, 'Ben’s library: Pairs Game');
  assert.deepEqual((await db.loadAll(zoe)).friendships, [{ person: 'p-ben', name: 'Ben', color: (await db.loadAll(ben)).people.find((p) => p.id === 'p-ben').color, direction: 'out', accepted: true }]);
});

test('asking someone who already asked you makes you friends; no thanks, cancel and unfriend', async () => {
  const zoe = await db.login();
  const { person: z } = await start(zoe, 'Zoe');
  await ask(ben, z);
  assert.equal((await search(zoe, 'ben'))[0].status, 'asks-you');
  assert.equal(await ask(zoe, 'p-ben'), 'friends', 'a yes');
  assert.equal(await call(zoe, 'select public.unfriend($1)', ['p-ben']), 'none');
  assert.equal((await names(zoe)).includes('Ben'), false, 'not friends any more');

  await ask(zoe, 'p-ben');
  assert.equal(await answer(ben, z, false), 'none', 'no thanks');
  assert.deepEqual((await db.loadAll(ben)).friendships, []);
  await assert.rejects(answer(ben, z, true), /That request isn’t there any more/);
  await ask(zoe, 'p-ben');
  await call(zoe, 'select public.unfriend($1)', ['p-ben']); // she takes it back
  assert.deepEqual((await db.loadAll(ben)).friendships, []);
});

test('only joined players can be asked; nobody writes friendships directly', async () => {
  const zoe = await db.login();
  await start(zoe, 'Zoe');
  await assert.rejects(ask(zoe, 'p-cleo'), /only ask players who have joined/);
  await assert.rejects(db.as(zoe, `insert into public.friendships (requester, addressee) values ('p-ada', 'p-ben')`), /permission denied/);
  await assert.rejects(db.as(ben, `select * from public.friendships`), /permission denied/);
  await assert.rejects(db.value(zoe, `select app_private.log_friends('x', 'p-ben')`), /permission denied/);
});
