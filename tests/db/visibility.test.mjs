// Who sees whom. A signed-in player sees the people they share games with (played a recorded game together, or in
// the same tournament), the players they added, and who they own a game with, and only those games and tournaments.
// A group's admin sees the whole group. Like Angel, who shouldn't see Emil's other friends.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase, REPO } from '../helpers/database.mjs';

let db, ada, ben, cleo;
beforeEach(async () => {
  db = await createDatabase(); // Ada is the group's admin; Ben and Cleo are members, in the sample's tournaments
  [ada, ben, cleo] = [await db.login(), await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
  await db.link(cleo, 'Cleo');
  // Ada's other friends, Gus and Hal: a tournament of their own, a recorded game in it, and a game Gus owns.
  await db.as(ada, `insert into public.people (id, name) values ('p-gus', 'Gus'), ('p-hal', 'Hal')`);
  await db.as(ada, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', 'p-gus'), ('grp-bbbgbb', 'p-hal')`);
  await db.as(ada, `insert into public.tournaments (id, group_id, name) values ('t-friends', 'grp-bbbgbb', 'Friends')`);
  await db.as(ada, `insert into public.roster (tournament_id, person_id) values ('t-friends', 'p-ada'), ('t-friends', 'p-gus'), ('t-friends', 'p-hal')`);
  await db.as(ada, `insert into public.games (id, name) values ('g-catan', 'Catan')`);
  await db.as(ada, `insert into public.copies (id, game_id) values ('cp-catan', 'g-catan')`);
  await db.as(ada, `insert into public.copy_owners (copy_id, person_id) values ('cp-catan', 'p-gus')`);
  await db.as(ada, `insert into public.scenario_groups (id, game_id, name, players) values ('c-friends', 'g-catan', 'Friends', '{p-ada,p-gus}')`);
  await db.as(ada, `insert into public.plays (id, group_id, game_id, date) values ('r-f1', 'grp-bbbgbb', 'g-catan', '2026-12-20')`);
  await db.as(ada, `insert into public.play_tournaments (play_id, tournament_id) values ('r-f1', 't-friends')`);
  await db.as(ada, `insert into public.results (play_id, person_id, rank) values ('r-f1', 'p-ada', 1), ('r-f1', 'p-gus', 2), ('r-f1', 'p-hal', 3)`);
});
const seen = async (who) => {
  const all = await db.loadAll(who);
  const ids = (table, key = 'id') => all[table].map((r) => r[key]);
  return { ...all, names: all.people.map((p) => p.name).sort(), ids };
};
/** Ada records a game, outside any tournament. */
async function recordCasual(id, people) {
  await db.as(ada, `insert into public.plays (id, group_id, game_id, date) values ($1, 'grp-bbbgbb', 'g-azul', '2026-12-24')`, [id]);
  for (const [i, p] of people.entries()) await db.as(ada, `insert into public.results (play_id, person_id, rank) values ($1, $2, $3)`, [id, p, i + 1]);
}

test('Ben doesn’t see Ada’s other friends, their tournament, their games or what they own', async () => {
  const b = await seen(ben);
  assert.deepEqual(b.names, ['Ada', 'Ben', 'Cleo', 'Dev', 'Eli', 'Fay']);
  assert.equal(b.ids('tournaments').includes('t-friends'), false);
  assert.equal(b.ids('roster', 'person_id').includes('p-gus'), false);
  assert.equal(b.ids('plays').includes('r-f1'), false);
  assert.equal(b.ids('results', 'play_id').includes('r-f1'), false);
  assert.equal(b.ids('games').includes('g-catan'), false);
  assert.equal(b.ids('copies').includes('cp-catan'), false);
  assert.equal(b.ids('memberships', 'person_id').includes('p-gus'), false);
  assert.equal(b.ids('scenario_groups').includes('c-friends'), false);
  assert.equal(b.plays.length, 7, 'the sample’s games, which he shares');
  // Nor can he change them (Gus has no login, and Ben would otherwise look after him as a fellow group member).
  assert.equal((await db.as(ben, `update public.people set name = 'X' where id = 'p-gus'`)).affectedRows, 0);

  // Ada runs the group: she sees everyone.
  const a = await seen(ada);
  assert.deepEqual(a.names, ['Ada', 'Ben', 'Cleo', 'Dev', 'Eli', 'Fay', 'Gus', 'Hal']);
  assert.equal(a.ids('tournaments').includes('t-friends'), true);
  assert.equal(a.ids('plays').includes('r-f1'), true);
});

test('playing a recorded game together is enough', async () => {
  await recordCasual('r-c1', ['p-ben', 'p-gus']);
  const b = await seen(ben);
  assert.deepEqual(b.names, ['Ada', 'Ben', 'Cleo', 'Dev', 'Eli', 'Fay', 'Gus'], 'Gus, not Hal');
  assert.equal(b.ids('plays').includes('r-c1'), true);
  assert.equal(b.ids('plays').includes('r-f1'), false, 'still not the Friends tournament’s game');
  assert.equal(b.ids('tournaments').includes('t-friends'), false);
  assert.equal(b.ids('games').includes('g-catan'), true, 'Gus’s library, now that they play together');
  assert.deepEqual(b.ids('copy_owners', 'person_id').filter((p) => p === 'p-gus'), ['p-gus']);
  assert.equal(b.ids('scenario_groups').includes('c-friends'), true, 'everyone in it is someone he sees');
  assert.equal((await seen(cleo)).names.includes('Gus'), false, 'Cleo didn’t play that one');
});

test('sharing a tournament is enough, even before a game together', async () => {
  await db.as(ada, `insert into public.roster (tournament_id, person_id) values ('t-friends', 'p-ben')`);
  const b = await seen(ben);
  assert.deepEqual(b.names, ['Ada', 'Ben', 'Cleo', 'Dev', 'Eli', 'Fay', 'Gus', 'Hal']);
  assert.equal(b.ids('tournaments').includes('t-friends'), true);
  assert.equal(b.ids('plays').includes('r-f1'), true, 'its games, even ones he didn’t play');
  assert.deepEqual(b.play_tournaments.filter((x) => x.play_id === 'r-f1').map((x) => x.tournament_id), ['t-friends']);
});

test('the players you add, and a tournament you start, are yours to see; others don’t see them', async () => {
  await db.as(ben, `insert into public.people (id, name) values ('p-kim', 'Kim')`);
  await db.as(ben, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', 'p-kim')`);
  await db.as(ben, `insert into public.tournaments (id, group_id, name) values ('t-kids', 'grp-bbbgbb', 'Kids')`);
  await db.as(ben, `insert into public.roster (tournament_id, person_id) values ('t-kids', 'p-kim')`);
  const b = await seen(ben);
  assert.equal(b.names.includes('Kim'), true);
  assert.equal(b.ids('tournaments').includes('t-kids'), true, 'his, though he doesn’t play in it');
  const c = await seen(cleo);
  assert.equal(c.names.includes('Kim'), false);
  assert.equal(c.ids('tournaments').includes('t-kids'), false);
  assert.equal((await seen(ada)).names.includes('Kim'), true, 'the admin sees everyone in the group');
});

test('who you own a game with', async () => {
  await db.as(ada, `insert into public.people (id, name) values ('p-ivy', 'Ivy')`);
  await db.query(`insert into public.copies (id, game_id) values ('cp-pairs2', 'g-pairs')`);
  await db.query(`insert into public.copy_owners (copy_id, person_id) values ('cp-pairs2', 'p-ben'), ('cp-pairs2', 'p-ivy')`);
  assert.equal((await seen(ben)).names.includes('Ivy'), true, 'Ben co-owns a copy with her');
  const c = await seen(cleo);
  assert.equal(c.names.includes('Ivy'), false);
  assert.deepEqual(c.copy_owners.filter((o) => o.copy_id === 'cp-pairs2').map((o) => o.person_id), ['p-ben'], 'Cleo sees Ben’s copy, not who shares it');
});

test('card games (nobody owns them) are there for everyone signed in', async () => {
  assert.equal((await seen(ben)).ids('games').includes('g-cards'), true);
  assert.equal((await seen(await db.login())).ids('games').includes('g-cards'), true);
  assert.equal((await seen(null)).games.length, 0, 'not for visitors');
});

test('player view: an admin loads what a player would see, and is still an admin for everything else', async () => {
  await db.as(ben, `insert into public.people (id, name) values ('p-kim', 'Kim')`);
  await db.as(ben, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', 'p-kim')`);
  const asPlayer = async (who) => {
    const all = await db.value(who, 'select public.load_all_as_player()');
    return { ...all, names: all.people.map((p) => p.name).sort() };
  };
  assert.equal((await seen(ada)).names.includes('Kim'), true, 'as the admin, Ada sees Ben’s Kim');
  const a = await asPlayer(ada);
  assert.equal(a.names.includes('Kim'), false, 'as a player she doesn’t: they never played');
  assert.deepEqual(a.names, ['Ada', 'Ben', 'Cleo', 'Dev', 'Eli', 'Fay', 'Gus', 'Hal'], 'still her tournaments’ players');
  assert.equal(a.memberships.some((m) => m.person_id === 'p-ada' && m.role === 'admin'), true, 'and still knows she’s the admin');
  assert.equal((await seen(ada)).names.includes('Kim'), true, 'the next load is the admin’s again');
  await db.as(ada, `update public.people set name = 'Kimberly' where id = 'p-kim'`); // admin rights unchanged
  assert.deepEqual((await asPlayer(ben)).names, (await seen(ben)).names, 'for a player it’s their usual view');
  await assert.rejects(db.value(null, 'select public.load_all_as_player()'), /permission denied/);
});

test('imported players (added by nobody) count as added by the group’s admin; players someone added stay theirs', async () => {
  // (beforeEach: the sample is imported after the migrations ran, so its players were added by nobody.)
  const update = readFileSync(join(REPO, 'supabase/migrations/20261231000002_imported_players.sql'), 'utf8');
  await db.exec(update);
  const mine = async (who) => (await db.loadAll(who)).people.filter((p) => p.added_by_me).map((p) => p.name).sort();
  assert.deepEqual(await mine(ada), ['Ada', 'Ben', 'Cleo', 'Dev', 'Eli', 'Fay', 'Gus', 'Hal'], 'Gus and Hal Ada added herself');
  assert.deepEqual(await mine(ben), []);
  await db.as(ben, `insert into public.people (id, name) values ('p-kim', 'Kim')`);
  await db.exec(update);
  assert.deepEqual(await mine(ben), ['Kim'], 'running it again changes nothing that someone added');
});
