// Suggesting a game for someone's library, and confirming you co-own a copy
// (supabase/migrations/20261231000015_suggest_and_coown.sql).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../helpers/database.mjs';

let db, ada, ben;
beforeEach(async () => {
  db = await createDatabase(); // Ada (the admin) and Ben have joined; Cleo hasn't (Ada looks after her)
  [ada, ben] = [await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
});
const copiesOf = async (person, game) =>
  Number((await db.query(`select count(*) n from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = $1 and o.person_id = $2`, [game, person])).rows[0].n);
const requestTo = async (who, kind) => (await db.loadAll(who)).requests.find((r) => r.kind === kind && r.direction === 'in');

test('suggest a game for someone’s library: yes puts it there; no takes the request back (and a game made just for it)', async () => {
  assert.equal(await db.value(ada, 'select public.suggest_game($1, $2, $3)', ['g-root', 'p-ben', 'You have this, right?']), 'suggested');
  const r = await requestTo(ben, 'add');
  assert.equal(r.game, 'g-root');
  assert.equal(r.note, 'You have this, right?');
  assert.equal(await db.value(ben, 'select public.answer_request($1, true)', [r.id]), 'added');
  assert.equal(await copiesOf('p-ben', 'g-root'), 1, 'in Ben’s library');
  await assert.rejects(db.value(ada, 'select public.suggest_game($1, $2)', ['g-root', 'p-ben']), /Ben has Root already/);
  await assert.rejects(db.value(ada, 'select public.suggest_game($1, $2)', ['g-root', 'p-cleo']), /someone you play with who has joined/, 'Cleo: Ada adds it herself');

  // A game Ada made just to suggest it: if Ben says no, it goes.
  await db.as(ada, `insert into public.games (id, name) values ('g-new', 'Everdell')`);
  await db.value(ada, 'select public.suggest_game($1, $2)', ['g-new', 'p-ben']);
  assert.equal(await db.value(ben, 'select public.answer_request($1, false)', [(await requestTo(ben, 'add')).id]), 'declined');
  assert.equal(Number((await db.query(`select count(*) n from public.games where id = 'g-new'`)).rows[0].n), 0, 'nobody owns it: gone');
  assert.equal(Number((await db.query(`select count(*) n from public.games where id = 'g-root'`)).rows[0].n), 1);
});

test('co-owning: someone who has joined says yes before they’re on your copy; their own copy of it goes (one box)', async () => {
  await db.as(ada, `insert into public.copies (id, game_id) values ('cp-ada-azul2', 'g-bomb')`);
  await db.as(ada, `insert into public.copy_owners (copy_id, person_id) values ('cp-ada-azul2', 'p-ada')`);
  await db.as(ben, `insert into public.copies (id, game_id) values ('cp-ben-bomb', 'g-bomb')`);
  await db.as(ben, `insert into public.copy_owners (copy_id, person_id) values ('cp-ben-bomb', 'p-ben')`);
  assert.equal(await db.value(ada, 'select public.invite_coowner($1, $2)', ['cp-ada-azul2', 'p-ben']), 'asked');
  const r = await requestTo(ben, 'coown');
  assert.equal(await db.value(ben, 'select public.answer_request($1, true)', [r.id]), 'coowned');
  const owners = (await db.query(`select person_id from public.copy_owners where copy_id = 'cp-ada-azul2' order by person_id`)).rows.map((x) => x.person_id);
  assert.deepEqual(owners, ['p-ada', 'p-ben']);
  assert.equal(Number((await db.query(`select count(*) n from public.copies where id = 'cp-ben-bomb'`)).rows[0].n), 0, 'his own box of it: the same box');
  // Cleo hasn't joined: Ada (who looks after her) puts her on the copy straight away.
  await db.as(ada, `insert into public.copy_owners (copy_id, person_id) values ('cp-ada-azul2', 'p-cleo')`);
  assert.equal(await db.value(ada, 'select public.invite_coowner($1, $2)', ['cp-ada-azul2', 'p-ben']), 'already');
});
