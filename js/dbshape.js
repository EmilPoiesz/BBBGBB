// The bridge between the site's data (the version 2 document, as in data/bbbgbb.json) and the database tables
// (supabase/migrations). rowsFromDocument splits a document into table rows; documentFromRows puts rows back
// together. Both are plain functions with no browser or Node parts, so the import tool and the site share them.
// See docs/ARCHITECTURE.md.

/** Each table's columns and their types, in the order rows are inserted (parents before children). */
export const TABLES = {
  people: { id: 'text', name: 'text', color: 'int', removed: 'bool', created_at: 'timestamptz' },
  groups: { id: 'text', name: 'text', public_results: 'bool', created_at: 'timestamptz' },
  memberships: { group_id: 'text', person_id: 'text', role: 'text', created_at: 'timestamptz' },
  tournaments: { id: 'text', group_id: 'text', name: 'text', kind: 'text', league_id: 'text', ranking: 'text', open: 'bool', created_at: 'timestamptz' },
  roster: { tournament_id: 'text', person_id: 'text', created_at: 'timestamptz' },
  games: {
    id: 'text', name: 'text', kind: 'text', family: 'text', min_players: 'int', max_players: 'int', play_time: 'int',
    decks: 'int', jokers: 'bool', coop: 'bool', team_size: 'int', winner_only: 'bool', sides: 'text[]', can_lose: 'bool', no_turns: 'bool', scores_points: 'bool', low_wins: 'bool', scenario_label: 'text',
    scenario_count: 'int', scenarios_done: 'int[]', role_label: 'text', roles: 'text[]', setup: 'jsonb', boxes: 'jsonb',
    expansions: 'text[]', notes: 'text', extra: 'jsonb', created_at: 'timestamptz',
  },
  copies: { id: 'text', game_id: 'text', box: 'text', notes: 'text', color: 'text', house_rules: 'jsonb', created_at: 'timestamptz' },
  copy_owners: { copy_id: 'text', person_id: 'text', created_at: 'timestamptz' },
  scenario_groups: { id: 'text', game_id: 'text', name: 'text', players: 'text[]', done: 'int[]', created_at: 'timestamptz' },
  plays: {
    id: 'text', group_id: 'text', game_id: 'text', date: 'date', notes: 'text', setup: 'jsonb', expansions: 'text[]',
    winner_only: 'bool', nobody_won: 'bool', won_by: 'text', coop_won: 'bool', coop_score: 'numeric', scenarios: 'int[]', scenario_group_id: 'text',
    extra: 'jsonb', created_at: 'timestamptz',
  },
  play_tournaments: { play_id: 'text', tournament_id: 'text', created_at: 'timestamptz' },
  results: {
    play_id: 'text', person_id: 'text', rank: 'int', points: 'int', score: 'numeric', team: 'text', role: 'text', picks: 'text[]', turn: 'int', aim: 'jsonb',
    created_at: 'timestamptz',
  },
};

// Library fields that map one-to-one onto a games column; true-or-absent flags; and the rest handled by hand.
const GAME_COLUMNS = {
  name: 'name', family: 'family', minPlayers: 'min_players', maxPlayers: 'max_players', playTime: 'play_time',
  decks: 'decks', teamSize: 'team_size', sides: 'sides', scoresPoints: 'scores_points', scenarioLabel: 'scenario_label', scenarioCount: 'scenario_count',
  scenariosDone: 'scenarios_done', roleLabel: 'role_label', roles: 'roles', setup: 'setup', boxes: 'boxes', expansions: 'expansions',
  notes: 'notes',
};
const GAME_FLAGS = { jokers: 'jokers', coop: 'coop', winnerOnly: 'winner_only', canLose: 'can_lose', noTurns: 'no_turns', lowWins: 'low_wins' };
const GAME_BY_HAND = ['id', 'kind', 'owners', 'sharedCopies', 'copyDetails', 'boxCopies', 'campaigns', 'image', 'imageCredit', 'pictures'];
/**
 * What's personal about a board game: each copy has its own (`copyDetails`: [{ owners, notes, color }]). And each expansion someone has is
 * a copy too (`boxCopies`: [{ box, owners, notes }], with the expansion's id), with or without the game itself.
 * A data file from before copies had them has everyone's on the game itself, its expansions by name. A card game's copy says who knows
 * it, and holds only what they play differently (`houseRules`, see withHouseRules).
 */
export const PERSONAL = ['notes', 'color'];
/** A copy's own details, by who owns it: with the most owners in common (someone may have come or gone), or none. */
export function copyDetailOf(game, owners) {
  const common = (d) => d.owners.filter((id) => owners.includes(id)).length;
  return (game?.copyDetails ?? []).filter(common).sort((a, b) => common(b) - common(a))[0] ?? null;
}

/* Pictures are your own (copy_pictures, on your copies): only you see them, and whoever co-owns that copy. In the document they're on the
   game as you see it: `image` and `imageCredit` (its box), the same on each of its `boxes` (`image`, `credit`), and `pictures` by
   name (factions, characters). In the database they're never on the game. What one is of: */
export const pictureKeys = { game: 'game', box: (id) => `box:${id}`, name: (name) => `name:${name}` };
/** The pictures on a game, as { 'name:Thief': { image, credit } }. */
export function picturesOf(game) {
  const out = {};
  const add = (what, image, credit) => {
    if (has(image)) out[what] = { image, ...(has(credit) && { credit }) };
  };
  if (!game || game.kind === 'cards') return out;
  add(pictureKeys.game, game.image, game.imageCredit);
  for (const b of game.boxes ?? []) add(pictureKeys.box(b.id), b.image, b.credit);
  for (const [name, p] of Object.entries(game.pictures ?? {})) add(pictureKeys.name(name), p.image, p.credit);
  return out;
}
/** Expansions as they're saved for everyone: without your pictures. */
export const withoutPictures = (boxes) => (boxes ?? []).map(({ image, credit, ...b }) => b);
/** Expansions with these pictures (see picturesOf). */
const withPictures = (boxes, pictures) => withoutPictures(boxes).map((b) => ({ ...b, ...pictures[pictureKeys.box(b.id)] }));
/** The fields that put these pictures on a game. (One of an expansion that's gone isn't shown, but it's still there.) */
export function picturesOnGame(game, pictures) {
  const names = Object.entries(pictures).filter(([what]) => what.startsWith('name:')).map(([what, p]) => [what.slice(5), p]);
  return {
    ...(game.boxes && { boxes: withPictures(game.boxes, pictures) }),
    ...(pictures.game && { image: pictures.game.image, ...(pictures.game.credit && { imageCredit: pictures.game.credit }) }),
    ...(names.length && { pictures: Object.fromEntries(names) }),
  };
}
/** Is a picture of this expansion, or of something it brings? */
export const boxBrings = (box, what) =>
  what === pictureKeys.box(box.id) || (what.startsWith('name:') && [box.roles ?? [], ...Object.values(box.setup ?? {})].some((names) => names.includes(what.slice(5))));
/** Is it of something the game itself comes with? (A name can be both: a character in the game, and a captain in an expansion.) */
const gameBrings = (game, what) => {
  const name = what.startsWith('name:') && what.slice(5);
  const from = (lists) => !lists.some((names) => names?.includes(name));
  const boxes = game.boxes ?? [];
  return Boolean(name) && ((game.roles?.includes(name) && from(boxes.map((b) => b.roles))) || (game.setup ?? []).some((c) => c.options.includes(name) && from(boxes.map((b) => b.setup?.[c.label]))));
};
/** Your pictures in the database's rows, by game: those on your copies of it and its expansions. On more than one: the game's, for what the
 * game itself comes with; the first expansion's that brings it; the game's; then the rest (as the database does: app_private.picture_copies). */
function picturesByGame(rows) {
  const mine = new Set((rows.copy_owners ?? []).filter((o) => o.person_id === rows.me?.person).map((o) => o.copy_id));
  const copies = [...(rows.copies ?? [])].filter((c) => mine.has(c.id)).sort((a, b) => byCreated(a, b) || (a.id < b.id ? -1 : 1));
  const games = new Map((rows.games ?? []).map((g) => [g.id, g]));
  const place = (c, what) => {
    const game = games.get(c.game_id) ?? {};
    if (!c.box) return gameBrings(game, what) ? 0 : 1000;
    const i = (game.boxes ?? []).findIndex((b) => b.id === c.box) + 1;
    return i && boxBrings(game.boxes[i - 1], what) ? i : 1000 + i;
  };
  const out = new Map(copies.map((c) => [c.game_id, {}]));
  const from = new Map(); // `${game} ${what}` → the place of the one that's there
  for (const c of copies) {
    for (const p of (rows.copy_pictures ?? []).filter((x) => x.copy_id === c.id)) {
      const key = `${c.game_id} ${p.what}`;
      if (from.get(key) <= place(c, p.what)) continue;
      from.set(key, place(c, p.what));
      out.get(c.game_id)[p.what] = { image: p.image, ...(p.credit && { credit: p.credit }) };
    }
  }
  return out;
}
/** What to save of your pictures after the site changed the document: { game: { 'name:Thief': { image, credit } or null } },
 * or null when they're as they were. */
export function pictureChanges(loaded, doc) {
  const before = picturesByGame(loaded);
  const boxes = new Map((loaded.games ?? []).map((g) => [g.id, g.boxes ?? []]));
  const out = {};
  for (const g of doc.library) {
    const [was, now] = [picturesOf(picturesOnGame({ boxes: boxes.get(g.id) ?? [] }, before.get(g.id) ?? {})), picturesOf(g)];
    const changed = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((k) => !same(was[k], now[k]));
    if (changed.length) out[g.id] = Object.fromEntries(changed.map((k) => [k, now[k] ?? null]));
  }
  return Object.keys(out).length ? out : null;
}
// Recorded-game fields handled here; anything else is kept in `extra`.
const PLAY_KNOWN = ['id', 'date', 'gameId', 'tournaments', 'results', 'notes', 'setup', 'expansions', 'winnerOnly',
  'nobodyWon', 'wonBy', 'coop', 'scenarios', 'scenario', 'scenarioTo', 'campaign'];

// Imported rows get made-up creation times a second apart, in the document's order, so reading them back sorted by
// created_at gives the same order. Anything added later on the site gets the real time, so it sorts after them.
const BASE_TIME = Date.parse('2000-01-01T00:00:00Z');
const stamp = (i) => new Date(BASE_TIME + i * 1000).toISOString();

const has = (v) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length);
const blankToNull = (v) => (has(v) && v !== false ? v : null);
const pick = (obj, skip) => Object.fromEntries(Object.entries(obj).filter(([k, v]) => !skip.includes(k) && v !== undefined));

/** The scenarios of a recorded game as a list; older files stored a range (scenario … scenarioTo). */
function scenarioListOf(record) {
  if (Array.isArray(record.scenarios)) return record.scenarios;
  if (!record.scenario) return null;
  const to = Math.max(record.scenario, record.scenarioTo ?? record.scenario);
  return Array.from({ length: to - record.scenario + 1 }, (_, i) => record.scenario + i);
}

/** A game's copies, each listing its owners: owners in one of `sharedCopies` share a copy; the rest have their own. */
function copiesOf(game, known) {
  const owners = (game.owners ?? []).filter(known);
  const copies = [];
  for (const id of owners) {
    if (copies.some((c) => c.includes(id))) continue;
    const group = (game.sharedCopies ?? []).find((ids) => ids.includes(id));
    copies.push(group ? owners.filter((o) => group.includes(o) && !copies.some((c) => c.includes(o))) : [id]);
  }
  return copies;
}

/** The id of an expansion that's only known by its name (on a copy, or in an old data file). */
export const idForName = (name) => `n${[...name].reduce((h, c) => (h * 31 + c.codePointAt(0)) >>> 0, 7).toString(36)}`;
const sameText = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** These expansions, by name, as copies of their own with these owners. One that isn't on the game's list goes on it. */
function namesToCopies(game, names, owners) {
  for (const name of names ?? []) {
    let box = (game.boxes ?? []).find((b) => sameText(b.name, name));
    if (!box) game.boxes = [...(game.boxes ?? []), (box = { id: idForName(name), name })];
    game.boxCopies = [...(game.boxCopies ?? []), { box: box.id, owners: [...owners] }];
  }
}
/** A data file from before copies had their own details: each board game's notes, expansions and colour, to its copies. */
export function personalToCopies(doc) {
  for (const g of doc.library) {
    const mine = Object.fromEntries(PERSONAL.filter((k) => has(g[k])).map((k) => [k, g[k]]));
    if (g.kind === 'cards' || !(g.owners ?? []).length) continue;
    const copies = copiesOf(g, () => true);
    if (Object.keys(mine).length) g.copyDetails = copies.map((owners) => ({ owners, ...structuredClone(mine) }));
    for (const owners of copies) namesToCopies(g, g.expansions, owners);
    for (const k of [...PERSONAL, 'expansions']) delete g[k];
  }
  return doc;
}

/* What a game is, the same for everyone who has it: its library fields and their columns. When others have it too, you
   fill in what's missing, and changing what's there takes a vote (the database decides: supabase/migrations, game_votes). */
const FACTS = { ...GAME_COLUMNS, ...GAME_FLAGS };
delete FACTS.scenariosDone; // progress, not a detail of the game
delete FACTS.expansions; // each copy's own
/* A card game's details, by column: everyone may play it their own way, so theirs are on their copy (house_rules) where
   they differ from the game: { decks: 1, notes: 'Aces low' }, null for one they left empty. */
const HOUSE = { ...FACTS, color: 'color' };
for (const k of ['roleLabel', 'roles', 'boxes']) delete HOUSE[k]; // card games have none
delete FACTS.notes; // a board game's: each copy's own
/** What differs from the game in how someone plays it (its library fields, as in the game dialog), or null when nothing does. */
export function houseRulesOf(game, now) {
  const value = (x, k) => (k in GAME_FLAGS ? x[k] === true : blankToNull(x[k]));
  const rules = Object.fromEntries(Object.entries(HOUSE).filter(([k]) => !same(value(game, k), value(now, k))).map(([k, col]) => [col, value(now, k)]));
  return Object.keys(rules).length ? rules : null;
}
/** The game the way someone with these house rules plays it. */
export function withHouseRules(game, rules) {
  if (!rules) return game;
  const mine = { ...game };
  for (const [k, col] of Object.entries(HOUSE)) {
    if (!(col in rules)) continue;
    if (has(rules[col]) && rules[col] !== false) mine[k] = rules[col];
    else delete mine[k];
  }
  return mine;
}
const TOGETHER = [['minPlayers', 'maxPlayers'], ['scenarioLabel', 'scenarioCount'], ['roleLabel', 'roles'], ['scoresPoints', 'lowWins'], ['coop', 'teamSize', 'winnerOnly', 'sides', 'canLose']];
const containsAll = (list, part) => part.every((x) => list.includes(x));
/** Everything in one expansion still in the other? (Its name, type and players as they were; its lists may have grown.) */
const boxHolds = (now, was) =>
  ['id', 'name', 'type', 'players'].every((k) => !has(was[k]) || was[k] === now[k]) &&
  containsAll(now.roles ?? [], was.roles ?? []) &&
  Object.entries(was.setup ?? {}).every(([label, options]) => containsAll(now.setup?.[label] ?? [], options));
/** Expansions only added to, and roles and setup options that only came with an expansion: those fill in what's missing
 * (as the database says: app_private.only_adds). */
function onlyAdds(key, was, now, boxes) {
  if (key === 'boxes') return (was ?? []).every((b) => (now ?? []).some((x) => boxHolds(x, b)));
  if (key === 'roles') return containsAll(now ?? [], was ?? []) && (now ?? []).every((r) => (was ?? []).includes(r) || boxes.some((b) => b.roles?.includes(r)));
  if (key !== 'setup') return false;
  const had = (label, option) => (was ?? []).some((c) => c.label === label && c.options.includes(option));
  return (
    (was ?? []).every((c) => (now ?? []).some((x) => x.label === c.label && ['several', 'for', 'pick', 'win', 'apart', 'needs', 'from', 'goal', 'size', 'of'].every((k) => !has(c[k]) || same(c[k], x[k])) && containsAll(x.options, c.options))) &&
    (now ?? []).every((c) => c.options.every((o) => had(c.label, o) || boxes.some((b) => b.setup?.[c.label]?.includes(o))))
  );
}
/**
 * What someone changed on a game others have too: { missing } what they fill in, { changes } what goes to a vote, both as
 * columns ({ max_players: 5 }), and { keep } the library fields to leave as they are until then.
 * Details that belong together (min and max players) go together. Your pictures aren't among them: those are your own.
 */
export function splitFacts(before, after) {
  const [was, now] = [before, after].map((g) => ({ ...g, boxes: withoutPictures(g.boxes) }));
  const changed = Object.keys(FACTS).filter((k) => !same(blankToNull(was[k]), blankToNull(now[k])));
  const there = new Set(changed.filter((k) => k in GAME_FLAGS || (has(was[k]) && !onlyAdds(k, was[k], now[k], now.boxes ?? []))));
  // Expansions and what they add point at each other: if one of them takes a vote, so do the others.
  const linked = ['boxes', 'roles', 'setup'].filter((k) => changed.includes(k));
  if (linked.includes('boxes') && linked.some((k) => there.has(k))) linked.forEach((k) => there.add(k));
  for (const set of TOGETHER) if (set.some((k) => there.has(k))) set.filter((k) => changed.includes(k)).forEach((k) => there.add(k));
  const columns = (keys) => Object.fromEntries(keys.map((k) => [FACTS[k], k in GAME_FLAGS ? now[k] === true : blankToNull(now[k])]));
  return { missing: columns(changed.filter((k) => !there.has(k))), changes: columns([...there]), keep: [...there] };
}

/**
 * Split a version 2 document into table rows, all in one group.
 * Returns { rows: { table: [row…] }, warnings: [text…] }. Links to people, tournaments or games that don't
 * exist are dropped (with a warning) rather than breaking the import.
 */
export function rowsFromDocument(doc, { groupId, groupName, adminIds = [], groupOfTournament = new Map() }) {
  const warnings = [];
  const rows = Object.fromEntries(Object.keys(TABLES).map((t) => [t, []]));
  const personIds = new Set(doc.players.map((p) => p.id));
  const tournamentIds = new Set(doc.tournaments.map((t) => t.id));
  const gameIds = new Set(doc.library.map((g) => g.id));
  const knownPerson = (where) => (id) => personIds.has(id) || (warnings.push(`${where}: unknown player ${id} left out`), false);

  rows.groups.push({ id: groupId, name: groupName, public_results: true, created_at: stamp(0) });
  doc.players.forEach((p, i) => {
    rows.people.push({ id: p.id, name: p.name, color: p.color ?? null, removed: p.removed === true, created_at: stamp(i) });
    rows.memberships.push({ group_id: groupId, person_id: p.id, role: adminIds.includes(p.id) ? 'admin' : 'member', created_at: stamp(i) });
  });

  doc.tournaments.forEach((t, i) => {
    rows.tournaments.push({ id: t.id, group_id: groupOfTournament.get(t.id) ?? groupId, name: t.name, kind: t.kind, league_id: t.league ?? null, ranking: t.ranking ?? null, open: t.open !== false, created_at: stamp(i) });
    t.players.filter(knownPerson(`Tournament ${t.name}`)).forEach((pid, j) => {
      rows.roster.push({ tournament_id: t.id, person_id: pid, created_at: stamp(j) });
    });
  });

  let copyCount = 0;
  doc.library.forEach((g, i) => {
    const row = { id: g.id, kind: g.kind === 'cards' ? 'cards' : 'board', created_at: stamp(i) };
    for (const [key, col] of Object.entries(GAME_COLUMNS)) row[col] = has(g[key]) ? g[key] : null;
    for (const [key, col] of Object.entries(GAME_FLAGS)) row[col] = g[key] === true;
    row.roles ??= [];
    row.setup ??= [];
    row.boxes = withoutPictures(row.boxes);
    if (Object.keys(picturesOf(g)).length) warnings.push(`${g.name}: pictures left out (they go on someone’s own copy)`);
    row.expansions ??= [];
    row.extra = pick(g, [...Object.keys(GAME_COLUMNS), ...Object.keys(GAME_FLAGS), ...GAME_BY_HAND]);
    if (Object.keys(row.extra).length) warnings.push(`${g.name}: kept extra fields ${Object.keys(row.extra).join(', ')}`);
    rows.games.push(row);

    // Copies: each owner's position in `owners` becomes their created_at, so the owners keep their order.
    const known = knownPerson(`${g.name} owners`);
    const addCopy = (copy, own, owners, box = null) => {
      const id = `cp-${g.id}-${++copyCount}`;
      const details = Object.fromEntries(PERSONAL.map((k) => [k, has(own?.[k]) ? own[k] : null]));
      rows.copies.push({ id, game_id: g.id, box, ...details, house_rules: own?.houseRules ?? null, created_at: stamp(owners.indexOf(copy[0])) });
      for (const pid of copy) rows.copy_owners.push({ copy_id: id, person_id: pid, created_at: stamp(owners.indexOf(pid)) });
    };
    copiesOf(g, known).forEach((copy) => addCopy(copy, copyDetailOf(g, copy), g.owners));
    for (const c of g.boxCopies ?? []) {
      const copy = c.owners.filter(known);
      if (copy.length) addCopy(copy, c, c.owners, c.box);
    }

    (g.campaigns ?? []).forEach((c, j) => {
      rows.scenario_groups.push({
        id: c.id, game_id: g.id, name: c.name || null, players: c.players ?? [], done: c.done ?? [], created_at: stamp(j),
      });
    });
  });

  doc.games.forEach((r, i) => {
    if (!gameIds.has(r.gameId)) {
      warnings.push(`Recorded game ${r.id} (${r.date}): unknown game ${r.gameId}, left out`);
      return;
    }
    const extra = pick(r, PLAY_KNOWN);
    if (Object.keys(extra).length) warnings.push(`Recorded game ${r.id}: kept extra fields ${Object.keys(extra).join(', ')}`);
    rows.plays.push({
      id: r.id,
      group_id: groupOfTournament.get((r.tournaments ?? [])[0]) ?? groupId, // a recorded game belongs to its tournaments' group
      game_id: r.gameId,
      date: r.date,
      notes: has(r.notes) ? r.notes : null,
      setup: r.setup ?? null,
      expansions: r.expansions ?? null,
      winner_only: r.winnerOnly === true,
      nobody_won: r.nobodyWon === true,
      won_by: has(r.wonBy) ? r.wonBy : null,
      coop_won: r.coop ? Boolean(r.coop.won) : null,
      coop_score: r.coop?.score ?? null,
      scenarios: scenarioListOf(r),
      scenario_group_id: r.campaign ?? null,
      extra,
      created_at: stamp(i),
    });
    (r.tournaments ?? []).forEach((tid, j) => {
      if (tournamentIds.has(tid)) rows.play_tournaments.push({ play_id: r.id, tournament_id: tid, created_at: stamp(j) });
      else warnings.push(`Recorded game ${r.id}: unknown tournament ${tid} left out`);
    });
    r.results.filter((x) => knownPerson(`Recorded game ${r.id}`)(x.playerId)).forEach((x, j) => {
      rows.results.push({
        play_id: r.id, person_id: x.playerId, rank: x.rank ?? null, points: x.points ?? null, score: x.score ?? null, team: x.team ?? null,
        role: x.role ?? null, picks: x.picks?.length ? x.picks : null, turn: x.turn ?? null, aim: x.aim ?? null, created_at: stamp(j),
      });
    });
  });

  return { rows, warnings };
}

// Creation times to the microsecond: rows saved together get times microseconds apart (clock_timestamp in the database).
const micros = (s) => {
  const fraction = /\.(\d+)/.exec(s)?.[1] ?? '';
  return Date.parse(s.replace(/\.\d+/, '')) * 1000 + Number(fraction.padEnd(6, '0').slice(0, 6));
};
const byCreated = (a, b) => micros(a.created_at) - micros(b.created_at);
const byCreatedAt = (a, b) => micros(a.at) - micros(b.at);
const groupBy = (list, key) => {
  const map = new Map();
  for (const row of [...list].sort(byCreated)) {
    if (!map.has(row[key])) map.set(row[key], []);
    map.get(row[key]).push(row);
  }
  return map;
};
const set = (obj, key, value) => {
  if (has(value)) obj[key] = value;
};

/** What load_all returns, with the copies of expansions among the others. (They come apart, in box_copies, with their owners in them.)
 * box_copies stays: a database that hasn't got it has them by name on the copies of the game (copies.expansions). */
export function withBoxCopies(rows) {
  if (!rows.box_copies) return rows;
  return {
    ...rows,
    copies: [...rows.copies.map((c) => ({ ...c, box: null })), ...rows.box_copies.map(({ owners, ...c }) => c)],
    copy_owners: [...rows.copy_owners, ...rows.box_copies.flatMap((c) => c.owners)],
  };
}

/** Put table rows back together into a version 2 document, the shape the site works with. */
export function documentFromRows(rows) {
  const get = (t) => rows[t] ?? [];
  const roster = groupBy(get('roster'), 'tournament_id');
  const copies = groupBy(get('copies').filter((c) => !c.box), 'game_id');
  const boxCopies = groupBy(get('copies').filter((c) => c.box), 'game_id');
  const owners = groupBy(get('copy_owners'), 'copy_id');
  const scenarioGroups = groupBy(get('scenario_groups'), 'game_id');
  const pictures = picturesByGame(rows);
  const playTournaments = groupBy(get('play_tournaments'), 'play_id');
  // Results best first, the way the site saves them: by place, then team, then the order they were saved in.
  const results = new Map(
    [...groupBy(get('results'), 'play_id')].map(([id, list]) => [
      id,
      [...list].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || (a.team ?? '').localeCompare(b.team ?? '')),
    ])
  );

  const players = [...get('people')].sort(byCreated).map((p) => ({ id: p.id, name: p.name, ...(p.color != null && { color: p.color }), ...(p.removed && { removed: true }) }));

  const tournaments = [...get('tournaments')].sort(byCreated).map((t) => ({
    id: t.id,
    name: t.name,
    kind: t.kind,
    ...(t.league_id && { league: t.league_id }),
    ...(t.ranking && { ranking: t.ranking }),
    players: (roster.get(t.id) ?? []).map((r) => r.person_id),
    open: t.open,
  }));

  const library = [...get('games')].sort(byCreated).map((row) => {
    const g = { id: row.id, ...(row.extra ?? {}) };
    if (row.kind === 'cards') g.kind = 'cards';
    for (const [key, col] of Object.entries(GAME_COLUMNS)) set(g, key, row[col]);
    if (row.kind !== 'cards') Object.assign(g, picturesOnGame(g, pictures.get(row.id) ?? {}));
    for (const [key, col] of Object.entries(GAME_FLAGS)) if (row[col]) g[key] = true;
    // Owners in the order they were added; copies with two or more owners are shared.
    const gameCopies = (copies.get(row.id) ?? []).map((c) => (owners.get(c.id) ?? []).map((o) => ({ id: o.person_id, at: o.created_at })));
    const detailOf = (c) => ({
      owners: (owners.get(c.id) ?? []).map((o) => o.person_id),
      ...Object.fromEntries(PERSONAL.filter((k) => has(c[k])).map((k) => [k, c[k]])),
      ...(c.house_rules && { houseRules: c.house_rules }),
    });
    set(g, 'copyDetails', (copies.get(row.id) ?? []).map(detailOf).filter((d) => d.owners.length && Object.keys(d).length > 1));
    set(g, 'boxCopies', (boxCopies.get(row.id) ?? []).map((c) => ({ box: c.box, ...detailOf(c) })).filter((c) => c.owners.length));
    for (const c of copies.get(row.id) ?? []) namesToCopies(g, c.expansions, detailOf(c).owners); // (a database from before each was a copy)
    const allOwners = gameCopies.flat().sort(byCreatedAt).map((o) => o.id);
    set(g, 'owners', allOwners);
    const shared = gameCopies.filter((c) => c.length > 1).map((c) => [...c].sort(byCreatedAt).map((o) => o.id));
    shared.sort((a, b) => allOwners.indexOf(a[0]) - allOwners.indexOf(b[0]));
    set(g, 'sharedCopies', shared);
    set(
      g,
      'campaigns',
      (scenarioGroups.get(row.id) ?? []).map((c) => ({
        id: c.id,
        players: c.players ?? [],
        ...(c.name && { name: c.name }),
        ...(c.done?.length && { done: c.done }),
      }))
    );
    return g;
  });

  const games = [...get('plays')].sort(byCreated).map((row) => {
    const r = {
      id: row.id,
      date: row.date,
      gameId: row.game_id,
      tournaments: (playTournaments.get(row.id) ?? []).map((x) => x.tournament_id),
      results: (results.get(row.id) ?? []).map((x) => {
        const res = { playerId: x.person_id };
        for (const key of ['rank', 'points', 'team', 'role', 'turn']) if (x[key] != null) res[key] = x[key];
        if (x.picks?.length) res.picks = x.picks;
        if (x.aim) res.aim = x.aim;
        if (x.score != null) res.score = Number(x.score); // the points they scored (`points` is their place, kept from before)
        return res;
      }),
      ...(row.extra ?? {}),
    };
    set(r, 'notes', row.notes);
    if (row.setup) r.setup = row.setup;
    if (row.expansions) r.expansions = row.expansions;
    if (row.winner_only) r.winnerOnly = true;
    if (row.nobody_won) r.nobodyWon = true;
    set(r, 'wonBy', row.won_by);
    if (row.coop_won != null) r.coop = { won: row.coop_won, ...(row.coop_score != null && { score: Number(row.coop_score) }) };
    set(r, 'scenarios', row.scenarios);
    set(r, 'campaign', row.scenario_group_id);
    return r;
  });

  return { version: 2, players, tournaments, library, games };
}

/** A value as an SQL literal of the given column type, for the import file. */
export function sqlLiteral(value, type) {
  if (value === null || value === undefined) return 'null';
  const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;
  switch (type) {
    case 'int':
    case 'numeric':
      return String(Number(value));
    case 'bool':
      return value ? 'true' : 'false';
    case 'jsonb':
      return `${quote(JSON.stringify(value))}::jsonb`;
    case 'text[]':
      return value.length ? `array[${value.map(quote).join(', ')}]::text[]` : `'{}'::text[]`;
    case 'int[]':
      return value.length ? `array[${value.map((n) => String(Number(n))).join(', ')}]::int[]` : `'{}'::int[]`;
    default:
      return quote(value); // text, date, timestamptz
  }
}

/* ---------- Saving: what changed between two sets of rows ---------- */

/** Each table's key columns. */
export const KEYS = {
  people: ['id'], groups: ['id'], memberships: ['group_id', 'person_id'], tournaments: ['id'],
  roster: ['tournament_id', 'person_id'], games: ['id'], copies: ['id'], copy_owners: ['copy_id', 'person_id'],
  scenario_groups: ['id'], plays: ['id'], play_tournaments: ['play_id', 'tournament_id'], results: ['play_id', 'person_id'],
  favorites: ['person_id', 'game_id'], // not saved through the document (see db.setFavorite), but backed up
  friendships: ['requester', 'addressee'], // the same: through db.requestFriend and friends, backed up
  hidden_people: ['person_id', 'hidden_id'], // the same: through db.hidePerson, backed up
  copy_pictures: ['copy_id', 'what'], // the same: through db.applyChanges' pictures (see pictureChanges), backed up
  game_change_people: ['change_id', 'person_id'], // the same: through db.proposeChange and the votes on it, backed up
};
// Tables the site changes through the document. (Groups and memberships are managed separately.)
const SAVED = ['people', 'tournaments', 'roster', 'games', 'copies', 'copy_owners', 'scenario_groups', 'plays', 'play_tournaments', 'results'];
const VERSIONED = ['games', 'plays'];

/** JSON with object keys sorted, to compare values the way the database stores them (jsonb sorts keys). */
const canonical = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
const same = (a, b) => canonical(a ?? null) === canonical(b ?? null);
const keyOf = (table, row) => KEYS[table].map((k) => row[k]).join('\u0000');
const pickCols = (row, cols) => Object.fromEntries(cols.map((c) => [c, row[c] ?? null]));

/**
 * The rows to save for a document the site has changed: like rowsFromDocument, but tournaments and recorded games
 * keep their group, new ones go into `groupId`, and copies keep their ids when the same people still own them.
 */
export function rowsForSave(doc, loaded, { groupId, newId }) {
  const groupOfTournament = new Map((loaded.tournaments ?? []).map((t) => [t.id, t.group_id]));
  const { rows } = rowsFromDocument(doc, { groupId, groupName: '', groupOfTournament });
  if (!loaded.box_copies) {
    // A database from before expansions were copies of their own: those stay as they are there.
    const boxes = new Set(rows.copies.filter((c) => c.box).map((c) => c.id));
    rows.copies = rows.copies.filter((c) => !boxes.has(c.id));
    rows.copy_owners = rows.copy_owners.filter((o) => !boxes.has(o.copy_id));
  }
  const thing = (c) => `${c.game_id}|${c.box ?? ''}`; // what it's a copy of
  const ownersKey = (set, copyId) => set.copy_owners.filter((o) => o.copy_id === copyId).map((o) => o.person_id).sort().join(',');
  const pool = new Map();
  for (const c of loaded.copies ?? []) {
    const k = `${thing(c)}|${ownersKey(loaded, c.id)}`;
    pool.set(k, [...(pool.get(k) ?? []), c.id]);
  }
  // The same owners: the same copy. Then a copy whose owners changed (someone came or went) keeps its id too: the one of
  // the same thing with the most owners in common, so only the people who came or went change (not the whole box).
  const rename = new Map(rows.copies.map((c) => [c.id, pool.get(`${thing(c)}|${ownersKey(rows, c.id)}`)?.shift() ?? null]));
  const used = new Set(rename.values());
  const ownersOf = (set, copyId) => new Set(set.copy_owners.filter((o) => o.copy_id === copyId).map((o) => o.person_id));
  for (const c of rows.copies) {
    if (rename.get(c.id)) continue;
    const mine = ownersOf(rows, c.id);
    const best = (loaded.copies ?? [])
      .filter((x) => thing(x) === thing(c) && !used.has(x.id))
      .map((x) => ({ id: x.id, common: [...ownersOf(loaded, x.id)].filter((p) => mine.has(p)).length }))
      .filter((x) => x.common > 0)
      .sort((a, b) => b.common - a.common)[0];
    rename.set(c.id, best?.id ?? newId('cp'));
    if (best) used.add(best.id);
  }
  for (const c of rows.copies) c.id = rename.get(c.id);
  for (const o of rows.copy_owners) o.copy_id = rename.get(o.copy_id);
  return rows;
}

/**
 * The changes that turn `before` rows into `after` rows, for the database's apply_changes: deletes first (children
 * before parents), then inserts and updates (parents before children). Updates to games and recorded games carry
 * the version they were based on, so a save never overwrites someone else's newer change. Creation times are left
 * to the database, which hands out increasing times, so new rows keep the order they're listed in.
 */
export function diffRows(before, after, tables = SAVED) {
  const ops = [];
  const goneIds = (table) => {
    const kept = new Set((after[table] ?? []).map((r) => r.id));
    return new Set((before[table] ?? []).filter((r) => !kept.has(r.id)).map((r) => r.id));
  };
  // A recorded game's link to a tournament goes with the game, or with the tournament, when either is deleted (the
  // database does that): not sent on its own, as whoever deletes a tournament may not change the game itself.
  const [gonePlays, goneTournaments] = [goneIds('plays'), goneIds('tournaments')];
  const cascades = (table, r) => table === 'play_tournaments' && (gonePlays.has(r.play_id) || goneTournaments.has(r.tournament_id));
  for (const table of [...tables].reverse()) {
    const kept = new Set((after[table] ?? []).map((r) => keyOf(table, r)));
    for (const r of before[table] ?? []) {
      if (!kept.has(keyOf(table, r)) && !cascades(table, r)) ops.push({ table, op: 'delete', key: pickCols(r, KEYS[table]) });
    }
  }
  for (const table of tables) {
    const was = new Map((before[table] ?? []).map((r) => [keyOf(table, r), r]));
    const all = Object.keys(TABLES[table]).filter((c) => c !== 'created_at' && !KEYS[table].includes(c));
    // A column this database doesn't have yet (its migration still to come): left out, unless there's something to put in it.
    const there = (before[table] ?? [])[0];
    for (const r of after[table] ?? []) {
      const columns = all.filter((c) => !there || c in there || blankToNull(r[c]) !== null);
      const old = was.get(keyOf(table, r));
      const key = pickCols(r, KEYS[table]);
      if (!old) {
        ops.push({ table, op: 'insert', key, row: pickCols(r, columns) });
        continue;
      }
      const changed = Object.fromEntries(columns.filter((c) => !same(old[c], r[c])).map((c) => [c, r[c] ?? null]));
      if (Object.keys(changed).length) {
        ops.push({ table, op: 'update', key, row: changed, ...(VERSIONED.includes(table) && old.version != null && { version: old.version }) });
      }
    }
  }
  // A recorded game whose results or tournaments changed, but not the game row itself: check its version too, so
  // two people editing the places at once can't overwrite each other.
  const plays = new Map((before.plays ?? []).map((p) => [p.id, p]));
  const updated = new Set(ops.filter((o) => o.table === 'plays').map((o) => o.key.id));
  const touched = new Set(ops.filter((o) => o.table === 'results' || o.table === 'play_tournaments').map((o) => o.key.play_id));
  for (const id of touched) {
    const play = plays.get(id);
    if (play && !updated.has(id) && play.version != null) ops.unshift({ table: 'plays', op: 'check', key: { id }, version: play.version });
  }
  return ops;
}

/**
 * Everything to send to apply_changes after the site changed the document: the row changes, plus a membership in
 * the group for every new player (so they show up there). `loaded` is what load_all returned.
 */
export function changesFor(loaded, doc, { groupId, newId }) {
  const after = rowsForSave(doc, loaded, { groupId, newId });
  const ops = diffRows(loaded, after);
  const known = new Set((loaded.people ?? []).map((p) => p.id));
  const joins = after.people
    .filter((p) => !known.has(p.id))
    .map((p) => ({ table: 'memberships', op: 'insert', key: { group_id: groupId, person_id: p.id }, row: { role: 'member' } }));
  const lastPerson = ops.map((o) => o.table === 'people' && o.op !== 'delete').lastIndexOf(true);
  ops.splice(lastPerson + 1, 0, ...joins);
  return ops;
}
