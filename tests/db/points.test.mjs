// Points in a recorded game, games with teams of a name, and games nobody wins: how places follow from points, what's saved
// (supabase/migrations/20261231000018_points_and_sides.sql), and that it takes a vote like the game's other details.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase, REPO, sortKeys } from '../helpers/database.mjs';
import { changesFor, documentFromRows, splitFacts } from '../../js/dbshape.js';
import { placesFromPoints, pickedPlaces } from '../../js/scoring.js';
import { restoreSql } from '../../tools/restore-sql.mjs';
import { ALL_TABLES } from '../../tools/backup.mjs';

/** Change the document as the site does, and save it as `who`. */
async function save(db, who, change) {
  const loaded = await db.loadAll(who);
  const doc = documentFromRows(loaded);
  change(doc);
  let n = 0;
  await db.applyChanges(who, changesFor(loaded, doc, { groupId: 'grp-bbbgbb', newId: (p) => `${p}-new${++n}` }));
  return documentFromRows(await db.loadAll(who));
}
async function withAda() {
  const db = await createDatabase();
  const ada = await db.login();
  await db.link(ada, 'Ada');
  return { db, ada };
}

test('places from points: the most first, the same points share a place, the fewest first where that wins', () => {
  const ids = ['a', 'b', 'c', 'd'];
  assert.deepEqual(placesFromPoints(ids, { a: 34, b: 12, c: 40, d: 40 }), { c: 1, d: 1, a: 3, b: 4 });
  assert.deepEqual(placesFromPoints(ids, { a: 34, b: 12, c: 40, d: 40 }, {}, true), { b: 1, a: 2, c: 3, d: 3 });
  assert.deepEqual(placesFromPoints(ids, { a: -5, b: 0, c: 2.5 }), { c: 1, b: 2, a: 3 }, 'below zero and halves too; no points yet: no place yet');
});

test('places from points: a place picked by hand stays, and the others move over', () => {
  const ids = ['a', 'b', 'c'];
  const points = { a: 34, b: 12, c: 20 };
  assert.deepEqual(placesFromPoints(ids, points, { b: 1 }), { b: 1, a: 2, c: 3 }, 'four mermaids');
  assert.deepEqual(placesFromPoints(ids, { a: 30, b: 12 }, { c: 1, a: 1 }), { c: 1, a: 1, b: 3 }, 'a coalition with the winner, without points of their own');
  assert.deepEqual(placesFromPoints(ids, { a: 50, b: 45, c: 45 }, { c: 3 }), { a: 1, b: 2, c: 3 }, 'a tie, broken');
});

test('another way to win: who gave their points up for it and didn’t make it comes last; a partner shares the place', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const points = { a: 30, d: 12 };
  const aside = { last: ['b'], along: { c: 'b' } };
  const at = (picked, x = aside, p = points) => placesFromPoints(ids, p, picked, false, x);
  assert.deepEqual(at({}), { a: 1, d: 2, b: 3, c: 3 }, 'both of them last');
  assert.deepEqual(at({ b: 1 }), { b: 1, c: 1, a: 3, d: 4 }, 'and both of them first');
  assert.deepEqual(at({}, { last: [], along: { c: 'a' } }, { a: 30, b: 20, d: 12 }), { a: 1, c: 1, b: 3, d: 4 }, 'along with who won on points');
  assert.deepEqual(at({}, { last: ['b', 'c'], along: {} }), { a: 1, d: 2, b: 3, c: 3 }, 'two that didn’t make it');
  assert.deepEqual(at({}, { last: ['b'], along: {} }, { a: 30 }), { a: 1, b: 4 }, 'last, also before everyone’s points are in');
  assert.deepEqual(at({ c: 2 }), { a: 1, c: 2, d: 3, b: 4 }, 'by hand: not with their partner');
  // And back again, to edit it: only what was picked.
  for (const [picked, found] of [[{}, {}], [{ b: 1 }, { b: 1 }], [{ c: 2 }, { c: 2 }]]) assert.deepEqual(pickedPlaces(ids, points, at(picked), false, aside), found);
});

test('points needed to win: whoever has them comes first, whatever the others have; while nobody does, the points don’t say who won', () => {
  const ids = ['a', 'b', 'c'];
  const each = { goals: { a: 10, b: 4, c: 10 } };
  const at = (points, picked = {}, aside = each) => placesFromPoints(ids, points, picked, false, aside);
  assert.deepEqual(at({ a: 6, b: 4, c: 8 }), { b: 1, c: 2, a: 3 }, 'b needs fewer');
  assert.deepEqual(at({ a: 11, b: 4, c: 10 }), { a: 1, c: 2, b: 3 }, 'all of them: the most');
  assert.deepEqual(at({ a: 4, b: 4, c: 4 }), { b: 1, a: 2, c: 2 }, 'as many points, and only b has enough');
  assert.deepEqual(at({ a: 6, b: 3, c: 8 }), {});
  assert.deepEqual(at({ a: 6, b: 3, c: 8 }, { c: 3 }), { c: 3 }, 'who was 3rd doesn’t say who won');
  assert.deepEqual(at({ a: 6, b: 3, c: 8 }, { a: 1 }), { a: 1, c: 2, b: 3 }, 'then the others go by theirs');
  assert.deepEqual(at({ c: 10 }), { c: 1 }, 'before everyone’s are in');
  const aside = { last: ['a'], along: { c: 'a' }, goals: { a: 30, b: 30, c: 30 } };
  assert.deepEqual([at({ b: 20 }, {}, aside), at({ b: 20 }, { a: 1 }, aside), at({ b: 30 }, {}, aside)], [{}, { a: 1, c: 1, b: 3 }, { b: 1, a: 2, c: 2 }], 'dominance, with a partner');
  // And back again, to edit it.
  const points = { a: 6, b: 3, c: 8 };
  assert.deepEqual(pickedPlaces(ids, points, at(points, { a: 1 }), false, each), { a: 1 });
  assert.deepEqual(pickedPlaces(ids, { a: 6, b: 4, c: 8 }, { b: 1, c: 2, a: 3 }, false, each), {});
});

test('points that are each team’s own: whoever has theirs won, and nobody’s are compared', () => {
  const own = { goals: { a: 10, b: 4 }, apart: true };
  const at = (ids, points, picked = {}) => placesFromPoints(ids, points, picked, false, own);
  const [two, three] = [['a', 'b'], ['a', 'b', 'c']]; // c needs none
  assert.deepEqual([at(two, { a: 9, b: 4 }), at(two, { b: 4 }), at(two, { a: 9, b: 3 })], [{ a: 2, b: 1 }, { a: 2, b: 1 }, {}]);
  assert.deepEqual(at(two, { a: 10, b: 4 }), {}, 'both: who was first isn’t in the points');
  assert.deepEqual(at(two, { a: 10, b: 4 }, { a: 1 }), { a: 1, b: 2 });
  assert.deepEqual([at(three, { a: 9, b: 4 }), at(three, { a: 9, b: 4 }, { a: 3 })], [{ b: 1 }, { a: 3, b: 1, c: 2 }], 'not who was 2nd either, until one is left');
  assert.deepEqual([at(three, { a: 9, b: 2 }, { c: 1 }), at(three, {}, { a: 1, c: 1 })], [{ c: 1 }, { a: 1, b: 3, c: 1 }]);
  assert.deepEqual([pickedPlaces(two, { a: 9, b: 4 }, { a: 2, b: 1 }, false, own), pickedPlaces(two, { a: 9, b: 2 }, { a: 2, b: 1 }, false, own)], [{}, { b: 1 }], 'and back again, to edit it');
});

test('places picked by hand are found again in a recorded game, as few as explain it', () => {
  const ids = ['a', 'b', 'c'];
  for (const [points, picked] of [
    [{ a: 34, b: 12, c: 20 }, {}],
    [{ a: 34, b: 12, c: 20 }, { b: 1 }],
    [{ a: 30, b: 12 }, { c: 1, a: 1 }],
    [{ a: 50, b: 45, c: 45 }, { c: 3 }],
    [{}, { a: 2, b: 1, c: 3 }],
  ]) {
    const places = placesFromPoints(ids, points, picked);
    const found = pickedPlaces(ids, points, places);
    assert.deepEqual(placesFromPoints(ids, points, found), places);
    assert.ok(Object.keys(found).length <= Math.max(Object.keys(picked).length, 1), JSON.stringify(found));
  }
});

test('points, how it was won, the names of teams and a game nobody won are saved and come back; a stranger to the game can’t add them', async () => {
  const { db, ada } = await withAda();
  const doc = await save(db, ada, (d) => {
    Object.assign(d.library.find((g) => g.id === 'g-wing'), { sides: ['Mr. X', 'Detectives'], canLose: true, lowWins: true });
    d.games.push(
      { id: 'r-points', date: '2026-12-29', gameId: 'g-azul', tournaments: [], wonBy: '4 mermaids', results: [{ playerId: 'p-ben', rank: 1, points: 1, score: 12.5 }, { playerId: 'p-ada', rank: 2, points: 2, score: -3 }, { playerId: 'p-cleo', rank: 3, points: 3 }] },
      { id: 'r-lost', date: '2026-12-29', gameId: 'g-wing', tournaments: [], nobodyWon: true, results: [{ playerId: 'p-ada', team: 'Mr. X' }, { playerId: 'p-ben', team: 'Detectives' }] }
    );
  });
  const wing = doc.library.find((g) => g.id === 'g-wing');
  assert.deepEqual([wing.sides, wing.canLose, wing.lowWins], [['Mr. X', 'Detectives'], true, true]);
  const [points, lost] = ['r-points', 'r-lost'].map((id) => doc.games.find((g) => g.id === id));
  assert.deepEqual([points.wonBy, points.results.map((r) => r.score)], ['4 mermaids', [12.5, -3, undefined]]);
  assert.deepEqual([lost.nobodyWon, lost.results.map((r) => [r.rank, r.team])], [true, [[undefined, 'Detectives'], [undefined, 'Mr. X']]]);
  // Taken away again: gone.
  const after = await save(db, ada, (d) => {
    const g = d.games.find((x) => x.id === 'r-points');
    delete g.wonBy;
    for (const r of g.results) delete r.score;
    delete d.library.find((x) => x.id === 'g-wing').sides;
  });
  assert.equal(after.library.find((g) => g.id === 'g-wing').sides, undefined);
  assert.deepEqual(after.games.find((g) => g.id === 'r-points').results.map((r) => r.score), [undefined, undefined, undefined]);
  const eve = await db.login();
  await db.value(eve, 'select public.start_player($1)', ['Eve']);
  await assert.rejects(db.applyChanges(eve, [{ table: 'results', op: 'update', key: { play_id: 'r-points', person_id: 'p-ada' }, row: { score: 99 } }]), /BBBGBB_DENIED/);
});

test('teams that are always the same need a name each, two to ten of them, in the table and in a suggestion', async () => {
  const { db, ada } = await withAda();
  for (const sides of [['Mr. X'], [], ['Good', 'good '], ['', 'Evil'], ['Good', null], ['Good', 'x'.repeat(31)], Array.from({ length: 11 }, (_, i) => `Team ${i}`)]) {
    await assert.rejects(db.query('update public.games set sides = $1 where id = $2', [sides, 'g-wing']), /check constraint/, JSON.stringify(sides));
  }
  const ben = await db.login();
  await db.link(ben, 'Ben');
  await db.value(ben, 'select public.own_game($1)', ['g-wing']);
  const propose = (changes) => db.value(ada, 'select public.propose_change($1, $2, $3)', ['g-wing', JSON.stringify(changes), null]);
  await assert.rejects(propose({ sides: ['Good', 'Good'] }), /Give each team a name of its own/);
  await db.query(`update public.games set sides = '{Villagers,Werewolves,Loners}' where id = 'g-wing'`);
  await db.query(`update public.games set sides = null where id = 'g-wing'`);
  assert.equal(await propose({ sides: ['Good', 'Evil'], can_lose: true }), 1, 'Ben is asked');
  const id = (await db.query('select max(id) id from public.game_changes')).rows[0].id;
  assert.equal(await db.value(ben, 'select public.vote_change($1, $2)', [id, true]), 'live');
  const wing = (await db.query(`select sides, can_lose, low_wins from public.games where id = 'g-wing'`)).rows[0];
  assert.deepEqual(wing, { sides: ['Good', 'Evil'], can_lose: true, low_wins: false });
});

test('on a game others have too: fewest points win and nobody may win take a vote; naming the teams where they had no names fills them in', () => {
  const was = { id: 'g', name: 'X' };
  assert.deepEqual(splitFacts(was, { ...was, sides: ['Good', 'Evil'] }), { missing: { sides: ['Good', 'Evil'] }, changes: {}, keep: [] });
  assert.deepEqual(splitFacts(was, { ...was, lowWins: true }).changes, { low_wins: true });
  assert.deepEqual(splitFacts(was, { ...was, noTurns: true }).changes, { no_turns: true });
  assert.deepEqual(splitFacts(was, { ...was, scoresPoints: true }), { missing: { scores_points: true }, changes: {}, keep: [] }, 'that it scores points: fills it in');
  assert.deepEqual(splitFacts({ ...was, scoresPoints: true, lowWins: true }, was).changes, { scores_points: null, low_wins: false });
  assert.deepEqual(splitFacts(was, { ...was, canLose: true, sides: ['Good', 'Evil'] }).changes, { can_lose: true, sides: ['Good', 'Evil'] }, 'how it’s played goes together');
});

/** The columns this migration adds, by table. */
const NEW = { games: ['sides', 'can_lose', 'low_wins'], plays: ['nobody_won', 'won_by'], results: ['score'] };
const drop = (db) => db.exec(Object.entries(NEW).map(([t, cols]) => cols.map((c) => `alter table public.${t} drop column ${c};`).join('\n')).join('\n'));
const addAzul = (d) => {
  d.library.find((g) => g.id === 'g-azul').playTime = 45;
  d.games.find((g) => g.id === 'r-1').notes = 'Close';
  d.games.push({ id: 'r-new', date: '2026-12-29', gameId: 'g-azul', tournaments: [], results: [{ playerId: 'p-ada', rank: 1, points: 1 }, { playerId: 'p-ben', rank: 2, points: 2 }] });
};

test('the site on a database without this migration still saves everything else; running it then changes nothing that’s there', async () => {
  const { db, ada } = await withAda();
  await db.query(`delete from public.copy_owners where person_id = 'p-ben'`); // Azul is Ada’s alone, so hers to change
  await drop(db);
  const doc = await save(db, ada, addAzul);
  assert.equal(doc.library.find((g) => g.id === 'g-azul').playTime, 45);
  assert.deepEqual(doc.games.find((g) => g.id === 'r-new').results.map((r) => r.rank), [1, 2]);
  const before = await db.rows();
  await db.exec(readFileSync(join(REPO, 'supabase/migrations/20261231000018_points_and_sides.sql'), 'utf8'));
  const after = await db.rows();
  const old = Object.fromEntries(Object.entries(after).map(([t, list]) => [t, list.map((r) => Object.fromEntries(Object.entries(r).filter(([c]) => !NEW[t]?.includes(c))))]));
  assert.deepEqual(sortKeys(old), sortKeys(before));
  assert.deepEqual(after.games.map((g) => [g.sides, g.can_lose, g.low_wins]).flat().filter(Boolean), []);
});

test('a backup from before this migration can still be restored', async () => {
  const { db } = await withAda();
  const rows = {};
  for (const t of ALL_TABLES) rows[t] = (await db.query(`select coalesce(json_agg(x), '[]'::json) j from public.${t} x`)).rows[0].j;
  for (const [t, cols] of Object.entries(NEW)) for (const r of rows[t]) for (const c of cols) delete r[c];
  await db.exec(restoreSql(rows));
  const after = await db.rows(['games', 'plays']);
  assert.equal(after.games.length, rows.games.length);
  assert.ok(after.games.every((g) => g.can_lose === false && g.sides === null) && after.plays.every((p) => p.nobody_won === false));
});

test('that a game scores points: anyone who has it may say so, taking it off takes a vote; games that had points before do', async () => {
  const { db } = await withAda();
  const ben = await db.login();
  await db.link(ben, 'Ben');
  const now = async () => Object.fromEntries((await db.query('select id, scores_points from public.games')).rows.map((g) => [g.id, g.scores_points]));
  await db.query(`update public.games set created_by = null where id = 'g-azul'`);
  const set = (v) => db.as(ben, `update public.games set scores_points = $1 where id = 'g-azul'`, [v]);
  await set(true);
  await assert.rejects(set(null), /takes a vote/);
  await assert.rejects(db.query(`update public.games set scores_points = false where id = 'g-azul'`), /check constraint/);
  await db.value(ben, `select public.propose_change('g-azul', '{"scores_points": null}')`);
  assert.deepEqual((await db.query('select changes from public.game_changes order by id desc limit 1')).rows, [{ changes: { scores_points: null } }]);
  // The migration, on a database with games that had points.
  await db.query('update public.games set scores_points = null');
  await db.query(`update public.games set low_wins = true where id = 'g-wing'`);
  await db.query(`update public.results set score = 12 where play_id = (select id from public.plays where game_id = 'g-root' order by id limit 1)`);
  const sql = readFileSync(join(REPO, 'supabase/migrations/20261231000026_scores_points.sql'), 'utf8');
  await db.exec(sql);
  const after = await now();
  assert.deepEqual(Object.keys(after).filter((id) => after[id]).sort(), ['g-cab', 'g-root', 'g-wing'], 'one played alone with a score, too');
  await db.exec(sql);
  assert.deepEqual(await now(), after, 'running it again changes nothing');
});

test('no turn order: takes a vote like the other special rules, saved and read back; someone’s own way to play a card game too', async () => {
  const { db, ada } = await withAda();
  const ben = await db.login();
  await db.link(ben, 'Ben');
  await assert.rejects(db.as(ben, `update public.games set no_turns = true where id = 'g-azul'`), /takes a vote/);
  await db.value(ben, `select public.propose_change('g-azul', '{"no_turns": true}')`);
  assert.deepEqual((await db.query('select changes from public.game_changes order by id desc limit 1')).rows, [{ changes: { no_turns: true } }]);
  const doc = await save(db, ada, (d) => { d.library.find((g) => g.id === 'g-wing').noTurns = true; });
  assert.deepEqual(doc.library.filter((g) => g.noTurns).map((g) => g.id), ['g-wing']);
  assert.deepEqual((await db.query(`select app_private.clean_house_rules('{"no_turns": true}') r`)).rows, [{ r: { no_turns: true } }]);
  const before = await db.rows();
  await db.exec(readFileSync(join(REPO, 'supabase/migrations/20261231000027_no_turn_order.sql'), 'utf8'));
  assert.deepEqual(sortKeys(await db.rows()), sortKeys(before), 'running it again changes nothing');
});
