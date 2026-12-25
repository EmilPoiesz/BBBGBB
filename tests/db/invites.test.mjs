// Invites (step 3): create_invite, invite_info, claim_invite, unlink_player.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../helpers/database.mjs';

let db, ada, ben, ids;
beforeEach(async () => {
  db = await createDatabase(); // Ada is the admin; Ben a plain member
  [ada, ben] = [await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  await db.link(ben, 'Ben');
  ids = await db.ids();
});
const invite = (who, person) => db.value(who, 'select public.create_invite($1)', [person]);
const info = (token) => db.value(null, 'select public.invite_info($1)', [token]);
const claim = (who, token) => db.value(who, 'select public.claim_invite($1)', [token]);

test('a member invites a player without a login; only a fingerprint is stored', async () => {
  const { token, expires_at } = await invite(ben, ids.Cleo);
  assert.equal(token.length, 64);
  assert.ok(new Date(expires_at) > new Date(Date.now() + 13 * 86400e3));
  const stored = (await db.query('select token_hash from public.invites')).rows;
  assert.equal(stored.length, 1);
  assert.notEqual(stored[0].token_hash, token);
});

test('the link tells a visitor who it’s for; a made-up one is unknown', async () => {
  const { token } = await invite(ada, ids.Cleo);
  const i = await info(token);
  assert.equal(i.status, 'open');
  assert.equal(i.name, 'Cleo');
  assert.equal(i.invited_by, 'Ada');
  assert.deepEqual(i.groups, ['BBBGBB']);
  assert.equal(i.owns, 2); // Root and Al Cabohne
  assert.equal((await info('made-up')).status, 'unknown');
});

test('who can’t invite', async () => {
  const stranger = await db.login();
  await assert.rejects(invite(stranger, ids.Cleo), /Only people who play with Cleo/);
  await assert.rejects(invite(null, ids.Cleo), /permission denied/);
  await assert.rejects(invite(ada, ids.Ben), /already has a login/);
  await assert.rejects(db.as(ada, 'select count(*) from public.invites'), /permission denied/);
});

test('claiming links the new login to the player, once', async () => {
  const { token } = await invite(ada, ids.Cleo);
  const cleo = await db.login();
  assert.deepEqual(await claim(cleo, token), { person: ids.Cleo, name: 'Cleo' });
  const view = await db.loadAll(cleo);
  assert.equal(view.me.person, ids.Cleo);
  assert.ok(view.copies.length > 0, 'she sees the libraries now');
  assert.equal((await info(token)).status, 'used');
  await assert.rejects(claim(await db.login(), token), /already been used/);
  const log = (await db.query('select summary from public.changes order by id desc limit 1')).rows[0].summary;
  assert.equal(log, 'Cleo claimed their player');
});

test('after claiming, her name and library are hers', async () => {
  const cleo = await db.login();
  await claim(cleo, (await invite(ada, ids.Cleo)).token);
  await assert.rejects(db.applyChanges(ada, [{ table: 'people', op: 'update', key: { id: ids.Cleo }, row: { name: 'X' } }]), /BBBGBB_DENIED/);
  await db.applyChanges(cleo, [{ table: 'people', op: 'update', key: { id: ids.Cleo }, row: { name: 'Cleo B' } }]);
  const copy = (await db.query(`select copy_id from public.copy_owners where person_id = $1 limit 1`, [ids.Cleo])).rows[0].copy_id;
  await assert.rejects(db.applyChanges(ada, [{ table: 'copy_owners', op: 'delete', key: { copy_id: copy, person_id: ids.Cleo } }]), /BBBGBB_DENIED/);
  await assert.rejects(invite(ada, ids.Cleo), /already has a login/);
});

test('a login can be one player only; expired and replaced invites don’t work', async () => {
  await assert.rejects(claim(ada, (await invite(ada, ids.Dev)).token), /already plays as Ada/);
  const first = await invite(ada, ids.Dev);
  const second = await invite(ada, ids.Dev);
  assert.equal((await info(first.token)).status, 'unknown', 'a new invite cancels the old one');
  await db.query(`update public.invites set expires_at = now() - interval '1 day'`);
  assert.equal((await info(second.token)).status, 'expired');
  await assert.rejects(claim(await db.login(), second.token), /expired/);
});

test('unlinking: the player themselves or an admin', async () => {
  const cleo = await db.login();
  await claim(cleo, (await invite(ada, ids.Cleo)).token);
  await assert.rejects(db.value(ben, 'select public.unlink_player($1)', [ids.Cleo]), /Only the player themselves or a group admin/);
  await db.value(ada, 'select public.unlink_player($1)', [ids.Cleo]);
  assert.equal((await db.loadAll(null)).people.find((p) => p.name === 'Cleo').claimed, false);
  await db.value(ben, 'select public.unlink_player($1)', [ids.Ben]); // himself
  assert.equal((await db.loadAll(null)).people.find((p) => p.name === 'Ben').claimed, false);
});
