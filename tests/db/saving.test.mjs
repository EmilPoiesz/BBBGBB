// Saving the way the site does: load_all, change the document, dbshape.changesFor works out the difference,
// apply_changes saves all of it or none, with version checks and a change log.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, sortKeys } from '../helpers/database.mjs';
import { changesFor, documentFromRows } from '../../js/dbshape.js';

let db, ada, ben, n;
beforeEach(async () => {
  db = await createDatabase(); // Ada is the admin; Ben a plain member
  [ada, ben] = [await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
  n = 0;
});
const newId = (prefix) => `${prefix}-t${++n}`;
/** Load as someone, change the document, save the difference; returns { loaded, doc, ops }. */
async function save(who, change, { loaded } = {}) {
  loaded ??= await db.loadAll(who);
  const doc = structuredClone(documentFromRows(loaded));
  change(doc);
  const ops = changesFor(loaded, doc, { groupId: 'grp-bbbgbb', newId });
  await db.applyChanges(who, ops, 'test save');
  return { loaded, doc, ops };
}
const same = (a, b) => assert.deepEqual(sortKeys(a), sortKeys(b));
const azul = { id: 'r-new', date: '2026-12-26', gameId: 'g-azul', tournaments: ['t-weekend'], results: [
  { playerId: 'p-cleo', rank: 1, points: 1, turn: 2 }, { playerId: 'p-ada', rank: 2, points: 2, turn: 1 }, { playerId: 'p-dev', rank: 3, points: 3, turn: 3 }] };

test('recording a game sends only the new rows, and it comes back as recorded', async () => {
  const { doc, ops } = await save(ada, (d) => d.games.push(azul));
  assert.deepEqual(ops.map((o) => `${o.op} ${o.table}`).sort(), ['insert play_tournaments', 'insert plays', 'insert results', 'insert results', 'insert results']);
  same(documentFromRows(await db.loadAll(ada)), doc);
  const after = await db.loadAll(ada);
  assert.equal(after.plays.find((p) => p.id === 'r-new').recorded_by_person, 'p-ada');
});

test('editing the places only: the game’s version still goes up, by one', async () => {
  await save(ada, (d) => d.games.push(azul));
  const { ops } = await save(ada, (d) => {
    const r = d.games.find((g) => g.id === 'r-new');
    r.results = [{ playerId: 'p-ada', rank: 1, points: 1, turn: 1 }, { playerId: 'p-cleo', rank: 2, points: 2, turn: 2 }, { playerId: 'p-dev', rank: 3, points: 3, turn: 3 }];
  });
  assert.ok(ops.some((o) => o.op === 'check' && o.table === 'plays'), 'the game’s version is checked');
  assert.equal((await db.loadAll(ada)).plays.find((p) => p.id === 'r-new').version, 2);
});

test('a save based on an old version is refused, and nothing is saved', async () => {
  await save(ada, (d) => d.games.push(azul));
  const old = await db.loadAll(ada);
  await save(ada, (d) => (d.games.find((g) => g.id === 'r-new').notes = 'First'));
  await assert.rejects(save(ada, (d) => (d.games.find((g) => g.id === 'r-new').notes = 'Stale'), { loaded: old }), /BBBGBB_CONFLICT/);
  assert.equal((await db.loadAll(ada)).plays.find((p) => p.id === 'r-new').notes, 'First');
});

test('a save that’s partly not allowed is refused whole', async () => {
  await save(ada, (d) => d.games.push(azul));
  const bens = { ...azul, id: 'r-ben', gameId: 'g-wing' };
  await assert.rejects(
    save(ben, (d) => {
      d.games.find((g) => g.id === 'r-new').notes = 'Ben was here'; // Ada's game
      d.games.push(bens); // his own: fine on its own
    }),
    /BBBGBB_DENIED/
  );
  assert.equal((await db.loadAll(ben)).plays.some((p) => p.id === 'r-ben'), false);
  await save(ben, (d) => d.games.push(bens));
  assert.equal((await db.loadAll(ben)).plays.some((p) => p.id === 'r-ben'), true);
});

test('players and copies: a new player joins the group; co-owning changes the copies', async () => {
  const { doc } = await save(ada, (d) => {
    d.players.push({ id: 'p-gran', name: 'Grandma', color: 6 });
    d.players.find((p) => p.name === 'Cleo').name = 'Cleo B';
    const wing = d.library.find((g) => g.id === 'g-wing'); // Dev's and Ada's copies → one they share
    wing.sharedCopies = [['p-dev', 'p-ada']];
  });
  const after = await db.loadAll(ada);
  same(documentFromRows(after), doc);
  assert.ok(after.memberships.some((m) => m.person_id === 'p-gran'), 'Grandma is in the group');
  assert.equal(after.copies.filter((c) => c.game_id === 'g-wing').length, 1);
});

test('a new tournament keeps its players in order; finishing it changes one row', async () => {
  const order = ['p-fay', 'p-ada', 'p-eli'];
  await save(ada, (d) => d.tournaments.push({ id: 't-new', name: 'Boxing Day', kind: 'tournament', players: order, open: true }));
  assert.deepEqual(documentFromRows(await db.loadAll(ada)).tournaments.find((t) => t.id === 't-new').players, order);
  const { ops } = await save(ada, (d) => (d.tournaments.find((t) => t.id === 't-new').open = false));
  assert.deepEqual(ops.map((o) => `${o.op} ${o.table}`), ['update tournaments']);
});

test('deleting a recorded game and removing a player', async () => {
  await save(ada, (d) => d.games.push(azul));
  const { doc } = await save(ada, (d) => {
    d.games = d.games.filter((g) => g.id !== 'r-new' && !g.results.some((r) => r.playerId === 'p-fay'));
    d.players = d.players.filter((p) => p.id !== 'p-fay');
    for (const t of d.tournaments) t.players = t.players.filter((x) => x !== 'p-fay');
    for (const g of d.library) {
      if (g.owners) g.owners = g.owners.filter((o) => o !== 'p-fay');
      if (g.owners && !g.owners.length) delete g.owners;
    }
  });
  same(documentFromRows(await db.loadAll(ada)), doc);
});

test('every save is in the change log, which whoever saved and the admins can read (it names people)', async () => {
  await save(ada, (d) => d.games.push(azul));
  const log = await db.as(ada, 'select summary, jsonb_array_length(ops) n from public.changes');
  assert.deepEqual(log.rows, [{ summary: 'test save', n: 5 }]);
  assert.equal((await db.as(ben, 'select count(*)::int n from public.changes')).rows[0].n, 0, 'not Ben: it was Ada’s');
  const signals = await db.as(ben, 'select group_id from public.change_signals');
  assert.deepEqual(signals.rows, [{ group_id: 'grp-bbbgbb' }], 'Ben hears that something changed in his group, and no more');
  await assert.rejects(db.as(null, 'select count(*) from public.changes'), /permission denied/);
  await assert.rejects(db.applyChanges(null, []), /permission denied/);
});

test('the games imported are untouched by all this', async () => {
  const before = documentFromRows(await db.loadAll(ada)).games;
  await save(ada, (d) => d.games.push(azul));
  const after = documentFromRows(await db.loadAll(ada)).games;
  for (const g of before) same(after.find((x) => x.id === g.id), g);
});
