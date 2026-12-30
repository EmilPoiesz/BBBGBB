// Expansions: a game knows them and what each adds, the same for everyone; which ones you own is on your copy
// (supabase/migrations/20261231000021_expansion_boxes.sql).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase, REPO } from '../helpers/database.mjs';
import { changesFor, documentFromRows, splitFacts } from '../../js/dbshape.js';

const RIVER = { id: 'xr', name: 'Riverfolk', roles: ['Lizard Cult'] };
const UNDER = { id: 'xu', name: 'Underworld', setup: { Map: ['Lake'] } };
let db, ada, zoe, zed;
beforeEach(async () => {
  db = await createDatabase();
  [ada, zoe, zed] = [await db.login(), await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  for (const [login, name] of [[zoe, 'Zoe'], [zed, 'Zed']]) await call(login, 'start_player', [name]);
  await db.as(zoe, `insert into public.games (id, name, roles, role_label, setup, boxes) values ('g-r', 'Woods', '{Cats,Lizard Cult}', 'Faction',
    '[{"label":"Map","options":["Autumn","Lake"]}]', $1)`, [JSON.stringify([RIVER, UNDER])]);
  await call(zoe, 'own_game', ['g-r']);
  await call(zed, 'own_game', ['g-r']);
  await db.query(`update public.copies set expansions = '{Riverfolk,Underworld}' where game_id = 'g-r'`);
});
const call = (who, fn, args) => db.value(who, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')})`, args);
const game = async () => (await db.query(`select * from public.games where id = 'g-r'`)).rows[0];
const copies = async () => (await db.query(`select expansions from public.copies where game_id = 'g-r' order by created_at, id`)).rows.map((r) => r.expansions);
const set = (who, values) => {
  const cols = Object.keys(values);
  return db.as(who, `update public.games set ${cols.map((c, i) => `${c} = $${i + 1}`).join(', ')} where id = 'g-r'`, cols.map((c) => (c === 'roles' ? values[c] : JSON.stringify(values[c]))));
};
const MAPS = (...options) => [{ label: 'Map', options }];

test('with others: another expansion, its picture and what else it adds is filled in straight away; the rest takes a vote', async () => {
  const pic = 'data:image/png;base64,AA';
  // Homeland, with a new faction and map; a picture for Riverfolk; and who else comes in Underworld.
  const home = { id: 'xh', name: 'Homeland', roles: ['Frogs'], setup: { Map: ['Marsh'] }, players: 6 };
  await set(zed, { boxes: [{ ...RIVER, image: pic }, { ...UNDER, roles: ['Moles'] }, home], roles: ['Cats', 'Lizard Cult', 'Frogs', 'Moles'], setup: MAPS('Autumn', 'Lake', 'Marsh') });
  const now = await game();
  assert.deepEqual([now.boxes.map((b) => b.name), now.roles, now.setup], [['Riverfolk', 'Underworld', 'Homeland'], ['Cats', 'Lizard Cult', 'Frogs', 'Moles'], MAPS('Autumn', 'Lake', 'Marsh')]);
  const [river, under] = now.boxes;
  for (const [what, values] of Object.entries({
    'another picture': { boxes: [{ ...river, image: `${pic}BB` }, under, home] },
    'a new name': { boxes: [{ ...river, name: 'River' }, under, home] },
    'one off the list': { boxes: [river, home] },
    'not in this box after all': { boxes: [{ ...river, roles: [] }, under, home] },
    'fewer players': { boxes: [river, under, { ...home, players: 5 }] },
    'a faction in no expansion': { roles: [...now.roles, 'Bears'] },
    'a map in no expansion': { setup: MAPS('Autumn', 'Lake', 'Marsh', 'Desert') },
    'a choice in no expansion': { setup: [...now.setup, { label: 'Deck', options: ['Exiles'] }] },
    'a faction gone': { roles: ['Cats', 'Lizard Cult', 'Frogs'], boxes: [river, under, home] },
  })) {
    await assert.rejects(set(zed, values), /takes a vote/, what);
  }
  assert.deepEqual(await game(), now, 'nothing changed');
  // Another order takes nothing away.
  await set(zed, { boxes: [home, river, under] });
  assert.deepEqual((await game()).boxes, [home, river, under]);
});

test('a vote: renaming an expansion renames it on every copy, and taking one off the list takes it off them', async () => {
  const propose = (boxes) => call(zed, 'propose_change', ['g-r', JSON.stringify({ boxes }), null]);
  assert.equal(await propose([{ ...RIVER, name: 'The Riverfolk' }, UNDER]), 1);
  assert.deepEqual(await copies(), [['Riverfolk', 'Underworld'], ['Riverfolk', 'Underworld']], 'not yet');
  const { id } = (await db.query('select id from public.game_changes order by id desc limit 1')).rows[0];
  assert.equal(await call(zoe, 'vote_change', [id, true]), 'live');
  assert.deepEqual((await game()).boxes[0].name, 'The Riverfolk');
  assert.deepEqual(await copies(), [['The Riverfolk', 'Underworld'], ['The Riverfolk', 'Underworld']]);
  for (const boxes of [[{ id: 'x1', name: 'A' }, { id: 'x2', name: 'a' }], [{ id: 'x1', name: '' }], [{ id: 'x1', name: 'A', image: 'javascript:1' }], 'x']) {
    await assert.rejects(propose(boxes), /don’t look right/);
  }
  // Zoe is the only one left with it: she just changes it.
  await call(zed, 'leave_copy', ['g-r']);
  await set(zoe, { boxes: [UNDER] });
  assert.deepEqual(await copies(), [['Underworld']]);
});

test('a list that isn’t one, or an odd expansion, isn’t saved; card games have none to vote on', async () => {
  const bad = [
    {}, [1], [{ name: 'No id' }], [{ id: 'x1' }], [RIVER, { ...UNDER, id: RIVER.id }], [{ ...RIVER, roles: 'Cats' }], [{ ...RIVER, roles: [1] }],
    [{ ...RIVER, setup: ['Lake'] }], [{ ...RIVER, setup: { Map: 'Lake' } }], [{ ...RIVER, players: 0 }], [{ ...RIVER, players: '6' }], [{ ...RIVER, more: 1 }], [{ ...RIVER, image: null }],
  ];
  for (const boxes of bad) assert.equal((await db.query('select app_private.boxes_ok($1::jsonb) ok', [JSON.stringify(boxes)])).rows[0].ok, false, JSON.stringify(boxes));
  assert.equal((await db.query('select app_private.boxes_ok($1::jsonb) ok', [JSON.stringify([RIVER, { ...UNDER, players: 6, image: 'https://x.test/a.jpg', credit: 'Someone' }])])).rows[0].ok, true);
  assert.equal((await db.query(`select 'boxes' = any (app_private.game_facts('cards')) c, 'boxes' = any (app_private.game_facts('board')) b`)).rows.map((r) => `${r.c} ${r.b}`)[0], 'false true');
});

test('the site agrees on what only adds, and what takes a vote', () => {
  const was = { name: 'Woods', roles: ['Cats', 'Lizard Cult'], setup: MAPS('Autumn', 'Lake'), boxes: [RIVER, UNDER] };
  const split = (now) => {
    const { missing, changes } = splitFacts(was, { ...was, ...now });
    return [Object.keys(missing).sort(), Object.keys(changes).sort()];
  };
  const home = { id: 'xh', name: 'Homeland', roles: ['Frogs'], setup: { Map: ['Marsh'] } };
  assert.deepEqual(split({ boxes: [RIVER, UNDER, home], roles: [...was.roles, 'Frogs'], setup: MAPS('Autumn', 'Lake', 'Marsh') }), [['boxes', 'roles', 'setup'], []]);
  assert.deepEqual(split({ boxes: [{ ...RIVER, image: 'data:image/png;base64,AA', roles: ['Lizard Cult', 'Cats'] }, UNDER] }), [['boxes'], []], 'what was the game’s own comes in a box');
  assert.deepEqual(split({ boxes: [{ ...RIVER, name: 'River' }, UNDER] }), [[], ['boxes']]);
  assert.deepEqual(split({ boxes: [{ id: 'xr', name: 'Riverfolk' }, UNDER] }), [[], ['boxes']]);
  assert.deepEqual(split({ roles: [...was.roles, 'Bears'] }), [[], ['roles']], 'in no expansion: a change to the game');
  assert.deepEqual(split({ roles: ['Cats', 'Lizards', 'Frogs'], boxes: [{ ...RIVER, roles: ['Lizards'] }, UNDER, home] }), [[], ['boxes', 'roles']], 'they go together');
  assert.deepEqual(split({ roles: [], roleLabel: 'Bug' }), [[], ['roleLabel', 'roles'].map((k) => (k === 'roles' ? 'roles' : 'role_label')).sort()]);
});

test('saved and loaded as the site does, and with the data file both ways', async () => {
  const loaded = await db.loadAll(zoe);
  const doc = documentFromRows(loaded);
  const woods = doc.library.find((g) => g.id === 'g-r');
  assert.deepEqual(woods.boxes, [RIVER, UNDER]);
  assert.equal('boxes' in doc.library.find((g) => g.id !== 'g-r'), false, 'none: not mentioned');
  woods.boxes = [...woods.boxes, { id: 'xm', name: 'Marauder' }];
  const ops = changesFor(loaded, doc, { groupId: 'grp-bbbgbb', newId: (p) => `${p}-new` });
  assert.deepEqual(ops.map((o) => [o.table, Object.keys(o.row)]), [['games', ['boxes']]]);
  await db.applyChanges(zoe, ops);
  assert.deepEqual((await game()).boxes.map((b) => b.name), ['Riverfolk', 'Underworld', 'Marauder']);
});

test('what people had noted on their copies becomes the game’s list: one of each, written one way; versions stay', async () => {
  const sql = readFileSync(join(REPO, 'supabase/migrations/20261231000021_expansion_boxes.sql'), 'utf8').split('-- What people have noted on their copies so far')[1].split('\n').slice(2).join('\n').replace(/\ncommit;\s*$/, '');
  await db.query(`update public.games set boxes = '[]'`);
  await db.query(`update public.copies set expansions = null`);
  const [first, second] = (await db.query(`select id from public.copies where game_id = 'g-r' order by created_at, id`)).rows.map((r) => r.id);
  await db.query(`update public.copies set expansions = '{Riverfolk,Underworld}' where id = $1`, [first]);
  await db.query(`update public.copies set expansions = '{Homeland,riverfolk}' where id = $1`, [second]);
  const before = await game();
  await db.exec(sql);
  const after = await game();
  assert.deepEqual(after.boxes.map((b) => b.name), ['Riverfolk', 'Underworld', 'Homeland']);
  assert.equal(new Set(after.boxes.map((b) => b.id)).size, 3);
  assert.equal(after.version, before.version);
  assert.deepEqual((await copies()).sort(), [['Homeland', 'Riverfolk'], ['Riverfolk', 'Underworld']]);
  await db.exec(sql);
  assert.deepEqual(await game(), after, 'twice changes nothing more');
});
