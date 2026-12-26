// Requests about someone else's games: ask to share their copy, suggest a change
// (supabase/migrations/20261231000007_requests.sql).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../helpers/database.mjs';

let db, ada, ben;
beforeEach(async () => {
  db = await createDatabase(); // Ada (admin) and Ben have joined; Dev hasn't
  [ada, ben] = [await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
  await db.value(ben, 'select public.own_game($1)', ['g-wing']); // Ben added his own Wingspan: Dev's, Ada's, Ben's
});
const call = (who, fn, args) => db.value(who, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')})`, args);
const owners = async (game) =>
  (await db.query(`select c.id, array_agg(o.person_id order by o.person_id) who from public.copies c join public.copy_owners o on o.copy_id = c.id
                   where c.game_id = $1 group by c.id order by 2`, [game])).rows.map((r) => r.who.join('+'));

test('ask to share: the owner sees it on their page; yes puts you on their copy, and your own copy of it goes', async () => {
  assert.deepEqual(await owners('g-wing'), ['p-ada', 'p-ben', 'p-dev']);
  assert.equal(await call(ben, 'ask_share', ['g-wing', 'p-ada', 'We bought it together']), 'asked');
  const [mine] = (await db.loadAll(ben)).requests;
  assert.deepEqual([mine.kind, mine.direction, mine.name, mine.game_name, mine.note], ['share', 'out', 'Ada', 'Wingspan', 'We bought it together']);
  const [hers] = (await db.loadAll(ada)).requests;
  assert.deepEqual([hers.direction, hers.name], ['in', 'Ben']);
  await assert.rejects(call(ben, 'answer_request', [hers.id, true]), /That request isn’t there any more/, 'only Ada answers');
  assert.equal(await call(ada, 'answer_request', [hers.id, true]), 'shared');
  assert.deepEqual(await owners('g-wing'), ['p-ada+p-ben', 'p-dev'], 'one box for Ada and Ben; Ben’s own copy went');
  assert.deepEqual((await db.loadAll(ada)).requests, []);
  await assert.rejects(call(ben, 'ask_share', ['g-wing', 'p-ada', null]), /You already share Ada’s copy/);
});

test('ask to share: only someone you play with who has joined, and has the game; no thanks; take it back; once', async () => {
  await assert.rejects(call(ben, 'ask_share', ['g-wing', 'p-dev', null]), /someone you play with who has joined/, 'Dev hasn’t joined');
  await assert.rejects(call(ben, 'ask_share', ['g-root', 'p-ada', null]), /Ada doesn’t have that game/);
  await call(ben, 'ask_share', ['g-wing', 'p-ada', null]);
  await call(ben, 'ask_share', ['g-wing', 'p-ada', 'again']); // still one request, with the new note
  const list = (await db.loadAll(ada)).requests;
  assert.deepEqual(list.map((r) => r.note), ['again']);
  assert.equal(await call(ada, 'answer_request', [list[0].id, false]), 'declined');
  assert.deepEqual(await owners('g-wing'), ['p-ada', 'p-ben', 'p-dev'], 'nothing changed');
  await call(ben, 'ask_share', ['g-wing', 'p-ada', null]);
  await call(ben, 'cancel_request', [(await db.loadAll(ben)).requests[0].id]);
  assert.deepEqual((await db.loadAll(ada)).requests, []);
  await assert.rejects(call(ada, 'cancel_request', [1]), /isn’t there any more/);
});

test('suggest a change: to each owner who has joined; they mark it done', async () => {
  await assert.rejects(call(ben, 'suggest_change', ['g-wing', ' ']), /Say what should change/);
  const zoe = await db.login();
  await db.value(zoe, 'select public.start_player($1)', ['Zoe']);
  await db.value(zoe, 'select public.own_game($1)', ['g-azul']);
  assert.equal(await call(zoe, 'suggest_change', ['g-azul', 'It plays 2–4, not 2–5']), 2, 'Ada and Ben own Azul');
  const [toBen] = (await db.loadAll(ben)).requests;
  assert.deepEqual([toBen.kind, toBen.name, toBen.game_name, toBen.note], ['change', 'Zoe', 'Azul', 'It plays 2–4, not 2–5']);
  assert.equal(await call(ben, 'answer_request', [toBen.id, true]), 'done');
  assert.equal((await db.loadAll(ada)).requests.length, 1, 'Ada still has hers');
  await assert.rejects(call(null, 'suggest_change', ['g-azul', 'x']), /permission denied/);
  await assert.rejects(db.as(ben, 'select * from public.requests'), /permission denied/);
});
