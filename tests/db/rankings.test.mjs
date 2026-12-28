// The ways a leaderboard ranks its players (js/scoring.js), and who may change a tournament's
// (supabase/migrations/20261231000014_rankings.sql).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeStandings, RANKINGS } from '../../js/scoring.js';
import { createDatabase } from '../helpers/database.mjs';

const players = ['a', 'b', 'c', 'p', 'q', 'r'].map((id) => ({ id, name: id.toUpperCase() }));
const game = (date, ...order) => ({ date, results: order.map((p, i) => ({ playerId: p, rank: i + 1 })) });
// P wins two games of two, then comes last twice in games of three; Q wins one and comes 2nd three times; R plays
// twice: a 2nd and a win.
const games = [game('2026-01-01', 'p', 'q'), game('2026-01-02', 'p', 'q'), game('2026-01-03', 'q', 'r', 'p'), game('2026-01-04', 'r', 'q', 'p')];
const order = (ranking) => computeStandings(games, players, null, ranking).map((r) => r.playerId).join('');

test('each way of ranking puts its own number first', () => {
  assert.deepEqual(RANKINGS, ['avg', 'wins', 'winrate', 'beaten', 'points']);
  const row = Object.fromEntries(computeStandings(games, players).map((r) => [r.playerId, r]));
  assert.deepEqual(['p', 'q', 'r'].map((id) => [row[id].avg.toFixed(3), row[id].wins, row[id].beaten, row[id].points]), [
    ['2.500', 2, 2, 8],
    ['2.875', 1, 3, 9],
    ['1.750', 1, 3, 5],
  ], 'average place, wins, players beaten, points (3, 2, 1)');
  assert.equal(order('avg'), 'rpq', 'lowest average place');
  assert.equal(order('wins'), 'prq', 'most wins; R and Q level on one: R’s better average');
  assert.equal(order('winrate'), 'prq', 'P and R both won half: more wins goes ahead');
  assert.equal(order('beaten'), 'rqp', 'R and Q level on 3 beaten: R’s better average');
  assert.equal(order('points'), 'qpr');
});

test('win rate: fewer games can still lead; winner-only games: only the winners score points', () => {
  const few = [game('2026-01-01', 'c', 'a'), game('2026-01-02', 'a', 'b'), game('2026-01-03', 'a', 'b'), game('2026-01-04', 'b', 'a')];
  assert.deepEqual(computeStandings(few, players, null, 'winrate').map((r) => r.playerId), ['c', 'a', 'b'], 'C won 1 of 1');
  const winnerOnly = [{ date: '2026-01-01', winnerOnly: true, results: [{ playerId: 'a', rank: 1 }, { playerId: 'b', rank: 2 }, { playerId: 'c', rank: 2 }] }];
  const points = Object.fromEntries(computeStandings(winnerOnly, players, null, 'points').map((r) => [r.playerId, r.points]));
  assert.deepEqual(points, { a: 3, b: 0, c: 0 });
});

test('a tournament’s ranking: whoever started it, or an admin', async () => {
  const db = await createDatabase();
  const [ada, ben] = [await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
  await assert.rejects(db.as(ben, `update public.tournaments set ranking = 'wins' where id = 't-weekend'`), /Only whoever started Weekend, or an admin, can change how it’s ranked\./);
  await db.as(ada, `update public.tournaments set ranking = 'wins' where id = 't-weekend'`);
  await db.as(ben, `insert into public.tournaments (id, group_id, name, ranking) values ('t-bens', 'grp-bbbgbb', 'Ben’s night', 'points')`);
  await db.as(ben, `update public.tournaments set ranking = 'beaten' where id = 't-bens'`);
  const got = (await db.query(`select id, ranking from public.tournaments where id in ('t-weekend', 't-bens') order by id`)).rows;
  assert.deepEqual(got, [{ id: 't-bens', ranking: 'beaten' }, { id: 't-weekend', ranking: 'wins' }]);
  await assert.rejects(db.as(ada, `update public.tournaments set ranking = 'elo' where id = 't-weekend'`), /check constraint/);
});
