// Favorites: each player hearts games for themselves (set_favorite, load_all's favorites).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../helpers/database.mjs';

let db, ada, ben;
beforeEach(async () => {
  db = await createDatabase();
  [ada, ben] = [await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
});
const heart = (who, game, on = true) => db.value(who, 'select public.set_favorite($1, $2)', [game, on]);

test('you heart games for yourself; nobody else sees them', async () => {
  await heart(ada, 'g-wing');
  await heart(ada, 'g-azul');
  await heart(ada, 'g-azul'); // twice is still once
  assert.deepEqual((await db.loadAll(ada)).favorites, ['g-wing', 'g-azul']);
  assert.deepEqual((await db.loadAll(ben)).favorites, []);
  await heart(ada, 'g-wing', false);
  assert.deepEqual((await db.loadAll(ada)).favorites, ['g-azul']);
});

test('visitors still load everything, with no favorites', async () => {
  await heart(ada, 'g-azul');
  const visitor = await db.loadAll(null);
  assert.deepEqual(visitor.favorites, []);
  assert.equal(visitor.plays.length, 7);
});

test('only a signed-in player keeps favorites, and only their own', async () => {
  await assert.rejects(heart(null, 'g-azul'), /permission denied/);
  await assert.rejects(heart(await db.login(), 'g-azul'), /Sign in as a player/);
  await assert.rejects(db.as(ada, `insert into public.favorites (person_id, game_id) values ('p-ben', 'g-azul')`), /row-level security/);
  await heart(ben, 'g-azul');
  assert.equal((await db.as(ada, `delete from public.favorites where person_id = 'p-ben'`)).affectedRows, 0);
});

test('a removed game leaves no favorite behind', async () => {
  await heart(ada, 'g-cab');
  await db.query(`delete from public.plays where game_id = 'g-cab'`);
  await db.query(`delete from public.games where id = 'g-cab'`);
  assert.deepEqual((await db.loadAll(ada)).favorites, []);
});
