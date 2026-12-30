// One game, many libraries: what's personal is on each copy, and what's shared is changed by a vote of those who have it
// (supabase/migrations/20261231000017_game_votes.sql).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase, REPO } from '../helpers/database.mjs';
import { changesFor, documentFromRows, splitFacts } from '../../js/dbshape.js'; // (card games, which aren't voted on: cards.test.mjs)

let db, ada, ben, zoe, zed;
beforeEach(async () => {
  db = await createDatabase(); // Ada is the group's admin; Ben a member
  [ada, ben, zoe, zed] = [await db.login(), await db.login(), await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
  await db.query(`update public.people set created_by = $1 where created_by is null and account_id is null`, [ada]);
  // Two who joined on their own, whom nobody has played with. Zoe adds Hive; Zed has it too.
  for (const [login, name] of [[zoe, 'Zoe'], [zed, 'Zed']]) await call(login, 'start_player', [name]);
  await db.as(zoe, `insert into public.games (id, name, max_players) values ('g-hive', 'Hive', 2)`);
  await call(zoe, 'own_game', ['g-hive']);
  await call(zed, 'own_game', ['g-hive']);
});
const call = (who, fn, args) => db.value(who, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')})`, args);
const propose = (who, changes, note = null, game = 'g-hive') => call(who, 'propose_change', [game, JSON.stringify(changes), note]);
const game = async (id = 'g-hive') => (await db.query('select * from public.games where id = $1', [id])).rows[0];
const row = async (who, id = 'g-hive') => (await db.loadAll(who)).games.find((g) => g.id === id);
const requests = async (who) => (await db.loadAll(who)).requests;
/** What the votes ask of someone, or tell them: their page's list. */
const votes = async (who, role = null) => (await db.loadAll(who)).game_changes.filter((c) => !role || c.role === role);
const personId = async (name) => (await db.ids())[name];
const age = (days) => db.query(`update public.game_changes set created_at = created_at - $1 * interval '1 day', decided_at = decided_at - $1 * interval '1 day'`, [days]);
/** As it will be when testing is over: the admin needs a vote too (20261231000022_admin_decides.sql). */
const adminVotesToo = () => db.exec(`create or replace function app_private.admin_decides() returns boolean language sql immutable set search_path = '' as $$ select false $$`);
const latest = async () => (await db.query('select * from public.game_changes order by id desc limit 1')).rows[0];
const askedFor = async (id) => (await db.query(`select p.name from public.game_change_people x join public.people p on p.id = x.person_id where x.change_id = $1 and x.asked order by 1`, [id])).rows.map((r) => r.name);
/** More people who joined on their own and have Hive: { name: login }. */
async function owners(...names) {
  const logins = {};
  for (const name of names) {
    logins[name] = await db.login();
    await call(logins[name], 'start_player', [name]);
    await call(logins[name], 'own_game', ['g-hive']);
  }
  return logins;
}
/** Change the document as the site does, and save it as `who`. */
async function save(who, change) {
  const loaded = await db.loadAll(who);
  const doc = documentFromRows(loaded);
  change(doc);
  let n = 0;
  const ops = changesFor(loaded, doc, { groupId: 'grp-bbbgbb', newId: (p) => `${p}-new${++n}` });
  if (ops.length) await db.applyChanges(who, ops);
  return ops;
}

test('notes, expansions and colour are your copy’s: changing yours leaves everyone else’s alone, and the game itself', async () => {
  const mine = await personId('Zoe');
  await save(zoe, (d) => (d.library.find((g) => g.id === 'g-hive').copyDetails = [{ owners: [mine], notes: 'A tile is missing', expansions: ['Mosquito'], color: '#123456' }]));
  const copies = (await db.query(`select o.person_id, c.notes, c.expansions, c.color from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = 'g-hive'`)).rows;
  assert.deepEqual(copies.find((c) => c.person_id === mine), { person_id: mine, notes: 'A tile is missing', expansions: ['Mosquito'], color: '#123456' });
  assert.deepEqual(copies.filter((c) => c.person_id !== mine).map((c) => [c.notes, c.expansions, c.color]), [[null, null, null]], 'Zed’s has none');
  assert.equal((await game('g-hive')).version, 1, 'the game wasn’t touched');
  assert.deepEqual(documentFromRows(await db.loadAll(zoe)).library.find((g) => g.id === 'g-hive').copyDetails, [{ owners: [mine], expansions: ['Mosquito'], notes: 'A tile is missing', color: '#123456' }]);
  assert.equal(documentFromRows(await db.loadAll(zed)).library.find((g) => g.id === 'g-hive').copyDetails, undefined, 'and he doesn’t see hers');
  // Nobody changes someone else's copy; and a copy stays a copy of the same game.
  assert.equal((await db.as(zed, `update public.copies set notes = 'x' where notes is not null`)).affectedRows, 0);
  await db.as(zoe, `update public.copies set game_id = 'g-azul', notes = ' ' where notes is not null`);
  assert.equal(Number((await db.query(`select count(*) n from public.copies where game_id = 'g-hive' and notes is null`)).rows[0].n), 2);
  await assert.rejects(db.as(zoe, `update public.copies set color = '"><script>'`), /check constraint/);
});

test('a shared box shares its notes; when two copies turn out to be one box, what’s noted on both is kept', async () => {
  // Azul is Ada and Ben's one box.
  await db.as(ben, `update public.copies set notes = 'Ben wrote this' where game_id = 'g-azul'`);
  assert.equal((await db.loadAll(ada)).copies.find((c) => c.game_id === 'g-azul').notes, 'Ben wrote this');
  // Both have Wingspan apart; Ben asks to share Ada's.
  await call(ben, 'own_game', ['g-wing']);
  await db.query(`update public.copies set notes = 'Ada’s note', expansions = '{Europe}' where id in (select copy_id from public.copy_owners where person_id = 'p-ada') and game_id = 'g-wing'`);
  await db.query(`update public.copies set notes = 'Ben’s note', expansions = '{Oceania,Europe}', color = '#112233' where created_by = $1 and game_id = 'g-wing'`, [ben]);
  await call(ben, 'ask_share', ['g-wing', 'p-ada', null]);
  assert.equal(await call(ada, 'answer_request', [(await requests(ada))[0].id, true]), 'shared');
  const shared = (await db.loadAll(ben)).copies.filter((c) => c.game_id === 'g-wing' && c.notes);
  assert.deepEqual(shared.map((c) => [c.notes, c.expansions, c.color]), [['Ada’s note\nBen’s note', ['Europe', 'Oceania'], '#112233']]);
});

test('merging a player whose copy is the same box keeps what was noted on it', async () => {
  await db.as(ben, `insert into public.people (id, name) values ('p-x1', 'Xavier'), ('p-x2', 'Xav')`);
  await db.as(ben, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', 'p-x1'), ('grp-bbbgbb', 'p-x2')`);
  await call(ben, 'own_game', ['g-hive', 'p-x1']);
  await call(ben, 'own_game', ['g-hive', 'p-x2']);
  await db.query(`update public.copies c set notes = 'From the second' from public.copy_owners o where o.copy_id = c.id and o.person_id = 'p-x2'`);
  await call(ben, 'merge_players', ['p-x1', 'p-x2', 'Xavier']);
  const left = (await db.query(`select c.notes from public.copies c join public.copy_owners o on o.copy_id = c.id where o.person_id = 'p-x1'`)).rows;
  assert.deepEqual(left, [{ notes: 'From the second' }]);
});

test('who has a say: everyone who has it and joined, or looks after an owner who hasn’t; a card game: who played it or added it', async () => {
  const say = async (id) => (await db.query(`select p.name from app_private.voters($1) v join public.people p on p.id = v.person_id where v.game_id = $1 order by 1`, [id])).rows.map((r) => r.name);
  assert.deepEqual(await say('g-hive'), ['Zed', 'Zoe']);
  assert.deepEqual(await say('g-azul'), ['Ada', 'Ben'], 'one box, two people');
  assert.deepEqual(await say('g-root'), ['Ada'], 'Cleo hasn’t joined: Ada looks after her');
  await call(zoe, 'leave_copy', ['g-hive']);
  assert.deepEqual(await say('g-hive'), ['Zed'], 'not hers any more, though she added it');
  await db.as(zed, `insert into public.games (id, name, kind) values ('g-pres', 'President', 'cards')`);
  assert.deepEqual(await say('g-pres'), ['Zed']);
  await db.as(ben, `insert into public.plays (id, group_id, game_id, date) values ('r-pres', 'grp-bbbgbb', 'g-pres', '2026-12-20')`);
  await db.as(ben, `insert into public.results (play_id, person_id, rank) values ('r-pres', 'p-ben', 1), ('r-pres', 'p-cleo', 2)`);
  assert.deepEqual(await say('g-pres'), ['Ben', 'Zed'], 'Cleo hasn’t joined');
  const all = (await db.query('select game_id, count(*)::int n from app_private.voters(null) group by 1')).rows;
  assert.deepEqual(all.find((r) => r.game_id === 'g-azul').n, 2, 'the same for all games at once');
});

test('anyone who has it fills in what’s missing; what’s there takes a vote, for an admin too; alone, you just change it', async () => {
  const set = (who, sql, id = 'g-hive') => db.as(who, `update public.games set ${sql} where id = '${id}'`);
  assert.equal((await set(zed, `min_players = 2, roles = '{Queen}'`)).affectedRows, 1, 'Zed fills in two blanks');
  for (const who of [zed, zoe]) {
    for (const sql of ['max_players = 9', 'max_players = null', `name = 'I was here'`, `roles = '{Queen,Ant}'`, 'coop = true']) {
      await assert.rejects(set(who, sql), /Others have Hive too\. You can fill in what’s missing; changing what’s there takes a vote/, sql);
    }
  }
  await adminVotesToo();
  for (const who of [ben, ada]) assert.equal((await set(who, 'play_time = 20')).affectedRows, 0, 'they don’t have it: not even that');
  for (const done of ['{1}', '{1,2}']) assert.equal((await set(zed, `scenarios_done = '${done}'`)).affectedRows, 1, 'ticking off scenarios is playing, not changing the game');
  await call(ada, 'own_game', ['g-hive']);
  await assert.rejects(set(ada, 'max_players = 4'), /takes a vote/, 'the admin has no way round it, once testing is over');
  assert.deepEqual([(await row(zoe)).may_change, (await row(ada)).may_change, (await row(ada, 'g-root')).may_change], [false, false, true]);
  assert.equal('created_by' in (await row(zoe)), false);
  await call(ada, 'leave_copy', ['g-hive']);
  await call(zed, 'leave_copy', ['g-hive']);
  assert.equal((await set(zoe, 'max_players = 3')).affectedRows, 1, 'only she has it now');
  await assert.rejects(propose(zoe, { max_players: 4 }), /Nobody else has it: you can change it yourself/);
  assert.equal((await set(zoe, `created_by = '${zed}'`)).affectedRows, 1);
  assert.equal((await game()).created_by, zoe, 'nobody makes someone else the one who added it');
});

test('making a group of your own doesn’t make you an admin of everyone’s games', async () => {
  await db.as(zed, `insert into public.groups (id, name) values ('grp-zed', 'Zed’s')`);
  assert.equal(await db.value(zed, `select app_private.is_admin('grp-zed')`), true);
  assert.equal(await db.value(zed, 'select app_private.is_steward()'), false);
  assert.equal(await db.value(ada, 'select app_private.is_steward()'), true);
});

test('nobody deletes a game that’s in someone else’s library, or turns it into a card game', async () => {
  await assert.rejects(db.applyChanges(zoe, [{ table: 'games', op: 'delete', key: { id: 'g-hive' } }]), /BBBGBB_DENIED/, 'she added it, but Zed has it');
  await assert.rejects(db.as(zoe, `update public.games set kind = 'cards' where id = 'g-hive'`), /in someone else’s library too/);
  assert.equal((await db.as(zed, `delete from public.games where id = 'g-hive'`)).affectedRows, 0);
  await call(zed, 'leave_copy', ['g-hive']);
  assert.equal((await db.as(zoe, `delete from public.games where id = 'g-hive'`)).affectedRows, 1, 'only hers now');
  // A card game: only whoever added it, while nobody has played it.
  await db.as(ben, `insert into public.games (id, name, kind) values ('g-pres', 'President', 'cards')`);
  assert.equal((await db.as(zed, `delete from public.games where id = 'g-pres'`)).affectedRows, 0);
  assert.equal((await db.as(ben, `delete from public.games where id = 'g-pres'`)).affectedRows, 1);
});

test('a change: suggested, voted for, live for everyone, and everyone who has it is told; names only for people you see', async () => {
  const { Yan } = await owners('Yan');
  assert.equal(await propose(zed, { max_players: 4, expansions: ['x'], created_by: zed, id: 'x', name: 'Hive' }, 'We play it with four'), 2);
  assert.equal((await game()).max_players, 2, 'nothing changes yet');
  const [hers] = await votes(zoe);
  assert.deepEqual([hers.role, hers.game_name, hers.changes, hers.was, hers.note, hers.name, hers.person, hers.asked, hers.answered, hers.yes, hers.no],
    ['vote', 'Hive', { max_players: 4 }, { max_players: 2 }, 'We play it with four', null, null, 2, 0, null, null], 'only what’s shared and would change, and not who');
  assert.deepEqual((await votes(zed)).map((c) => [c.role, c.mine]), [['mine', true]]);
  await assert.rejects(call(zed, 'vote_change', [hers.id, true]), /over already/, 'he wasn’t asked: it’s his own');
  await assert.rejects(call(ben, 'vote_change', [hers.id, true]), /over already/);
  assert.equal(await call(zoe, 'vote_change', [hers.id, true]), 'voting', 'one yes of two could still be 1–1');
  assert.deepEqual((await votes(zoe)).map((c) => [c.role, c.answered, c.yes]), [['open', 1, null]], 'how it goes isn’t told while it’s going');
  assert.equal(await call(Yan, 'vote_change', [hers.id, true]), 'live');
  assert.equal((await game()).max_players, 4);
  assert.deepEqual(await votes(Yan), [], 'he voted for it, and knows');
  const [told] = await votes(zoe);
  assert.deepEqual([told.role, told.status, told.yes, told.no, told.can_object, told.mine], ['news', 'live', 2, 0, true, false]);
  assert.deepEqual((await votes(zed)).map((c) => [c.role, c.status, c.can_object, c.mine]), [['news', 'live', false, true]]);
  await call(zoe, 'seen_change', [told.id]);
  assert.deepEqual(await votes(zoe), []);
  const { rows: [log] } = await db.query('select summary, account_id, ops from public.changes order by id desc limit 1');
  assert.deepEqual([log.summary, log.account_id, log.ops[0].before.max_players, log.ops[0].after], ['Hive changed by a vote (2 yes, 0 no)', null, 2, { max_players: 4 }]);
  // Friends see who it is.
  await call(zoe, 'request_friend', [await personId('Zed')]);
  await call(zed, 'answer_friend', [await personId('Zoe'), true]);
  await propose(zed, { play_time: 20 });
  assert.equal((await votes(zoe, 'vote'))[0].name, 'Zed');
  assert.equal((await votes(Yan, 'vote'))[0]?.name, null);
});

test('two in three: each way the answers can fall', async () => {
  const people = await owners('Una', 'Vic', 'Wim', 'Xen', 'Yan');
  const five = [zoe, ...Object.values(people)];
  /** `answers` of the first people with a say; the rest say nothing. Returns the status after each. */
  async function vote(asked, answers) {
    await db.query('delete from public.game_changes');
    await db.query(`update public.games set max_players = 2 where id = 'g-hive'`);
    await propose(zed, { max_players: 4 });
    const { id } = await latest();
    await db.query('delete from public.game_change_people where change_id = $1', [id]);
    for (const who of five.slice(0, asked)) await db.query(`insert into public.game_change_people (change_id, person_id, asked) select $1, id, true from public.people where account_id = $2`, [id, who]);
    const after = [];
    for (const [i, a] of [...answers].entries()) after.push(await call(five[i], 'vote_change', [id, a === 'y']));
    if (after.at(-1) === 'voting' || !after.length) {
      await age(6.9);
      assert.equal(await call(zoe, 'settle_changes', []), 0, 'not a week yet');
      await age(1);
      assert.equal(await call(zoe, 'settle_changes', []), 1);
      after.push(`week: ${(await latest()).status}`);
    }
    assert.equal((await game()).max_players, after.at(-1).endsWith('live') ? 4 : 2);
    return after;
  }
  const v = 'voting';
  for (const [asked, answers, expected] of [
    [5, 'yyyy', [v, v, v, 'live']], // the fifth can't change that
    [5, 'yynyy', [v, v, v, v, 'live']],
    [5, 'yyynn', [v, v, v, v, 'rejected']],
    [5, 'nn', [v, 'rejected']], // three yes and two no wouldn't do
    [3, 'yy', [v, 'live']],
    [3, 'nyy', [v, v, 'live']],
    [2, 'yn', [v, 'rejected']],
    [2, 'n', ['rejected']],
    [1, 'y', ['live']],
    [1, 'n', ['rejected']],
    // The rest stay silent: after a week they don't count, and without a no it's a yes.
    [5, '', ['week: live']],
    [5, 'y', [v, 'week: live']],
    [5, 'nyy', [v, v, v, 'week: live']],
    [5, 'ny', [v, v, 'week: rejected']],
    [3, 'n', [v, 'week: rejected']],
  ]) assert.deepEqual(await vote(asked, answers), expected, `${answers || 'nothing'} of ${asked}`);
});

test('who’s asked: five at most, never who suggests it, drawn by chance, those who’ve played lately first', async () => {
  const people = await owners('Una', 'Vic', 'Wim', 'Xen', 'Yan', 'Tom', 'Sam');
  const seen = new Set();
  for (let i = 0; i < 12; i++) {
    assert.equal(await propose(zed, { max_players: 4 }), 5);
    const names = await askedFor((await latest()).id);
    assert.equal(names.length, 5);
    names.forEach((n) => seen.add(n));
    await call(zed, 'take_back_change', [(await latest()).id]);
  }
  assert.equal(seen.has('Zed'), false);
  assert.ok(seen.size > 5, 'not the same five every time');
  assert.equal((await db.query('select count(*)::int n from public.game_changes')).rows[0].n, 0, 'nobody had answered: as if it never was');
  // Vic was in a game last week, Sam recorded one; Una's was half a year ago.
  const ids = await db.ids();
  for (const [id, name, by, days] of [['r-1x', 'Vic', people.Sam, 7], ['r-2x', 'Una', people.Una, 180]]) {
    await db.query(`insert into public.plays (id, group_id, game_id, date, recorded_by) values ($1, 'grp-bbbgbb', 'g-wing', current_date - $2::int, $3)`, [id, days, by]);
    await db.query(`insert into public.results (play_id, person_id, rank) values ($1, $2, 1)`, [id, ids[name]]);
  }
  for (let i = 0; i < 6; i++) {
    await propose(zed, { max_players: 4 });
    const names = await askedFor((await latest()).id);
    assert.ok(names.includes('Vic') && names.includes('Sam'), names.join());
    await call(zed, 'take_back_change', [(await latest()).id]);
  }
});

test('objecting: a new vote on changing it back, that asks others first; once each; what comes of it is final', async () => {
  const people = await owners('Una', 'Vic', 'Wim', 'Xen', 'Yan', 'Tom', 'Sam');
  const login = { Zoe: zoe, Zed: zed, ...people };
  await propose(zed, { max_players: 4 });
  const first = (await latest()).id;
  const asked = await askedFor(first);
  for (const n of asked) if ((await latest()).status === 'voting') await call(login[n], 'vote_change', [first, true]);
  assert.equal((await game()).max_players, 4);
  const all = ['Zoe', 'Una', 'Vic', 'Wim', 'Xen', 'Yan', 'Tom', 'Sam'];
  const fresh = all.filter((n) => !asked.includes(n)); // three weren't asked
  const [who, ...others] = fresh;
  assert.equal((await votes(login[who]))[0].can_object, true, 'told, though not asked');
  await assert.rejects(call(zed, 'object_change', [first, null]), /can’t object/, 'his own');
  await assert.rejects(call(ben, 'object_change', [first, null]), /can’t object/, 'Ben doesn’t have it');
  assert.equal(await call(login[who], 'object_change', [first, 'It says two on the box']), 5);
  const second = await latest();
  assert.deepEqual([second.changes, second.was, Number(second.objection_to), second.note], [{ max_players: 2 }, { max_players: 4 }, Number(first), 'It says two on the box']);
  const now = await askedFor(second.id);
  assert.ok(others.every((n) => now.includes(n)) && !now.includes('Zed') && !now.includes(who), `${now} (new: ${others})`);
  const waiting = asked.find((n) => !now.includes(n) && n !== who);
  await assert.rejects(call(login[waiting], 'object_change', [first, null]), /Someone has objected already/);
  assert.deepEqual((await votes(login[waiting], 'news')).map((c) => [c.can_object, c.objected]).at(0) ?? [false, true], [false, true]);
  // Turned down: the change stays. The same person can't try again; someone else may.
  for (const n of now.slice(0, 2)) await call(login[n], 'vote_change', [second.id, false]);
  assert.deepEqual([(await latest()).status, (await game()).max_players], ['rejected', 4]);
  await assert.rejects(call(login[who], 'object_change', [first, null]), /objected to that once already/);
  await assert.rejects(propose(login[who], { max_players: 2 }), /turned down less than a month ago/, 'nor by another door');
  await call(login[waiting], 'object_change', [first, null]);
  const third = await latest();
  for (const n of await askedFor(third.id)) if ((await latest()).status === 'voting') await call(login[n], 'vote_change', [third.id, true]);
  assert.deepEqual([(await latest()).status, (await game()).max_players], ['live', 2]);
  assert.equal((await db.query('select status from public.game_changes where id = $1', [first])).rows[0].status, 'undone');
  const told = await votes(zed);
  assert.deepEqual(told.map((c) => [c.objection, c.status, c.can_object]), [[true, 'live', false]], 'only how it ended; and there’s no objecting to that');
  await assert.rejects(call(zed, 'object_change', [third.id, null]), /can’t object/);
  await assert.rejects(propose(zed, { max_players: 4 }), /turned down less than a month ago\. Someone else/);
  assert.ok(await propose(zoe, { max_players: 4 }) > 0, 'someone else may bring it up');
});

test('the admin settles what someone said no to, and nothing else; not in Player view', async () => {
  await propose(zed, { max_players: 4 });
  const { id } = await latest();
  assert.deepEqual(await votes(ada), [], 'nobody disagrees: not theirs to see');
  await assert.rejects(call(ada, 'decide_change', [id, true]), /nothing to settle/);
  await call(zoe, 'vote_change', [id, false]);
  const [hers] = await votes(ada);
  assert.deepEqual([hers.role, hers.status, hers.yes, hers.no, hers.can_decide], ['news', 'rejected', 0, 1, true]);
  assert.deepEqual((await db.value(ada, 'select public.load_all_as_player()')).game_changes, []);
  assert.deepEqual((await votes(zed)).map((c) => [c.role, c.status, c.can_decide]), [['news', 'rejected', false]]);
  assert.deepEqual(await votes(zoe), [], 'she said no, and knows');
  for (const who of [zed, zoe, ben]) await assert.rejects(call(who, 'decide_change', [id, true]), /nothing to settle/);
  assert.equal(await call(ada, 'decide_change', [id, true]), 'live');
  assert.equal((await game()).max_players, 4);
  assert.deepEqual([(await votes(zoe))[0].can_object, (await votes(ada)).length], [true, 0]);
  // An objection, while it's going.
  await call(zoe, 'object_change', [id, null]);
  const [open] = await votes(ada);
  assert.deepEqual([open.role, open.objection, open.can_decide], ['settle', true, true]);
  assert.equal(await call(ada, 'decide_change', [open.id, false]), 'rejected');
  assert.deepEqual([(await game()).max_players, (await votes(ada)).length], [4, 0]);
  // OK is enough, too: it stays turned down.
  await propose(zed, { play_time: 90 });
  await db.query(`update public.games set play_time = 20 where id = 'g-hive'`);
  await assert.rejects(call(ada, 'decide_change', [(await latest()).id, true]), /nothing to settle/);
});

test('what makes no sense is refused; one vote per detail at a time; taking it back', async () => {
  await assert.rejects(propose(zed, { max_players: 2 }), /Change what should be different first/);
  await assert.rejects(propose(zed, {}, 'Just a note'), /Change what should be different first/);
  await assert.rejects(propose(zed, { name: ' ' }), /Give the game a name/);
  await assert.rejects(propose(zed, { max_players: 'lots' }), /invalid input syntax/);
  await assert.rejects(propose(zed, { min_players: 3 }), /Min players can’t be more than max players/);
  await assert.rejects(propose(zed, { setup: [{ label: 'Map' }] }), /setup doesn’t look right/);
  await assert.rejects(propose(zed, { max_players: 4 }, 'x'.repeat(501)), /at most 500 letters/);
  await assert.rejects(propose(ben, { max_players: 4 }), /isn’t there any more/, 'Ben doesn’t see it');
  await assert.rejects(propose(null, { max_players: 4 }), /permission denied/);
  await assert.rejects(propose(await db.login(), { max_players: 4 }), /Start as a player first/);
  await propose(zed, { max_players: 4 });
  await assert.rejects(propose(zoe, { max_players: 5, play_time: 20 }), /being voted on already/);
  await propose(zoe, { family: 'Hive' });
  assert.deepEqual((await votes(zoe)).map((c) => c.role), ['vote', 'mine'], 'another detail is another vote');
  // Taken back once someone has answered, it counts as turned down.
  await owners('Yan');
  await propose(zed, { roles: ['Queen'] });
  const { id } = await latest();
  await assert.rejects(call(zoe, 'take_back_change', [id]), /over already/);
  await call(zoe, 'vote_change', [id, true]);
  assert.equal(await call(zed, 'take_back_change', [id]), 'withdrawn');
  assert.deepEqual((await votes(zoe)).filter((c) => c.changes.roles), []);
  await assert.rejects(propose(zed, { roles: ['Queen'] }), /turned down less than a month ago/);
  await propose(zed, { roles: ['Queen', 'Ant'] });
  // Emptying things: no players, no roles.
  await db.query('delete from public.game_changes');
  await db.query(`update public.games set roles = '{Queen}' where id = 'g-hive'`);
  await propose(zed, { roles: null, max_players: null });
  await age(8);
  await call(zed, 'settle_changes', []);
  const hive = await game();
  assert.deepEqual([hive.roles, hive.max_players], [[], null]);
});

test('a game that has changed meanwhile isn’t overwritten; a month later it can be tried again', async () => {
  await propose(zed, { max_players: 4 });
  const first = (await latest()).id;
  await db.query(`update public.games set max_players = 3 where id = 'g-hive'`);
  assert.deepEqual(await votes(zoe), [], 'nothing to ask her any more');
  assert.equal(await call(zoe, 'vote_change', [first, true]), 'outdated');
  assert.equal((await game()).max_players, 3);
  assert.deepEqual((await votes(zed)).map((c) => [c.role, c.status]), [['news', 'outdated']]);
  await propose(zed, { max_players: 4 });
  await call(zoe, 'vote_change', [(await latest()).id, false]);
  await assert.rejects(propose(zed, { max_players: 4, play_time: 20 }), /turned down/, 'nor with something added');
  await age(31);
  assert.deepEqual(await votes(zed), [], 'old news');
  assert.equal(await propose(zed, { max_players: 4 }), 1);
  // Live for more than a month: no objecting any more, suggest it instead.
  await call(zoe, 'vote_change', [(await latest()).id, true]);
  await age(31);
  await owners('Yan').then(({ Yan }) => assert.rejects(call(Yan, 'object_change', [first, null]), /can’t object/));
});

test('a week’s silence: the next page anyone loads finds it due; a change that can’t be made doesn’t get stuck', async () => {
  await propose(zed, { max_players: 4 });
  assert.equal((await db.loadAll(zed)).votes_due, false);
  await age(7);
  assert.deepEqual([(await db.loadAll(ben)).votes_due, (await db.loadAll(null)).votes_due], [true, false], 'any player’s, not a visitor’s');
  await assert.rejects(call(null, 'settle_changes', []), /permission denied/);
  assert.equal(await call(ben, 'settle_changes', []), 1);
  assert.equal((await db.loadAll(ben)).votes_due, false);
  assert.deepEqual([(await game()).max_players, (await latest()).status], [4, 'live']);
  assert.deepEqual((await votes(zoe)).map((c) => [c.role, c.yes, c.no, c.can_object]), [['news', 0, 0, true]]);
  assert.deepEqual(await votes(ben), []);
  await propose(zoe, { name: 'Hive Pocket' });
  await db.query(`update public.game_changes set changes = '{"name": ""}' where status = 'voting'`);
  await age(7);
  await call(ben, 'settle_changes', []);
  assert.deepEqual([(await game()).name, (await latest()).status, (await db.loadAll(ben)).votes_due], ['Hive', 'outdated', false]);
});

test('a friend who doesn’t have it can suggest a change too; someone who hasn’t joined is asked through who added them', async () => {
  await call(ben, 'request_friend', [await personId('Zoe')]);
  await call(zoe, 'answer_friend', ['p-ben', true]); // friends: Ben sees her games
  assert.equal(await propose(ben, { max_players: 4 }), 2);
  const { id } = await latest();
  assert.deepEqual(await askedFor(id), ['Zed', 'Zoe']);
  assert.equal((await votes(zoe))[0].name, 'Ben', 'they know each other');
  await call(zoe, 'vote_change', [id, true]);
  await call(zed, 'vote_change', [id, true]);
  assert.deepEqual((await votes(ben)).map((c) => [c.role, c.status]), [['news', 'live']], 'he hears how it ended');
  assert.equal(await propose(ben, { max_players: 5 }, null, 'g-root'), 1);
  assert.deepEqual(await askedFor((await latest()).id), ['Ada'], 'Root is Cleo’s, whom Ada looks after');
});

test('votes are nobody’s to read or write but through the functions', async () => {
  await propose(zed, { max_players: 4 });
  for (const t of ['game_changes', 'game_change_people']) {
    for (const who of [null, zoe, ada]) await assert.rejects(db.as(who, `select * from public.${t}`), /permission denied/);
    await assert.rejects(db.as(zoe, `delete from public.${t}`), /permission denied/);
  }
  for (const f of [`settle_change(1)`, `settle_change(1, true)`, `voters('g-hive')`, `change_game('g-hive', '{"name":"x"}', 'x')`, `start_vote('g-hive', '{}', '{}', null)`]) {
    await assert.rejects(db.as(zoe, `select app_private.${f}`), /permission denied/, f);
  }
});


test('the site’s split: blanks are filled in, the rest goes to a vote, and what belongs together goes together', () => {
  const was = { name: 'Hive', maxPlayers: 2, roles: ['Queen'] };
  assert.deepEqual(splitFacts(was, { ...was, playTime: 20, maxPlayers: 4 }), { missing: { play_time: 20 }, changes: { max_players: 4 }, keep: ['maxPlayers'] });
  assert.deepEqual(splitFacts(was, { ...was, minPlayers: 3, maxPlayers: 4 }).changes, { min_players: 3, max_players: 4 }, 'min 3 alone, with max still 2, would make no sense');
  assert.deepEqual(splitFacts(was, { ...was, coop: true, notes: 'x', color: '#000000', expansions: ['x'] }), { missing: {}, changes: { coop: true }, keep: ['coop'] });
  assert.deepEqual(splitFacts(was, { ...was, roles: [], jokers: undefined, family: '' }), { missing: {}, changes: { roles: null }, keep: ['roles'] });
});

test('while testing, the admin changes a board game without a vote; nobody else does, and only games they can see', async () => {
  const set = (who, sql, id = 'g-hive') => db.as(who, `update public.games set ${sql} where id = $1`, [id]);
  // Hive is Zoe's and Zed's. While they're outside her group she can't see it, or touch it, whichever way.
  const both = [await personId('Zoe'), await personId('Zed')];
  const { rows: members } = await db.query('delete from public.memberships where person_id = any ($1) returning group_id, person_id', [both]);
  assert.equal(await row(ada), undefined);
  assert.equal((await set(ada, 'max_players = 4')).affectedRows, 0);
  await db.as(ada, 'update public.games set play_time = 99').catch(() => {});
  assert.equal((await game()).play_time, null);
  // In it, she sees everything there is, and may change it, also without having the game.
  for (const m of members) await db.query('insert into public.memberships (group_id, person_id) values ($1, $2)', [m.group_id, m.person_id]);
  await propose(zed, { max_players: 3 });
  assert.deepEqual([(await row(ada)).may_change, (await row(zoe)).may_change], [true, false]);
  assert.equal((await set(ada, `max_players = 4, name = 'Hive Pocket', boxes = '[{"id":"x1","name":"Mosquito"}]'`)).affectedRows, 1);
  assert.equal((await set(ada, `boxes = '[]'`)).affectedRows, 1, 'taking things off too');
  assert.deepEqual([(await game()).max_players, (await game()).name], [4, 'Hive Pocket']);
  await assert.rejects(set(zoe, 'max_players = 5'), /takes a vote/);
  // Zed's suggestion was about what it no longer is.
  await call(zoe, 'vote_change', [(await latest()).id, true]);
  assert.deepEqual([(await latest()).status, (await game()).max_players], ['outdated', 4]);
  // Deleting it is no more possible than before, nor making it a card game; and card games are everyone's own.
  assert.equal((await db.as(ada, `delete from public.games where id = 'g-hive'`)).affectedRows, 0);
  await assert.rejects(set(ada, `kind = 'cards'`), /stays what it is/);
  await call(zoe, 'own_game', ['g-cards']);
  await assert.rejects(set(ada, 'decks = 7', 'g-cards'), /your own version/);
  // In Player view it looks the way it does to a player.
  const asPlayer = async () => (await db.value(ada, 'select public.load_all_as_player()')).games.find((g) => g.id === 'g-hive');
  assert.equal(await asPlayer(), undefined, 'not hers, and never played with them');
  await call(ada, 'own_game', ['g-hive']);
  assert.equal((await asPlayer()).may_change, false);
  assert.equal((await row(ada)).may_change, true);
  await adminVotesToo();
  assert.equal((await row(ada)).may_change, false);
  await assert.rejects(set(ada, 'max_players = 2'), /takes a vote/);
});

test('what was there before: notes, expansions and colours move to every copy, and the change log keeps them', async () => {
  const sql = readFileSync(join(REPO, 'supabase/migrations/20261231000017_game_votes.sql'), 'utf8').split('-- What\'s there already\n')[1].split('\n').slice(1).join('\n');
  await db.query(`update public.copies set notes = null, expansions = null, color = null`);
  await db.query(`update public.games set notes = 'Sleeved', expansions = '{Europe}', extra = '{"color":"#123456","weight":2}' where id = 'g-wing'`);
  await db.query(`update public.games set notes = 'Aces low', extra = '{"color":"#654321"}' where id = 'g-cards'`);
  const before = await game('g-wing');
  await db.exec(sql);
  await db.exec(sql); // twice changes nothing more
  const copies = (await db.query(`select notes, expansions, color from public.copies where game_id = 'g-wing'`)).rows;
  assert.deepEqual(copies, [1, 2].map(() => ({ notes: 'Sleeved', expansions: ['Europe'], color: '#123456' })));
  const after = await game('g-wing');
  assert.deepEqual([after.notes, after.expansions, after.extra, after.version], [null, [], { weight: 2 }, before.version]);
  assert.deepEqual([(await game('g-cards')).notes, (await game('g-cards')).extra], ['Aces low', { color: '#654321' }], 'a card game keeps its own');
  const logs = (await db.query(`select ops from public.changes where summary like 'Notes, expansions%'`)).rows;
  assert.equal(logs.length, 1);
  assert.deepEqual(logs[0].ops.find((o) => o.key.id === 'g-wing').before, { notes: 'Sleeved', expansions: ['Europe'], color: '#123456' });
});
