// Moving the data in: tools/import-sql.mjs and js/dbshape.js. A data file goes into the tables and comes back
// identical; the import can be re-run; and it refuses once the new site is in use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDatabase, importSql, sortKeys, FIXTURE } from '../helpers/database.mjs';
import { documentFromRows, personalToCopies } from '../../js/dbshape.js';
import { normalize } from '../../js/store.js';

const original = normalize(JSON.parse(readFileSync(FIXTURE, 'utf8')));

test('a data file goes into the tables and comes back identical (each copy with its own notes, expansions and colour)', async () => {
  const db = await createDatabase();
  const back = documentFromRows(await db.rows());
  assert.deepEqual(sortKeys(back), sortKeys(personalToCopies(structuredClone(original))));
  const root = back.library.find((g) => g.id === 'g-root');
  assert.deepEqual([root.boxes.map((b) => b.name), root.boxCopies], [['Riverfolk'], [{ box: root.boxes[0].id, owners: ['p-cleo'] }]], 'an expansion is a copy of its own');
});

test('the counts match the data file', async () => {
  const db = await createDatabase();
  const count = async (t) => Number((await db.query(`select count(*) n from public.${t}`)).rows[0].n);
  assert.equal(await count('people'), original.players.length);
  assert.equal(await count('tournaments'), original.tournaments.length);
  assert.equal(await count('games'), original.library.length);
  assert.equal(await count('plays'), original.games.length);
  // Azul is one copy shared by Ada & Ben; Wingspan is two copies (Dev's and Ada's).
  const copies = async (game) => Number((await db.query('select count(*) n from public.copies where game_id = $1', [game])).rows[0].n);
  assert.equal(await copies('g-azul'), 1);
  assert.equal(await copies('g-wing'), 2);
});

test('the admins given to the import are the group’s admins', async () => {
  const db = await createDatabase({ admins: ['Ada', 'Cleo'] });
  const admins = (await db.query(`select p.name from public.memberships m join public.people p on p.id = m.person_id where role = 'admin' order by p.name`)).rows;
  assert.deepEqual(admins.map((r) => r.name), ['Ada', 'Cleo']);
});

test('running the import again replaces rather than duplicates', async () => {
  const db = await createDatabase();
  await db.exec(importSql());
  assert.equal(Number((await db.query('select count(*) n from public.people')).rows[0].n), original.players.length);
});

test('the import refuses once a player is claimed or a game was recorded on the new site', async () => {
  const db = await createDatabase();
  await db.link(await db.login(), 'Ada');
  await assert.rejects(db.exec(importSql()), /already has data from the new site/);
  assert.equal(Number((await db.query('select count(*) n from public.plays')).rows[0].n), original.games.length);
});
