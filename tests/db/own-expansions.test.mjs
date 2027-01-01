// Expansions you own by themselves: each one you have is a copy of its own, with its own owners, notes and pictures
// (supabase/migrations/20261231000031_own_expansions.sql). What an expansion adds to its game: expansions.test.mjs.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../helpers/database.mjs';
import { changesFor, documentFromRows, picturesOf, withBoxCopies } from '../../js/dbshape.js';
import { restoreSql } from '../../tools/restore-sql.mjs';
import { ALL_TABLES } from '../../tools/backup.mjs';

const pic = (text) => `data:image/png;base64,${Buffer.from(text).toString('base64')}`;
const WOODS = [
  { id: 'xr', name: 'Riverfolk', roles: ['Lizards'] },
  { id: 'xh', name: 'Homeland', roles: ['Frogs'], setup: { Captain: ['Thief', 'Cheat'] } },
  { id: 'xm', name: 'Landmarks', type: 'Extras' },
];
// Woods is Ada's, with the first two expansions. Ben, Dev and Ada play together and have joined; Cleo hasn't (Ada looks after her).
let db, ada, ben, dev;
beforeEach(async () => {
  db = await createDatabase();
  [ada, ben, dev] = [await db.login(), await db.login(), await db.login()];
  for (const [login, name] of [[ada, 'Ada'], [ben, 'Ben'], [dev, 'Dev']]) await db.link(login, name);
  await db.query(`update public.people set created_by = $1 where created_by is null and account_id is null`, [ada]);
  await db.query(`insert into public.games (id, name, roles, setup, boxes) values ('g-w', 'Woods', '{Cats,Lizards,Frogs}', $1, $2)`, [
    JSON.stringify([{ label: 'Character', options: ['Thief'] }, { label: 'Captain', options: ['Thief', 'Cheat'] }]), JSON.stringify(WOODS)]);
  await own(ada);
  await db.giveBoxes('p-ada', 'g-w', ['Riverfolk', 'Homeland']);
});
const call = (who, fn, args) => db.value(who, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')})`, args);
const own = (who, box = null, person = null) => call(who, 'own_game', ['g-w', person, box]);
const leave = (who, { box = null, alone = false, person = null } = {}) => call(who, 'leave_copy', ['g-w', person, box, alone]);
/** Everyone's copies of Woods: { game: ['p-ada'], Homeland: ['p-ada+p-ben', 'p-cleo'] }. */
async function copies() {
  const { rows } = await db.query(`select coalesce((select b ->> 'name' from jsonb_array_elements(g.boxes) b where b ->> 'id' = c.box), c.box, 'game') as what,
      (select string_agg(o.person_id, '+' order by o.person_id) from public.copy_owners o where o.copy_id = c.id) as whose
    from public.copies c join public.games g on g.id = c.game_id where g.id = 'g-w' order by 2, 1`);
  const out = {};
  for (const r of rows) (out[r.what] ??= []).push(r.whose);
  return out;
}
const copyId = async (person, box = null) =>
  (await db.query(`select c.id from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = 'g-w' and c.box is not distinct from $2 and o.person_id = $1`, [person, box])).rows[0]?.id;
const requests = async (who, direction = 'in') => (await db.loadAll(who)).requests.filter((r) => r.direction === direction && r.game === 'g-w');
const answer = async (who, accept) => call(who, 'answer_request', [(await requests(who))[0].id, accept]);
/** As the site has it. */
const site = async (who) => withBoxCopies(await db.loadAll(who));
const woods = async (who) => documentFromRows(await site(who)).library.find((g) => g.id === 'g-w');
/** What own_game says, without the new copy's id. */
const pickOut = ({ copy, ...said }) => copy && said;
const lastLog = async () => (await db.query('select summary from public.changes order by id desc limit 1')).rows[0].summary;

test('an expansion without the game: a copy of its own; you see the game, and have a say in it', async () => {
  // Zoe joined on her own, and has played with nobody.
  const zoe = await db.login();
  await call(zoe, 'start_player', ['Zoe']);
  const z = (await db.ids()).Zoe;
  assert.equal(await woods(zoe), undefined);
  assert.deepEqual(pickOut(await own(zoe, 'xh')), { name: 'Homeland', asked: [] });
  assert.equal(await lastLog(), 'Add Homeland (Woods) to Zoe’s library');
  assert.deepEqual(await own(zoe, 'xh'), { already: true, name: 'Homeland' });
  assert.deepEqual(await copies(), { game: ['p-ada'], Homeland: ['p-ada', z].sort(), Riverfolk: ['p-ada'] });
  const hers = await woods(zoe);
  assert.deepEqual([hers.boxes.length, hers.owners, hers.boxCopies], [3, undefined, [{ box: 'xh', owners: [z] }]], 'all about the game, and whose hers is');
  // Others have it as well: she fills in what's missing, the rest takes a vote; and Ada can't just change it either.
  await db.as(zoe, `update public.games set play_time = 90 where id = 'g-w'`);
  await db.exec(`create or replace function app_private.admin_decides() returns boolean language sql immutable set search_path = '' as $$ select false $$`); // as it will be after testing
  for (const who of [zoe, ada]) assert.equal((await db.loadAll(who)).games.find((g) => g.id === 'g-w').may_change, false);
  await assert.rejects(db.as(zoe, `update public.games set play_time = 60 where id = 'g-w'`), /takes a vote/);
  // For someone you look after; not for someone who has joined; and only what's there.
  assert.equal((await own(ada, 'xm', 'p-cleo')).name, 'Landmarks');
  await assert.rejects(own(ada, 'xm', 'p-ben'), /Only they can add games/);
  await assert.rejects(own(dev, 'xx'), /That expansion isn’t there any more/);
  await assert.rejects(own(null, 'xh'), /permission denied/);
});

test('load_all gives them apart: a page from before this doesn’t take them for copies of the game, and is told to reload', async () => {
  const rows = await db.loadAll(ada);
  const mine = rows.copies.filter((c) => c.game_id === 'g-w');
  assert.deepEqual(mine.map((c) => [c.box, 'expansions' in c]), [[null, false]]);
  const ids = new Set(rows.copies.map((c) => c.id));
  assert.ok(rows.copy_owners.every((o) => ids.has(o.copy_id)), 'no owners of something that isn’t there');
  assert.deepEqual(rows.box_copies.filter((c) => c.game_id === 'g-w').map((c) => [c.box, c.owners.map((o) => o.person_id)]).sort(), [['xh', ['p-ada']], ['xr', ['p-ada']]]);
  assert.equal(documentFromRows(rows).library.find((g) => g.id === 'g-w').sharedCopies, undefined);
  await assert.rejects(db.as(ada, `update public.copies set expansions = '{Homeland}' where id = $1`, [mine[0].id]), /Reload the page/);
  await db.as(ada, `update public.copies set notes = 'Hers', box = 'xr' where id = $1`, [mine[0].id]);
  assert.deepEqual((await db.query('select notes, box from public.copies where id = $1', [mine[0].id])).rows, [{ notes: 'Hers', box: null }], 'the rest is saved; a copy stays one of the same thing');
});

test('saved as the site does: notes on an expansion, and who shares it, are that copy’s', async () => {
  const rows = await site(ada);
  const doc = documentFromRows(rows);
  const g = doc.library.find((x) => x.id === 'g-w');
  const home = g.boxCopies.find((c) => c.box === 'xh');
  Object.assign(home, { notes: 'One card is missing', owners: ['p-ada', 'p-cleo'] });
  const ops = changesFor(rows, doc, { groupId: 'grp-bbbgbb', newId: (p) => `${p}-new` });
  const id = await copyId('p-ada', 'xh');
  assert.deepEqual(ops.map((o) => [o.table, o.op, o.key]), [['copies', 'update', { id }], ['copy_owners', 'insert', { copy_id: id, person_id: 'p-cleo' }]]);
  await db.applyChanges(ada, ops);
  assert.deepEqual(await copies(), { game: ['p-ada'], Riverfolk: ['p-ada'], Homeland: ['p-ada+p-cleo'] });
  assert.deepEqual((await woods(ada)).boxCopies.find((c) => c.box === 'xh'), { box: 'xh', owners: ['p-ada', 'p-cleo'], notes: 'One card is missing' });
  assert.equal((await woods(ada)).copyDetails, undefined, 'nothing on the game itself');
  // On a database from before this there are none to save: the rest still is.
  const { box_copies: _, ...before } = await db.loadAll(ada);
  const old = documentFromRows(before);
  old.library.find((x) => x.id === 'g-w').boxCopies = [{ box: 'xh', owners: ['p-ada'] }];
  old.library.find((x) => x.id === 'g-w').playTime = 90;
  assert.deepEqual(changesFor(before, old, { groupId: 'grp-bbbgbb', newId: (p) => `${p}-new` }).map((o) => o.table), ['games']);
});

test('a new expansion is for whoever shares the game: who hasn’t joined straight away; who has is asked', async () => {
  const game = await copyId('p-ada');
  for (const p of ['p-ben', 'p-cleo']) await db.query('insert into public.copy_owners (copy_id, person_id) values ($1, $2)', [game, p]);
  assert.deepEqual((await own(ada, 'xm')).asked, ['Ben']);
  assert.deepEqual((await copies()).Landmarks, ['p-ada+p-cleo']);
  const [asked] = await requests(ben);
  assert.deepEqual([asked.kind, asked.box, asked.game_name, asked.name], ['coown', 'xm', 'Landmarks (Woods)', 'Ada']);
  assert.equal(await answer(ben, true), 'coowned');
  assert.deepEqual((await copies()).Landmarks, ['p-ada+p-ben+p-cleo']);
  // Someone who has one already isn't asked, and keeps theirs.
  await db.query(`delete from public.copies where game_id = 'g-w' and box = 'xm'`);
  await db.giveBoxes('p-ben', 'g-w', ['Landmarks']);
  assert.deepEqual((await own(ada, 'xm')).asked, []);
  assert.deepEqual((await copies()).Landmarks, ['p-ada+p-cleo', 'p-ben']);
});

test('asking to share: the game with the expansions they have for it, or just one of them', async () => {
  await own(ben, 'xh'); // his own: the same box, it turns out
  await db.query(`update public.copies set notes = 'Ben’s note' where id = $1`, [await copyId('p-ben', 'xh')]);
  await call(ben, 'ask_share', ['g-w', 'p-ada', null, null]);
  assert.deepEqual((await requests(ada)).map((r) => [r.kind, r.box, r.game_name]), [['share', null, 'Woods and its 2 expansions']]);
  assert.equal(await answer(ada, true), 'shared');
  assert.deepEqual(await copies(), { game: ['p-ada+p-ben'], Homeland: ['p-ada+p-ben'], Riverfolk: ['p-ada+p-ben'] });
  assert.equal((await woods(ada)).boxCopies.find((c) => c.box === 'xh').notes, 'Ben’s note', 'what was on his is kept');
  // One: whether you have the game or not.
  await call(dev, 'ask_share', ['g-w', 'p-ada', 'Bought together', 'xr']);
  assert.deepEqual((await requests(ada)).map((r) => [r.box, r.game_name, r.note]), [['xr', 'Riverfolk (Woods)', 'Bought together']]);
  await call(dev, 'ask_share', ['g-w', 'p-ada', null, 'xh']);
  assert.equal((await requests(ada)).length, 2, 'two things');
  const river = (await requests(ada)).find((r) => r.box === 'xr');
  await call(ada, 'answer_request', [river.id, true]);
  assert.deepEqual(await copies(), { game: ['p-ada+p-ben'], Homeland: ['p-ada+p-ben'], Riverfolk: ['p-ada+p-ben+p-dev'] });
  await assert.rejects(call(dev, 'ask_share', ['g-w', 'p-ada', null, 'xr']), /already share/);
  await assert.rejects(call(dev, 'ask_share', ['g-w', 'p-ada', null, 'xm']), /doesn’t have that expansion/);
});

test('asking someone to co-own: only the game, or with expansions; only of yours', async () => {
  const [game, river, home] = [await copyId('p-ada'), await copyId('p-ada', 'xr'), await copyId('p-ada', 'xh')];
  await own(dev, 'xm');
  assert.equal(await call(ada, 'invite_coowner', [game, 'p-ben', [home, await copyId('p-dev', 'xm')]]), 'asked');
  assert.deepEqual((await requests(ben)).map((r) => r.game_name), ['Woods and Homeland'], 'not Dev’s');
  await call(ada, 'invite_coowner', [game, 'p-ben', [river, home]]);
  assert.deepEqual((await requests(ben)).map((r) => r.game_name), ['Woods and its 2 expansions'], 'asked again: what it’s about now');
  await call(ada, 'invite_coowner', [game, 'p-ben', null]);
  assert.equal(await answer(ben, true), 'coowned');
  assert.deepEqual(await copies(), { game: ['p-ada+p-ben'], Homeland: ['p-ada'], Riverfolk: ['p-ada'], Landmarks: ['p-dev'] });
  await call(ada, 'invite_coowner', [home, 'p-ben', null]);
  assert.equal(await answer(ben, false), 'declined');
  await assert.rejects(call(ben, 'invite_coowner', [home, 'p-dev', null]), /isn’t yours/);
});

test('leaving: a game with its expansions, without them, or one of them; who shares it gets one note for each', async () => {
  for (const box of [null, 'xr']) await db.query('insert into public.copy_owners (copy_id, person_id) values ($1, $2)', [await copyId('p-ada', box), 'p-ben']);
  // One.
  assert.deepEqual(await leave(ada, { box: 'xh' }), { left: true, told: 0 });
  assert.equal(await lastLog(), 'Remove Homeland (Woods) from Ada’s library');
  assert.deepEqual(await copies(), { game: ['p-ada+p-ben'], Riverfolk: ['p-ada+p-ben'] });
  assert.deepEqual(await leave(ada, { box: 'xh' }), { left: false, told: 0 });
  // The game and the rest: Ben is told about both, and is one person.
  assert.deepEqual(await leave(ada), { left: true, told: 1 });
  assert.equal(await lastLog(), 'Remove Woods and its expansions from Ada’s library');
  assert.deepEqual(await copies(), { game: ['p-ben'], Riverfolk: ['p-ben'] });
  const notes = await requests(ben);
  assert.deepEqual(notes.map((r) => [r.kind, r.game_name]).sort(), [['left', 'Riverfolk (Woods)'], ['left', 'Woods']]);
  assert.equal(await call(ben, 'answer_request', [notes.find((r) => r.box === 'xr').id, true]), 'removed');
  assert.deepEqual(await copies(), { game: ['p-ben'] });
  // Only the game: the expansions stay.
  await own(ben, 'xh');
  await leave(ben, { alone: true });
  assert.equal(await lastLog(), 'Remove Woods from Ben’s library');
  assert.deepEqual(await copies(), { Homeland: ['p-ben'] });
  await assert.rejects(leave(ada, { box: 'xh', person: 'p-ben' }), /Only they can change their library/);
});

test('pictures are on your copy of what they come with, and go with it; the database and the site agree on which you see', async () => {
  const save = (who, pictures) =>
    db.as(who, 'select public.save_with_pictures($1::jsonb, $2, $3, $4::jsonb)', ['[]', 'test', 'grp-bbbgbb', JSON.stringify({ 'g-w': Object.fromEntries(Object.entries(pictures).map(([k, v]) => [k, v && { image: pic(v) }])) })]);
  const seen = async (who) => Object.fromEntries(Object.entries(picturesOf(await woods(who))).map(([k, p]) => [k, Buffer.from(p.image.split(',')[1], 'base64').toString()]));
  const where = async () => (await db.query(`select coalesce(c.box, 'game') || ' ' || p.what as at from public.copy_pictures p join public.copies c on c.id = p.copy_id where c.game_id = 'g-w' order by 1`)).rows.map((r) => r.at);
  await save(ada, { game: 'woods', 'box:xh': 'box', 'name:Cats': 'cats', 'name:Frogs': 'frogs', 'name:Cheat': 'cheat', 'name:Thief': 'thief' });
  assert.deepEqual(await where(), ['game game', 'game name:Cats', 'game name:Thief', 'xh box:xh', 'xh name:Cheat', 'xh name:Frogs'], 'the Thief is in the game itself as well');
  const all = { game: 'woods', 'name:Cats': 'cats', 'name:Thief': 'thief', 'box:xh': 'box', 'name:Cheat': 'cheat', 'name:Frogs': 'frogs' };
  assert.deepEqual(await seen(ada), all);
  // Shared with Ben: just those of Homeland. Whatever he adds goes there too, as it's all he has.
  await db.query('insert into public.copy_owners (copy_id, person_id) values ($1, $2)', [await copyId('p-ada', 'xh'), 'p-ben']);
  assert.deepEqual(await seen(ben), { 'box:xh': 'box', 'name:Cheat': 'cheat', 'name:Frogs': 'frogs' });
  await save(ben, { 'name:Thief': 'his thief' });
  assert.deepEqual([(await seen(ben))['name:Thief'], (await seen(ada))['name:Thief']], ['his thief', 'thief'], 'hers is on the game');
  await save(ada, { 'name:Thief': null });
  assert.equal((await seen(ada))['name:Thief'], 'his thief', 'the one she saw is gone: then the next');
  // Homeland isn't hers any more: nor are its pictures.
  await leave(ada, { box: 'xh' });
  assert.deepEqual(await seen(ada), { game: 'woods', 'name:Cats': 'cats' });
  await assert.rejects(save(dev, { 'box:xh': 'x' }), /add the game to your library first/);
});

test('found by its name too, with the game it’s for; how many have the game counts only the game', async () => {
  await own(dev, 'xh');
  const find = async (q) => (await call(ben, 'search_games', [q])).filter((g) => g.id === 'g-w').map((g) => [g.name, g.owners, g.boxes]);
  assert.deepEqual(await find('homel'), [['Woods', 1, [{ id: 'xh', name: 'Homeland' }]]]);
  assert.deepEqual(await find('woods'), [['Woods', 1, []]]);
  assert.deepEqual(await find('xr'), [], 'by what it’s called only');
});

test('two players who are one: the same expansion in both their libraries is one copy', async () => {
  await db.as(ada, `insert into public.people (id, name) values ('p-x1', 'Xavier'), ('p-x2', 'Xav')`);
  await db.as(ada, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', 'p-x1'), ('grp-bbbgbb', 'p-x2')`);
  for (const [p, boxes] of [['p-x1', ['xh']], ['p-x2', ['xh', 'xr']]]) for (const box of boxes) await own(ada, box, p);
  await db.query(`update public.copies set notes = 'From the second' where id = $1`, [await copyId('p-x2', 'xh')]);
  await call(ada, 'merge_players', ['p-x1', 'p-x2', 'Xavier']);
  assert.deepEqual(await copies(), { game: ['p-ada'], Homeland: ['p-ada', 'p-x1'], Riverfolk: ['p-ada', 'p-x1'] });
  assert.equal((await db.query('select notes from public.copies where id = $1', [await copyId('p-x1', 'xh')])).rows[0].notes, 'From the second');
});

test('the names on the copies there were: each a copy of its own, with its owners and pictures; once; and from an old backup', async () => {
  // As it was: Woods is Ada and Ben's one box; Cleo has hers, with something that isn't on the game's list.
  await db.query(`delete from public.copies where game_id = 'g-w'`);
  await db.query(`insert into public.copies (id, game_id, expansions, notes) values ('c-1', 'g-w', '{Homeland,riverfolk}', 'Theirs'), ('c-2', 'g-w', '{Homeland,Promo cards}', null)`);
  await db.query(`insert into public.copy_owners (copy_id, person_id) values ('c-1', 'p-ada'), ('c-1', 'p-ben'), ('c-2', 'p-cleo')`);
  await db.query(`insert into public.copy_pictures (copy_id, what, image) select 'c-1', x, $1 from unnest('{game,box:xh,name:Frogs,name:Thief,name:Cats}'::text[]) x`, [pic('x')]);
  const backup = {};
  for (const t of ALL_TABLES) backup[t] = (await db.query(`select coalesce(json_agg(x), '[]'::json) as j from public.${t} x`)).rows[0].j;
  const now = async (on) => {
    const { rows } = await on.query(`select (select b ->> 'name' from jsonb_array_elements(g.boxes) b where b ->> 'id' = c.box) as what, c.notes, c.expansions,
        (select string_agg(o.person_id, '+' order by o.person_id) from public.copy_owners o where o.copy_id = c.id) as whose,
        (select string_agg(p.what, ' ' order by p.what) from public.copy_pictures p where p.copy_id = c.id) as pictures
      from public.copies c join public.games g on g.id = c.game_id where g.id = 'g-w' order by whose, what nulls first`);
    return rows.map((r) => [r.whose, r.what, r.notes, r.pictures, r.expansions]);
  };
  const after = [
    ['p-ada+p-ben', null, 'Theirs', 'game name:Cats name:Thief', null],
    ['p-ada+p-ben', 'Homeland', null, 'box:xh name:Frogs', null],
    ['p-ada+p-ben', 'Riverfolk', null, null, null],
    ['p-cleo', null, null, null, null],
    ['p-cleo', 'Homeland', null, null, null],
    ['p-cleo', 'Promo cards', null, null, null],
  ];
  const turn = async () => (await db.query('select app_private.expansions_to_copies() n')).rows[0].n;
  assert.equal(await turn(), 4);
  assert.deepEqual(await now(db), after);
  assert.equal(await lastLog(), 'Expansions are copies of their own now: 4');
  assert.equal(await turn(), 0);
  assert.deepEqual(await now(db), after, 'again: nothing more');
  const restored = await createDatabase({ data: null });
  for (const [i, who] of [ada, ben, dev].entries()) await restored.query('insert into auth.users (id, email) values ($1, $2)', [who, `${i}@example.test`]);
  await restored.exec(restoreSql(backup));
  assert.deepEqual(await now(restored), after, 'an old backup');
});
