// Who may read and change what: the row-level security rules in supabase/migrations.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../helpers/database.mjs';

let db, ada, ben, stranger, ids;
before(async () => {
  db = await createDatabase(); // Ada is the group's admin
  [ada, ben, stranger] = [await db.login(), await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
  ids = await db.ids();
});
const count = (who, table) => db.value(who, `select count(*)::int from public.${table}`);
const record = (who, id, extra = '') =>
  db.as(who, `insert into public.plays (id, group_id, game_id, date${extra ? ', recorded_by' : ''}) values ($1, 'grp-bbbgbb', 'g-azul', '2026-12-26'${extra})`, [id]);

test('visitors read nothing at all', async () => {
  for (const table of ['people', 'groups', 'memberships', 'tournaments', 'roster', 'games', 'copies', 'copy_owners', 'scenario_groups',
    'plays', 'play_tournaments', 'results']) {
    assert.equal(await count(null, table), 0, table);
  }
});

test('visitors can’t change anything', async () => {
  await assert.rejects(record(null, 'r-visitor'), /permission denied/);
  await assert.rejects(db.as(null, `update public.people set name = 'X' where name = 'Cleo'`), /permission denied/);
});

test('members see the libraries of the people they play with', async () => {
  assert.equal(await count(ben, 'copies'), 9, 'eight games and an expansion');
});

test('a member records a game; it’s marked as theirs', async () => {
  await record(ben, 'r-ben');
  assert.equal((await db.query(`select recorded_by = $1 as mine from public.plays where id = 'r-ben'`, [ben])).rows[0].mine, true);
});

test('someone else’s recorded game: only the recorder and admins change it', async () => {
  await record(ada, 'r-ada');
  assert.equal((await db.as(ben, `update public.plays set notes = 'x' where id = 'r-ada'`)).affectedRows, 0);
  assert.equal((await db.as(ben, `delete from public.plays where id = 'r-ada'`)).affectedRows, 0);
  assert.equal((await db.as(ada, `update public.plays set notes = 'fine' where id = 'r-ben'`)).affectedRows, 1, 'admin edits Ben’s');
  // Imported games have no recorder: admins only.
  assert.equal((await db.as(ben, `update public.plays set notes = 'x' where id = 'r-1'`)).affectedRows, 0);
  assert.equal((await db.as(ada, `update public.plays set notes = 'x' where id = 'r-1'`)).affectedRows, 1);
});

test('nobody claims a player by editing account_id', async () => {
  await assert.rejects(db.as(ada, `update public.people set account_id = $1 where name = 'Cleo'`, [stranger]), /permission denied/);
});

test('players without a login are looked after by the people they play with; claimed players by themselves', async () => {
  assert.equal((await db.as(ben, `update public.people set name = name where name = 'Cleo'`)).affectedRows, 1);
  assert.equal((await db.as(ben, `update public.people set name = 'Adaa' where name = 'Ada'`)).affectedRows, 0);
  assert.equal((await db.as(ben, `update public.people set name = name where name = 'Ben'`)).affectedRows, 1);
});

test('only admins change roles; members can’t make themselves admin', async () => {
  assert.equal((await db.as(ben, `update public.memberships set role = 'admin' where person_id = $1`, [ids.Ben])).affectedRows, 0);
});

test('a stranger (signed in, not a player) reads nothing and changes nothing', async () => {
  assert.equal(await count(stranger, 'plays'), 0);
  assert.equal(await count(stranger, 'people'), 0);
  assert.equal(await count(stranger, 'copies'), 0);
  await assert.rejects(record(stranger, 'r-x', `, '${stranger}'`), /row-level security/);
  await assert.rejects(db.as(stranger, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', $1)`, [ids.Cleo]), /row-level security/);
});

test('a group marked as public no longer opens it to visitors', async () => {
  await db.query(`update public.groups set public_results = true`);
  assert.equal(await count(null, 'plays'), 0);
  assert.equal(await count(null, 'people'), 0);
  assert.equal(await count(ben, 'plays') > 0, true);
  await db.query(`update public.groups set public_results = false`);
});

test('load_all tells who you are, without login ids', async () => {
  const visitor = await db.loadAll(null);
  assert.deepEqual(visitor.me, { person: null, signed_in: false });
  const mine = await db.loadAll(ada);
  assert.equal(mine.me.person, ids.Ada);
  assert.equal(mine.people.find((p) => p.name === 'Ada').claimed, true);
  assert.equal('account_id' in mine.people[0], false);
});

test('finishing or reopening a tournament: whoever started it, or an admin; who started it never changes', async () => {
  const finish = (who, id, open = false) => db.as(who, `update public.tournaments set open = $2 where id = $1`, [id, open]);
  await db.as(ben, `insert into public.tournaments (id, group_id, name) values ('t-bens', 'grp-bbbgbb', 'Ben’s night')`);
  const started = async (who) => (await db.loadAll(who)).tournaments.filter((t) => t.started_by_me).map((t) => t.id);
  assert.deepEqual(await started(ben), ['t-bens']);
  await assert.rejects(finish(ben, 't-weekend'), /Only whoever started Weekend, or an admin, can finish it\./);
  await finish(ben, 't-bens'); // his own
  await finish(ben, 't-bens', true); // and reopen it
  await finish(ada, 't-bens'); // the admin can too
  await assert.rejects(finish(ben, 't-bens', true).then(() => finish(ben, 't-old', true)), /can reopen it/);
  await db.as(ben, `update public.tournaments set name = 'Renamed', created_by = null where id = 't-bens'`);
  assert.deepEqual(await started(ben), ['t-bens'], 'renaming is fine; who started it stays');
  await db.query(`update public.tournaments set open = true where id = 't-weekend'`); // no login (the SQL Editor): allowed
});

test('the tournaments from before count as started by the group’s admin', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { REPO } = await import('../helpers/database.mjs');
  await db.exec(readFileSync(join(REPO, 'supabase/migrations/20261231000004_tournament_finish.sql'), 'utf8').split('-- Running ↔ finished')[0]);
  const started = (await db.loadAll(ada)).tournaments.filter((t) => t.started_by_me).map((t) => t.id).sort();
  assert.deepEqual(started.filter((id) => ['s-season', 't-old', 't-weekend'].includes(id)), ['s-season', 't-old', 't-weekend']);
});

test('sharing a copy: someone who has joined confirms they co-own it; once on it, only they take themselves off', async () => {
  await db.as(ben, `insert into public.copies (id, game_id) values ('cp-share', 'g-pairs')`);
  await db.as(ben, `insert into public.copy_owners (copy_id, person_id) values ('cp-share', $1)`, [ids.Ben]);
  await assert.rejects(db.as(ben, `insert into public.copy_owners (copy_id, person_id) values ('cp-share', $1)`, [ids.Ada]), /row-level security/, 'not straight onto it: she’s joined');
  assert.equal(await db.value(ben, 'select public.invite_coowner($1, $2)', ['cp-share', ids.Ada]), 'asked');
  const req = (await db.loadAll(ada)).requests.find((r) => r.kind === 'coown');
  assert.equal(await db.value(ada, 'select public.answer_request($1, true)', [req.id]), 'coowned');
  const owners = async () => (await db.query(`select person_id from public.copy_owners where copy_id = 'cp-share' order by person_id`)).rows.map((r) => r.person_id);
  assert.deepEqual(await owners(), [ids.Ada, ids.Ben].sort(), 'one box, shared with Ada, once she said yes');
  assert.equal((await db.as(ben, `delete from public.copy_owners where copy_id = 'cp-share' and person_id = $1`, [ids.Ada])).affectedRows, 0, 'Ben can’t take her off');
  assert.equal((await db.as(ada, `delete from public.copy_owners where copy_id = 'cp-share' and person_id = $1`, [ids.Ada])).affectedRows, 1, 'she can');
  const zed = await db.login();
  const { person: z } = await db.value(zed, 'select public.start_player($1)', ['Zed']);
  await assert.rejects(db.value(ben, 'select public.invite_coowner($1, $2)', ['cp-share', z]), /someone you play with/, 'not someone he doesn’t play with');
  await db.as(ada, `insert into public.copies (id, game_id) values ('cp-adas', 'g-root')`);
  await db.as(ada, `insert into public.copy_owners (copy_id, person_id) values ('cp-adas', $1)`, [ids.Ada]);
  await assert.rejects(db.as(ben, `insert into public.copy_owners (copy_id, person_id) values ('cp-adas', $1)`, [ids.Ben]), /row-level security/, 'nobody puts themselves on someone else’s box');
  await assert.rejects(db.value(ben, 'select public.invite_coowner($1, $2)', ['cp-adas', ids.Ada]), /That copy isn’t yours/);
});

test('games recorded before the move count as recorded by the group’s admin: theirs to edit, versions unchanged', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { REPO } = await import('../helpers/database.mjs');
  const versions = async () => (await db.query(`select id, version from public.plays where id like 'r-_' order by id`)).rows;
  const before = await versions();
  await db.exec(readFileSync(join(REPO, 'supabase/migrations/20261231000008_imported_plays.sql'), 'utf8'));
  assert.deepEqual(await versions(), before, 'no new versions');
  const mine = (await db.loadAll(ada)).plays.filter((p) => /^r-\d$/.test(p.id)).map((p) => p.recorded_by_person);
  assert.equal(mine.every((p) => p === ids.Ada), true, 'recorded by Ada, the admin');
  assert.equal(await db.value(ada, `select app_private.can_edit_play('r-1')`), true);
  assert.equal(await db.value(ben, `select app_private.can_edit_play('r-1')`), false, 'still not Ben’s');
  await db.as(ada, `update public.plays set notes = 'x', recorded_by = null where id = 'r-1'`);
  assert.equal((await db.loadAll(ada)).plays.find((p) => p.id === 'r-1').recorded_by_person, ids.Ada, 'and it doesn’t change again');
});
