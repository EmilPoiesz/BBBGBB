// A recorded game's edit history (supabase/migrations/20261231000019_play_history.sql): who changed what, and who may see it.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../helpers/database.mjs';
import { changesFor, documentFromRows } from '../../js/dbshape.js';

let db, ada, ben;
beforeEach(async () => {
  db = await createDatabase(); // Ada is the group's admin; Ben a member
  [ada, ben] = [await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
});
const history = (who, play) => db.value(who, 'select public.play_history($1)', [play]);
const result = (play, person) => ({ play_id: play, person_id: person });
/** Ben records Azul with Ada, outside any tournament. */
const recordAzul = () =>
  db.applyChanges(ben, [
    { table: 'plays', op: 'insert', key: { id: 'r-h' }, row: { group_id: 'grp-bbbgbb', game_id: 'g-azul', date: '2026-12-28', notes: 'Secret' } },
    { table: 'results', op: 'insert', key: result('r-h', 'p-ben'), row: { rank: 1, points: 1 } },
    { table: 'results', op: 'insert', key: result('r-h', 'p-ada'), row: { rank: 2, points: 2 } },
  ]);

test('every edit: who, when, and only what changed, before and after; notes without what they said', async () => {
  await recordAzul();
  await db.applyChanges(ada, [
    { table: 'plays', op: 'update', key: { id: 'r-h' }, row: { date: '2026-12-27', notes: null } },
    { table: 'plays', op: 'update', key: { id: 'r-1' }, row: { notes: 'Another game, same save' } },
    { table: 'results', op: 'update', key: result('r-h', 'p-ben'), row: { rank: 2, points: 2, score: 40 } },
    { table: 'results', op: 'delete', key: result('r-h', 'p-ada') },
    { table: 'results', op: 'insert', key: result('r-h', 'p-cleo'), row: { rank: 1, points: 1 } },
    { table: 'play_tournaments', op: 'insert', key: { play_id: 'r-h', tournament_id: 't-weekend' } },
  ]);
  const [recorded, edited, ...more] = await history(ben, 'r-h');
  assert.equal(more.length, 0);
  assert.deepEqual([recorded.person, recorded.ops.map((o) => [o.table, o.op])], ['p-ben', [['plays', 'insert'], ['results', 'insert'], ['results', 'insert']]]);
  assert.equal(edited.person, 'p-ada');
  assert.ok(Date.parse(edited.at) >= Date.parse(recorded.at));
  assert.deepEqual(
    edited.ops.map((o) => [o.table, o.op, o.person ?? o.tournament, o.was, o.now]),
    [
      ['plays', 'update', null, { date: '2026-12-28', notes: true }, { date: '2026-12-27', notes: false }],
      ['results', 'update', 'p-ben', { rank: 1, score: null }, { rank: 2, score: 40 }],
      ['results', 'delete', 'p-ada', { rank: 2, role: null, team: null, turn: null, aim: null, picks: null, score: null }, {}],
      ['results', 'insert', 'p-cleo', { rank: null }, { rank: 1 }],
      ['play_tournaments', 'insert', 't-weekend', {}, {}],
    ],
    'nothing of the other game in the same save'
  );
  assert.doesNotMatch(JSON.stringify([recorded, edited]), /Secret|Another|recorded_by|account/);
});

test('what someone picked with their role: saved, loaded, and in the history', async () => {
  await recordAzul();
  await db.applyChanges(ben, [{ table: 'results', op: 'update', key: result('r-h', 'p-ada'), row: { role: 'Vagabond', picks: ['Ronin'] } }]);
  const loaded = await db.loadAll(ben);
  const doc = documentFromRows(loaded);
  const mine = doc.games.find((g) => g.id === 'r-h').results;
  assert.deepEqual(mine.map((r) => [r.playerId, r.role, r.picks]), [['p-ben', undefined, undefined], ['p-ada', 'Vagabond', ['Ronin']]]);
  mine[1].picks = ['Thief'];
  const ops = changesFor(loaded, doc, { groupId: 'grp-bbbgbb', newId: (p) => `${p}-new` });
  assert.deepEqual(ops.filter((o) => o.table === 'results').map((o) => o.row), [{ picks: ['Thief'] }]);
  await db.applyChanges(ben, ops);
  const last = (await history(ada, 'r-h')).at(-1).ops[0];
  assert.deepEqual([last.person, last.was, last.now], ['p-ada', { picks: ['Ronin'] }, { picks: ['Thief'] }]);
});

test('what someone played for instead of points: saved, loaded, and in the history; anything else is refused', async () => {
  await recordAzul();
  const aim = { way: 'Dominance', picks: ['Fox'] };
  await db.applyChanges(ben, [{ table: 'results', op: 'update', key: result('r-h', 'p-ada'), row: { aim } }]);
  const loaded = await db.loadAll(ben);
  const doc = documentFromRows(loaded);
  const theirs = doc.games.find((g) => g.id === 'r-h').results;
  assert.deepEqual(theirs.map((r) => [r.playerId, r.aim]), [['p-ben', undefined], ['p-ada', aim]]);
  assert.deepEqual(changesFor(loaded, structuredClone(doc), { groupId: 'grp-bbbgbb', newId: (p) => `${p}-new` }), [], 'nothing changed: nothing to save');
  delete theirs[1].aim;
  await db.applyChanges(ben, changesFor(loaded, doc, { groupId: 'grp-bbbgbb', newId: (p) => `${p}-new` }));
  const last = (await history(ada, 'r-h')).at(-1).ops[0];
  assert.deepEqual([last.person, last.was, last.now], ['p-ada', { aim }, { aim: null }]);
  for (const wrong of ['"Dominance"', '{"picks":["Fox"]}', '{"way":1}']) await assert.rejects(db.query(`update public.results set aim = $1 where play_id = 'r-h'`, [wrong]), /violates check constraint/);
});

test('only for those who can see the game: not a visitor, not someone who has nothing to do with it', async () => {
  await recordAzul();
  assert.equal((await history(ben, 'r-h')).length, 1);
  const eve = await db.login();
  await db.value(eve, 'select public.start_player($1)', ['Eve']);
  assert.deepEqual(await history(eve, 'r-h'), []);
  assert.deepEqual(await history(ben, 'r-nothing'), []);
  await assert.rejects(history(null, 'r-h'), /permission denied/);
  await assert.rejects(db.value(ben, 'select app_private.told($1, $1)', ['{}']), /permission denied/);
});

test('whoever made a change but isn’t someone you know has no name', async () => {
  await recordAzul();
  await db.applyChanges(ben, [{ table: 'plays', op: 'update', key: { id: 'r-h' }, row: { date: '2026-12-26' } }]);
  await db.query(`update public.changes set account_id = $1 where ops @> '[{"op":"update"}]'`, [await db.login()]);
  assert.deepEqual((await history(ada, 'r-h')).map((h) => h.person), ['p-ben', null]);
});
