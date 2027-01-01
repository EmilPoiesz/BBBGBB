// Finding games someone has already added, and adding a copy of the same game to a library
// (supabase/migrations/20261231000006_find_games.sql).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../helpers/database.mjs';

let db, ada, ben, zoe, z;
beforeEach(async () => {
  db = await createDatabase(); // Ada is the group's admin; Ben a member; Cleo, Dev, Eli and Fay haven't joined
  [ada, ben, zoe] = [await db.login(), await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
  ({ person: z } = await db.value(zoe, 'select public.start_player($1)', ['Zoe'])); // new: sees no games of others
});
const search = (who, q) => db.value(who, 'select public.search_games($1)', [q]);
const own = (who, game, person = null) => db.value(who, 'select public.own_game($1, $2)', [game, person]);

test('search: every board game by name, from 2 letters; what it is, never who owns it', async () => {
  assert.equal((await db.loadAll(zoe)).games.some((g) => g.id === 'g-azul'), false, 'Zoe doesn’t see Azul (yet)');
  assert.deepEqual(await search(zoe, 'a'), []);
  const [azul] = await search(zoe, 'azu');
  assert.deepEqual(Object.keys(azul).sort(), ['boxes', 'coop', 'family', 'id', 'max_players', 'min_players', 'name', 'owners', 'play_time']);
  assert.deepEqual([azul.id, azul.min_players, azul.max_players, azul.play_time, azul.owners], ['g-azul', 2, 4, 40, 2]);
  assert.deepEqual(await search(zoe, 'amerik'), [], 'card games aren’t anyone’s');
  await assert.rejects(search(null, 'azul'), /permission denied/);
  assert.deepEqual(await search(await db.login(), 'azul'), [], 'a login that isn’t a player finds nothing');
});

test('add the same game to your library: a copy of it, once; for someone you look after too', async () => {
  const { name } = await own(zoe, 'g-azul');
  assert.equal(name, 'Azul');
  const mine = (await db.loadAll(zoe));
  assert.equal(mine.games.some((g) => g.id === 'g-azul'), true, 'now she sees it');
  assert.deepEqual(mine.copy_owners.filter((o) => o.person_id === z).length, 1);
  assert.deepEqual(await own(zoe, 'g-azul'), { already: true, name: 'Azul' });
  assert.equal(Number((await db.query(`select count(*) n from public.games where name = 'Azul'`)).rows[0].n), 1, 'still one Azul');
  await own(ben, 'g-root', 'p-cleo'); // Cleo hasn't joined: Ben looks after her library
  assert.equal(Number((await db.query(`select count(*) n from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = 'g-root' and c.box is null and o.person_id = 'p-cleo'`)).rows[0].n), 1, 'she already had Root: still one');
  await assert.rejects(own(zoe, 'g-root', 'p-ada'), /Only they can add games to their library/);
  assert.equal((await own(zoe, 'g-cards')).name, 'Amerikaner', 'a card game: she knows it');
  await assert.rejects(own(null, 'g-azul'), /permission denied/);
});
