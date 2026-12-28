// Removing a player you added (their games stay), and taking a friend off your lists
// (supabase/migrations/20261231000013_remove_and_hide_players.sql).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../helpers/database.mjs';

let db, ada, ben, dev;
beforeEach(async () => {
  db = await createDatabase(); // Ada is the group's admin; Ben and Dev members
  [ada, ben, dev] = [await db.login(), await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
  await db.link(dev, 'Dev');
});
const remove = (who, person) => db.value(who, 'select public.remove_player($1)', [person]);
const hide = (who, person, yes = true) => db.value(who, 'select public.hide_person($1, $2)', [person, yes]);
const person = async (id) => (await db.query('select id, name, removed from public.people where id = $1', [id])).rows[0];
const count = async (sql, params) => Number((await db.query(sql, params)).rows[0].n);

/** Ben adds a player, in his group. */
async function added(id, name) {
  await db.as(ben, `insert into public.people (id, name) values ($1, $2)`, [id, name]);
  await db.as(ben, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', $1)`, [id]);
}

test('a player in recorded games is removed, but the games stay, with their name; they leave tournaments and copies', async () => {
  await added('p-xav', 'Xavier');
  // A game Ben and Xavier played, in Ben's own tournament; a box only Xavier owns; a box he shares with Ben.
  await db.as(ben, `insert into public.tournaments (id, group_id, name) values ('t-ben', 'grp-bbbgbb', 'Ben’s night')`);
  await db.as(ben, `insert into public.roster (tournament_id, person_id) values ('t-ben', 'p-ben'), ('t-ben', 'p-xav')`);
  await db.as(ben, `insert into public.plays (id, group_id, game_id, date, recorded_by) values ('r-x', 'grp-bbbgbb', 'g-azul', '2026-12-26', $1)`, [ben]);
  await db.as(ben, `insert into public.results (play_id, person_id, rank) values ('r-x', 'p-xav', 1), ('r-x', 'p-ben', 2)`);
  await db.as(ben, `insert into public.play_tournaments (play_id, tournament_id) values ('r-x', 't-ben')`);
  await db.as(ben, `insert into public.copies (id, game_id) values ('cp-xav', 'g-root'), ('cp-both', 'g-wing')`);
  await db.as(ben, `insert into public.copy_owners (copy_id, person_id) values ('cp-xav', 'p-xav'), ('cp-both', 'p-xav'), ('cp-both', 'p-ben')`);

  await assert.rejects(remove(dev, 'p-xav'), /Only whoever added Xavier, or an admin, can remove them\./);
  assert.equal(await remove(ben, 'p-xav'), 'removed');
  assert.deepEqual(await person('p-xav'), { id: 'p-xav', name: 'Xavier', removed: true }, 'still there, for the games');
  assert.equal(await count(`select count(*) n from public.results where play_id = 'r-x'`), 2, 'the game is as it was');
  assert.equal(await count(`select count(*) n from public.roster where person_id = 'p-xav'`), 0, 'out of the tournament');
  assert.equal(await count(`select count(*) n from public.copies where id = 'cp-xav'`), 0, 'his own box goes');
  assert.deepEqual((await db.query(`select person_id from public.copy_owners where copy_id = 'cp-both'`)).rows, [{ person_id: 'p-ben' }], 'the shared one stays Ben’s');
  const seen = (await db.loadAll(ben)).people.find((p) => p.id === 'p-xav');
  assert.equal(seen.removed, true, 'the site knows to leave him off the lists');
  assert.match((await db.query('select summary from public.changes order by id desc limit 1')).rows[0].summary, /^Remove player Xavier \(their games stay\)$/);
});

test('a player in no recorded game is simply deleted; a joined player can’t be removed; an admin may remove anyone’s', async () => {
  await added('p-yve', 'Yvonne');
  assert.equal(await remove(ben, 'p-yve'), 'deleted');
  assert.equal(await person('p-yve'), undefined);
  await assert.rejects(remove(ben, 'p-dev'), /Dev has joined/);
  await added('p-zak', 'Zak');
  assert.equal(await remove(ada, 'p-zak'), 'deleted', 'the admin');
  await assert.rejects(remove(null, 'p-cleo'), /permission denied/);
});

test('Remove friend: off your own lists (ending the friendship); back when you ask again; only you see it', async () => {
  await db.value(ben, 'select public.request_friend($1)', ['p-dev']);
  await db.value(dev, 'select public.answer_friend($1, true)', ['p-ben']);
  assert.equal(await hide(ben, 'p-dev'), 'hidden');
  assert.deepEqual((await db.loadAll(ben)).hidden, ['p-dev']);
  assert.deepEqual((await db.loadAll(ben)).friendships, [], 'no longer friends');
  assert.deepEqual((await db.loadAll(dev)).hidden, [], 'Dev’s lists are his own');
  assert.equal(await count(`select count(*) n from public.hidden_people`), 1);
  assert.equal(await hide(ben, 'p-dev', false), 'shown');
  assert.deepEqual((await db.loadAll(ben)).hidden, []);
  await assert.rejects(hide(ben, 'p-ben'), /can’t take yourself off/);
  await assert.rejects(db.as(ben, `insert into public.hidden_people (person_id, hidden_id) values ('p-ben', 'p-ada')`), /permission denied|row-level security/, 'only through hide_person');
  assert.deepEqual((await db.loadAll(null)).hidden, [], 'visitors: nothing');
});
