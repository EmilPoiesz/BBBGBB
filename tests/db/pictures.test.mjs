// Pictures are your own, on your copy: only you and whoever co-owns it see them.
// (supabase/migrations/20261231000028_own_pictures.sql)
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase, MIGRATIONS, REPO } from '../helpers/database.mjs';
import { documentFromRows, pictureChanges, picturesOf, rowsFromDocument, splitFacts } from '../../js/dbshape.js';
import { restoreSql } from '../../tools/restore-sql.mjs';
import { ALL_TABLES } from '../../tools/backup.mjs';

const pic = (text) => `data:image/png;base64,${Buffer.from(text).toString('base64')}`;
// Azul is Ada and Ben's (one box); Dev has Wingspan, and Ada a Wingspan of her own. Ada is the admin.
let db, ada, ben, dev, zoe;
beforeEach(async () => {
  db = await createDatabase();
  [ada, ben, dev, zoe] = [await db.login(), await db.login(), await db.login(), await db.login()];
  for (const [login, name] of [[ada, 'Ada'], [ben, 'Ben'], [dev, 'Dev']]) await db.link(login, name);
  await db.value(zoe, 'select public.start_player($1)', ['Zoe']);
});
const save = (who, pictures, ops = [], summary = 'test') =>
  db.as(who, 'select public.save_with_pictures($1::jsonb, $2, $3, $4::jsonb)', [JSON.stringify(ops), summary, 'grp-bbbgbb', JSON.stringify(pictures)]);
const seen = async (who, game) => picturesOf(documentFromRows(await db.loadAll(who)).library.find((g) => g.id === game));
const call = (who, fn, args) => db.value(who, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')})`, args);

test('a picture is seen by you and whoever co-owns that box: not by friends, the admin or visitors, and it’s nowhere else', async () => {
  const [azul, thief, wing] = [pic('azul box'), pic('a face'), pic('Dev’s wingspan')];
  await save(ben, { 'g-azul': { game: { image: azul, credit: '“Azul” by Someone (CC0)' }, 'name:Thief': { image: thief } } });
  await save(dev, { 'g-wing': { game: { image: wing } } });
  const both = { game: { image: azul, credit: '“Azul” by Someone (CC0)' }, 'name:Thief': { image: thief } };
  assert.deepEqual([await seen(ben, 'g-azul'), await seen(ada, 'g-azul')], [both, both], 'one box, shared');
  assert.deepEqual(await seen(dev, 'g-wing'), { game: { image: wing } });
  // Ada has Wingspan too, plays with Dev and is the admin: she sees his copy, but not his picture of it.
  const hers = await db.loadAll(ada);
  assert.ok(hers.copy_owners.some((o) => o.person_id === 'p-dev'));
  assert.deepEqual(await seen(ada, 'g-wing'), {});
  await call(zoe, 'own_game', ['g-azul']);
  for (const [who, name] of [[ada, 'Ada'], [zoe, 'Zoe'], [null, 'a visitor']]) {
    const everything = JSON.stringify([await db.loadAll(who), who && (await call(who, 'search_games', ['wing'])), who && (await db.as(who, 'select * from public.copy_pictures')).rows]);
    assert.equal(everything.includes(wing), false, name);
  }
  assert.equal(JSON.stringify((await db.query('select * from public.changes')).rows).includes('base64'), false, 'not in the change log');
  assert.equal(JSON.stringify((await db.query('select * from public.games')).rows).includes('base64'), false, 'not on the games');
  // Nor by asking for it directly, or by putting one on someone else's copy.
  const { copy_id } = (await db.query(`select copy_id from public.copy_pictures where image = $1`, [wing])).rows[0];
  assert.equal((await db.as(ada, 'delete from public.copy_pictures where copy_id = $1 returning 1', [copy_id])).rows.length, 0);
  await assert.rejects(db.as(ada, `insert into public.copy_pictures (copy_id, what, image) values ($1, 'name:x', $2)`, [copy_id, azul]), /row-level security/);
});

test('saved with the rest, all of it or nothing; null takes one off; only on a copy of yours', async () => {
  const update = (version) => [{ table: 'games', op: 'update', key: { id: 'g-azul' }, row: { play_time: 45 }, version }];
  const { version } = (await db.query(`select version from public.games where id = 'g-azul'`)).rows[0];
  await assert.rejects(save(ada, { 'g-azul': { game: { image: pic('a') } } }, update(version + 5)), /BBBGBB_CONFLICT/);
  assert.deepEqual(await seen(ada, 'g-azul'), {}, 'the change didn’t go through: nor did the picture');
  await save(ada, { 'g-azul': { game: { image: pic('a') }, 'box:x1': { image: pic('b') } } }, update(version));
  await assert.rejects(save(ada, { 'g-azul': { game: null, 'name:Thief': { image: 'javascript:1' } } }, update(version + 1)), /check constraint/);
  assert.equal((await db.query(`select version from public.games where id = 'g-azul'`)).rows[0].version, version + 1, 'the other way round too');
  await save(ada, { 'g-azul': { game: { image: pic('a2') }, 'box:x1': null } });
  assert.deepEqual((await db.query('select what, image, credit from public.copy_pictures')).rows, [{ what: 'game', image: pic('a2'), credit: null }]);
  await assert.rejects(save(ada, { 'g-root': { game: { image: pic('a') } } }), /add the game to your library first/, 'Cleo’s, whom she looks after');
  await assert.rejects(save(null, { 'g-azul': { game: { image: pic('a') } } }), /permission denied/);
  for (const what of ['', 'box:', 'name: ', 'box:a b', 'else']) await assert.rejects(save(ada, { 'g-azul': { [what]: { image: pic('a') } } }), /check constraint/, what);
});

test('they go with the box: sharing one brings both’s together, leaving it ends that, and with the copy they’re gone', async () => {
  await save(ada, { 'g-azul': { game: { image: pic('Ada’s') } } });
  await call(dev, 'own_game', ['g-azul']);
  await save(dev, { 'g-azul': { game: { image: pic('Dev’s') }, 'name:Thief': { image: pic('thief') } } });
  await call(dev, 'ask_share', ['g-azul', 'p-ada', null]);
  const { id } = (await db.query(`select id from public.requests where kind = 'share'`)).rows[0];
  await call(ada, 'answer_request', [id, true]);
  const both = { game: { image: pic('Ada’s') }, 'name:Thief': { image: pic('thief') } };
  assert.deepEqual([await seen(ada, 'g-azul'), await seen(dev, 'g-azul')], [both, both]);
  await call(dev, 'leave_copy', ['g-azul']);
  assert.deepEqual((await db.as(dev, 'select * from public.copy_pictures')).rows, []);
  assert.deepEqual(await seen(ada, 'g-azul'), both);
  for (const who of [ada, ben]) await call(who, 'leave_copy', ['g-azul']);
  assert.equal(Number((await db.query('select count(*) n from public.copy_pictures')).rows[0].n), 0);
});

test('nobody puts a picture on a game, by a save from an old page or in a vote', async () => {
  for (const values of [{ image: pic('x') }, { pictures: { Thief: { image: pic('x') } } }, { boxes: [{ id: 'x1', name: 'Crystal Mosaic', image: pic('x') }] }]) {
    await assert.rejects(db.applyChanges(ada, [{ table: 'games', op: 'update', key: { id: 'g-wing' }, row: values }]), /Pictures are your own now.*Reload/, Object.keys(values)[0]);
  }
  await assert.rejects(db.applyChanges(zoe, [{ table: 'games', op: 'insert', key: { id: 'g-new' }, row: { name: 'New', image: pic('x') } }]), /Pictures are your own now/);
  await call(zoe, 'own_game', ['g-wing']);
  await assert.rejects(call(zoe, 'propose_change', ['g-wing', JSON.stringify({ image: pic('x'), pictures: { a: { image: pic('x') } } }), null]), /Change what should be different/);
  await call(zoe, 'propose_change', ['g-wing', JSON.stringify({ name: 'Wing', boxes: [{ id: 'x1', name: 'Europe', image: pic('x'), credit: 'Someone' }] }), null]);
  assert.deepEqual((await db.query('select changes from public.game_changes')).rows, [{ changes: { name: 'Wing', boxes: [{ id: 'x1', name: 'Europe' }] } }]);
});

test('the site: what to save of your pictures, and never one among the game’s details', async () => {
  const boxes = [{ id: 'x1', name: 'Europe' }, { id: 'x2', name: 'Asia' }];
  await db.query(`update public.games set boxes = $1 where id = 'g-wing'`, [JSON.stringify(boxes)]);
  await save(ada, { 'g-wing': { game: { image: pic('a'), credit: 'Me' }, 'box:x1': { image: pic('b') }, 'name:Thief': { image: pic('c') } } });
  const rows = await db.loadAll(ada);
  const doc = documentFromRows(rows);
  const wing = doc.library.find((g) => g.id === 'g-wing');
  assert.deepEqual([wing.image, wing.imageCredit, wing.boxes[0].image, wing.pictures], [pic('a'), 'Me', pic('b'), { Thief: { image: pic('c') } }]);
  assert.equal(pictureChanges(rows, doc), null, 'nothing changed');
  Object.assign(wing, { image: pic('a2'), pictures: { Burglar: { image: pic('c') } }, boxes: [{ ...boxes[1], image: pic('d') }] });
  assert.deepEqual(pictureChanges(rows, doc), {
    'g-wing': { game: { image: pic('a2'), credit: 'Me' }, 'box:x1': null, 'box:x2': { image: pic('d') }, 'name:Thief': null, 'name:Burglar': { image: pic('c') } },
  });
  assert.equal(JSON.stringify(rowsFromDocument(doc, { groupId: 'g', groupName: 'G' }).rows).includes('base64'), false);
  assert.deepEqual(Object.keys(splitFacts({ ...wing, boxes }, wing).changes), ['boxes'], 'Europe is gone');
  assert.equal(JSON.stringify(splitFacts({ ...wing, boxes }, wing)).includes('base64'), false);
});

test('the pictures there were: each to the copy of whoever added it, else the admin’s; out of the votes and the change log; also from an old backup', async () => {
  const THIS = '20261231000028_own_pictures.sql';
  const old = await createDatabase({ data: null, migrations: MIGRATIONS.filter((f) => f < THIS) });
  const [ada, zed, zoe] = [await old.login('ada@example.test'), await old.login('zed@example.test'), await old.login('zoe@example.test')];
  await old.query(`insert into public.groups (id, name) values ('grp', 'Club')`);
  await old.query(`insert into public.people (id, name, account_id) values ('ada', 'Ada', $1), ('zed', 'Zed', $2), ('zoe', 'Zoe', $3)`, [ada, zed, zoe]);
  await old.query(`insert into public.memberships (group_id, person_id, role) values ('grp', 'ada', 'admin'), ('grp', 'zed', 'member'), ('grp', 'zoe', 'member')`);
  const add = (who, id, row, person = null) =>
    old.applyChanges(who, [{ table: 'games', op: 'insert', key: { id }, row: { name: id, ...row } },
      ...(person ? [{ table: 'copies', op: 'insert', key: { id: `c-${id}` }, row: { game_id: id } }, { table: 'copy_owners', op: 'insert', key: { copy_id: `c-${id}`, person_id: person }, row: {} }] : [])], `Add ${id}`, 'grp');
  // Woods: Ada's, with her picture; Zed has it too, and added one of Riverfolk; the Thief's came from a script.
  await add(ada, 'woods', { image: pic('woods'), image_credit: 'Me', boxes: [{ id: 'xr', name: 'Riverfolk' }] }, 'ada');
  await old.as(zed, `select public.own_game('woods')`);
  await old.applyChanges(zed, [{ table: 'games', op: 'update', key: { id: 'woods' }, row: { boxes: [{ id: 'xr', name: 'Riverfolk', image: pic('river') }] } }], 'Riverfolk’s picture', 'grp');
  await old.query(`update public.games set pictures = $1 where id = 'woods'`, [JSON.stringify({ Thief: { image: pic('thief') } })]);
  await add(zoe, 'hers', { image: pic('hers') }, 'zoe');  // Zoe's only
  await add(ada, 'nobodys', { image: pic('nobodys') });   // nobody has it
  await add(ada, 'plain', {}, 'ada');
  // One vote about a picture only, one about more.
  await old.as(zed, `select public.propose_change('woods', $1)`, [JSON.stringify({ image: pic('another') })]);
  await old.as(zed, `select public.propose_change('woods', $1)`, [JSON.stringify({ max_players: 6, boxes: [{ id: 'xr', name: 'The Riverfolk', image: pic('river') }] })]);
  const backup = {};
  const tables = (await old.query(`select table_name t from information_schema.tables where table_schema = 'public'`)).rows.map((r) => r.t);
  for (const t of ALL_TABLES) if (tables.includes(t)) backup[t] = (await old.query(`select coalesce(json_agg(x), '[]'::json) as j from public.${t} x`)).rows[0].j;
  assert.ok(JSON.stringify(backup.changes).includes(pic('woods')));

  const check = async (now, how) => {
    const { rows } = await now.query(`select o.person_id as whose, p.what, p.image, p.credit from public.copy_pictures p join public.copy_owners o on o.copy_id = p.copy_id order by 1, 2`);
    assert.deepEqual(rows, [
      { whose: 'ada', what: 'game', image: pic('woods'), credit: 'Me' },
      { whose: 'ada', what: 'name:Thief', image: pic('thief'), credit: null },
      { whose: 'zed', what: 'box:xr', image: pic('river'), credit: null },
      { whose: 'zoe', what: 'game', image: pic('hers'), credit: null },
    ], how);
    const rest = JSON.stringify([(await now.query('select * from public.games')).rows, (await now.query('select * from public.changes')).rows, (await now.query('select * from public.game_changes')).rows]);
    assert.equal(rest.includes('base64'), false, `${how}: nowhere else`);
    const votes = (await now.query('select changes, was, status from public.game_changes')).rows;
    assert.deepEqual(votes, [{ status: 'voting', changes: { max_players: 6, boxes: [{ id: 'xr', name: 'The Riverfolk' }] }, was: { max_players: null, boxes: [{ id: 'xr', name: 'Riverfolk' }] } }], how);
    assert.match((await now.query(`select summary s from public.changes order by id desc limit 1`)).rows[0].s, /4 to a copy, 1 gone/);
    // The vote still works, and the rest of the log is as it was.
    const { id } = (await now.query('select id from public.game_changes')).rows[0];
    assert.equal(await now.value(ada, 'select public.vote_change($1, true)', [id]), 'live');
    assert.equal((await now.query(`select max_players m, boxes -> 0 ->> 'name' n from public.games where id = 'woods'`)).rows.map((r) => `${r.m} ${r.n}`)[0], '6 The Riverfolk');
    const plain = (await now.query(`select ops from public.changes where summary = 'Add plain'`)).rows[0].ops;
    assert.deepEqual(plain, backup.changes.find((c) => c.summary === 'Add plain').ops);
  };
  const sql = readFileSync(join(REPO, 'supabase/migrations', THIS), 'utf8');
  await old.exec(sql);
  await check(old, 'the migration');

  const restored = await createDatabase({ data: null });
  await restored.query(`insert into auth.users (id, email) values ($1, 'a'), ($2, 'b'), ($3, 'c')`, [ada, zed, zoe]);
  await restored.exec(restoreSql(backup));
  await check(restored, 'an old backup');
});
