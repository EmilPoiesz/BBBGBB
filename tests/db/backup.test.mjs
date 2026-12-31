// Backups (tools/backup.mjs, tools/restore-sql.mjs), the backup's read-only access, live updates' publication,
// and the guard on the test-only helper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase, REPO, FIXTURE } from '../helpers/database.mjs';
import { ALL_TABLES, encrypt, decrypt } from '../../tools/backup.mjs';
import { restoreSql } from '../../tools/restore-sql.mjs';
import { KEYS } from '../../js/dbshape.js';

/** Every table in key order, as the backup reads it with the secret key. */
async function dump(db) {
  const rows = {};
  for (const t of ALL_TABLES) {
    const order = (KEYS[t] ?? ['id']).join(', ');
    rows[t] = (await db.as('service', `select coalesce(json_agg(x order by ${order}), '[]'::json) j from (select * from public.${t}) x`)).rows[0].j;
  }
  return rows;
}

test('encryption: nothing readable inside; only the passphrase opens it', () => {
  const text = JSON.stringify({ rows: { people: [{ name: 'Ada' }] } });
  const box = encrypt(text, 'correct horse battery staple');
  assert.equal(box.includes('Ada'), false);
  assert.equal(decrypt(box, 'correct horse battery staple'), text);
  assert.throws(() => decrypt(box, 'wrong'), /Wrong passphrase/);
});

test('the backup’s key can read every table, and change nothing', async () => {
  const db = await createDatabase();
  for (const t of ALL_TABLES) await db.as('service', `select count(*) from public.${t}`);
  await assert.rejects(db.as('service', `update public.people set name = 'X'`), /permission denied/);
});

test('restore: every table comes back exactly, versions and change log included', async () => {
  const a = await createDatabase();
  const ada = await a.login('ada@example.test');
  await a.link(ada, 'Ada');
  await a.applyChanges(ada, [{ table: 'plays', op: 'update', key: { id: 'r-1' }, row: { notes: 'Edited' }, version: 1 }], 'Edit Azul');
  await a.value(ada, 'select public.set_favorite($1, true)', ['g-wing']);
  // A vote that's over, and one going on.
  const ben = await a.login();
  await a.link(ben, 'Ben');
  for (const max of [6, 7]) {
    await a.value(ada, 'select public.propose_change($1, $2)', ['g-azul', JSON.stringify({ max_players: max })]);
    if (max === 6) await a.value(ben, `select public.vote_change((select max(id) from (select (c ->> 'id')::bigint id from jsonb_array_elements(public.load_all() -> 'game_changes') c) x), true)`);
  }
  const picture = { image: 'data:image/png;base64,AA', credit: 'Me' };
  await a.as(ada, `select public.save_with_pictures('[]', 'a picture', null, $1)`, [JSON.stringify({ 'g-azul': { game: picture } })]);
  const before = await dump(a);
  assert.deepEqual(before.copy_pictures.map(({ what, image, credit }) => ({ what, image, credit })), [{ what: 'game', ...picture }]);
  assert.deepEqual([before.game_changes.map((c) => c.status), before.game_change_people.length], [['live', 'voting'], 3]);
  assert.equal(before.plays.find((p) => p.id === 'r-1').version, 2);
  assert.equal(before.favorites.length, 1, 'favorites are in the backup');

  const b = await createDatabase({ data: null });
  await b.query(`insert into auth.users (id, email) values ($1, 'ada@example.test'), ($2, 'ben@example.test')`, [ada, ben]);
  await b.exec(restoreSql(before));
  assert.deepEqual(await dump(b), before);
  await b.query(`insert into public.changes (summary, ops) values ('after the restore', '[]')`);
  assert.equal((await b.query('select max(id)::int m from public.changes')).rows[0].m, before.changes.length + 1, 'the change log carries on');
  await b.value(ada, 'select public.take_back_change($1)', [before.game_changes[1].id]);
  await b.value(ada, 'select public.propose_change($1, $2)', ['g-azul', '{"max_players": 8}']);
  assert.ok((await b.query('select max(id)::int m from public.game_changes')).rows[0].m > before.game_changes[1].id, 'and so do the votes');

  await b.exec(restoreSql(before)); // again, over itself: replaces
  assert.equal(Number((await b.query('select count(*) n from public.plays')).rows[0].n), before.plays.length);
});

test('restore into another project (--no-logins) unlinks the players', async () => {
  const a = await createDatabase();
  await a.link(await a.login(), 'Ada');
  const c = await createDatabase({ data: null });
  await c.exec(restoreSql(await dump(a), { noLogins: true }));
  assert.equal(Number((await c.query('select count(*) n from public.people where account_id is not null')).rows[0].n), 0);
  assert.equal(Number((await c.query('select count(*) n from public.plays')).rows[0].n), 7);
});

test('live updates: a bare signal is published for Realtime, not the change log (which names people)', async () => {
  const db = await createDatabase({ data: null });
  const tables = (await db.query(`select tablename from pg_publication_tables where pubname = 'supabase_realtime'`)).rows.map((r) => r.tablename);
  assert.deepEqual(tables, ['change_signals']);
});

test('the test-only helper installs on the test data and refuses the real data', async () => {
  const sql = readFileSync(join(REPO, 'supabase/test-only/test_claim.sql'), 'utf8');
  const testProject = await createDatabase({ data: FIXTURE, group: 'BBBGBB test' });
  await testProject.exec(sql);
  const someone = await testProject.login();
  await testProject.value(someone, 'select public.test_claim($1)', ['p-cleo']);
  assert.equal((await testProject.loadAll(someone)).me.person, 'p-cleo');
  const overview = await testProject.value(await testProject.login(), 'select public.test_overview()');
  assert.equal(overview.plays, 7);
  assert.deepEqual(overview.people.filter((p) => p.claimed).map((p) => p.name), ['Cleo']);
  await assert.rejects(testProject.value(null, 'select public.test_overview()'), /permission denied/);

  const realProject = await createDatabase({ data: FIXTURE, group: 'BBBGBB' });
  await assert.rejects(realProject.exec(sql), /not the test project/);
  assert.equal(Number((await realProject.query(`select count(*) n from pg_proc where proname in ('test_claim', 'test_overview')`)).rows[0].n), 0);
});
