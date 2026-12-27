// Leagues and their seasons (supabase/migrations/20261231000009_leagues.sql): the seasons from before become leagues,
// who may start and end a season, who sees one, and taking away an empty season.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase, MIGRATIONS, REPO } from '../helpers/database.mjs';

const LEAGUES = '20261231000009_leagues.sql';

let db, ada, ben, stranger;
before(async () => {
  db = await createDatabase(); // Ada is the group's admin; Ben a member
  [ada, ben, stranger] = [await db.login(), await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
});
const tournament = async (id) => (await db.query('select id, name, kind, open, league_id from public.tournaments where id = $1', [id])).rows[0];
const insert = (who, id, kind, league = null, name = id) =>
  db.as(who, `insert into public.tournaments (id, group_id, name, kind, league_id) values ($1, 'grp-bbbgbb', $2, $3, $4)`, [id, name, kind, league]);
const setOpen = (who, id, open) => db.as(who, 'update public.tournaments set open = $2 where id = $1', [id, open]);

test('the seasons from before become leagues: same id, name and players; their games are Season 1', async () => {
  const old = await createDatabase({ data: null, migrations: MIGRATIONS.filter((f) => f < LEAGUES) });
  await old.exec(`
    insert into public.groups (id, name) values ('grp-x', 'X');
    insert into public.people (id, name) values ('p-a', 'A'), ('p-b', 'B');
    insert into public.games (id, name) values ('g-x', 'Game X');
    insert into public.tournaments (id, group_id, name, kind, open) values
      ('s-run', 'grp-x', 'Spring', 'season', true), ('s-done', 'grp-x', '2025', 'season', false), ('t-x', 'grp-x', 'Trip', 'tournament', false);
    insert into public.roster (tournament_id, person_id) values ('s-run', 'p-a'), ('s-run', 'p-b'), ('s-done', 'p-a');
    insert into public.plays (id, group_id, game_id, date) values ('r-1', 'grp-x', 'g-x', '2026-01-01'), ('r-2', 'grp-x', 'g-x', '2025-06-01');
    insert into public.play_tournaments (play_id, tournament_id) values ('r-1', 's-run'), ('r-1', 't-x'), ('r-2', 's-done');`);
  await old.exec(readFileSync(join(REPO, 'supabase/migrations', LEAGUES), 'utf8'));
  const rows = (await old.query('select id, name, kind, open, league_id from public.tournaments order by id')).rows;
  assert.deepEqual(rows, [
    { id: 's-done', name: '2025', kind: 'league', open: true, league_id: null },
    { id: 's-done-s1', name: 'Season 1', kind: 'season', open: false, league_id: 's-done' },
    { id: 's-done-s2', name: 'Season 2', kind: 'season', open: true, league_id: 's-done' },
    { id: 's-run', name: 'Spring', kind: 'league', open: true, league_id: null },
    { id: 's-run-s1', name: 'Season 1', kind: 'season', open: true, league_id: 's-run' },
    { id: 't-x', name: 'Trip', kind: 'tournament', open: false, league_id: null },
  ]);
  const order = (await old.query(`select id from public.tournaments where league_id = 's-done' order by created_at`)).rows.map((r) => r.id);
  assert.deepEqual(order, ['s-done-s1', 's-done-s2'], 'seasons in order');
  const counts = (await old.query('select play_id, tournament_id from public.play_tournaments order by play_id, tournament_id')).rows;
  assert.deepEqual(counts, [
    { play_id: 'r-1', tournament_id: 's-run-s1' },
    { play_id: 'r-1', tournament_id: 't-x' },
    { play_id: 'r-2', tournament_id: 's-done-s1' },
  ]);
  const roster = (await old.query('select tournament_id, person_id from public.roster order by 1, 2')).rows;
  assert.deepEqual(roster, [
    { tournament_id: 's-done', person_id: 'p-a' },
    { tournament_id: 's-run', person_id: 'p-a' },
    { tournament_id: 's-run', person_id: 'p-b' },
  ], 'the players stay with the league');
  await assert.rejects(old.query(`insert into public.tournaments (id, group_id, name, kind) values ('s-loose', 'grp-x', 'Loose', 'season')`), /tournaments_season_in_league/);
});

test('a league’s seasons: whoever started it (or an admin) starts and ends them; the next counts as theirs', async () => {
  await insert(ben, 'l-ben', 'league', null, 'Ben’s league');
  await insert(ben, 'l-ben-1', 'season', 'l-ben', 'Season 1');
  const startedByBen = async () => (await db.loadAll(ben)).tournaments.filter((t) => t.started_by_me).map((t) => t.id).sort();
  assert.deepEqual(await startedByBen(), ['l-ben', 'l-ben-1']);
  await setOpen(ben, 'l-ben-1', false); // Ben ends his season…
  await insert(ben, 'l-ben-2', 'season', 'l-ben', 'Season 2'); // …and Season 2 starts
  await setOpen(ada, 'l-ben-2', false); // an admin may end it too
  await insert(ada, 'l-ben-3', 'season', 'l-ben', 'Season 3'); // and start the next, which still counts as Ben's
  assert.deepEqual(await startedByBen(), ['l-ben', 'l-ben-1', 'l-ben-2', 'l-ben-3']);

  await insert(ada, 'l-ada', 'league', null, 'Ada’s league');
  await insert(ada, 'l-ada-1', 'season', 'l-ada', 'Season 1');
  await db.as(ada, `insert into public.roster (tournament_id, person_id) values ('l-ada', 'p-ben')`); // Ben plays in it
  await assert.rejects(setOpen(ben, 'l-ada-1', false), /Only whoever started Season 1, or an admin, can finish it\./);
  await assert.rejects(insert(ben, 'l-ada-x', 'season', 'l-ada'), /Only whoever started Ada’s league, or an admin, can start its next season\./);
  await assert.rejects(insert(ada, 's-bad', 'season', 't-weekend'), /A season belongs to a league in the same group\./);
  await assert.rejects(insert(ada, 's-none', 'season'), /tournaments_season_in_league/);
  // What it is and which league a season is in don't change.
  await db.as(ben, `update public.tournaments set kind = 'tournament', league_id = null, name = 'Renamed' where id = 'l-ben-1'`);
  assert.deepEqual(await tournament('l-ben-1'), { id: 'l-ben-1', name: 'Renamed', kind: 'season', open: false, league_id: 'l-ben' });
});

test('a league’s players see its seasons and their games; others don’t', async () => {
  await insert(ada, 'l-vis', 'league', null, 'Seen');
  await insert(ada, 'l-vis-1', 'season', 'l-vis', 'Season 1');
  await db.query(`insert into public.plays (id, group_id, game_id, date) values ('r-vis', 'grp-bbbgbb', 'g-azul', '2026-12-26')`);
  await db.query(`insert into public.results (play_id, person_id, rank) values ('r-vis', 'p-ada', 1), ('r-vis', 'p-cleo', 2)`);
  await db.query(`insert into public.play_tournaments (play_id, tournament_id) values ('r-vis', 'l-vis-1')`);
  const sees = async (who) => {
    const all = await db.loadAll(who);
    return { tournaments: all.tournaments.map((t) => t.id).filter((id) => id.startsWith('l-vis')).sort(), play: all.plays.some((p) => p.id === 'r-vis') };
  };
  assert.deepEqual(await sees(ben), { tournaments: [], play: false }, 'not on its roster yet');
  await db.as(ada, `insert into public.roster (tournament_id, person_id) values ('l-vis', 'p-ben')`);
  assert.deepEqual(await sees(ben), { tournaments: ['l-vis', 'l-vis-1'], play: true }, 'on the league’s roster: its seasons and games');
  assert.deepEqual(await sees(stranger), { tournaments: [], play: false });
});

test('an empty season can be taken away by whoever started the league (to reopen the one before); not one with games', async () => {
  await insert(ben, 'l-del', 'league', null, 'Short');
  await insert(ben, 'l-del-1', 'season', 'l-del', 'Season 1');
  await db.query(`insert into public.plays (id, group_id, game_id, date) values ('r-del', 'grp-bbbgbb', 'g-azul', '2026-12-26')`);
  await db.query(`insert into public.play_tournaments (play_id, tournament_id) values ('r-del', 'l-del-1')`);
  await setOpen(ben, 'l-del-1', false);
  await insert(ben, 'l-del-2', 'season', 'l-del', 'Season 2');
  await db.applyChanges(ben, [
    { table: 'tournaments', op: 'delete', key: { id: 'l-del-2' } },
    { table: 'tournaments', op: 'update', key: { id: 'l-del-1' }, row: { open: true } },
  ]);
  assert.equal(await tournament('l-del-2'), undefined);
  assert.equal((await tournament('l-del-1')).open, true, 'Season 1 runs again');
  await assert.rejects(db.applyChanges(ben, [{ table: 'tournaments', op: 'delete', key: { id: 'l-del-1' } }]), /BBBGBB_DENIED/, 'it has a game');
  await assert.rejects(db.applyChanges(ben, [{ table: 'tournaments', op: 'delete', key: { id: 'l-del' } }]), /BBBGBB_DENIED/, 'a league: admins only');
  await db.applyChanges(ada, [{ table: 'tournaments', op: 'delete', key: { id: 'l-del' } }]);
  assert.equal(await tournament('l-del-1'), undefined, 'its seasons go with it');
});

test('a league’s (and a tournament’s) players and name: whoever started it, or an admin', async () => {
  await insert(ada, 'l-own', 'league', null, 'Ada’s Thursdays');
  await db.as(ada, `insert into public.roster (tournament_id, person_id) values ('l-own', 'p-ada'), ('l-own', 'p-ben')`);
  const roster = async () => (await db.query(`select person_id from public.roster where tournament_id = 'l-own' order by person_id`)).rows.map((r) => r.person_id);
  // Ben plays in it, but didn't start it.
  await assert.rejects(db.as(ben, `insert into public.roster (tournament_id, person_id) values ('l-own', 'p-cleo')`), /row-level security/);
  await db.as(ben, `delete from public.roster where tournament_id = 'l-own' and person_id = 'p-ada'`); // nothing happens
  assert.deepEqual(await roster(), ['p-ada', 'p-ben']);
  await assert.rejects(db.as(ben, `update public.tournaments set name = 'Ben’s now' where id = 'l-own'`), /Only whoever started Ada’s Thursdays, or an admin, can rename it\./);
  // Ada (who started it, and an admin) may.
  await db.as(ada, `insert into public.roster (tournament_id, person_id) values ('l-own', 'p-cleo')`);
  await db.as(ada, `delete from public.roster where tournament_id = 'l-own' and person_id = 'p-ben'`);
  await db.as(ada, `update public.tournaments set name = 'Thursdays' where id = 'l-own'`);
  assert.deepEqual(await roster(), ['p-ada', 'p-cleo']);
  assert.equal((await tournament('l-own')).name, 'Thursdays');
  // Ben's own league and tournament are his to change.
  await insert(ben, 'l-bens2', 'league', null, 'Ben’s too');
  await db.as(ben, `insert into public.roster (tournament_id, person_id) values ('l-bens2', 'p-ben'), ('l-bens2', 'p-dev')`);
  await db.as(ben, `update public.tournaments set name = 'Ben’s Fridays' where id = 'l-bens2'`);
  await insert(ben, 't-bens-trip', 'tournament', null, 'Ben’s trip');
  await db.as(ben, `insert into public.roster (tournament_id, person_id) values ('t-bens-trip', 'p-ben'), ('t-bens-trip', 'p-cleo')`);
  await db.as(ben, `update public.tournaments set name = 'Ben’s ski trip' where id = 't-bens-trip'`);
  // A tournament someone else started (Weekend, from before: the admin's): he plays in it, but changes neither.
  await db.query(`insert into public.people (id, name) values ('p-zed', 'Zed')`);
  await assert.rejects(db.as(ben, `insert into public.roster (tournament_id, person_id) values ('t-weekend', 'p-zed')`), /row-level security/);
  const weekend = async () => (await db.query(`select count(*)::int n from public.roster where tournament_id = 't-weekend'`)).rows[0].n;
  const before = await weekend();
  await db.as(ben, `delete from public.roster where tournament_id = 't-weekend' and person_id = 'p-fay'`); // nothing happens
  assert.equal(await weekend(), before);
  await assert.rejects(db.as(ben, `update public.tournaments set name = 'Ben’s weekend' where id = 't-weekend'`), /Only whoever started Weekend, or an admin, can rename it\./);
});
