// Expansions: a game knows them and what each adds, the same for everyone (supabase/migrations/20261231000021_expansion_boxes.sql).
// Which ones you have, each a copy of its own: own-expansions.test.mjs.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase, REPO } from '../helpers/database.mjs';
import { changesFor, documentFromRows, splitFacts, withBoxCopies } from '../../js/dbshape.js';

const RIVER = { id: 'xr', name: 'Riverfolk', roles: ['Lizard Cult'] };
const UNDER = { id: 'xu', name: 'Underworld', setup: { Map: ['Lake'] } };
let db, ada, zoe, zed, people;
beforeEach(async () => {
  db = await createDatabase();
  [ada, zoe, zed] = [await db.login(), await db.login(), await db.login()];
  await db.link(ada, 'Ada');
  for (const [login, name] of [[zoe, 'Zoe'], [zed, 'Zed']]) await call(login, 'start_player', [name]);
  await db.as(zoe, `insert into public.games (id, name, roles, role_label, setup, boxes) values ('g-r', 'Woods', '{Cats,Lizard Cult}', 'Faction',
    '[{"label":"Map","options":["Autumn","Lake"]}]', $1)`, [JSON.stringify([RIVER, UNDER])]);
  await call(zoe, 'own_game', ['g-r']);
  await call(zed, 'own_game', ['g-r']);
  people = await db.ids();
  for (const name of ['Zoe', 'Zed']) await db.giveBoxes(people[name], 'g-r', ['Riverfolk', 'Underworld']);
});
const call = (who, fn, args) => db.value(who, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')})`, args);
const game = async () => (await db.query(`select * from public.games where id = 'g-r'`)).rows[0];
const theirs = async () => [await db.boxesOf(people.Zoe, 'g-r'), await db.boxesOf(people.Zed, 'g-r')];
const set = (who, values) => {
  const cols = Object.keys(values);
  return db.as(who, `update public.games set ${cols.map((c, i) => `${c} = $${i + 1}`).join(', ')} where id = 'g-r'`, cols.map((c) => (c === 'roles' ? values[c] : JSON.stringify(values[c]))));
};
const MAPS = (...options) => [{ label: 'Map', options }];

test('with others: another expansion, and what else it adds is filled in straight away; the rest takes a vote', async () => {
  // Homeland, with a new faction and map; and who else comes in Underworld.
  const home = { id: 'xh', name: 'Homeland', roles: ['Frogs'], setup: { Map: ['Marsh'] }, players: 6 };
  await set(zed, { boxes: [RIVER, { ...UNDER, roles: ['Moles'] }, home], roles: ['Cats', 'Lizard Cult', 'Frogs', 'Moles'], setup: MAPS('Autumn', 'Lake', 'Marsh') });
  const now = await game();
  assert.deepEqual([now.boxes.map((b) => b.name), now.roles, now.setup], [['Riverfolk', 'Underworld', 'Homeland'], ['Cats', 'Lizard Cult', 'Frogs', 'Moles'], MAPS('Autumn', 'Lake', 'Marsh')]);
  const [river, under] = now.boxes;
  for (const [what, values] of Object.entries({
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
  // What type one is: filled in; then another type, or none, takes a vote.
  await set(zed, { boxes: [river, { ...under, type: 'Extras' }, home] });
  for (const other of [{ ...under, type: 'Decks' }, under]) await assert.rejects(set(zed, { boxes: [river, other, home] }), /takes a vote/);
  await db.query(`update public.games set boxes = $1 where id = 'g-r'`, [JSON.stringify(now.boxes)]);
  // More than one per game: filled in; back to one takes a vote.
  await set(zed, { setup: [{ ...now.setup[0], several: true }] });
  await assert.rejects(set(zed, { setup: now.setup }), /takes a vote/);
  // One that goes with a role: an expansion adds to it; who picks it, or how many, takes a vote.
  const who = { ...now.setup[0], several: true, for: 'Vagabond', pick: 1 };
  await db.query(`update public.games set setup = $1 where id = 'g-r'`, [JSON.stringify([who])]);
  await assert.rejects(set(zed, { setup: [{ ...who, pick: 3 }] }), /takes a vote/);
  await assert.rejects(set(zed, { setup: [{ ...who, for: 'Eyrie' }] }), /takes a vote/);
  await db.query(`update public.games set setup = $1 where id = 'g-r'`, [JSON.stringify([{ ...now.setup[0], several: true }])]);
  // Another order takes nothing away.
  await set(zed, { boxes: [home, river, under] });
  assert.deepEqual((await game()).boxes, [home, river, under]);
});

test('a vote: an expansion by another name is still the one people have; taken off the list they don’t see theirs, until it’s back', async () => {
  const propose = (boxes) => call(zed, 'propose_change', ['g-r', JSON.stringify({ boxes }), null]);
  assert.equal(await propose([{ ...RIVER, name: 'The Riverfolk' }, UNDER]), 1);
  assert.deepEqual(await theirs(), [['Riverfolk', 'Underworld'], ['Riverfolk', 'Underworld']], 'not yet');
  const { id } = (await db.query('select id from public.game_changes order by id desc limit 1')).rows[0];
  assert.equal(await call(zoe, 'vote_change', [id, true]), 'live');
  assert.deepEqual((await game()).boxes[0].name, 'The Riverfolk');
  assert.deepEqual(await theirs(), [['The Riverfolk', 'Underworld'], ['The Riverfolk', 'Underworld']]);
  for (const boxes of [[{ id: 'x1', name: 'A' }, { id: 'x2', name: 'a' }], [{ id: 'x1', name: '' }], [{ id: 'x1', name: 'A', type: '' }], 'x']) {
    await assert.rejects(propose(boxes), /don’t look right/);
  }
  // Zoe is the only one left with it: she just changes it.
  await call(zed, 'leave_copy', ['g-r']);
  const hers = async () => documentFromRows(withBoxCopies(await db.loadAll(zoe))).library.find((g) => g.id === 'g-r').boxCopies.map((c) => c.box).sort();
  await set(zoe, { boxes: [UNDER] });
  assert.deepEqual([await theirs(), await hers()], [[['Underworld'], []], ['xu']]);
  await set(zoe, { boxes: [UNDER, RIVER] });
  assert.deepEqual([await theirs(), await hers()], [[['Underworld', 'Riverfolk'], []], ['xr', 'xu']], 'a change undone: nothing was lost');
});

test('a list that isn’t one, or an odd expansion, isn’t saved; card games have none to vote on', async () => {
  const bad = [
    {}, [1], [{ name: 'No id' }], [{ id: 'x1' }], [RIVER, { ...UNDER, id: RIVER.id }], [{ ...RIVER, roles: 'Cats' }], [{ ...RIVER, roles: [1] }],
    [{ ...RIVER, setup: ['Lake'] }], [{ ...RIVER, setup: { Map: 'Lake' } }], [{ ...RIVER, players: 0 }], [{ ...RIVER, players: '6' }], [{ ...RIVER, more: 1 }], [{ ...RIVER, type: '' }], [{ ...RIVER, type: 2 }], [{ ...RIVER, type: 'x'.repeat(31) }], [{ ...RIVER, image: null }],
  ];
  for (const boxes of bad) assert.equal((await db.query('select app_private.boxes_ok($1::jsonb) ok', [JSON.stringify(boxes)])).rows[0].ok, false, JSON.stringify(boxes));
  assert.equal((await db.query('select app_private.boxes_ok($1::jsonb) ok', [JSON.stringify([RIVER, { ...UNDER, type: 'Decks', players: 6, image: 'https://x.test/a.jpg', credit: 'Someone' }])])).rows[0].ok, true);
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
  assert.deepEqual(split({ boxes: [{ ...RIVER, roles: ['Lizard Cult', 'Cats'] }, UNDER] }), [['boxes'], []], 'what was the game’s own comes in a box');
  assert.deepEqual(split({ boxes: [{ ...RIVER, name: 'River' }, UNDER] }), [[], ['boxes']]);
  assert.deepEqual(split({ boxes: [{ ...RIVER, type: 'Decks' }, UNDER] }), [['boxes'], []], 'a type is filled in');
  was.boxes = [{ ...RIVER, type: 'Decks' }, UNDER];
  assert.deepEqual([split({ boxes: [{ ...RIVER, type: 'Extras' }, UNDER] }), split({ boxes: [RIVER, UNDER] })], [[[], ['boxes']], [[], ['boxes']]], 'then changed, or taken off');
  was.boxes = [RIVER, UNDER];
  const many = [{ ...was.setup[0], several: true }];
  assert.deepEqual(split({ setup: many }), [['setup'], []], 'more than one per game');
  assert.deepEqual(Object.keys(splitFacts({ ...was, setup: many }, was).changes), ['setup']);
  const who = [{ ...was.setup[0], for: 'Vagabond', pick: 1 }];
  for (const other of [{ pick: 3 }, { for: 'Eyrie' }]) assert.deepEqual(Object.keys(splitFacts({ ...was, setup: who }, { ...was, setup: [{ ...who[0], ...other }] }).changes), ['setup']);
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
  await db.query('delete from public.copies where box is not null');
  const [first, second] = (await db.query(`select id from public.copies where game_id = 'g-r' order by created_at, id`)).rows.map((r) => r.id);
  await db.query(`update public.copies set expansions = '{Riverfolk,Underworld}' where id = $1`, [first]);
  await db.query(`update public.copies set expansions = '{Homeland,riverfolk}' where id = $1`, [second]);
  const before = await game();
  await db.exec(sql);
  const after = await game();
  assert.deepEqual(after.boxes.map((b) => b.name), ['Riverfolk', 'Underworld', 'Homeland']);
  assert.equal(new Set(after.boxes.map((b) => b.id)).size, 3);
  assert.equal(after.version, before.version);
  const noted = (await db.query(`select expansions from public.copies where game_id = 'g-r'`)).rows.map((r) => r.expansions);
  assert.deepEqual(noted.sort(), [['Homeland', 'Riverfolk'], ['Riverfolk', 'Underworld']]);
  await db.exec(sql);
  assert.deepEqual(await game(), after, 'twice changes nothing more');
});

/** supabase/extras/root_expansions.sql: Root filled in. */
const ROOT_SQL = readFileSync(join(REPO, 'supabase/extras/root_expansions.sql'), 'utf8');
const rootNow = async () => (await db.query(`select * from public.games where name = 'Root'`)).rows[0];
const summary = (g) => g.boxes.map((b) => [b.type ?? '', b.name, ...(b.roles ?? []), ...Object.values(b.setup ?? {}).flat()].join('|'));

const LANDMARKS = { label: 'Landmarks', several: true, options: ['Ferry', 'Tower', 'Foxburrow', 'Mousehold', 'Rabbittown', 'Black Market', 'Lost City', 'Legendary Forge', 'Elder Treetop'] };
const CHARACTER = { label: 'Character', for: 'Vagabond', pick: 1, options: ['Thief', 'Tinker', 'Ranger', 'Arbiter', 'Scoundrel', 'Vagrant', 'Jailor', 'Gladiator', 'Cheat', 'Ronin', 'Adventurer', 'Harrier'] };
const CAPTAINS = { label: 'Captains', for: 'Knaves of the Deepwood', pick: 3, options: ['Jailor', 'Gladiator', 'Cheat', 'Thief', 'Tinker', 'Ranger', 'Arbiter', 'Scoundrel', 'Vagrant', 'Ronin', 'Adventurer', 'Harrier'] };
const HIRELINGS = {
  label: 'Hirelings',
  several: true,
  options: ['Forest Patrol', 'Last Dynasty', 'Spring Uprising', 'The Exile', 'Flame Bearers', 'Vault Keepers', 'Popular Band', 'Riverfolk Flotilla', 'Warm Sun Prophets', 'Highway Bandits',
    'Sunward Expedition', 'Corvid Spies', 'Furious Protector', 'River Roamers', 'Sunny Advocates', 'Prosperous Farmers'],
};
/** The other ways to win. */
const WAYS = [
  { label: 'Dominance', options: ['Mouse', 'Rabbit', 'Fox', 'Bird', 'Frog'], win: {} },
  { label: 'Coalition', options: [], win: { shares: true } },
];
const APART = { label: 'Not together', options: ['Vagabond', 'Knaves of the Deepwood'], apart: true };
/** The restrictions: from how many players those two are, and who can go for them; dominance takes your points; the frogs' dominance requires
 * the frogs; not those two; nor a hireling and the faction it's from. */
const from = (way, n) => ({ label: 'From', options: [way], from: n, of: [way] });
const noPoints = (way) => ({ ...APART, options: [way, 'Most points'], of: [way, 'Most points'] });
const NOT_THEM = { ...APART, options: ['Dominance', 'Vagabond'], of: ['Dominance', ''] };
const FROG = { label: 'Requires', options: ['Frog', 'Lilypad Diaspora'], needs: true, of: ['Dominance', ''] };
const JUST_THEM = { ...FROG, options: ['Coalition', 'Vagabond'], of: ['Coalition', ''] };
const RESTRICTIONS = [from('Dominance', 3), noPoints('Dominance'), NOT_THEM, FROG, from('Coalition', 4), JUST_THEM, APART, ...[
  ['Forest Patrol', 'Marquise de Cat'], ['Last Dynasty', 'Eyrie Dynasties'], ['Spring Uprising', 'Woodland Alliance'], ['The Exile', 'Vagabond'], ['The Exile', 'Knaves of the Deepwood'],
  ['Flame Bearers', 'Lord of the Hundreds'], ['Vault Keepers', 'Keepers in Iron'], ['Riverfolk Flotilla', 'Riverfolk Company'], ['Warm Sun Prophets', 'Lizard Cult'],
  ['Sunward Expedition', 'Underground Duchy'], ['Corvid Spies', 'Corvid Conspiracy'], ['River Roamers', 'Lilypad Diaspora'], ['Sunny Advocates', 'Twilight Council'],
].map((options) => ({ ...APART, options, of: ['Hirelings', ''] }))];
test('Root’s expansions: the script fills in what’s missing, keeps what’s there, and twice changes nothing more', async () => {
  const pic = 'https://x.test/homeland.jpg';
  await db.query(
    `update public.games set role_label = 'Faction', roles = '{Marquise de Cat,Eyrie Dynasties,Vagabond,Lizard Cult,Lord of the Hundreds}',
     setup = '[{"label":"Deck","options":["Standard","Squires and Diciples"]},{"label":"Map","options":["Autumn","Marsh"]}]', boxes = $1 where name = 'Root'`,
    [JSON.stringify([{ id: 'x4', name: 'Maurauder' }, { id: 'x1', name: 'Homeland', image: pic, setup: { Map: ['Marsh'] } }, { id: 'x9', name: 'Our own box', type: 'House rules' }])]
  );
  const { rows: copiesBefore } = await db.query('select * from public.copies order by id');
  const { rows: playsBefore } = await db.query('select * from public.plays order by id');
  await db.exec(ROOT_SQL);
  const g = await rootNow();
  assert.deepEqual(summary(g), [
    '|Maurauder|Lord of the Hundreds|Keepers in Iron|Forest Patrol|Last Dynasty|Spring Uprising|The Exile',
    '|Homeland|Lilypad Diaspora|Twilight Council|Knaves of the Deepwood|Marsh|Gorge|Jailor|Gladiator|Cheat|Thief|Tinker|Ranger|Arbiter|Scoundrel|Vagrant|Ronin|Adventurer|Harrier|Jailor|Gladiator|Cheat|Frog|Foxburrow|Mousehold|Rabbittown',
    '|Riverfolk|Riverfolk Company|Lizard Cult|Arbiter|Scoundrel|Vagrant',
    '|Underworld|Underground Duchy|Corvid Conspiracy|Lake|Mountain|Ferry|Tower',
    'Decks|Exiles & Partisans|Exiles & Partisans',
    'Decks|Squires & Disciples|Squires and Diciples',
    'Hirelings|Marauder Hirelings & Hireling Box|Flame Bearers|Vault Keepers|Popular Band',
    'Hirelings|Riverfolk Hirelings|Riverfolk Flotilla|Warm Sun Prophets|Highway Bandits',
    'Hirelings|Underworld Hirelings|Sunward Expedition|Corvid Spies|Furious Protector',
    'Hirelings|Homeland Hirelings|River Roamers|Sunny Advocates|Prosperous Farmers',
    'Extras|Vagabond Pack|Ronin|Adventurer|Harrier', 'Extras|Landmarks|Black Market|Lost City|Legendary Forge|Elder Treetop',
    'House rules|Our own box',
  ]);
  assert.deepEqual([g.boxes[0].id, g.boxes[1].id, g.boxes[1].image, g.boxes[2].players], ['x4', 'x1', pic, 6]);
  assert.deepEqual(g.setup, [
    { label: 'Deck', options: ['Standard', 'Squires and Diciples', 'Exiles & Partisans'] },
    { label: 'Map', options: ['Autumn', 'Marsh', 'Winter', 'Lake', 'Mountain', 'Gorge'] },
    CHARACTER, LANDMARKS, HIRELINGS, CAPTAINS, ...WAYS, ...RESTRICTIONS,
  ]);
  assert.equal(g.scores_points, true);
  assert.equal(g.roles.length, 13);
  assert.equal(new Set(g.roles).size, 13);
  assert.deepEqual((await db.query('select * from public.copies order by id')).rows, copiesBefore);
  assert.deepEqual((await db.query('select * from public.plays order by id')).rows, playsBefore);
  await db.exec(ROOT_SQL);
  assert.deepEqual(await rootNow(), g);
  // From nothing: what the game itself has, too. Without one Root, or with two: nothing.
  await db.query(`update public.games set roles = '{}', setup = '[]', boxes = '[]', role_label = null where name = 'Root'`);
  await db.exec(ROOT_SQL);
  const fresh = await rootNow();
  assert.deepEqual([fresh.role_label, fresh.roles.slice(0, 5)], ['Faction', ['Marquise de Cat', 'Eyrie Dynasties', 'Woodland Alliance', 'Vagabond', 'Riverfolk Company']]);
  assert.deepEqual(fresh.setup, [
    { label: 'Map', options: ['Autumn', 'Winter', 'Lake', 'Mountain', 'Marsh', 'Gorge'] },
    { label: 'Deck', options: ['Standard', 'Exiles & Partisans', 'Squires & Disciples'] },
    CHARACTER, LANDMARKS, HIRELINGS, CAPTAINS, ...WAYS, ...RESTRICTIONS,
  ]);
  assert.deepEqual(fresh.boxes.slice(0, 4).map((b) => b.name), ['Riverfolk', 'Underworld', 'Marauder', 'Homeland']);
  // Filled in by the script from before it knew the rest: that's added, and what's there stays.
  const before = fresh.boxes.map(({ setup: { Hirelings, Landmarks, Character, Captains, Dominance, ...setup } = {}, ...b }) => (Object.keys(setup).length ? { ...b, setup } : b));
  await db.query(`update public.games set setup = $1, boxes = $2 where name = 'Root'`, [JSON.stringify(fresh.setup.slice(0, 2)), JSON.stringify(before)]);
  await db.exec(ROOT_SQL);
  const again = await rootNow();
  assert.deepEqual([again.roles, again.setup, again.boxes], [fresh.roles, fresh.setup, fresh.boxes]);
  // A way to win that's changed keeps what it has, and one more suit; what's missing comes back. (That a deck lets you keep your
  // points, from the script before, goes; and who can go for it, from how many players, and what the frogs' card requires, are restrictions.)
  const changed = fresh.setup.filter((c) => ![NOT_THEM, FROG, JUST_THEM].some((x) => x.options[0] === c.options[0])).map((c) => (c.label === 'Dominance' ? { ...c, options: ['Mouse', 'Otter'], win: { not: 'Vagabond', players: 4, keeps: 'Squires & Disciples', only: { Frog: 'Lilypad Diaspora' } } } : c)).filter((c) => c.label !== 'Coalition');
  await db.query(`update public.games set setup = $1 where name = 'Root'`, [JSON.stringify(changed)]);
  await db.exec(ROOT_SQL);
  const [dominance, coalition] = WAYS;
  const some = fresh.setup.length - RESTRICTIONS.length;
  const mended = (await rootNow()).setup;
  assert.deepEqual(mended.slice(some - 2, some), [{ ...dominance, options: ['Mouse', 'Otter', 'Rabbit', 'Fox', 'Bird', 'Frog'] }, coalition]);
  assert.deepEqual(mended.filter((c) => c.from), [from('Dominance', 4), from('Coalition', 4)], 'it said 4: that stays');
  // One added by hand in the app, under a name of its own, with the frogs among the game's own: they come with Homeland.
  const byHand = [...fresh.setup.slice(0, some - 2), { label: 'Dominance card', options: ['Fox', 'Frog'], win: { noPoints: true } }];
  const homeland = (g) => g.boxes.find((b) => b.name === 'Homeland').setup;
  const without = fresh.boxes.map((b) => (b.name === 'Homeland' ? { ...b, setup: { Map: ['Marsh', 'Gorge'] } } : b));
  await db.query(`update public.games set setup = $1, boxes = $2 where name = 'Root'`, [JSON.stringify(byHand), JSON.stringify(without)]);
  await db.exec(ROOT_SQL);
  const filled = await rootNow();
  assert.deepEqual(filled.setup.slice(some - 2), [{ ...dominance, label: 'Dominance card', options: ['Fox', 'Frog', 'Mouse', 'Rabbit', 'Bird'] }, coalition,
    from('Dominance card', 3), noPoints('Dominance card'), { ...NOT_THEM, options: ['Dominance card', 'Vagabond'], of: ['Dominance card', ''] }, { ...FROG, of: ['Dominance card', ''] }, ...RESTRICTIONS.slice(4)]);
  assert.deepEqual([homeland(filled)['Dominance card'], homeland(fresh).Dominance], [['Frog'], ['Frog']]);
  await db.query(`update public.games set setup = $1, boxes = $2 where name = 'Root'`, [JSON.stringify(fresh.setup), JSON.stringify(fresh.boxes)]);
  // Two more that can't be in the same game, added in the app: they stay, and the one that's there (the other way round) isn't added again.
  const turned = (c) => (c.needs ? c : { ...c, options: c.options.toReversed(), ...(c.of && { of: c.of.toReversed() }) });
  const restrictions = [{ ...APART, options: ['Eyrie Dynasties', 'Vagabond'] }, { ...APART, options: ['Winter', 'Ferry'], of: ['Map', 'Landmarks'] }, ...RESTRICTIONS.map(turned)];
  await db.query(`update public.games set setup = $1 where name = 'Root'`, [JSON.stringify([...fresh.setup.slice(0, some), ...restrictions])]);
  await db.exec(ROOT_SQL);
  assert.deepEqual((await rootNow()).setup, [...fresh.setup.slice(0, some), ...restrictions]);
  await db.query(`update public.games set setup = $1 where name = 'Root'`, [JSON.stringify(fresh.setup)]);
  // As the script before had the hirelings: their box between the others, under its short name, also in someone's box and in a game they
  // recorded; and some of them on the wrong one. Each goes where it comes from; what else is on an expansion stays.
  const named = (name) => fresh.boxes.find((b) => b.name === name);
  const hired = fresh.boxes.filter((b) => b.type === 'Hirelings');
  const [pack, river, under, home] = hired;
  const mixed = [
    { ...river, setup: { Hirelings: [...river.setup.Hirelings, 'Flame Bearers', 'Forest Patrol'] } },
    { ...under, setup: { Hirelings: ['Corvid Spies'] } },
    { ...pack, name: 'Marauder Hirelings', setup: { Hirelings: ['Popular Band'] } },
    { ...home, setup: { Hirelings: [...home.setup.Hirelings, 'Sunward Expedition', 'Furious Protector'] } },
  ];
  const extra = { id: 'xmine', name: 'My own', type: 'Odds and ends', setup: { Hirelings: ['Vault Keepers'], Map: ['Desert'] } };
  const { setup: _, ...marauder } = named('Marauder');
  const jumbled = [...fresh.boxes.filter((b) => b.type !== 'Hirelings').map((b) => (b.name === 'Marauder' ? marauder : b)), ...mixed, extra];
  const play = (await db.query('select id from public.plays where game_id = $1 limit 1', [g.id])).rows[0].id;
  const played = async () => (await db.query('select expansions from public.plays where id = $1', [play])).rows[0].expansions;
  const was = [await db.boxesOf('p-cleo', g.id), await played()];
  await db.query(`update public.games set boxes = $1 where name = 'Root'`, [JSON.stringify(jumbled)]);
  await db.giveBoxes('p-cleo', g.id, ['Marauder', 'Marauder Hirelings']);
  await db.query(`update public.plays set expansions = '{Marauder,Marauder Hirelings}' where id = $1`, [play]);
  await db.exec(ROOT_SQL);
  const sorted = (boxes) => boxes.map((b) => ({ ...b, ...(b.setup?.Hirelings && { setup: { ...b.setup, Hirelings: b.setup.Hirelings.toSorted() } }) }));
  assert.deepEqual(sorted((await rootNow()).boxes), sorted([...fresh.boxes, { ...extra, setup: { Map: ['Desert'] } }]));
  assert.deepEqual([await db.boxesOf('p-cleo', g.id), await played()], [['Marauder', 'Marauder Hirelings & Hireling Box'], ['Marauder', 'Marauder Hirelings & Hireling Box']]);
  const { version } = await rootNow();
  await db.exec(ROOT_SQL);
  assert.equal((await rootNow()).version, version, 'twice changes nothing more');
  await db.query(`update public.games set boxes = $1 where name = 'Root'`, [JSON.stringify(fresh.boxes)]);
  await db.giveBoxes('p-cleo', g.id, was[0]);
  await db.query('update public.plays set expansions = $1 where id = $2', [was[1], play]);
  // Saved by a page still open from before characters went with a faction: who picks them is filled in again.
  await db.query(`update public.games set setup = $1 where name = 'Root'`, [JSON.stringify(fresh.setup.map(({ for: _, pick, ...c }) => c))]);
  await db.exec(ROOT_SQL);
  assert.deepEqual((await rootNow()).setup, fresh.setup);
  // The bots, filled in by the script before: off the list, unless someone has them or played with them.
  const bots = [{ id: 'xb1', name: 'Clockwork', type: 'Bots' }, { id: 'xb2', name: 'Clockwork 2', type: 'Bots' }, { id: 'xb3', name: 'Clockwork 3', type: 'Bots' }];
  await db.query(`update public.games set boxes = boxes || $1::jsonb where name = 'Root'`, [JSON.stringify(bots)]);
  await db.giveBoxes('p-cleo', g.id, [...was[0], 'Clockwork 2']);
  await db.query(`update public.plays set expansions = '{Clockwork 3}' where id = (select id from public.plays where game_id = $1 limit 1)`, [g.id]);
  await db.exec(ROOT_SQL);
  assert.deepEqual((await rootNow()).boxes.filter((b) => b.type === 'Bots').map((b) => b.name), ['Clockwork 2', 'Clockwork 3']);
  assert.deepEqual((await rootNow()).boxes.filter((b) => b.type !== 'Bots'), fresh.boxes);
  await db.query(`update public.games set name = 'Roots' where name = 'Root'`);
  await assert.rejects(db.exec(ROOT_SQL), /There are 0 board games called Root here/);
  await db.exec('rollback');
});
