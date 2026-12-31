// Merging players: the same person added twice (supabase/migrations/20261230000001_merge_players.sql).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase, REPO, TABLE_NAMES } from '../helpers/database.mjs';

let db, ada, ben, cleo;
beforeEach(async () => {
  db = await createDatabase(); // Ada is the group's admin; Ben and Cleo are members
  [ada, ben, cleo] = [await db.login(), await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
  await db.link(cleo, 'Cleo');
});
/** Someone adds a player to the group, the way the site does. */
async function addPlayer(who, id, name) {
  await db.as(who, `insert into public.people (id, name) values ($1, $2)`, [id, name]);
  await db.as(who, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', $1)`, [id]);
}
/** Someone records a game outside any tournament, with these players in this order. */
async function record(who, id, people, game = 'g-azul') {
  await db.as(who, `insert into public.plays (id, group_id, game_id, date) values ($1, 'grp-bbbgbb', $2, '2026-12-24')`, [id, game]);
  for (const [i, p] of people.entries()) await db.as(who, `insert into public.results (play_id, person_id, rank) values ($1, $2, $3)`, [id, p, i + 1]);
}
const merge = (who, keep, gone, name = null) => db.value(who, 'select public.merge_players($1, $2, $3)', [keep, gone, name]);
const xaviers = async (who) => (await db.loadAll(who)).people.filter((p) => p.name === 'Xavier').map((p) => p.id);
const gamesOf = async (person) => (await db.query(`select play_id from public.results where person_id = $1 order by play_id`, [person])).rows.map((r) => r.play_id);
const exists = async (person) => (await db.query(`select 1 from public.people where id = $1`, [person])).rows.length === 1;
const version = async (play) => (await db.query(`select version from public.plays where id = $1`, [play])).rows[0].version;

test('two players each added Xavier; once they play with him together, the one who sees both merges them', async () => {
  await addPlayer(ben, 'p-x1', 'Xavier');
  await record(ben, 'r-b1', ['p-ben', 'p-x1']);
  await addPlayer(cleo, 'p-x2', 'Xavier');
  await record(cleo, 'r-c1', ['p-cleo', 'p-x2']);
  assert.deepEqual(await xaviers(ben), ['p-x1'], 'each sees only their own Xavier');
  assert.deepEqual(await xaviers(cleo), ['p-x2']);

  await record(cleo, 'r-c2', ['p-cleo', 'p-ben', 'p-x2']); // all three together; Cleo picks her Xavier
  assert.deepEqual((await xaviers(ben)).sort(), ['p-x1', 'p-x2'], 'now Ben sees both');
  // Ben picks "keep mine", but he may only merge away the Xavier he added: his goes into Cleo's.
  assert.deepEqual(await merge(ben, 'p-x1', 'p-x2'), { person: 'p-x2', name: 'Xavier' });

  assert.equal(await exists('p-x1'), false);
  assert.deepEqual(await gamesOf('p-x2'), ['r-b1', 'r-c1', 'r-c2']);
  assert.deepEqual(await xaviers(ben), ['p-x2'], 'Ben sees the one Xavier, with his game');
  assert.deepEqual(await xaviers(cleo), ['p-x2']);
  assert.equal(await version('r-b1'), 2, 'the game that changed hands is a new version');
  const log = (await db.query(`select summary, ops from public.changes order by id desc limit 1`)).rows[0];
  assert.equal(log.summary, 'Merge Xavier into Xavier');
  assert.equal(log.ops[0].op, 'merge');
  assert.equal(log.ops[0].before.results.length, 1, 'the change log keeps what was merged away');
});

test('merged into another player: whoever was in a coalition with them is in it with the other now', async () => {
  await addPlayer(ben, 'p-x1', 'Xavier');
  await addPlayer(ben, 'p-x2', 'Xavier');
  await record(ben, 'r-b1', ['p-ben', 'p-x1']);
  await record(ben, 'r-b2', ['p-ben', 'p-cleo']);
  await db.query(`update public.results set aim = '{"way":"Coalition","with":"p-x1"}' where play_id = 'r-b1' and person_id = 'p-ben'`);
  await db.query(`update public.results set aim = '{"way":"Coalition","with":"p-cleo"}' where play_id = 'r-b2' and person_id = 'p-ben'`);
  await merge(ben, 'p-x2', 'p-x1');
  const { rows } = await db.query(`select play_id, aim from public.results where aim is not null order by play_id`);
  assert.deepEqual(rows, [{ play_id: 'r-b1', aim: { way: 'Coalition', with: 'p-x2' } }, { play_id: 'r-b2', aim: { way: 'Coalition', with: 'p-cleo' } }]);
});

test('Xavier joins through Ben’s invite; Cleo’s Xavier is him too: he opens her invite and adds it to his', async () => {
  await addPlayer(ben, 'p-x1', 'Xavier');
  await record(ben, 'r-b1', ['p-ben', 'p-x1']);
  await addPlayer(cleo, 'p-x2', 'Xavier');
  await record(cleo, 'r-c1', ['p-cleo', 'p-x2']);
  const xavier = await db.login('xavier@example.test');
  await db.value(xavier, 'select public.claim_invite($1)', [(await db.value(ben, 'select public.create_invite($1)', ['p-x1'])).token]);
  await record(cleo, 'r-c2', ['p-cleo', 'p-x2']); // they play again; Cleo still only sees her Xavier

  const { token } = await db.value(cleo, 'select public.create_invite($1)', ['p-x2']);
  await assert.rejects(db.value(xavier, 'select public.claim_invite($1)', [token]), /already plays as Xavier/);
  assert.deepEqual(await db.value(xavier, 'select public.merge_invite($1)', [token]), { person: 'p-x1', name: 'Xavier', merged: 'Xavier' });

  assert.equal(await exists('p-x2'), false);
  assert.deepEqual(await gamesOf('p-x1'), ['r-b1', 'r-c1', 'r-c2'], 'his history from both');
  assert.deepEqual(await xaviers(cleo), ['p-x1'], 'Cleo now sees the Xavier who joined');
  assert.equal((await db.loadAll(xavier)).me.person, 'p-x1');
  assert.equal((await db.value(null, 'select public.invite_info($1)', [token])).status, 'unknown', 'the link is spent');
});

test('the library, tournaments, groups and scenario progress come along, each once', async () => {
  await addPlayer(ben, 'p-x1', 'Xavier');
  await addPlayer(ben, 'p-x2', 'Xavier');
  await db.as(ben, `insert into public.copies (id, game_id) values ('cp-1', 'g-azul'), ('cp-2', 'g-azul'), ('cp-3', 'g-root')`);
  await db.as(ben, `insert into public.copy_owners (copy_id, person_id) values ('cp-1', 'p-x1'), ('cp-2', 'p-x2'), ('cp-3', 'p-x2'), ('cp-3', 'p-dev')`);
  // (s-season is a league now: its players are for its admin to change. A merge by Ben still moves them, below.)
  await db.query(`insert into public.roster (tournament_id, person_id) values ('s-season', 'p-x1'), ('s-season', 'p-x2'), ('t-weekend', 'p-x2')`);
  await db.as(ben, `insert into public.scenario_groups (id, game_id, players) values ('c-x', 'g-bomb', '{p-x2,p-ben}')`);
  await merge(ben, 'p-x1', 'p-x2');

  const owners = async (copy) => (await db.query(`select person_id from public.copy_owners where copy_id = $1 order by person_id`, [copy])).rows.map((r) => r.person_id);
  assert.deepEqual((await db.query(`select id from public.copies where id in ('cp-1', 'cp-2')`)).rows.map((r) => r.id), ['cp-1'], 'the same box, recorded twice: one copy');
  assert.deepEqual(await owners('cp-3'), ['p-dev', 'p-x1'], 'a co-owned copy stays co-owned');
  const rosters = (await db.query(`select tournament_id from public.roster where person_id = 'p-x1' order by tournament_id`)).rows.map((r) => r.tournament_id);
  assert.deepEqual(rosters, ['s-season', 't-weekend']);
  assert.equal(Number((await db.query(`select count(*) n from public.memberships where person_id = 'p-x1'`)).rows[0].n), 1);
  assert.deepEqual((await db.query(`select players from public.scenario_groups where id = 'c-x'`)).rows[0].players, ['p-x1', 'p-ben']);
});

test('the name to keep; and merging into yourself keeps you, whichever way round', async () => {
  await addPlayer(ben, 'p-x1', 'Xav');
  await addPlayer(ben, 'p-x2', 'Xavier');
  assert.deepEqual(await merge(ben, 'p-x1', 'p-x2', 'Xavier'), { person: 'p-x1', name: 'Xavier' });

  await addPlayer(ben, 'p-b2', 'Benny');
  await record(cleo, 'r-c1', ['p-cleo', 'p-b2']);
  assert.deepEqual(await merge(ben, 'p-b2', 'p-ben'), { person: 'p-ben', name: 'Ben' }, 'the one with a login stays');
  assert.deepEqual(await gamesOf('p-ben').then((g) => g.includes('r-c1')), true);
});

test('refused: they played in the same game, both have a login, someone else’s joined player, or not yours to merge', async () => {
  await addPlayer(ben, 'p-x1', 'Xavier');
  await addPlayer(ben, 'p-x2', 'Xavier');
  await record(ben, 'r-b1', ['p-ben', 'p-x1', 'p-x2']);
  await assert.rejects(merge(ben, 'p-x1', 'p-x2'), /Xavier and Xavier played Azul together, so they’re two different people/);
  await assert.rejects(merge(ada, 'p-ben', 'p-cleo'), /both have a login/);
  await assert.rejects(merge(ben, 'p-cleo', 'p-x1'), /Cleo has joined, so only they can add Xavier to theirs: send them an invite/);
  await addPlayer(ben, 'p-x3', 'Xavier');
  await assert.rejects(merge(cleo, 'p-cleo', 'p-x3'), /BBBGBB_DENIED/, 'Cleo doesn’t see Ben’s Xavier');
  await assert.rejects(merge(null, 'p-x1', 'p-x3'), /permission denied/);
  await assert.rejects(db.value(ben, `select app_private.merge_into('p-x1', 'p-x3', 'x')`), /permission denied/, 'no way round the checks');
  assert.equal(await exists('p-x3'), true);
});

test('merging never makes anyone an admin', async () => {
  await addPlayer(ben, 'p-boss', 'Boss');
  await db.query(`update public.memberships set role = 'admin' where person_id = 'p-boss'`);
  await merge(ben, 'p-ben', 'p-boss');
  assert.deepEqual((await db.query(`select role from public.memberships where person_id = 'p-ben'`)).rows, [{ role: 'member' }]);
});

test('merged, but each still sees only the games they were in; Steffen, once he joins, sees them all', async () => {
  // Ben (think Emil) and Cleo (think Angel), both plain members. Each added a Steffen and played with him;
  // then Cleo recorded a game with Ben and her Steffen.
  await addPlayer(ben, 'p-s1', 'Steffen');
  await record(ben, 'r-b1', ['p-ben', 'p-s1']);
  await addPlayer(cleo, 'p-s2', 'Steffen');
  await record(cleo, 'r-c1', ['p-cleo', 'p-s2']);
  await record(cleo, 'r-c2', ['p-cleo', 'p-ben', 'p-s2']);
  const { person: steffen1 } = await merge(ben, 'p-s1', 'p-s2'); // from Ben's friends list: "Steffen is here twice"

  const steffensGames = async (who) => {
    const all = await db.loadAll(who);
    return all.plays.filter((p) => all.results.some((r) => r.play_id === p.id && r.person_id === steffen1)).map((p) => p.id).sort();
  };
  assert.deepEqual(await steffensGames(ben), ['r-b1', 'r-c2'], 'Ben: his own game with Steffen, and the one with Cleo');
  assert.deepEqual(await steffensGames(cleo), ['r-c1', 'r-c2'], 'Cleo: hers, not Ben’s game with Steffen');

  // Steffen joins through Cleo's invite (Ben's would do the same): his whole history, from both.
  const steffen = await db.login('steffen@example.test');
  await db.value(steffen, 'select public.claim_invite($1)', [(await db.value(cleo, 'select public.create_invite($1)', [steffen1])).token]);
  assert.deepEqual(await steffensGames(steffen), ['r-b1', 'r-c1', 'r-c2']);
});

test('a joined player can’t merge away someone they didn’t add, not even with an invite they made; an admin can', async () => {
  await db.as(ada, `insert into public.people (id, name) values ('p-ivy', 'Ivy')`);
  await db.as(ada, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', 'p-ivy')`);
  await db.as(ada, `insert into public.roster (tournament_id, person_id) values ('s-season', 'p-ivy')`); // Ben sees and looks after her
  await assert.rejects(merge(ben, 'p-ben', 'p-ivy'), /Only whoever added Ivy, or an admin, can merge them into someone\. If Ivy is you, ask them for an invite for Ivy\./);
  const { token } = await db.value(ben, 'select public.create_invite($1)', ['p-ivy']);
  await assert.rejects(db.value(ben, 'select public.merge_invite($1)', [token]), /You made this invite: send it to Ivy instead/);
  assert.equal(await exists('p-ivy'), true);
  assert.deepEqual(await merge(ada, 'p-ada', 'p-ivy'), { person: 'p-ada', name: 'Ada' }, 'the admin can');
});

test('undo: the recovery script puts a merged player back exactly as they were', async () => {
  // Eli and Dev never played together. Each has a Wingspan of their own (folded into one by the merge), Eli a
  // scenario group, a tournament, recorded games and a favorite.
  await db.query(`insert into public.copies (id, game_id, created_at) values ('cp-eli-wing', 'g-wing', now())`);
  await db.query(`insert into public.copy_owners (copy_id, person_id) values ('cp-eli-wing', 'p-eli')`);
  await db.query(`insert into public.favorites (person_id, game_id) values ('p-eli', 'g-bomb')`);
  const snapshot = async () => {
    const rows = await db.rows([...TABLE_NAMES, 'favorites']);
    for (const p of rows.plays) delete p.version, delete p.updated_at; // a merge, and its undo, make a new version
    for (const t of Object.keys(rows)) rows[t] = rows[t].map((r) => JSON.stringify(r)).sort();
    return rows;
  };
  const before = await snapshot();
  await merge(ada, 'p-dev', 'p-eli');
  assert.equal(await exists('p-eli'), false);
  assert.notDeepEqual(await snapshot(), before);

  const script = readFileSync(join(REPO, 'supabase/recovery/unmerge_player.sql'), 'utf8').replace("constant text := 'Inger'", "constant text := 'Eli'");
  await db.exec(script);
  assert.deepEqual(await snapshot(), before);
  await assert.rejects(db.exec(script), /Eli \(p-eli\) is already back/);
});

test('undo of a merge logged before folded copies were kept: a missing copy comes back from its id', async () => {
  await db.query(`insert into public.copies (id, game_id, created_at) values ('cp-g-wing-99', 'g-wing', now() + interval '1 hour')`);
  await db.query(`insert into public.copy_owners (copy_id, person_id) values ('cp-g-wing-99', 'p-eli')`);
  await merge(ada, 'p-dev', 'p-eli');
  assert.equal((await db.query(`select 1 from public.copies where id = 'cp-g-wing-99'`)).rows.length, 0, 'folded into Dev’s');
  await db.query(`update public.changes set ops = jsonb_set(ops, '{0}', (ops -> 0) - 'folded_copies') where ops -> 0 ->> 'op' = 'merge'`);

  const script = readFileSync(join(REPO, 'supabase/recovery/unmerge_player.sql'), 'utf8').replace("constant text := 'Inger'", "constant text := 'Eli'");
  await db.exec(script);
  const owners = async (game) => (await db.query(
    `select o.person_id from public.copy_owners o join public.copies c on c.id = o.copy_id where c.game_id = $1 order by o.person_id`, [game])).rows.map((r) => r.person_id);
  assert.deepEqual(await owners('g-wing'), ['p-ada', 'p-dev', 'p-eli'], 'Eli’s Wingspan is back, and Dev keeps his');
});
