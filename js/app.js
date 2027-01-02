import * as store from './store.js';
import * as db from './db.js';
import { changesFor, copyDetailOf, documentFromRows, houseRulesOf, idForName, pictureChanges, pictureKeys, picturesOf, picturesOnGame, splitFacts, withHouseRules } from './dbshape.js';
import { findPictures, downloadPicture } from './pictures.js';
import { computeStandings, standingsWithMovement, sortGames, ordinal, placesProblem, resultsFromPlaces, placesFromPoints, pickedPlaces, RANKINGS } from './scoring.js';

const AVATAR_COLORS = ['#ff8a73', '#5cc8b5', '#86aee6', '#f6c453', '#bb93dd', '#f29bbd', '#9fd07a', '#f3a865'];
const GAME_COLORS = ['#e04f39', '#1f9e89', '#3a6ea5', '#f2b632', '#7b4fa0', '#e07a9a', '#5a8f3c', '#d9822b'];
const IMAGE_MAX_PX = 320; // pictures are shrunk so their longest side is at most this (plenty for the thumbnails)
const BOX_MAX_PX = 200; // …and an expansion's, which is shown smaller
const PIC_MAX_PX = 128; // …and a faction's or character's, smaller still, since a game can have dozens

const state = {
  mode: 'readonly',  // 'db' (the shared database), 'github' (scorekeeper), 'local' (testing on localhost) or 'readonly' (visitors)
  db: null,          // 'db' mode: { which: 'live' | 'test', rows (what load_all returned), account: { email } | null, email (code sent to) }
  data: null,        // what the site shows
  siteData: null,    // data/bbbgbb.json as this site serves it
  sha: null,         // GitHub's version id of the data file (scorekeeper)
  connectError: '',  // why GitHub couldn't be reached on load
  saving: false,
  testBase: false,   // local testing started from data/local-test.json instead of the real data
  view: 'home',
  board: null,       // id of the tournament on top of the Leaderboard and shown in History (null: the newest running one)
  libQuery: '',
  libSort: 'name',
  libFilter: {},        // what the library is narrowed down to (see libraryFilters): { players: 3, time: 60, kind: 'coop' }
  libWhose: null,       // whose library that and the search are for: another one starts afresh
  editingGameId: null,
  editingPlayerId: null,
  editingRecord: null, // a game from History open in the record form: { id, tournaments, players } as it was
  startFromHome: false, // started from + New: show its leaderboard once it has begun
  returnToRecord: false,
  claim: null,          // the invite page: { token, info } once looked up
  tonight: null,        // Game night: { coming: [ids], time, cards, sort, at }, kept in this browser for the evening
  playerView: localStorage.getItem('bbbgbb:player-view') === '1', // an admin seeing the site as a player does
  libOwner: null,       // whose games the Library shows (#mylibrary: yours, #library/p-ida: Ida's), or null for everyone's
  libGame: null,        // the game whose page is open in it (#mylibrary/g-root), with its family; null: the list
  libBox: null,         // the expansion you tapped there: { page, game, box }, by id
  libAdding: null,      // the game you're adding expansions to there: { page, game }; after adding the game itself straight away
  libFrom: null,        // where you were in the list: { hash, y }
  mySort: 'favorites',  // how My games library is sorted: favorites first, then most played
  statsSort: 'played',  // how the games on My statistics are sorted
  statsAll: new Set(),  // the lists on a statistics page shown in full: 'people', 'games'
  viewParam: null,      // what the page is about, from its address: "#player/p-ada" → 'p-ada'
  friendAll: false,     // a friend's page lists every game you played together, not just the latest
  tournamentAll: false, // a tournament's page lists every game, not just the latest
  hash: null,           // the address the page is at (route keeps it), so the next page knows where you came from; null: no page yet
  backFrom: null,       // where a tournament's, a friend's or a game's statistics page goes back to: { hash, label, y }, or null for the usual one
  addingTo: null,       // the tournament or league whose + Add player is open
  whenOpen: false,      // Record a game: the line with the date and what it counts for is unfolded
  rankView: {},         // tournament id → the ranking you picked to look at its leaderboard (this visit only)
  renaming: null,       // the tournament or league whose name is being changed (the pencil by its name)
};

let draft = null;       // the "Record game" form, kept between tab switches
let newGameDraft = null; // the new-game form, put aside while a game from History is being edited
let pictureResults = [];
let pictureSearch = null; // AbortController of the search in progress

// In the shared database, changes need a login linked to a player; the database's rules decide the rest.
const canEdit = () => (state.mode === 'db' ? Boolean(state.db?.rows?.me?.person) : state.mode !== 'readonly');

/*
 * Who may change what. In the shared database these mirror its rules (supabase/migrations), only to hide buttons
 * that would be refused; the database still decides. With the data file (GitHub, local test) whoever can edit can
 * edit everything.
 */
const dbRows = () => (state.mode === 'db' ? state.db?.rows : null);
const myPerson = () => dbRows()?.me.person ?? null;
const isClaimed = (pid) => Boolean(dbRows()?.people.find((p) => p.id === pid)?.claimed);
const myGroupIds = (role) => (dbRows()?.memberships ?? []).filter((m) => m.person_id === myPerson() && (!role || m.role === role)).map((m) => m.group_id);
/** In player view (an admin looking at the site as a player), no admin buttons: as if they weren't one. */
const isAdminOf = (groupId) => !state.playerView && myGroupIds('admin').includes(groupId);
const runsAGroup = () => myGroupIds('admin').length > 0; // an admin, whichever view they're in

/* Who's in a player's lists (friends, All players, and the pickers): themselves, the players they added, and joined
   players they play with (a recorded game together, or a tournament they're both in). Games and standings they share
   still show everyone in them. An admin in admin view (and local test mode) lists everyone. */
let circleCache = { data: null, ids: null };
function myCircle() {
  if (circleCache.data === state.data) return circleCache.ids;
  const me = myPerson();
  const ids = new Set();
  for (const g of state.data.games) if (gamePlayers(g).includes(me)) gamePlayers(g).forEach((id) => ids.add(id));
  for (const t of state.data.tournaments) if (t.players.includes(me)) t.players.forEach((id) => ids.add(id));
  for (const g of state.data.library) for (const copy of [...copiesOf(g), ...(g.boxCopies ?? []).map((c) => c.owners)]) if (copy.includes(me)) copy.forEach((id) => ids.add(id));
  circleCache = { data: state.data, ids };
  return ids;
}
/** Friend requests and friends (from the database): [{ person, name, color, direction: 'in'|'out', accepted }]. */
const friendships = () => dbRows()?.friendships ?? [];
const friendIds = () => new Set(friendships().filter((f) => f.accepted).map((f) => f.person));
/** Who you've taken off your lists with Remove friend (until you're friends again). */
const hiddenIds = () => new Set(dbRows()?.hidden ?? []);
/** A player someone removed: their name stays in the games they played, but they're on nobody's lists. */
const isRemoved = (pid) => Boolean(playerById(pid)?.removed);
/** everyone: an admin (in admin view) lists the whole group; Friends doesn't (everyone: false). */
function inMyLists(pid, { everyone = true } = {}) {
  if (isRemoved(pid)) return false;
  if (state.mode !== 'db' || !myPerson()) return true;
  if (everyone && runsAGroup() && !state.playerView) return true;
  if (pid === myPerson() || friendIds().has(pid)) return true;
  if (hiddenIds().has(pid)) return false;
  const row = dbRows().people.find((p) => p.id === pid);
  return Boolean(row?.added_by_me) || (Boolean(row?.claimed) && myCircle().has(pid));
}
/** The players for a list or a picker, plus any already ticked there (so nothing picked disappears). */
const listedPlayers = (keep = []) => state.data.players.filter((p) => inMyLists(p.id) || keep.includes(p.id));
const sharesGroup = (pid) => (dbRows()?.memberships ?? []).some((m) => m.person_id === pid && myGroupIds().includes(m.group_id));
/** Their name and their library: yourself, and players without a login who play in a group with you. */
function canManagePerson(pid) {
  if (!canEdit()) return false;
  return !dbRows() || pid === myPerson() || (!isClaimed(pid) && sharesGroup(pid));
}
/** A game's details: if you look after someone who has it, or an expansion for it (or nobody does). A card game: anyone, their own version. */
function canEditGame(game) {
  if (!canEdit()) return false;
  if (isCardGame(game)) return true;
  const owners = holdersOf(game);
  return !dbRows() || !owners.length || owners.some(canManagePerson);
}
/** What a game is (its name, players, roles…) is the same for everyone who has it. May you change what's there, just like
 * that? When nobody else has it. Otherwise you fill in what's missing, and the rest goes to a vote. A card game: when
 * nobody else knows it; otherwise what you change is your own version. */
const gameRow = (game) => dbRows()?.games.find((g) => g.id === game?.id) ?? null;
const mayChange = (game) => gameRow(game)?.may_change !== false;
/** Is it a game you have, or may change anyway? Else all you can do is suggest something. */
const canEditDetails = (game) => canEditGame(game) || mayChange(game);
/** Votes on changes to games, by what they are to you: 'vote' (you're asked), 'mine', 'settle' (an admin can), 'open'
 * (going on, for a game you have) and 'news' (how it ended). */
const votesOf = (...roles) => (dbRows()?.game_changes ?? []).filter((c) => roles.includes(c.role));
/** A recorded game: whoever recorded it, the group's admins, and whoever started everything it counts for. */
function canEditPlay(record) {
  if (!canEdit()) return false;
  const row = dbRows()?.plays.find((p) => p.id === record.id);
  if (!row || row.recorded_by_person === myPerson() || isAdminOf(row.group_id)) return true;
  const started = (id) => Boolean(dbRows().tournaments.find((x) => x.id === id)?.started_by_me);
  return (record.tournaments ?? []).length > 0 && record.tournaments.every(started);
}
/** Deleting a tournament, a league or one of its seasons: whoever started it, and the group's admins. */
const canDeleteTournament = (t) => canFinishTournament(t);
/** Finishing a tournament (crowning its winner) or reopening it: whoever started it, and the group's admins. */
function canFinishTournament(t) {
  if (!canEdit()) return false;
  const row = dbRows()?.tournaments.find((x) => x.id === t.id);
  return !row || Boolean(row.started_by_me) || isAdminOf(row.group_id);
}
/** A tournament's or league's players and name: whoever started it, and the group's admins. */
const canManageRoster = (t) => canEdit() && canFinishTournament(t);
const canRenameTournament = canManageRoster;
function canAdminPerson(pid) {
  if (!canEdit()) return false;
  return !dbRows() || (dbRows().memberships ?? []).some((m) => m.person_id === pid && isAdminOf(m.group_id));
}
const canInvite = (pid) => state.mode === 'db' && !isClaimed(pid) && !isRemoved(pid) && canManagePerson(pid);
/** Removing a player, or merging them away: no login, and you added them or run a group they're in. */
function canRemovePerson(pid) {
  if (!canEdit() || isClaimed(pid) || isRemoved(pid)) return false;
  return !dbRows() || Boolean(dbRows().people.find((p) => p.id === pid)?.added_by_me) || canAdminPerson(pid);
}

/* Favorites: the games a player has hearted (in the shared database). Each library shows its player's own; only
   they change them. load_all lists { person_id, game_id } (before the shared-favorites migration: just your ids). */
function favoritesOf(personId = myPerson()) {
  const list = dbRows()?.favorites ?? [];
  return new Set(
    list
      .filter((f) => (typeof f === 'string' ? personId === myPerson() : f.person_id === personId))
      .map((f) => (typeof f === 'string' ? f : f.game_id))
  );
}
const isFavorite = (gameId, personId = myPerson()) => favoritesOf(personId).has(gameId);
function playCounts() {
  const counts = new Map();
  for (const g of state.data.games) counts.set(g.gameId, (counts.get(g.gameId) ?? 0) + 1);
  return counts;
}
/** A player's favorites first (yours unless said), each part most played first, then A–Z. */
function favoritesFirst(counts = playCounts(), personId = myPerson()) {
  const favorites = favoritesOf(personId);
  return (a, b) => favorites.has(b.id) - favorites.has(a.id) || (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) || byName(a, b);
}
const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.6-4.6-9.4-9.3C1.3 7.8 3.4 4.5 6.8 4.5c2.1 0 3.6 1.2 4.4 2.6.8-1.4 2.3-2.6 4.4-2.6 3.4 0 5.5 3.3 4.2 6.7-1.8 4.7-7.8 9.3-7.8 9.3z"/></svg>';
function heartHTML(game) {
  // A friend's games library: their favorites, to look at (only they change them).
  const owner = state.libOwner && state.libOwner !== myPerson() ? state.libOwner : null;
  if (owner) {
    if (!isFavorite(game.id, owner)) return '';
    const label = `${esc(playerName(owner))}’s favorite`;
    return `<span class="fav-btn on fav-theirs" role="img" title="${label}" aria-label="${label}">${HEART}</span>`;
  }
  if (!myPerson()) return '';
  const on = isFavorite(game.id);
  return `<button type="button" class="fav-btn ${on ? 'on' : ''}" data-action="favorite" data-id="${esc(game.id)}" aria-pressed="${on}" aria-label="${on ? 'Remove' : 'Add'} ${esc(game.name)} ${on ? 'from' : 'to'} favorites">${HEART}</button>`;
}
/** Heart or un-heart: shown straight away, saved behind it (undone if saving fails). The list re-sorts next time. */
async function toggleFavorite(gameId) {
  const rows = dbRows();
  if (!rows || !myPerson()) return;
  const on = !isFavorite(gameId);
  const me = myPerson();
  const thisOne = (f) => (typeof f === 'string' ? f === gameId : f.person_id === me && f.game_id === gameId);
  const show = (value) => {
    const others = (rows.favorites ?? []).filter((f) => !thisOne(f));
    rows.favorites = value ? [...others, { person_id: me, game_id: gameId }] : others;
    for (const btn of document.querySelectorAll(`.fav-btn[data-id="${CSS.escape(gameId)}"]`)) {
      btn.classList.toggle('on', value);
      btn.setAttribute('aria-pressed', String(value));
      btn.setAttribute('aria-label', `${value ? 'Remove' : 'Add'} ${gameName(gameId)} ${value ? 'from' : 'to'} favorites`);
    }
  };
  show(on);
  try {
    await db.setFavorite(gameId, on);
  } catch (err) {
    show(!on);
    toast(err.message, 'error');
  }
}

/* =========================================================================
   Helpers
   ========================================================================= */
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
/** More than one of something: "missions", "stories", "boxes"; and one of them again. */
const many = (word) => (/[^aeiou]y$/i.test(word) ? `${word.slice(0, -1)}ies` : /(x|ch|sh|ss)$/i.test(word) ? `${word}es` : /s$/i.test(word) ? word : `${word}s`);
const singular = (words) => (/(species|series)$/i.test(words) ? words : /[^aeiou]ies$/i.test(words) ? `${words.slice(0, -3)}y` : /(x|ch|sh|ss)es$/i.test(words) ? words.slice(0, -2) : /[^s]s$/i.test(words) ? words.slice(0, -1) : words);
const plural = (n, word) => `${n} ${n === 1 ? word : many(word)}`;
const byName = (a, b) => a.name.localeCompare(b.name);
const joinNames = (names) => (names.length <= 2 ? names.join(' & ') : `${names.slice(0, -1).join(', ')} & ${names.at(-1)}`);
/** At most `max` names: "Azul, Root & Catan", or "Azul, Root, Catan and 4 more". */
const shortList = (names, max = 3) => (names.length <= max ? joinNames(names) : `${names.slice(0, max).join(', ')} and ${names.length - max} more`);

const todayISO = () => isoDay(new Date());
/** A moment's day, here: "2027-01-02". */
function isoDay(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fmtDate(iso, style = 'medium') {
  const opts = {
    short: { day: 'numeric', month: 'short' },
    medium: { day: 'numeric', month: 'short', year: 'numeric' },
    long: { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' },
    month: { month: 'short', year: 'numeric' },
  }[style];
  return new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', opts);
}
function hashColor(key, palette) {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return palette[h % palette.length];
}

const playerById = (id) => state.data.players.find((p) => p.id === id);
const playerName = (id) => playerById(id)?.name ?? 'Unknown player';
/** A library game; a card game the way you play it (or whoever's library is on screen). sharedGame: as it was added. */
const gameById = (id) => asPlayedBy(sharedGame(id));
const sharedGame = (id) => state.data.library.find((g) => g.id === id);
const gameName = (id) => gameById(id)?.name ?? 'Unknown game';
/** A game's colour (its card's band, its rows' edge): the one picked for it, else the box's own (worked out from its
 * picture), else one of the set colours. Anything else (a family): one of the set colours. */
function gameColor(id) {
  const g = state.data.library.find((x) => x.id === id);
  const picked = personalOf(g).color;
  if (/^#[0-9a-f]{3,8}$/i.test(picked ?? '')) return picked;
  return (g?.image && boxColors.get(pictureKey(g))) || hashColor(id, GAME_COLORS);
}
/** style and data-accent for something in a game's colour; the box colour fills in when it's worked out. */
const accentOf = (id) => `style="--accent:${gameColor(id)}" data-accent="${esc(id)}"`;
const ownersOf = (game) => (game.owners ?? []).filter(playerById);
/** Who has something of a game: the game itself, or an expansion for it. It's in their library then. */
const holdersOf = (game) => [...new Set([...ownersOf(game), ...(game.boxCopies ?? []).flatMap((c) => c.owners)])].filter(playerById);
// A game family: games that go together, like a second edition, the next one in a series, or a spin-off (Ladybohn and Al Cabohne with Bohnanza).
// Each is its own game with its own standings; the family just ties them together. The game it's called after needn't say it's in it.
// Card games are one too: what they have in common is the deck. (One that goes with something else says so, like any game; and a board game
// that's much like them can be put in it.)
const CARD_GAMES = 'Card games';
const familyOf = (game) => game?.family?.trim() || (isCardGame(game) ? CARD_GAMES : '');
const familyKey = (game) => (familyOf(game) || game.name).trim().toLowerCase();
const families = () => [...new Set(state.data.library.map(familyOf).filter(Boolean))].sort((a, b) => a.localeCompare(b));
/**
 * A game's copies, each listing the owners who share it. Owners in one of the game's `sharedCopies` (a couple, say)
 * own that copy together; every other owner has a copy of their own. box: those of one of its expansions (its id).
 */
function copiesOf(game, box = null) {
  if (box) return (game?.boxCopies ?? []).filter((c) => c.box === box).map((c) => c.owners.filter(playerById)).filter((c) => c.length);
  const owners = ownersOf(game);
  const shared = game?.sharedCopies ?? [];
  const copies = [];
  for (const id of owners) {
    if (copies.some((c) => c.includes(id))) continue;
    const group = shared.find((ids) => ids.includes(id));
    copies.push(group ? owners.filter((o) => group.includes(o) && !copies.some((c) => c.includes(o))) : [id]);
  }
  return copies;
}
/** The same people with the same copies, in whatever order? */
const sameCopies = (a, b) => JSON.stringify(a.map((c) => [...c].sort()).sort()) === JSON.stringify(b.map((c) => [...c].sort()).sort());
/** Who owns a game, on its card, or an expansion (box): "Co-owned by Ada & Ben", or with more copies a line for each, its owners' faces by
 * their names. A copy of someone who has joined that you're not on: Ask to share (or that you've asked). */
function ownersHTML(copies, game = null, box = null) {
  const faces = (copy) => `<span class="avatar-stack">${copy.map((id) => avatar(id, 'sm')).join('')}</span>`;
  const names = (copy) => esc(joinNames(copy.map(playerName)));
  const ask = (copy) => {
    const me = myPerson();
    const owner = copy.find((id) => isClaimed(id) && id !== me);
    if (!game || !me || copy.includes(me) || !owner || copy.some((id) => canManagePerson(id))) return '';
    const asked = requestsOf('out').some((r) => r.kind === 'share' && r.game === game.id && (r.box ?? null) === box && r.person === owner);
    return asked
      ? ' <span class="muted small">· asked to share</span>'
      : ` <button type="button" class="link-btn ask-share" data-action="ask-share" data-id="${esc(game.id)}"${box ? ` data-box="${esc(box)}"` : ''} data-owner="${esc(owner)}">Ask to share</button>`;
  };
  if (copies.length === 1) {
    return `<div class="owners">${faces(copies[0])}<span>${copies[0].length > 1 ? 'Co-owned' : 'Owned'} by ${names(copies[0])}${ask(copies[0])}</span></div>`;
  }
  return `<div class="owners owners-copies"><span class="copies-label">${copies.length} copies</span>
    <ul class="copy-list">${copies.map((copy) => `<li>${faces(copy)}<span>${names(copy)}${ask(copy)}</span></li>`).join('')}</ul></div>`;
}
/** Requests about games (from the database): [{ id, kind: 'share'|'change', game, box, game_name, note, direction, person, name }]. box: when
 * it's about an expansion; game_name says it all ("Homeland (Root)", "Root and its 3 expansions"). */
const requestsOf = (direction) => (dbRows()?.requests ?? []).filter((r) => !direction || r.direction === direction);
/** Keep a game's shared copies in step with its owners: only current owners, and only copies two or more share. */
function tidySharedCopies(game) {
  const owners = game.owners ?? [];
  const shared = (game.sharedCopies ?? []).map((ids) => ids.filter((id) => owners.includes(id))).filter((ids) => ids.length > 1);
  if (shared.length) game.sharedCopies = shared;
  else delete game.sharedCopies;
}
// Card games are played with ordinary decks of cards: nobody has to have one, just know it. Their "owners" are who added
// it to their games; whoever has played it knows it too. And everyone may have house rules (copyDetails: houseRules).
const isCardGame = (game) => game?.kind === 'cards';
/** A card game the way someone plays it: with their house rules, if they have any. Any other game: as it is. */
function asPlayedBy(game, person = shelfOwner()) {
  return isCardGame(game) && person ? withHouseRules(game, copyDetailOf(game, [person])?.houseRules) : game;
}
/** Who knows a card game, as far as you can tell: whoever has it in their games, and whoever has played it with you. */
function knowersOf(game) {
  const me = myPerson();
  const played = state.data.games.filter((r) => r.gameId === game.id && (!me || gamePlayers(r).includes(me))).flatMap(gamePlayers);
  return [...new Set([...ownersOf(game), ...played])].filter(playerById);
}
/** On its card: "Also known by you, Ben & Dev" (whose library it's in goes without saying). */
function knownByHTML(game) {
  const me = myPerson();
  const people = knowersOf(game).filter((id) => id !== state.libOwner);
  if (!people.length) return '';
  const others = people.filter((id) => id !== me).sort((a, b) => playerName(a).localeCompare(playerName(b)));
  const list = [...(people.includes(me) ? [me] : []), ...others];
  return `<div class="owners"><span class="avatar-stack">${list.slice(0, 4).map((id) => avatar(id, 'sm')).join('')}</span><span>${state.libOwner ? 'Also known' : 'Known'} by ${esc(
    shortList(list.map((id) => (id === me ? 'you' : playerName(id))))
  )}</span></div>`;
}
const boardGames = () => state.data.library.filter((g) => !isCardGame(g));
/** What's personal about a game: its notes and colour. In the shared database they're each copy's own: those of the library
 * on screen, else yours; for a game you don't have, the first copy's that says something. The data file keeps them (and
 * which expansions there are) on the game, and so do card games (with someone's house rules, see asPlayedBy). */
function personalOf(game, person = shelfOwner()) {
  if (isCardGame(game)) return asPlayedBy(game, person);
  if (!game || !dbRows()) return game ?? {};
  const copy = copiesOf(game).find((c) => c.includes(person));
  return (copy ? copyDetailOf(game, copy) : game.copyDetails?.[0]) ?? {};
}
/** What's noted on someone's copy of a game, or of one of its expansions (box): { owners, notes, color }. */
const copyOf = (game, person, box = null) =>
  (box ? (game.boxCopies ?? []).find((c) => c.box === box && c.owners.includes(person)) : copyDetailOf(game, copiesOf(game).find((c) => c.includes(person)) ?? [])) ?? {};
/** Whose games you're looking at: the library on screen's, else yours. */
const shelfOwner = () => (['library', 'mylibrary', ...Object.keys(FORMS)].includes(state.view) && state.libOwner) || myPerson();
/** The expansions someone has for a game (names), with or without the game itself: each is a copy of its own. In everyone's library, for a
 * game you have nothing of: the ones anyone has. */
function expansionsOf(game, person = shelfOwner()) {
  if (!dbRows()) return game?.expansions ?? [];
  const holders = holdersOf(game);
  const whose = state.libOwner || holders.includes(person) ? [person] : holders;
  return boxesOf(game).filter((b) => copiesOf(game, b.id).some((copy) => copy.some((id) => whose.includes(id)))).map((b) => b.name);
}
const rolesOf = (game) => game?.roles ?? [];
/* Expansions. A game knows them, the same for everyone who has it (`boxes`: [{ id, name, type, roles, setup, players }], and your
   own picture of it: image, credit), with what each adds: roles and setup options by name, and for how many players it is then. What's in no
   expansion comes with the game itself. Each one someone has is a copy of its own (`boxCopies`: [{ box, owners, notes }]), whether or not
   they have the game (copiesOf with its id, expansionsOf). */
/** A game's expansions. One that's only noted in an old data file is there too, as just a name. */
function boxesOf(game) {
  if (!game || isCardGame(game)) return [];
  const boxes = [...(game.boxes ?? [])];
  for (const name of game.expansions ?? []) if (!boxes.some((b) => sameName(b.name, name))) boxes.push({ id: idForName(name), name });
  return boxes;
}
/** Expansions by type ("Decks", "Hirelings"; '' for the main ones), as [[type, expansions]], in the order of the list. */
function boxGroups(boxes) {
  const groups = [];
  for (const b of boxes) {
    const group = groups.find(([type]) => sameName(type, b.type ?? ''));
    if (group) group[1].push(b);
    else groups.push([b.type ?? '', [b]]);
  }
  return groups;
}
/** Expansions as a list, each type under its name; just the list when none of them says what type it is. */
const byTypeHTML = (boxes, html, main = 'Main') =>
  boxGroups(boxes)
    .map(([type, list]) => (boxes.some((b) => b.type) ? `<span class="exp-label type-label">${esc(type || main)}</span>` : '') + list.map(html).join(''))
    .join('');
const isDeck = (b) => /^decks?$/i.test(b.type ?? '');
/** Its name under its type's heading, which needn't say it again: "Riverfolk Hirelings" → "Riverfolk". */
const nameUnderType = (b) => (b.type && b.name.toLowerCase().endsWith(` ${b.type.toLowerCase()}`) ? b.name.slice(0, -b.type.length - 1) : b.name);
/** One to tick. input: the checkbox's attributes. */
const boxTickHTML = (b, input) =>
  `<label class="owner-opt box-tick${b.type ? ' small' : ''}"><input type="checkbox" ${input}>${boxThumbHTML(b)}<span>${esc(nameUnderType(b))}</span></label>`;
const boxNamed = (names, box) => names.some((n) => sameName(n, box.name));
/** Does it add something to pick when you record a game? Then what you pick says whether it was used. */
const addsChoices = (box) => Boolean(box.roles?.length || Object.values(box.setup ?? {}).some((o) => o.length));
/** The expansions an option or a role comes with: any of them will do. None: it's the game's own. */
const optionBoxes = (game, label, option) => boxesOf(game).filter((b) => b.setup?.[label]?.includes(option));
const roleBoxes = (game, role) => boxesOf(game).filter((b) => b.roles?.includes(role));
/** The expansions that what's picked comes from: roles, what goes with a role, what someone played for (the frogs' dominance), and the game's
 * setup. What comes with more than one counts for just one: one that's there for something else too, that's ticked, or that's at the table
 * (both names), else the first. */
function usedBoxes(game, results, setup, ticked = [], table = []) {
  const from = [
    ...results.flatMap((r) => [
      roleBoxes(game, r.role),
      ...playerChoices(game, r.role).flatMap((c) => picksOf(r, c).map((x) => optionBoxes(game, c.label, x))),
      ...(r.aim?.picks ?? []).map((x) => optionBoxes(game, r.aim.way, x)),
    ]),
    ...Object.entries(setup).flatMap(([label, v]) => pickedIn(v).map((x) => optionBoxes(game, label, x))),
  ];
  const sure = from.filter((boxes) => boxes.length === 1).flat();
  const either = from.filter((boxes) => boxes.length > 1 && !boxes.some((b) => sure.includes(b)));
  return [...sure, ...either.map((boxes) => [ticked, table].flatMap((names) => boxes.filter((b) => boxNamed(names, b)))[0] ?? boxes[0])];
}
/** The expansions a recorded game was played with: the ones its roles and setup come from, and the ones ticked that add
 * nothing to pick (or where what they add wasn't noted, so all we know is that they were ticked). table: while it's being recorded, the
 * ones that are there. */
function playedBoxes(record, table = []) {
  const game = sharedGame(record.gameId);
  const boxes = boxesOf(game);
  const ticked = record.expansions ?? [];
  const setup = record.setup ?? {};
  const roles = record.results.map((x) => x.role).filter(Boolean);
  const noted = (label) => {
    const c = choicesOf(game).find((x) => x.label === label);
    if (byPlayer(c)) return record.results.some((r) => playerChoices(game, r.role).includes(c) && picksOf(r, c).length) || null;
    if (c?.win) return null; // mostly nobody goes for it: that says nothing
    return c?.several ? null : label in setup; // (no hirelings may be just that, or not noted: that says nothing)
  };
  const from = usedBoxes(game, record.results, setup, ticked, table);
  const used = (b) => {
    if (from.includes(b)) return true;
    // Noted, but something else was picked.
    const says = Object.keys(b.setup ?? {}).map(noted).filter((x) => x !== null);
    const known = Boolean(b.roles?.length || says.length) && (!b.roles?.length || roles.length) && says.every(Boolean);
    return !known && boxNamed(ticked, b);
  };
  return [...boxes.filter(used).map((b) => b.name), ...ticked.filter((name) => !boxes.some((b) => sameName(b.name, name)))];
}
/** For how many players a game is at most, with these expansions (names). */
const mostPlayers = (game, names) =>
  game?.maxPlayers ? Math.max(game.maxPlayers, ...boxesOf(game).filter((b) => b.players && boxNamed(names, b)).map((b) => b.players)) : undefined;
/** Can this many play it, with these expansions (names)? What a game doesn't say counts as yes. */
const playableBy = (game, n, names) => {
  const most = mostPlayers(game, names);
  return (!game.minPlayers || n >= game.minPlayers) && (!most || n <= most);
};
/** Your own picture of something ({ image, credit }), which only you see; without one its initials, on its colour. */
const pictureHTML = (picture, name) =>
  picture?.image
    ? `<img class="box-img" src="${esc(picture.image)}" alt="" data-name="${esc(name)}" loading="lazy"${picture.credit ? ` title="${esc(picture.credit)}"` : ''}>`
    : thumbFallback(name);
const boxColor = (b) => hashColor(b.name.toLowerCase(), GAME_COLORS);
/** An expansion, as a small box. */
const boxThumbHTML = (b) => `<span class="box-thumb" style="--accent:${boxColor(b)}">${pictureHTML(b, b.name)}</span>`;
const roleLabelOf = (game) => game?.roleLabel || 'Faction';
/* What there is to pick in a game besides roles. For the whole game (setupOf): { label: 'Map', options: ['Autumn', …] }, or
   { label: 'Hirelings', options, several: true }. By each player (playerChoices), everyone: { label: 'Player mat', options, each: true,
   pick: 1 }, or whoever plays one role: { label: 'Captains', options, for: 'Knaves of the Deepwood', pick: 3 }. That's noted with their
   result, all together: { role, picks: ['Thief', 'Ronin', 'Cheat'] }; which is from which choice, the names say (picksOf).
   And the other ways to win than on points (waysOf): { label: 'Dominance', options: ['Fox', …], win: {} }, or what you pick for it is
   another player, whose place you share: { label: 'Coalition', options: [], win: { shares: true } }. That's noted with a result as well,
   whether or not it worked: { aim: { way: 'Dominance', picks: ['Fox'] } }, or { way: 'Coalition', with: 'p-ben' }.
   And the restrictions (restrictionsOf): something, how it goes with something else (RELATIONS), and that. One entry for each two: { label:
   'Not together', options: ['Vagabond', 'Knaves of the Deepwood'], apart: true }, or { label: 'Requires', options: ['Frog', 'Lilypad
   Diaspora'], needs: true, of: ['Dominance', ''] }; or from how many players it is: { label: 'From', options: ['Dominance'], from: 3, of:
   ['Dominance'] }. Either can be anything above: of says which choice each is from, '' for a role (left out when both are); a way to win
   itself is from its own ('Coalition', of 'Coalition'), and so are points (POINTS_WAYS); a team with a name is from OF_TEAMS. What one
   player could have both of is about each player: Dominance excludes Vagabond (canGoFor), and Most points (noPointsBy). Nothing to pick:
   saving asks when it doesn't add up (againstRestrictions).
   And how many points it takes to win (goalsOf): { label: 'Points to win', options: ['Most points'], goal: 30, of: ['Most points'] }, or one
   for each team: { …, options: ['Most points', 'Free Peoples'], goal: 4, of: ['Most points', 'Teams'] }. Does it depend on how many play,
   then goal says from how many it is what: { 2: 40, 3: 35, 4: 30 } (numberWith).
   And how many players are in a team (sizesOf), the same way: { label: 'Players in a team', options: [], size: 2 } when the teams are alike, or
   one for a team with a name: { …, options: ['Shadow'], size: { 2: 1, 3: 2 }, of: ['Teams'] }. */
/** Winning on points, as it's called among the ways to win (games.scores_points, and low_wins for the second). */
const POINTS_WAYS = ['Most points', 'Fewest points'];
const pointsWay = (game) => POINTS_WAYS[game?.lowWins ? 1 : 0];
/** Which choice a team is from, in a restriction: "Ring victory requires Free Peoples". */
const OF_TEAMS = 'Teams';
/** How two things can go together, by how that's saved: say, as it reads between the two; label, on the entry; both: it goes both ways.
 * (Another one: a line here, and what doesn't add up in againstRestrictions.) from is about one thing, with a number of players. */
const RELATIONS = {
  apart: { say: 'excludes', label: 'Not together', both: true },
  needs: { say: 'requires', label: 'Requires' },
  from: { say: 'from', label: 'From' },
};
/** One of those as it's saved. of: which choice each is from; what: how many players, for that one. */
const restrictionEntry = (kind, options, of, what = true) => ({ label: RELATIONS[kind].label, options, [kind]: what, ...(of.some(Boolean) && { of }) });
/** What there is to pick in a game, with the restrictions. A way to win used to say itself from how many players it is (win.players), that
 * it takes your points (noPoints), who can go for it (for, not) and what an option of it needs (only): read as the restrictions those are
 * now, until the game is saved again. */
function choicesOf(game) {
  const setup = game?.setup ?? [];
  if (!setup.some((c) => c.win && Object.keys(c.win).some((k) => k !== 'shares'))) return setup;
  const was = oldWays.get(setup);
  if (was && was.points === game.scoresPoints && was.low === game.lowWins) return was.choices;
  const restrictions = setup.filter((c) => c.win).flatMap(({ label, win }) => {
    const roles = (kind, one, list) => pickedIn(list).map((role) => restrictionEntry(kind, [one, role], [label, '']));
    return [
      ...(win.players > 1 ? [restrictionEntry('from', [label], [label], win.players)] : []),
      ...(win.noPoints && !win.shares && game.scoresPoints ? [restrictionEntry('apart', [label, pointsWay(game)], [label, pointsWay(game)])] : []),
      ...roles('apart', label, win.not),
      ...roles('needs', label, win.for),
      ...Object.entries(win.only ?? {}).flatMap(([o, list]) => roles('needs', o, list)),
    ];
  });
  const first = setup.findIndex(isRestriction);
  const at = first < 0 ? setup.length : first;
  const now = (c) => (c.win ? { ...c, win: c.win.shares ? { shares: true } : {} } : c);
  const choices = [...setup.slice(0, at).map(now), ...restrictions, ...setup.slice(at).map(now)];
  oldWays.set(setup, { points: game.scoresPoints, low: game.lowWins, choices });
  return choices;
}
const oldWays = new WeakMap(); // what that made of one, so it's only done once
const relationOf = (c) => Object.keys(RELATIONS).find((kind) => c[kind]);
/** Is there nothing to pick? A restriction, how many points it takes to win, or how many are in a team. */
const isRestriction = (c) => Boolean(relationOf(c)) || c.goal != null || c.size != null;
/** "Frog requires Lilypad Diaspora", "Dominance from 3 players". */
const restrictionText = (kind, [one, other], players) => `${one} ${RELATIONS[kind].say} ${kind === 'from' ? plural(players || '…', 'player') : other}`;
const byPlayer = (c) => Boolean(c?.for || c?.each);
const setupOf = (game) => choicesOf(game).filter((c) => !byPlayer(c) && !c.win && !isRestriction(c));
const waysOf = (game) => choicesOf(game).filter((c) => c.win);
/** The restrictions, in their order: { kind: the relation, options: [one, other], of: [its choice, its choice], from: how many players }.
 * Points by what they're called now: the fewest may win since. */
const restrictionsOf = (game) =>
  choicesOf(game).filter(relationOf).map((c) => {
    const of = c.of ?? c.options.map(() => '');
    const now = (x, i) => (POINTS_WAYS.includes(of[i]) ? pointsWay(game) : x);
    return { kind: relationOf(c), options: c.options.map(now), of: of.map(now), from: c.from };
  });
/** One of the two, as it can be there in a recorded game: with a player, who(result), or for the whole game, there(setup). text, in words;
 * list, the one it's on: any of the same list will do for what requires more of them. slot: what of a player's it is, when it's theirs
 * (role: the only one who can have it; pick: how many they pick); way, points: among the ways to win; whole: a way to win itself; team: one. */
function thingIn(game, name, of) {
  if (POINTS_WAYS.includes(of)) return { text: 'points', list: ' ways', slot: ' points', points: true, who: (r) => r.score != null };
  const c = of && choicesOf(game).find((x) => x.label === of && !isRestriction(x));
  if (of === OF_TEAMS && !c?.options.includes(name)) return { text: name, list: ' teams', slot: ' team', team: true, who: (r) => r.team === name };
  if (!c) return { text: name, list: '', slot: ' role', role: name, who: (r) => r.role === name };
  const whole = name === of;
  if (c.win) return { text: whole ? name : `${of} (${name})`, list: whole ? ' ways' : of, slot: ' way', way: true, whole, who: (r) => r.aim?.way === of && (whole || Boolean(r.aim.picks?.includes(name))) };
  if (byPlayer(c)) return { text: c.for ? `${c.for} (${name})` : `${name} (${lowerFirst(c.label)})`, list: of, slot: of, role: c.for, pick: c.pick, who: (r) => playerChoices(game, r.role).includes(c) && Boolean(r.picks?.includes(name)) };
  return { text: name, list: of, there: (setup) => pickedIn(setup?.[of]).includes(name) };
}
/** Could one player have both? A faction and a player mat, a faction and a way to win. Then what's between them is about each player. Two
 * factions, or a map and a faction: that's about the whole game. */
const oneCanHaveBoth = (a, b) => Boolean(a.slot && b.slot) && (a.slot === b.slot ? a.pick > 1 : !(a.role && b.role && a.role !== b.role));
/** Which of these teams a role can be in: the one it requires (any of them, when there are more), and not one it excludes. */
function teamsFor(game, role, teams) {
  const about = (kind) =>
    restrictionsOf(game).flatMap((r) => {
      const at = r.kind === kind ? r.options.findIndex((x, i) => x === role && !r.of[i]) : -1;
      return (at === 0 || (at > 0 && RELATIONS[kind].both)) && r.of[1 - at] === OF_TEAMS ? [r.options[1 - at]] : [];
    });
  const [needs, not] = [about('needs').filter((t) => teams.includes(t)), about('apart')];
  return teams.filter((t) => (!needs.length || needs.includes(t)) && !not.includes(t));
}
/** Is it there with this many players? Sauron is from 3. of: the choice it's from, '' for a role. */
const enoughFor = (game, name, of, players) => !restrictionsOf(game).some((r) => r.kind === 'from' && r.options[0] === name && r.of[0] === of && players < r.from);
/** Can someone go for a way to win? me: { role, picks, team }, as far as it's noted; players: how many there are. Not with what it excludes,
 * or with another role, or in another team, than it requires. */
function canGoFor(game, { label }, me, players) {
  const about = restrictionsOf(game).flatMap(({ kind, options, of, from }) => {
    const at = of.findIndex((x, i) => x === label && options[i] === label);
    return at === 0 || (at > 0 && RELATIONS[kind].both) ? [{ kind, from, other: kind !== 'from' && thingIn(game, options[1 - at], of[1 - at]) }] : [];
  });
  const may = (slot, mine) => {
    const these = about.filter((x) => x.kind === 'needs' && x.other.slot === slot);
    return !mine || !these.length || these.some((x) => x.other.who(me));
  };
  return !about.some((x) => (x.kind === 'from' && players < x.from) || (x.kind === 'apart' && x.other.who?.(me))) && may(' role', me.role) && may(' team', me.team);
}
/** What keeps someone from having points, by the restrictions: what they went for or play, or something in the setup, for everyone. */
const noPointsBy = (game, result, setup) =>
  restrictionsOf(game).flatMap(({ kind, options, of }) => {
    const at = kind === 'apart' ? of.findIndex((x) => POINTS_WAYS.includes(x)) : -1;
    const other = at >= 0 && thingIn(game, options[1 - at], of[1 - at]);
    return other && (other.who ? other.who(result) : other.there(setup)) ? [other] : [];
  });
/** How many points it takes to win, where the game says so: { points, team: whose that is, or nothing when it's the same for everyone }. */
const goalsOf = (game) =>
  game?.lowWins ? [] : choicesOf(game).filter((c) => c.goal && (c.options[1] ? sidesOf(game)?.includes(c.options[1]) : game.scoresPoints)).map((c) => ({ points: c.goal, team: c.options[1] }));
/** Are there points in it? For everyone (scoresPoints), or for a team that needs so many. */
const hasPoints = (game) => game?.scoresPoints === true || goalsOf(game).length > 0;
/** Do they only count for the teams that need so many, each for itself? Then nobody has the most: 4 wins it for one, 10 for the other. So it is when
 * it isn't won on points in general, or when every team has a number and there's none for everyone. */
function pointsApart(game) {
  const goals = goalsOf(game);
  return goals.some((x) => x.team) && (!game.scoresPoints || (goals.every((x) => x.team) && sidesOf(game).every((team) => goals.some((x) => x.team === team))));
}
/** Does a number depend on how many play? Then it's { players: number }, each from that many on. */
const byCount = (number) => typeof number === 'object';
/** What it is with this many players. */
const numberWith = (number, players) => (byCount(number) ? number[Object.keys(number).findLast((n) => n <= players)] : number);
/** "40 with 2 players, 35 with 3, 30 with 4"; just the number when it's that for all. most: how many can play. */
function numberText(number, most = Infinity) {
  if (!byCount(number)) return String(number);
  const from = Object.keys(number).map(Number);
  return from
    .map((n, i) => {
      const to = (from[i + 1] ?? most + 1) - 1;
      const who = to === Infinity ? `${n} or more` : to > n ? `${n}–${to}` : n;
      return `${number[n]} with ${i ? who : plural(who, 'player')}`;
    })
    .join(', ');
}
/** "30 to win", "10 for Shadow, 4 for Free Peoples", or by how many play; '' when it doesn't say. */
const goalsText = (goals, most) => goals.map(({ points, team }) => `${numberText(points, most)}${byCount(points) ? '' : team ? ` for ${team}` : ' to win'}`).join(', ');
/** For how many a game is at most, with any of its expansions; Infinity when it doesn't say. */
const seats = (max, boxes) => (max ? Math.max(max, ...(boxes ?? []).map((b) => b.players ?? 0)) : Infinity);
/** What it takes for who plays it now (players, or teams), with this many players: { id: points }. */
function goalsFor(game, ids, players) {
  const goals = goalsOf(game);
  return Object.fromEntries(ids.map((id) => [id, numberWith((goals.find((x) => x.team === id) ?? goals.find((x) => !x.team))?.points, players)]).filter(([, n]) => n));
}
/** How many players are in a team, where the game says so: { size, team: which one, or nothing when they're all alike }. */
const sizesOf = (game) => (game?.setup ?? []).filter((c) => c.size).map((c) => ({ size: c.size, team: c.options[0] }));
/** "2", "Free Peoples: 1, Shadow: 2". */
const sizesText = (sizes, most) => sizes.map(({ size, team }) => `${team ? `${team}: ` : ''}${numberText(size, most)}`).join(', ');
/** How many go in each team with this many players: { A: 2, B: 2, C: 2 }, or { 'Free Peoples': 1, Shadow: 2 }. teams: those that are there, by
 * name; null when they're alike, and then there are as many as that makes. One it doesn't say gets the others; are there more of those,
 * then it's null for them: any number. null for all of it when it doesn't say, or doesn't come out (five players, in pairs): any split will do. */
function splitOf(sizes, teams, players) {
  const sizeOf = (team) => numberWith(sizes.find((x) => x.team === team)?.size, players);
  if (!teams) {
    const each = sizeOf(undefined);
    const n = players / each;
    return Number.isInteger(n) && n >= 2 && n <= TEAMS.length ? Object.fromEntries(TEAMS.slice(0, n).split('').map((l) => [l, each])) : null;
  }
  const said = teams.map((team) => [team, sizeOf(team)]);
  const open = said.filter(([, n]) => !n).length;
  const rest = players - said.reduce((sum, [, n]) => sum + (n ?? 0), 0);
  if (open === teams.length || (open ? rest < open : rest !== 0)) return null;
  return Object.fromEntries(said.map(([team, n]) => [team, n ?? (open === 1 ? rest : null)]));
}
/** What someone with this role picks: what goes with it, then what every player does. */
/** What players pick besides their role (a character, captains): not what they won by, or a restriction. */
const playerPicks = (game) => choicesOf(game).filter((c) => byPlayer(c) && !c.win && !isRestriction(c));
const playerChoices = (game, role) => [...choicesOf(game).filter((c) => c.for && c.for === role), ...choicesOf(game).filter((c) => c.each)];
/** What of someone's picks is for this choice. (Nobody can pick something of the same name from two of them: see readSetup.) */
const picksOf = (r, c) => c.options.filter((o) => r.picks?.includes(o));
/** Your picture of a role or character, if you have one. By name: the Thief has one, as a character and as a captain. */
const pictureOf = (game, name) => (game?.pictures && Object.hasOwn(game.pictures, name) ? game.pictures[name] : null);
/** It as a small square, or its initials. */
const picHTML = (picture, name) => `<span class="pic">${pictureHTML(picture, name)}</span>`;
/** Who made the pictures you have of a game: what a free licence asks for. '' when there's nobody to name. */
function creditsHTML(game) {
  const credits = [...new Set(Object.values(picturesOf(game)).map((p) => p.credit).filter(Boolean))];
  return credits.length ? `<p class="muted small credits">Your pictures: ${esc(credits.join('; '))}.</p>` : '';
}
/** "Vagabond (Ronin)": someone's role in a recorded game, with what they picked; just that in a game without roles. */
const roleText = (r) => {
  const picks = r.picks?.join(', ') ?? '';
  return r.role && picks ? `${r.role} (${picks})` : r.role || picks;
};
/** "Dominance (Fox)", "Coalition with Ben": what someone played for instead of points; '' for points. */
const aimText = (aim) => (aim ? `${aim.way}${aim.with ? ` with ${aim.with === myPerson() ? 'you' : playerName(aim.with)}` : ''}${aim.picks?.length ? ` (${aim.picks.join(', ')})` : ''}` : '');
/** "Hirelings" → "hireling", for one of several. */
const oneOf = (label) => singular(label.toLowerCase());
/** What goes with one role, said by itself: "Vagabond character", "Knave captains" (for the Knaves of the Deepwood). */
function roleChoiceName(label, role) {
  const who = oneOf(role.replace(/^the /i, '').replace(/ (of|in) .*$/i, ''));
  return !who || label.toLowerCase().includes(who) ? label : `${who[0].toUpperCase()}${who.slice(1)} ${label.toLowerCase()}`;
}
/** What was picked for a setup choice, as a list: { Map: 'Winter', Hirelings: ['Popular Band', 'Flame Bearers'] }. */
const pickedIn = (value) => (value == null ? [] : [].concat(value));
const pickedText = (value) => pickedIn(value).join(', ');
function setupChips(setup) {
  return Object.entries(setup ?? {})
    .map(([label, value]) => `<span class="chip setup"><b>${esc(label)}:</b> ${esc(pickedText(value))}</span>`)
    .join('');
}
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** The same name, also when it's spelled another way: "Squires & Disciples" and "Squires and Disciples". */
const alike = (a, b) => {
  const plain = (x) => x.trim().toLowerCase().replace(/&/g, ' and ').replace(/[‘’`]/g, "'").replace(/[–—]/g, '-').replace(/\s+/g, ' ');
  return plain(a) === plain(b);
};
const lowerFirst = (text) => text.charAt(0).toLowerCase() + text.slice(1);
/** The expansions a recorded game needed, but for one that's what was picked: with "Deck: Exiles & Partisans" that says it. */
const boxesToTell = (record, table) => playedBoxes(record, table).filter((name) => !Object.values(record.setup ?? {}).flatMap(pickedIn).some((v) => alike(v, name)));
function expansionChips(names) {
  return names.map((n) => `<span class="chip exp">${esc(n)}</span>`).join('');
}

function playerColor(id) {
  const i = state.data.players.findIndex((p) => p.id === id);
  return AVATAR_COLORS[(state.data.players[i]?.color ?? Math.max(i, 0)) % AVATAR_COLORS.length];
}
/** Give every player a fixed colour, so removing someone doesn't repaint the others. */
function stampColors(data) {
  data.players.forEach((p, i) => {
    if (p.color == null) p.color = i % AVATAR_COLORS.length;
  });
}
function unusedColor(data) {
  const used = new Set(data.players.map((p) => p.color));
  const free = AVATAR_COLORS.findIndex((_, i) => !used.has(i));
  return free >= 0 ? free : data.players.length % AVATAR_COLORS.length;
}
function initials(name) {
  return name.trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '?';
}
function avatar(id, size = '') {
  return `<span class="avatar ${size}" style="--c:${playerColor(id)}" aria-hidden="true">${esc(initials(playerName(id)))}</span>`;
}
function placeBadge(rank, say = String) {
  if (!rank) return '<span class="place unranked" title="Didn’t win">–</span>'; // winner-only games
  const cls = rank <= 3 ? `p${rank}` : '';
  return `<span class="place ${cls}" title="${ordinal(rank)} place">${say(rank)}</span>`;
}
// Cooperative games: everyone plays together against the game, so a recorded co-op game has a team result
// (`coop: { won, score? }`) and no places. They never count towards the leaderboard averages.
const isCoopGame = (libraryGame) => libraryGame?.coop === true;
// Games against each other, and of those the ones with places. When everyone lost (`nobodyWon`: the game beat them all)
// there are none, so like co-op games it counts for no leaderboard; in your statistics it's one you played and didn't win.
const versus = (games) => games.filter((g) => !g.coop);
const competitive = (games) => versus(games).filter((g) => !g.nobodyWon);
/** What a team is called: "Team A", or its own name in a game where the teams are always the same (Mr. X, the detectives). */
const TEAMS = 'ABCDEFGHIJ';
const teamName = (team) => (/^[A-J]$/.test(team) ? `Team ${team}` : team);
/** A recorded game's teams, best first: [{ team, rank, results }], teammates by name; null when everyone played for themselves. */
function teamsIn(game) {
  const teams = new Map();
  for (const r of game.results) teams.set(r.team, [...(teams.get(r.team) ?? []), r]);
  if (teams.size < 2 || teams.has(undefined)) return null; // (a game nobody won may not say who was on which side)
  const byName = (a, b) => playerName(a.playerId).localeCompare(playerName(b.playerId));
  return [...teams].map(([team, results]) => ({ team, rank: results[0].rank, results: results.sort(byName) })).sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0) || a.team.localeCompare(b.team));
}
/** The names of the teams, in a game where they're always the same, or null. */
const sidesOf = (libraryGame) => (libraryGame?.sides?.length >= 2 ? libraryGame.sides : null);
/** Is it played in teams? (`teamSize` is from before you said how many teams when recording: any number means it is.) */
const inTeams = (libraryGame) => libraryGame?.teamSize >= 2 || Boolean(sidesOf(libraryGame));
/** How a game is played and won, besides co-op, for its chips: what's different from most. */
const ruleChips = (g) =>
  [
    sidesOf(g) ? esc(sidesOf(g).join(' vs ')) : !inTeams(g) ? '' : sizesOf(g).some((x) => !byCount(x.size)) ? `Teams of ${sizesOf(g)[0].size}` : 'In teams',
    g.winnerOnly ? 'Winners and losers' : '',
    g.canLose ? 'The game can beat you all' : '',
    g.lowWins ? 'Fewest points win' : '',
  ].filter(Boolean);
// Solo: one player against the game, in a game that can be played alone (min players 1). It's recorded like a
// co-op game, won or lost with an optional score, so it stays off the leaderboard too.
const isSolo = (record) => Boolean(record.coop) && record.results.length === 1;
const canPlaySolo = (libraryGame) => libraryGame?.minPlayers === 1;
/** "Won together · score 23", "Lost", or for a solo game "Won solo · score 42" and "Lost solo". */
function coopOutcome(game) {
  if (isScenarioSession(game) && game.coop.won) {
    const lib = gameById(game.gameId);
    const name = groupOfRecord(groupsOf(lib), game)?.name;
    return `Completed ${scenarioText(lib, scenarioList(game)).toLowerCase()}${name ? ` · ${name}` : ''}`;
  }
  const result = game.coop.won ? (isSolo(game) ? 'Won solo' : 'Won together') : isSolo(game) ? 'Lost solo' : 'Lost';
  return `${result}${game.coop.score != null ? ` · score ${game.coop.score}` : ''}`;
}
/** Co-op sessions of a scenario-driven game: they record missions completed, not a win or a loss. */
const isScenarioSession = (game) => Boolean(game.coop && scenarioList(game).length);
/** History's result line for a co-op game. A completed scenario session gets labelled facts:
 * "Completed missions: 1–4" and "Group: Orreveien crew" (when the group has a name). */
function coopOutcomeHTML(game) {
  if (!(isScenarioSession(game) && game.coop.won)) return `<p class="coop-outcome ${game.coop.won ? 'won' : 'lost'}">${esc(coopOutcome(game))}</p>`;
  const lib = gameById(game.gameId);
  const list = scenarioList(game);
  const group = groupOfRecord(groupsOf(lib), game);
  const fact = (label, value) => `<span class="fact"><span class="fact-label">${esc(label)}:</span> <span class="fact-value">${esc(value)}</span></span>`;
  return `<p class="session-facts">${fact(`Completed ${scenarioWord(lib, list.length)}`, numberRuns(list))}${
    group?.name ? fact('Group', group.name) : ''
  }</p>`;
}
/** "3 won, 1 lost" for a set of co-op games. */
function coopTally(games) {
  const won = games.filter((g) => g.coop.won).length;
  return `${won} won, ${games.length - won} lost`;
}
/** "Emil wins", "Emil & Inger win", or "Nobody won". */
function winLine(game) {
  if (game.nobodyWon) return 'Nobody won';
  const many = game.results.filter((r) => r.rank === 1).length > 1;
  return `${winnersOf(game)} ${many ? 'win' : 'wins'}`;
}
/* Scenario-driven games (like the missions in Bomb Busters): numbered 1…scenarioCount.
   A recorded session lists the scenarios it covered (`scenarios: [2, 5, 6, 7, 9]`; older sessions have a range
   `scenario`…`scenarioTo`). They all count as done, except that in an old co-op session that was lost, the last
   one only counts as tried.
   Progress is kept per group of players: the people who played a session are its group, so the same people again
   carry on where they left off. Groups are stored on the library game (`campaigns: [{ id, name?, players, done? }]`)
   when a session is recorded, and can be named. A session can be counted for another group by hand (`campaign`),
   for when someone is missing or joins. Sessions recorded before groups existed belong to the group of exactly
   their players (an unsaved "implicit" group until a session or a tick saves it). The scorekeeper can tick
   scenarios off by hand (group.done; scenariosDone on the game, from before groups, belongs to the first group). */
const scenarioLabel = (libraryGame) => libraryGame?.scenarioLabel || 'Scenario';
/** In a sentence: "mission", or with more than one "missions". */
const scenarioWord = (libraryGame, n = 2) => (n === 1 ? scenarioLabel(libraryGame) : many(scenarioLabel(libraryGame))).toLowerCase();
const campaignsOf = (libraryGame) => libraryGame?.campaigns ?? [];
const playerKey = (ids) => [...ids].sort();
/** The scenarios a recorded session covered. */
function scenarioList(record) {
  if (Array.isArray(record.scenarios)) return record.scenarios;
  if (!record.scenario) return [];
  const to = Math.max(record.scenario, record.scenarioTo ?? record.scenario);
  return Array.from({ length: to - record.scenario + 1 }, (_, i) => record.scenario + i);
}
/** The runs in some numbers, each as its first and last: 2, 5, 6, 7 is [[2, 2], [5, 7]]. */
function runsOf(numbers) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const runs = [];
  for (const n of sorted) {
    const last = runs.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else runs.push([n, n]);
  }
  return runs;
}
/** "2, 5–7 and 9": runs of numbers squeezed into ranges. */
const numberRuns = (numbers) => joinNames(runsOf(numbers).map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)));
/** "Mission 4" or "Missions 2, 5–7 and 9". */
function scenarioText(libraryGame, numbers) {
  const label = scenarioLabel(libraryGame);
  return `${new Set(numbers).size > 1 ? many(label) : label} ${numberRuns(numbers)}`;
}
/** Every group of a scenario game: the saved ones, then the implicit ones from sessions recorded before groups. */
function groupsOf(libraryGame) {
  const saved = campaignsOf(libraryGame);
  const implicit = [];
  for (const r of state.data.games) {
    if (r.gameId !== libraryGame?.id || r.campaign || !scenarioList(r).length) continue;
    const players = playerKey(gamePlayers(r));
    if (saved.some((g) => g.players && sameIds(g.players, players))) continue;
    const id = `p:${players.join(',')}`;
    if (!implicit.some((g) => g.id === id)) implicit.push({ id, players, implicit: true });
  }
  return [...saved, ...implicit];
}
/** The group a recorded session counts for: the one it was assigned to, else the one of exactly its players. */
function groupOfRecord(groups, record) {
  if (record.campaign) return groups.find((g) => g.id === record.campaign) ?? null;
  const players = gamePlayers(record);
  return groups.find((g) => g.players && sameIds(g.players, players)) ?? null;
}
/** A group's players, by name, in the order of the Players page. */
const groupNames = (group) => joinNames(state.data.players.filter((p) => group?.players?.includes(p.id)).map((p) => p.name));
/** "Family" or, unnamed, "Emil, Ida & Inger". */
function groupLabel(group) {
  return group?.name || groupNames(group) || 'Group';
}
/** Progress for one group (or the whole game while there are no groups yet). 'new' is a group not saved yet. */
function scenarioProgress(libraryGame, groupId) {
  const count = libraryGame?.scenarioCount ?? 0;
  const groups = groupsOf(libraryGame);
  const group = groups.find((g) => g.id === groupId) ?? null;
  const byGame = new Set();
  const tried = new Map(); // scenario → times played
  if (groupId !== 'new') {
    for (const g of state.data.games) {
      if (g.gameId !== libraryGame?.id) continue;
      const list = scenarioList(g);
      if (!list.length || (groups.length && groupOfRecord(groups, g) !== group)) continue;
      const lostLast = g.coop && !g.coop.won ? Math.max(...list) : null; // old lost sessions: the last one was only tried
      for (const n of list) {
        tried.set(n, (tried.get(n) ?? 0) + 1);
        if (n !== lostLast) byGame.add(n);
      }
    }
  }
  // Ticked off by hand: on the group, plus the game's list from before groups for the first group (or a first new one).
  const legacy = !groups.length || group === groups[0] ? libraryGame?.scenariosDone ?? [] : [];
  const byHand = new Set([...(group?.done ?? []), ...legacy].filter((n) => !byGame.has(n)));
  const done = new Set([...byGame, ...byHand].filter((n) => n >= 1 && n <= count));
  return { count, done, byGame, byHand, tried, group };
}
/** The first scenario not done yet for a group, to start the record form on. */
function nextScenario(libraryGame, groupId) {
  const { count, done } = scenarioProgress(libraryGame, groupId);
  for (let n = 1; n <= count; n++) if (!done.has(n)) return n;
  return null;
}
/** The group of exactly the players ticked as playing in the form, or 'new' when they've never played it together. */
function autoGroup() {
  const game = gameById(draft.gameId);
  const players = playerKey(draftPlaying().map((p) => p.id));
  return groupsOf(game).find((g) => g.players && sameIds(g.players, players))?.id ?? 'new';
}
/** Follow the players: unless a group was picked by hand, switch to the group of whoever is playing now. */
function syncGroup(force = false) {
  const game = gameById(draft.gameId);
  if (!game?.scenarioCount || (draft.campaignManual && !force)) return;
  const id = autoGroup();
  if (!force && id === draft.campaign) return;
  draft.campaign = id;
  draft.campaignName = groupsOf(game).find((g) => g.id === id)?.name ?? '';
  const next = nextScenario(game, id);
  draft.scenarios = next ? [[next, '']] : [];
}
/** Start the form's scenario picker for the chosen game: the group of these players, the next scenario pre-picked. */
function resetDraftScenarios() {
  draft.campaignManual = false;
  draft.campaign = null;
  draft.scenarios = [];
  syncGroup(true);
}
/** Save a session's group: the picked one, else the one of exactly its players (created if new); then its name. */
function assignGroup(data, gameId, record, plan) {
  const lib = data.library.find((x) => x.id === gameId);
  if (!lib) return;
  lib.campaigns ??= [];
  let group = lib.campaigns.find((c) => c.id === plan.choice);
  if (!group) {
    const players = plan.choice?.startsWith('p:') ? plan.choice.slice(2).split(',') : plan.players;
    group = lib.campaigns.find((c) => c.players && sameIds(c.players, players));
    if (!group) {
      group = { id: store.newId('c'), players: playerKey(players) };
      lib.campaigns.push(group);
    }
  }
  if (plan.name) group.name = plan.name;
  else delete group.name;
  record.campaign = group.id;
}
function winnersOf(game) {
  return joinNames(game.results.filter((r) => r.rank === 1).map((r) => playerName(r.playerId)));
}
/* Tournaments: a game night, a weekend, a trip, each with its own players; and leagues, which keep going in seasons.
   A league has the players; each of its seasons is a tournament inside it (kind 'season', `league` its league) with
   the league's players, and holds the games played while it ran. A game counts for every tournament (or season) in
   its `tournaments`; never for a league itself. */
const tournamentById = (id) => state.data.tournaments.find((t) => t.id === id);
const isSeason = (t) => t?.kind === 'season';
const isLeague = (t) => t?.kind === 'league';
const kindName = (t) => (isSeason(t) ? 'season' : isLeague(t) ? 'league' : 'tournament');
const leagueOf = (t) => (isSeason(t) ? tournamentById(t.league) : null);
/** A league's seasons, first to latest. */
const seasonsOf = (league) => state.data.tournaments.filter((t) => isSeason(t) && t.league === league.id);
/** The season a league's new games go to: its running one (the latest, if somehow more than one runs). */
const currentSeason = (league) => seasonsOf(league).findLast((t) => t.open) ?? null;
/** A season says which league it's in: "Thursdays · Season 2". */
const tournamentTitle = (t) => (isSeason(t) && leagueOf(t) ? `${leagueOf(t).name} · ${t.name}` : t.name);
/** What games count for: tournaments and seasons (not leagues), running ones. */
const openTournaments = () => state.data.tournaments.filter((t) => t.open && !isLeague(t));
/** Running ones first, newest first within each group. */
function tournamentsInOrder() {
  const newest = [...state.data.tournaments].reverse();
  return [...newest.filter((t) => t.open), ...newest.filter((t) => !t.open)];
}
/** A tournament (or league, or season) you're part of: you play in it or started it. Everyone sees only theirs, an
 * admin too (they can still open any by its link, to look after it). Without the database: every one. */
function isMine(t) {
  if (state.mode !== 'db' || !myPerson()) return true;
  const holder = isSeason(t) ? leagueOf(t) : t;
  if (!holder) return false;
  return rosterIds(holder).includes(myPerson()) || Boolean(dbRows()?.tournaments.find((x) => x.id === holder.id)?.started_by_me);
}
/** What people play in, as their pages list it: tournaments and leagues (a league stands for its seasons). */
const competitionsInOrder = () => tournamentsInOrder().filter((t) => !isSeason(t));
/** What a game can count for, running ones first: tournaments and seasons. */
const countableInOrder = () => tournamentsInOrder().filter((t) => !isLeague(t));
/** The games that count for it; a league's are all its seasons'. */
function tournamentGames(id) {
  const t = tournamentById(id);
  if (isLeague(t)) {
    const seasons = new Set(seasonsOf(t).map((x) => x.id));
    return state.data.games.filter((g) => g.tournaments?.some((x) => seasons.has(x)));
  }
  return state.data.games.filter((g) => g.tournaments?.includes(id));
}
/** Who plays in it: a season's players are its league's. */
const rosterIds = (t) => ((isSeason(t) ? leagueOf(t)?.players : t?.players) ?? []).filter(playerById);
/** The page that shows it: a running season is shown on its league's page. */
const pageOf = (id) => {
  const t = tournamentById(id);
  return isSeason(t) && t.open && leagueOf(t) ? t.league : id;
};
const sameIds = (a, b) => a.length === b.length && a.every((id) => b.includes(id));
const gamePlayers = (game) => game.results.map((r) => r.playerId);
/**
 * Who a tournament's leaderboard ranks: its players (a season: its league's), and anyone removed since (they keep their
 * place). Someone who dropped in for a game isn't ranked; their result still counts for everyone else's place.
 */
function rankedIn(t) {
  const ids = new Set(rosterIds(t));
  for (const g of tournamentGames(t.id)) for (const id of gamePlayers(g)) if (isRemoved(id)) ids.add(id);
  return ids;
}
/** The ways a leaderboard can rank its players (scoring.js works them out): what each is called, the number its
 * table shows, and the line under the table that says how it works. */
const RANKING = {
  avg: { label: 'Average place', column: 'Avg', value: (r) => r.avg.toFixed(2), mine: (r) => `avg ${r.avg.toFixed(2)}`, rule: 'Lowest average wins: a win scores 1, last place 4. Ties go to most wins.',
    more: 'Every game is scored from 1 (won) to 4 (last), however many played. Level on average? Most wins goes ahead, then most 2nd places, and so on.' },
  wins: { label: 'Most wins', column: 'Wins', value: (r) => String(r.wins), mine: (r) => plural(r.wins, 'win'), rule: 'Most games won goes first. Level on wins, the better average place goes ahead.' },
  winrate: { label: 'Win rate', column: 'Won', value: (r) => `${Math.round((100 * r.wins) / r.played)}%`, mine: (r) => `${Math.round((100 * r.wins) / r.played)}% won`, rule: 'The biggest share of their games won goes first. Level, more wins goes ahead.' },
  beaten: { label: 'Players beaten', column: 'Beaten', value: (r) => String(r.beaten), mine: (r) => `${r.beaten} beaten`, rule: 'A point for every player finished ahead of, in every game. Level, the better average place goes ahead.' },
  points: { label: 'Points per place', column: 'Pts', value: (r) => String(r.points), mine: (r) => plural(r.points, 'point'), rule: '3 points for a win, 2 for 2nd, 1 for 3rd. Level, the better average place goes ahead.' },
};
/** How a tournament ranks its players, and so who wins it: its own setting; a season's is its league's unless it kept
 * the one it finished under. */
function rankingOf(t) {
  const own = t?.ranking ?? (isSeason(t) ? leagueOf(t)?.ranking : null);
  return RANKINGS.includes(own) ? own : 'avg';
}
/** How you're looking at a leaderboard right now: its own ranking, or another you picked (this visit only). */
const viewRankingOf = (t) => state.rankView[t.id] ?? rankingOf(t);
/** A tournament's (or season's, or league's over every season) leader table, ranked its own way unless said. */
const standingsFor = (t, games = tournamentGames(t.id), ranking = rankingOf(t)) => computeStandings(competitive(games), state.data.players, rankedIn(t), ranking);
/** Who's ahead (running) or who won (finished): names of everyone in 1st place, or '' with no games. */
function tournamentLeaders(id) {
  const rows = standingsFor(tournamentById(id));
  return joinNames(rows.filter((r) => r.position === 1).map((r) => r.name));
}
function dateSpan(games) {
  if (!games.length) return '';
  const dates = games.map((g) => g.date).sort();
  const [first, last] = [dates[0], dates.at(-1)];
  return first === last ? fmtDate(first) : `${fmtDate(first, 'short')} – ${fmtDate(last)}`;
}
/** One line about a tournament: "Running · 3 games · Kim leads" or "Finished · won by Kim · 4 games · 24 Dec 2026". */
function tournamentSummary(t) {
  if (isLeague(t)) {
    const season = currentSeason(t);
    const games = season ? tournamentGames(season.id) : [];
    const leaders = season ? tournamentLeaders(season.id) : '';
    const lead = leaders ? ` · ${leaders} ${leaders.includes('&') ? 'lead' : 'leads'}` : '';
    return `League · ${season ? season.name : 'between seasons'} · ${games.length ? plural(games.length, 'game') : 'no games yet'}${lead}`;
  }
  const games = tournamentGames(t.id);
  const leaders = tournamentLeaders(t.id);
  const kind = isSeason(t) ? 'Season' : 'Tournament';
  if (t.open) {
    const lead = leaders ? ` · ${leaders} ${leaders.includes('&') ? 'lead' : 'leads'}` : '';
    return `${kind} · running · ${games.length ? plural(games.length, 'game') : 'no games yet'}${lead}`;
  }
  return games.length ? `${kind} · finished · won by ${leaders} · ${plural(games.length, 'game')} · ${dateSpan(games)}` : `${kind} · finished · no games`;
}
/** The tournament the Leaderboard puts on top and History shows: the one picked, else the newest running one. */
function selectedTournament() {
  const picked = tournamentById(state.board);
  if (isLeague(picked) && currentSeason(picked)) return currentSeason(picked);
  if (picked && !isLeague(picked)) return picked;
  const order = countableInOrder().filter(isMine);
  return order.find((t) => t.open && !isSeason(t)) ?? order.find((t) => t.open) ?? order[0] ?? null;
}

/** A running tournament: a green Live tag (the word comes from the style sheet); a finished one has the gold crown. */
const RUNNING = '<span class="live-tag" aria-hidden="true"></span>';
const crown = (cls = 'crown') =>
  `<svg class="${cls}" viewBox="0 0 48 32" aria-hidden="true"><path d="M4 28 L2 8 L14 17 L24 3 L34 17 L46 8 L44 28 Z" fill="var(--gold)" stroke="var(--ink)" stroke-width="3" stroke-linejoin="round"/><circle cx="24" cy="20" r="3" fill="var(--red)" stroke="var(--ink)" stroke-width="2"/></svg>`;
/** A card game's picture: two fanned cards, a spade behind a heart. (Drawn, as phones may show ♥ as an emoji.) */
const CARDS = `<div class="lib-fallback cards-pic" aria-hidden="true"><svg viewBox="0 0 48 48" stroke="var(--ink)" stroke-width="2.5" stroke-linejoin="round"><g transform="translate(17.5 24.5) rotate(-13)"><rect x="-10.5" y="-15" width="21" height="30" rx="3.5" fill="#fff"/><path transform="translate(-3.6 -7.2) scale(.75)" d="M0 -6C7 -.5 5.5 4 2.8 4 1.6 4 .8 3.4 .5 2.6L1.6 6.2H-1.6L-.5 2.6C-.8 3.4 -1.6 4 -2.8 4 -5.5 4 -7 -.5 0 -6Z" fill="var(--ink)" stroke="none"/></g><g transform="translate(30.5 24.5) rotate(11)"><rect x="-10.5" y="-15" width="21" height="30" rx="3.5" fill="#fff"/><path transform="translate(0 .6) scale(1.3)" d="M0 6C-8 -.5 -6 -6 -2.8 -6 -1.2 -6 0 -4.8 0 -3.6 0 -4.8 1.2 -6 2.8 -6 6 -6 8 -.5 0 6Z" fill="var(--red)" stroke="none"/></g></svg></div>`;
const DIE = `<svg class="die" viewBox="0 0 64 64" aria-hidden="true"><rect x="4" y="4" width="56" height="56" rx="13" fill="var(--paper)" stroke="var(--ink)" stroke-width="4"/><g fill="var(--ink)"><circle cx="20" cy="20" r="5"/><circle cx="44" cy="20" r="5"/><circle cx="32" cy="32" r="5"/><circle cx="20" cy="44" r="5"/><circle cx="44" cy="44" r="5"/></g></svg>`;

function emptyState(title, text, href, cta, attrs = '') {
  return `<section class="card empty">${DIE}<h2>${esc(title)}</h2><p>${esc(text)}</p>${
    href ? `<a class="btn primary" href="${href}" ${attrs}>${esc(cta)}</a>` : ''
  }</section>`;
}

let toastTimer;
function toast(message, kind = '', ms = 3200) {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = 'toast'), kind === 'error' ? Math.max(ms, 6000) : ms);
}

/* =========================================================================
   Saving
   ========================================================================= */
function setSaving(on) {
  state.saving = on;
  document.body.classList.toggle('is-saving', on);
  if (on && state.mode === 'github') toast('Saving to GitHub…', 'pending', 30000);
  if (on && state.mode === 'db') toast('Saving…', 'pending', 30000);
}

/**
 * Make a change and save it: a commit on GitHub (scorekeeper) or this browser (local test mode).
 * `change(data)` edits the data it is given (or returns replacement data). If GitHub's copy moved on
 * since it was loaded (e.g. a save from another device), the change is re-applied to the latest copy.
 * On failure nothing changes and an error is shown. Returns true when saved.
 */
async function persist(message, change) {
  if (!canEdit()) {
    toast(state.mode === 'db' ? 'Sign in on the front page to make changes.' : 'Only the scorekeeper can make changes.', 'error');
    return false;
  }
  if (state.saving) return false;
  const apply = (data) => {
    const copy = structuredClone(data);
    return change(copy) ?? copy;
  };
  const before = state.data;
  setSaving(true);
  try {
    state.data = apply(before);
    if (state.mode === 'github') await commitToGitHub(message, apply);
    else if (state.mode === 'db') await saveToDatabase(message);
    else if (!store.saveLocal(state.data)) throw new Error('This browser’s storage is full. Try smaller pictures.');
    return true;
  } catch (err) {
    state.data = before;
    if (err.kind === 'conflict') {
      // Someone else changed it first: show the latest, so the change can be made again on top.
      await refreshFromDatabase().catch(() => {});
      render();
    }
    toast(err.message, 'error');
    return false;
  } finally {
    setSaving(false);
    updateBanner();
  }
}

async function commitToGitHub(message, apply) {
  const token = store.getToken();
  try {
    state.sha = await store.saveToGitHub(token, state.data, state.sha, message);
  } catch (err) {
    if (err.status !== 409) throw err;
    const latest = await store.loadFromGitHub(token);
    state.data = apply(latest.data);
    state.sha = await store.saveToGitHub(token, state.data, latest.sha, message);
  }
}

/**
 * Shared database: send what changed (compared with what was loaded) in one go, then load again, which also brings
 * in what others saved. Updates carry the version they were based on, so someone else's newer change is never
 * overwritten: the database refuses with a conflict instead.
 */
async function saveToDatabase(message) {
  const groupId = currentGroupId();
  const ops = changesFor(state.db.rows, state.data, { groupId, newId: store.newId });
  const pictures = pictureChanges(state.db.rows, state.data); // your own, saved with the rest but not in the change log
  if (ops.length || pictures) await db.applyChanges(ops, message, groupId, pictures);
  await refreshFromDatabase();
}

async function refreshFromDatabase() {
  const rows = await db.loadAll({ asPlayer: Boolean(state.playerView && state.db.account) });
  state.db.rows = rows;
  state.data = documentFromRows(rows);
}

/** The group new tournaments, players and games go into: the first one the signed-in player is in. */
function currentGroupId() {
  const { memberships, groups, me } = state.db.rows;
  return memberships.find((m) => m.person_id === me.person)?.group_id ?? groups[0]?.id ?? null;
}

function localIsChanged() {
  if (state.mode !== 'local') return false;
  return !store.sameData(state.data, state.siteData);
}

function updateBanner() {
  const el = $('#sync-banner');
  let html = '';
  if (state.connectError) {
    html = `<span><strong>Couldn’t connect to GitHub.</strong> ${esc(state.connectError)}</span>
      <span class="banner-actions">
        <button class="btn small primary" data-action="reload">Try again</button>
        <button class="btn small ghost" data-action="sign-out">Sign out</button>
      </span>`;
  }
  el.hidden = !html;
  el.innerHTML = html ? `<div class="wrap banner-inner">${html}</div>` : '';
}

/** Home and History: pick a tournament or a league's season. Running ones first, then finished ones. */
function tournamentPickerHTML(current) {
  const order = countableInOrder();
  const option = (t) => `<option value="${esc(t.id)}" ${t === current ? 'selected' : ''}>${esc(tournamentTitle(t))}</option>`;
  const group = (label, list) => (list.length ? `<optgroup label="${label}">${list.map(option).join('')}</optgroup>` : '');
  return `<label class="field"><span>Showing</span><select data-role="board-filter">${group('Running', order.filter((t) => t.open))}${group(
    'Finished',
    order.filter((t) => !t.open)
  )}</select></label>`;
}
function bindBoardPicker(root) {
  $('[data-role="board-filter"]', root)?.addEventListener('change', (e) => {
    state.board = e.target.value || null;
    render();
  });
}


/* =========================================================================
   Home (tap the banner): the leaderboard of the selected tournament
   ========================================================================= */
/**
 * The front page. In the shared database: your profile when you're signed in as a player, otherwise a page to sign
 * in. With the data file (no logins), the leaderboard.
 */
function renderHome(root) {
  if (state.mode !== 'db') return renderLeaderboard(root);
  if (myPerson()) return renderProfile(root);
  return renderWelcome(root);
}

/* =========================================================================
   Your page (the front page when you're signed in as a player)
   ========================================================================= */
const PROFILE_GAMES = 5; // your latest games on your page; "See all" opens My games history

/** Your place in a tournament: "2nd of 4 · avg 2.20", or why there's none yet. */
function standingIn(t, personId) {
  if (isLeague(t)) return currentSeason(t) ? `${currentSeason(t).name} · ${standingIn(currentSeason(t), personId)}` : 'Between seasons';
  const games = tournamentGames(t.id);
  const rows = standingsFor(t, games);
  const mine = rows.find((r) => r.playerId === personId);
  if (mine) return `${ordinal(mine.position)} of ${rows.length} · ${RANKING[rankingOf(t)].mine(mine)}`;
  return games.length ? 'No placed games yet' : 'No games yet';
}

/** One of your games: your result, the game, when, what it counted for, and who else played. */
/** Your friends: the people you play with, added or befriended (by the same rules for everyone: an admin's pickers have
 * the whole group, Friends doesn't). */
function myFriends() {
  const me = myPerson();
  return state.data.players.filter((p) => p.id !== me && sharesGroup(p.id) && inMyLists(p.id, { everyone: false })).sort(byName);
}

/** Not joined yet: your friends who haven't joined, each with how many games you played together, and Invite (where you
 * may). Opened from Friends on your page; players who look like the same person twice are pointed out here. */
function renderNotJoined(root) {
  const me = myPerson();
  if (!me) return renderHome(root);
  const notYet = myFriends().filter((p) => !isClaimed(p.id));
  const together = (pid) => state.data.games.filter((g) => gamePlayers(g).includes(pid) && gamePlayers(g).includes(me)).length;
  const row = (p) => {
    const n = together(p.id);
    return `<div class="card pf-row nj-row">
      <button type="button" class="nj-open" data-action="show-player" data-id="${esc(p.id)}">${avatar(p.id, 'sm')}<span class="pf-row-text"><strong class="nj-name">${esc(p.name)}${twinTag(p.id)}</strong><span class="muted">${
        n ? `${plural(n, 'game')} together` : 'No games together yet'
      }</span></span></button>
      ${canInvite(p.id) ? `<button type="button" class="btn small needs-edit" data-action="invite-player" data-id="${esc(p.id)}">Invite</button>` : ''}
    </div>`;
  };
  root.innerHTML = `
    <div class="view-head">
      <div>
        <a class="back-link" href="#home">‹ Your page</a>
        <h1>Not joined yet</h1>
      </div>
      <button type="button" class="btn needs-edit" data-action="find-friends">+ Add player</button>
    </div>
    ${duplicateHintsHTML()}
    ${notYet.length ? `<div class="pf-list">${notYet.map(row).join('')}</div>` : emptyState('Everyone has joined', 'Players you add show up here until they join.', '#home', 'Go to your page')}`;
}

/** How a game went for someone, as a badge: their place, or ✓ or ✗ for a co-op game or one nobody won; '' if they weren't in it. */
function resultBadge(game, personId) {
  const r = game.results.find((x) => x.playerId === personId);
  if (!r) return '';
  if (game.coop) return `<span class="place ${game.coop.won ? 'co-won' : 'co-lost'}" title="${esc(coopOutcome(game))}">${game.coop.won ? '✓' : '✗'}</span>`;
  if (game.nobodyWon) return '<span class="place co-lost" title="Nobody won">✗</span>';
  return placeBadge(game.winnerOnly && r.rank > 1 ? 0 : r.rank, ordinal);
}

/** The start of a closed game's card, in every list of games: the game's box (or a card game's two cards) with your place on its
 * corner. Without a picture just your place, or if you weren't in it either (on a tournament's page) the game's initials. */
function boxAndPlaceHTML(game) {
  const lib = gameById(game.gameId);
  const badge = resultBadge(game, myPerson());
  const box = lib?.image || isCardGame(lib) ? gameThumbHTML(lib) : badge ? '' : thumbFallback(gameName(game.gameId));
  return `<span class="pf-result pf-boxed">${box ? `<span class="lib-thumb pf-box" aria-hidden="true">${box}</span>` : ''}${badge}</span>`;
}

/** One of your games, closed: the game's box and your place, the game, who played, when and what for. How it went is in
 * the details. named: false on the game's own statistics page, which has its name and picture on top. */
function profileGameHTML(game, personId, { named = true } = {}) {
  const counted = (game.tournaments ?? []).map(tournamentById).filter(Boolean).map(tournamentTitle);
  const facts = [fmtDate(game.date, 'short'), joinNames(counted)].filter(Boolean);
  return `<li class="pf-game" ${accentOf(game.gameId)}>${named ? boxAndPlaceHTML(game) : `<span class="pf-result">${resultBadge(game, personId)}</span>`}
    <span class="pf-game-text">${named ? `<strong>${esc(gameName(game.gameId))}</strong>` : ''}<span class="pf-together">${esc(whoPlayed(game))}</span><span class="muted">${esc(facts.join(' · '))}</span></span></li>`;
}

const SHELF_GAMES = 16; // at most this many on a library's card: two rows on a wide screen (fewer on a phone, by the stylesheet)
/** The way into someone's games library, with a look at it: the games that are first there, each with its picture and a way to its own page. */
function libraryCardHTML(person) {
  const games = gamesIn(person).sort(favoritesFirst(undefined, person));
  const mine = person === myPerson();
  return `<section class="card pf-library">
      <div class="pf-library-head">
        <h2>${esc(libraryTitle(person))}</h2>
        <a class="pf-library-all" href="${libraryHash(person)}" ${mine ? 'data-action="my-library"' : ''}>${games.length ? plural(games.length, 'game') : 'No games yet'} <span aria-hidden="true">›</span></a>
      </div>
      ${games.length ? `<div class="shelf">${libraryEntries(games).slice(0, SHELF_GAMES).map((e) => tileHTML(e, person)).join('')}</div>` : mine ? '<p class="muted">Add the games you own, and they’re here.</p>' : ''}
    </section>`;
}

function renderProfile(root) {
  const me = playerById(myPerson());
  const games = sortGames(state.data.games.filter((g) => gamePlayers(g).includes(me.id))).reverse(); // newest first
  const tournaments = competitionsInOrder().filter((t) => t.players.includes(me.id));
  const running = tournaments.filter((t) => t.open);
  const completed = tournaments.filter((t) => !t.open);
  // Your friends who have joined; the ones who haven't are on a page of their own (Not joined yet).
  const friends = myFriends();
  const joined = friends.filter((p) => isClaimed(p.id));
  const notYet = friends.filter((p) => !isClaimed(p.id));
  const dupes = state.mode === 'db' ? duplicateHints().length : 0;
  const shown = games.slice(0, PROFILE_GAMES);
  const tournamentRow = (t) => `<button type="button" class="card pf-row" data-action="show-board" data-board="${esc(t.id)}">
      <span class="tourney-mark">${t.open ? RUNNING : crown('tb-crown')}</span>
      <span class="pf-row-text"><strong>${esc(t.name)}</strong><span class="muted">${isLeague(t) ? 'League' : 'Tournament'} · ${esc(standingIn(t, me.id))}</span></span>
      <span class="pf-arrow" aria-hidden="true">›</span>
    </button>`;
  const heading = (title, href, link) => `<div class="pf-section-head"><h2>${title}</h2>${href ? `<a href="${href}">${link} ›</a>` : ''}</div>`;
  const chip = (p) =>
    `<button type="button" class="pf-friend" data-action="show-player" data-id="${esc(p.id)}">${avatar(p.id, 'sm')}<span>${esc(p.name)}${twinTag(p.id)}</span></button>`;

  root.innerHTML = `
    <div class="view-head pf-head" style="--accent:${playerColor(me.id)}">
      <div class="lib-thumb pc-tile pf-tile"><div class="lib-fallback">${esc(initials(me.name))}</div></div>
      <div>
        <h1 ${me.name.length > 7 ? 'class="long"' : ''}><button type="button" class="pf-name-btn" data-action="toggle-view-panel" aria-expanded="false" aria-controls="pf-view">${esc(me.name)}</button></h1>
        ${state.playerView && runsAGroup() ? '<button type="button" class="pf-mode" data-action="toggle-view-panel">Player view</button>' : ''}
      </div>
      <button type="button" class="new-btn pf-new needs-edit" popovertarget="new-menu" aria-haspopup="menu">+ New</button>
    </div>

    <div class="card pad pf-view" id="pf-view" hidden>
      ${state.db?.account?.email ? `<p class="muted small">Signed in as <strong>${esc(state.db.account.email)}</strong>.</p>` : ''}
      <div class="btn-row">
        <button type="button" class="btn small" data-action="edit-player" data-id="${esc(me.id)}">Edit your player</button>
        <button type="button" class="btn small ghost" data-action="export">Download a backup</button>
      </div>
      ${
        runsAGroup()
          ? `<label class="pf-switch"><input type="checkbox" data-role="player-view" ${state.playerView ? 'checked' : ''}><span>Player view</span></label>
      <p class="muted small">${
        state.playerView
          ? 'You see the site as a player does: only the people you play with, and no admin buttons. You’re still the admin: switch off to see everyone again.'
          : 'You run the group, so you see everyone in it and can fix anything. Switch on to see the site as a player does.'
      }</p>`
          : ''
      }
    </div>
    ${libraryCardHTML(me.id)}
    <a class="card pf-row pf-stats" href="#stats">
      <span class="pf-row-text">
        <span class="exp-label">My statistics</span>
        <strong>${games.length ? `${games.length} played · ${myTally(games).vs.won} won` : 'No games yet'}</strong>
        <span class="muted">Every game you’ve played, yours or not</span>
      </span>
      <span class="pf-arrow" aria-hidden="true">›</span>
    </a>

    <section class="pf-section">
      ${heading('My tournaments', '', '')}
      ${running.length ? `<div class="pf-list">${running.map(tournamentRow).join('')}</div>` : '<p class="muted">Nothing running right now.</p>'}
      ${
        completed.length
          ? `<details class="pf-done"><summary>Completed tournaments (${completed.length})</summary><div class="pf-list">${completed.map(tournamentRow).join('')}</div></details>`
          : ''
      }
    </section>

    <section class="pf-section">
      <div class="pf-section-head"><h2>Friends</h2><button type="button" class="link-btn pf-add needs-edit" data-action="find-friends">+ Add player</button></div>
      ${joined.length ? `<div class="pf-friends">${joined.map(chip).join('')}</div>` : ''}
      ${
        notYet.length
          ? `<a class="card pf-row pf-notjoined" href="#notjoined"><span class="pf-row-text"><strong>Not joined yet</strong><span class="muted">${esc(
              [plural(notYet.length, 'player'), dupes ? plural(dupes, 'possible duplicate') : ''].filter(Boolean).join(' · ')
            )}</span></span><span class="pf-arrow" aria-hidden="true">›</span></a>`
          : ''
      }
      ${friends.length ? '' : '<p class="muted">Nobody yet: find your friends with + Add player.</p>'}
    </section>

    <section class="pf-section">
      ${heading('My games history', '', '')}
      ${
        games.length
          ? `<ol class="pf-games">${shown.map((g) => myGameHTML(g, me.id)).join('')}</ol>
             <a class="card pf-row pf-all" href="#mygames"><span class="pf-row-text"><strong>See all ${plural(games.length, 'game')}</strong><span class="muted">Your full history</span></span><span class="pf-arrow" aria-hidden="true">›</span></a>`
          : '<p class="muted">No games recorded yet.</p>'
      }
    </section>`;
  $('[data-role="player-view"]', root)?.addEventListener('change', (e) => setPlayerView(e.target.checked));
}

/** An admin's switch: see the site as a player does (what the database sends a player, no admin buttons), or not. */
async function setPlayerView(on) {
  state.playerView = on;
  if (on) localStorage.setItem('bbbgbb:player-view', '1');
  else localStorage.removeItem('bbbgbb:player-view');
  try {
    await refreshFromDatabase();
  } catch (err) {
    toast(err.message, 'error');
  }
  applyMode();
  render();
  toast(on ? 'Player view: the site as a player sees it.' : 'Admin view: everyone in the group, and every fix.');
}

/* =========================================================================
   A friend's page: their games library, the tournaments you're both in, and the games you played together
   ========================================================================= */

/**
 * Who played a game: `first` (a friend, on their page) first, then the others by name, then you ("Angel, Inger & you").
 * Teams: "Ben & you vs Cleo & Dev", your team first (then `first`'s), the rest by name, so it doesn't say who won.
 * Just two, against each other: "You vs Ben", as "Ben & you" would be partners (as in a co-op game).
 */
function whoPlayed(game, first = null) {
  const me = myPerson();
  const line = (players) => {
    const others = players.filter((id) => id !== first && id !== me).map(playerName).sort((a, b) => a.localeCompare(b));
    return joinNames([...(first && players.includes(first) ? [playerName(first)] : []), ...others, ...(me && players.includes(me) ? ['you'] : [])]);
  };
  const players = gamePlayers(game);
  const duel = !game.coop && players.length === 2 ? players.map((id) => [id]) : null;
  const teams = teamsIn(game)?.map((t) => t.results.map((r) => r.playerId)) ?? duel;
  if (!teams) return line(players);
  const lead = (ids) => (ids.includes(me) ? 0 : ids.includes(first) ? 1 : 2);
  return teams.sort((a, b) => lead(a) - lead(b) || line(a).localeCompare(line(b))).map(line).join(' vs ').replace(/^you /, 'You ');
}

/** Head to head: in competitive games, how often each of you finished ahead. */
function headToHead(games, them, me) {
  let mine = 0;
  let theirs = 0;
  for (const g of games) {
    if (g.coop) continue;
    const a = g.results.find((r) => r.playerId === them);
    const b = g.results.find((r) => r.playerId === me);
    if (!a?.rank || !b?.rank || (a.team && a.team === b.team)) continue;
    if (b.rank < a.rank) mine++;
    else if (a.rank < b.rank) theirs++;
  }
  return { mine, theirs };
}

function renderFriend(root) {
  const them = playerById(state.viewParam);
  const me = myPerson();
  if (!them || !me) {
    root.innerHTML = !them
      ? emptyState('No such player', 'They may have been removed.', '#home', 'Go to your page')
      : emptyState('Sign in to see this page', 'It shows what you’ve played together.', '#home', 'Go to the front page');
    return;
  }
  if (them.id === me) {
    location.hash = '#home';
    return;
  }
  const together = sortGames(state.data.games.filter((g) => gamePlayers(g).includes(them.id) && gamePlayers(g).includes(me))).reverse();
  const { mine, theirs } = headToHead(together, them.id, me);
  const shared = competitionsInOrder().filter((t) => t.players.includes(them.id) && t.players.includes(me));
  const running = shared.filter((t) => t.open);
  const completed = shared.filter((t) => !t.open);
  const placeIn = (t, id) => {
    const now = isLeague(t) ? currentSeason(t) : t; // a league: this season's places
    const row = now && standingsFor(now).find((r) => r.playerId === id);
    return row ? ordinal(row.position) : '–';
  };
  const tournamentRow = (t) => `<button type="button" class="card pf-row" data-action="show-board" data-board="${esc(t.id)}">
      <span class="tourney-mark">${t.open ? RUNNING : crown('tb-crown')}</span>
      <span class="pf-row-text"><strong>${esc(t.name)}</strong><span class="muted">${esc(them.name)} ${placeIn(t, them.id)} · you ${placeIn(t, me)}</span></span>
      <span class="pf-arrow" aria-hidden="true">›</span>
    </button>`;
  const shown = state.friendAll ? together : together.slice(0, PROFILE_GAMES);
  // Closed: the game's box with your place, the game, who played, when and what for, and your friend's place on their
  // picture (in a co-op game, or one nobody won, you did the same). Tap it for everyone's, and the rest.
  const gameRow = (g) => {
    const counted = (g.tournaments ?? []).map(tournamentById).filter(Boolean).map(tournamentTitle);
    const theirs = g.coop || g.nobodyWon ? '' : `<span class="pf-theirs" title="${esc(them.name)}’s place">${avatar(them.id, 'sm')}${resultBadge(g, them.id)}</span>`;
    return `<li class="pf-game pf-expandable${canEditPlay(g) ? ' pf-editable' : ''}" ${accentOf(g.gameId)}><details>
      <summary>${boxAndPlaceHTML(g)}<span class="pf-game-text"><strong>${esc(gameName(g.gameId))}</strong>
        <span class="pf-together">${esc(whoPlayed(g, them.id))}</span>
        <span class="muted">${esc([fmtDate(g.date, 'short'), joinNames(counted)].filter(Boolean).join(' · '))}</span></span>${theirs}<span class="pf-more" aria-hidden="true">›</span></summary>
      ${gameDetailsHTML(g)}
    </details></li>`;
  };

  root.innerHTML = `
    <div class="pf-back">${backToYourPage()}</div>
    <div class="view-head pf-head" style="--accent:${playerColor(them.id)}">
      <div class="lib-thumb pc-tile pf-tile"><div class="lib-fallback">${esc(initials(them.name))}</div></div>
      <div>
        <h1>${esc(them.name)}</h1>
        <p class="pf-sum">${isClaimed(them.id) ? 'Joined' : isRemoved(them.id) ? 'Removed' : 'Not joined yet'} · ${plural(together.length, 'game')} together${
          mine + theirs ? ` · head to head: you ${mine}, ${esc(them.name)} ${theirs}` : ''
        }</p>
      </div>
    </div>
    ${playerActionsHTML(them, friendButtons(them)).replace('lib-actions', 'lib-actions pf-actions')}

    ${libraryCardHTML(them.id)}

    <section class="pf-section">
      <div class="pf-section-head"><h2>Tournaments you’re both in</h2></div>
      ${running.length ? `<div class="pf-list">${running.map(tournamentRow).join('')}</div>` : completed.length ? '' : '<p class="muted">None yet.</p>'}
      ${
        completed.length
          ? `<details class="pf-done"><summary>Completed tournaments (${completed.length})</summary><div class="pf-list">${completed.map(tournamentRow).join('')}</div></details>`
          : ''
      }
    </section>

    <section class="pf-section">
      <div class="pf-section-head"><h2>Games together</h2></div>
      ${
        together.length
          ? `<ol class="pf-games">${shown.map(gameRow).join('')}</ol>${
              together.length > shown.length ? `<button type="button" class="btn ghost" data-action="friend-all">Show all ${together.length}</button>` : ''
            }`
          : '<p class="muted">You haven’t played together yet.</p>'
      }
    </section>`;
}

/** Every game you've played, newest first, with Edit and Delete where you're allowed. */
/** A game of yours in a list. One you may change (you recorded it, or you're an admin) opens on a tap, to show
 * Edit and Delete. */
/** One of your games in My games history: your place, the game, when and what for. Tap it for everything about it. named: not on
 * that game's own statistics page, where its name and the way there would say nothing. */
function myGameHTML(g, personId, { named = true } = {}) {
  const inner = profileGameHTML(g, personId, { named }).replace(/^<li[^>]*>/, '').replace(/<\/li>$/, '');
  return `<li class="pf-game pf-expandable${canEditPlay(g) ? ' pf-editable' : ''}" ${accentOf(g.gameId)}><details>
    <summary>${inner}<span class="pf-more" aria-hidden="true">›</span></summary>
    ${gameDetailsHTML(g, { stats: named })}
  </details></li>`;
}

/** Everything about a game, opened from My games history: everyone's place, when it was played
 * (tap that for who recorded it and every edit since), the tournaments it counted for, if any (`on`: the page it's on, which
 * goes without saying), the setup, the notes, your statistics for that game if you played it (`stats`: not on their own page), and
 * Edit and Delete for those who may. */
function gameDetailsHTML(game, { tag = () => '', extra = '', on = null, stats = true } = {}) {
  const counted = (game.tournaments ?? [])
    .map(tournamentById)
    .filter((t) => t && pageOf(t.id) !== on)
    .map((t) => `<a href="#tournament/${encodeURIComponent(pageOf(t.id))}">${esc(tournamentTitle(t))}</a>`);
  const scenario =
    scenarioList(game).length && !(isScenarioSession(game) && game.coop.won)
      ? `<span class="chip setup">${esc(scenarioText(gameById(game.gameId), scenarioList(game)))}</span>`
      : '';
  const choices = scenario + setupChips(game.setup) + expansionChips(boxesToTell(game));
  const fact = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
  const facts = [
    counted.length ? fact('For', joinNames(counted)) : '',
    choices ? fact(scenario || setupChips(game.setup) ? 'Setup' : 'Expansions', `<span class="game-choices">${choices}</span>`) : '',
  ].join('');
  const buttons = [
    stats && gamePlayers(game).includes(myPerson()) ? `<a class="btn small ghost pf-to-stats" href="#stats/${encodeURIComponent(game.gameId)}">My stats</a>` : '',
    canEditPlay(game)
      ? `<button class="btn small ghost" data-action="edit-result" data-id="${esc(game.id)}">Edit</button><button class="btn small ghost danger" data-action="delete-result" data-id="${esc(game.id)}">Delete</button>`
      : '',
  ].join('');
  return `<div class="pf-game-more">
      ${resultListHTML(game, { tag })}
      ${playedHTML(game)}
      ${facts ? `<dl class="pf-facts">${facts}</dl>` : ''}
      ${game.notes ? `<p class="notes">“${esc(game.notes)}”</p>` : ''}
      ${extra}
      ${buttons ? `<div class="pf-game-actions">${buttons}</div>` : ''}
    </div>`;
}

const fmtTime = (ts) => new Date(ts).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const youOr = (id) => (id === myPerson() ? 'you' : id ? playerName(id) : 'someone');

/** When a game was played. In the shared database it opens for its history: who recorded it, and every edit since. */
function playedHTML(game) {
  const played = `<span class="pl-label">Played</span><span>${esc(fmtDate(game.date, 'long'))}</span>`;
  const row = dbRows()?.plays.find((p) => p.id === game.id);
  if (!row) return `<p class="pl-line">${played}</p>`;
  return `<details class="pl-history" data-id="${esc(game.id)}">
    <summary class="pl-line" title="Who recorded it, and what changed since">${played}<span class="pl-more" aria-hidden="true">›</span></summary>
    <ol class="pl-log"><li>${esc(recordedText(row))}</li></ol>
  </details>`;
}
/** "Recorded by you, 30 Dec 2026, 16:30". Games from the old data file have no time of their own. */
function recordedText(row) {
  const by = row.recorded_by_person ? ` by ${youOr(row.recorded_by_person)}` : '';
  return `Recorded${by}, ${!row.created_at || Date.parse(row.created_at) < Date.parse('2001-01-01') ? 'from the old data file' : fmtTime(row.created_at)}`;
}
// Opened: the edits, from the database's change log. Asked for once per version of the game.
const playHistories = new Map(); // "id version" → its edits
document.addEventListener(
  'toggle',
  async (e) => {
    const box = e.target;
    if (!box.classList?.contains('pl-history') || !box.open || box.dataset.shown) return;
    const row = dbRows()?.plays.find((p) => p.id === box.dataset.id);
    if (!row) return;
    box.dataset.shown = 'yes';
    const key = `${row.id} ${row.version}`;
    try {
      if (!playHistories.has(key)) playHistories.set(key, (await db.playHistory(row.id)) ?? []);
    } catch {
      delete box.dataset.shown; // no connection just now: opening it again asks again
    }
    const edits = (playHistories.get(key) ?? []).map(playEditHTML).join('');
    const changed = row.version > 1 && row.updated_at ? `<li>Last changed ${esc(fmtTime(row.updated_at))}</li>` : '';
    box.querySelector('.pl-log').innerHTML = `<li>${esc(recordedText(row))}</li>${edits || changed}`;
  },
  true // 'toggle' doesn't bubble
);
/** One save that changed a recorded game: who, when, and what, each as "Ben: 2nd → 1st". '' for recording it. */
function playEditHTML({ at, person, ops }) {
  if (ops.some((o) => o.table === 'plays' && o.op === 'insert')) return '';
  const said = ops.flatMap(playEditLines);
  return `<li>Changed by ${esc(youOr(person))}, ${esc(fmtTime(at))}${said.length ? `<ul>${said.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}</li>`;
}
function playEditLines({ table, op, person, tournament, was, now }) {
  const lines = [];
  const text = (v, say = String) => (v == null || v === '' || v === false || (Array.isArray(v) && !v.length) ? 'none' : v === true ? 'yes' : say(v));
  const changed = (col, label, say) => {
    if (!(col in now) || text(was[col], say) === text(now[col], say)) return;
    lines.push(`${label}: ${text(was[col], say)} → ${text(now[col], say)}`);
  };
  if (table === 'play_tournaments') {
    const t = tournamentById(tournament);
    return t ? [`${op === 'insert' ? 'Counts for' : 'No longer counts for'} ${tournamentTitle(t)}`] : [];
  }
  if (table === 'results') {
    const name = playerName(person);
    const how = (r) => [r.rank ? ordinal(r.rank) : '', r.score != null ? plural(r.score, 'point') : '', r.team ? teamName(r.team) : '', roleText(r), aimText(r.aim)].filter(Boolean).join(', ');
    if (op === 'insert') return [`${name} added${how(now) ? ` (${how(now)})` : ''}`];
    if (op === 'delete') return [`${name} taken out${how(was) ? ` (${how(was)})` : ''}`];
    changed('rank', name, ordinal);
    changed('score', `${name}’s points`);
    changed('team', `${name}’s team`, teamName);
    changed('role', `${name}’s role`);
    changed('picks', `${name} picked`, (list) => list.join(', '));
    changed('aim', `${name} played for`, aimText);
    changed('turn', `${name} went`, ordinal);
    return lines;
  }
  changed('game_id', 'Game', gameName);
  changed('date', 'Played', (d) => fmtDate(d));
  if ('nobody_won' in now) lines.push(now.nobody_won ? 'Nobody won' : 'Someone won after all');
  changed('won_by', 'Won by');
  if ('coop_won' in now && was.coop_won != null && now.coop_won != null) lines.push(now.coop_won ? 'Lost → won' : 'Won → lost');
  changed('coop_score', 'Score');
  changed('scenarios', 'Scenarios', numberRuns);
  if ('scenario_group_id' in now) lines.push('Counts for another group');
  for (const label of new Set([...Object.keys(was.setup ?? {}), ...Object.keys(now.setup ?? {})])) {
    const [a, b] = [was, now].map((x) => pickedText(x.setup?.[label]) || 'none');
    if (a !== b) lines.push(`${label}: ${a} → ${b}`);
  }
  changed('expansions', 'Expansions', (list) => list.join(', '));
  if ('notes' in now) lines.push(!was.notes ? 'Notes added' : now.notes ? 'Notes changed' : 'Notes removed');
  return lines;
}

function renderMyGames(root) {
  const me = myPerson() && playerById(myPerson());
  if (!me) {
    root.innerHTML = emptyState('Sign in to see your games', 'Your page lists every game you’ve played.', '#home', 'Go to the front page');
    return;
  }
  const games = sortGames(state.data.games.filter((g) => gamePlayers(g).includes(me.id))).reverse();
  root.innerHTML = `
    <div class="view-head"><div><h1>My games history</h1></div></div>
    ${
      games.length
        ? `<ol class="pf-games">${games.map((g) => myGameHTML(g, me.id)).join('')}</ol>`
        : emptyState('No games yet', 'Record one with + New.')
    }`;
}

/* =========================================================================
   My statistics: every game you've played, yours or not, and a page for each (#stats/g-azul). It's about you, so it
   doesn't rank the others: how often you played and won, in all, per game, with whom and with how many.
   ========================================================================= */
const STATS_ROWS = 5; // the latest games, and the people you play with most; "Show all" for the rest

const wonBy = (game, personId) => game.results.find((r) => r.playerId === personId)?.rank === 1;

/**
 * How some of your games went. vs: against others, won with 1st place (shared, or your team's, too). coop and solo: won
 * against the game. Missions are completed, not won or lost, so they only count as played: `decided` is how many games
 * had a win or a loss, and `won` how many of those you won.
 */
function myTally(games) {
  const me = myPerson();
  const plain = games.filter((g) => g.coop && !isScenarioSession(g));
  const count = (list, won) => ({ played: list.length, won: list.filter(won).length });
  const vs = count(versus(games), (g) => wonBy(g, me));
  const coop = count(plain.filter((g) => !isSolo(g)), (g) => g.coop.won);
  const solo = count(plain.filter(isSolo), (g) => g.coop.won);
  return { played: games.length, vs, coop, solo, decided: vs.played + coop.played + solo.played, won: vs.won + coop.won + solo.won };
}
/** "3 of 4 co-op games, 1 of 2 solo games", or '' without any. */
const againstTheGame = ({ coop, solo }) =>
  [coop.played ? `${coop.won} of ${plural(coop.played, 'co-op game')}` : '', solo.played ? `${solo.won} of ${plural(solo.played, 'solo game')}` : ''].filter(Boolean).join(', ');

const statsTableHTML = (heads, rows) => `<div class="card table-card"><table class="standings st-table">
      <thead><tr>${heads.map((h, i) => `<th${i ? ' class="c-num"' : ''}>${h}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((row) => `<tr>${row.map((cell, i) => `<td${i ? ' class="c-num"' : ''}>${cell}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
const statsSectionHTML = (title, body, tool = '') => `<section class="st-section"><div class="st-head"><h2>${title}</h2>${tool}</div>${body}</section>`;
const showAllHTML = (list, n) => `<button type="button" class="btn ghost st-all" data-action="stats-all" data-id="${list}">Show all ${n}</button>`;

/** Were these two in the same team? */
function teammates(game, a, b) {
  const team = (id) => game.results.find((r) => r.playerId === id)?.team;
  return Boolean(team(a)) && team(a) === team(b);
}

/** Everyone you've played with: how many games, how many you won, and how many they won. Once some were in teams: how many
 * you won together, in one team, and how many against each other ("2 of 3"); how many they won only if it isn't just the
 * rest of those (with two teams, one of you always wins). */
function playedWithHTML(games) {
  const me = myPerson();
  const people = new Map();
  let othersWin = false;
  for (const g of versus(games)) {
    for (const { playerId: id } of g.results) {
      if (id === me) continue;
      const p = people.get(id) ?? { id, name: playerName(id), played: 0, you: 0, together: 0, weWon: 0, they: 0 };
      const [won, theyWon] = [wonBy(g, me), wonBy(g, id)];
      p.played += 1;
      if (won) p.you += 1;
      if (teammates(g, me, id)) {
        p.together += 1;
        if (won) p.weWon += 1;
      } else {
        if (theyWon) p.they += 1;
        if (won === theyWon) othersWin = true;
      }
      people.set(id, p);
    }
  }
  if (!people.size) return '';
  const all = [...people.values()].sort((a, b) => b.played - a.played || b.you - a.you || byName(a, b));
  const shown = state.statsAll.has('people') ? all : all.slice(0, STATS_ROWS);
  const outOf = (won, played) => (played ? `<span class="st-of">${won} <small>of ${played}</small></span>` : '–');
  const columns = all.some((p) => p.together)
    ? [
        ['Won together', (p) => outOf(p.weWon, p.together)],
        ['Won against', (p) => outOf(p.you - p.weWon, p.played - p.together)],
        ...(othersWin ? [['They won', (p) => (p.played > p.together ? p.they : '–')]] : []),
      ]
    : [['Played', (p) => p.played], ['You won', (p) => p.you], ['They won', (p) => p.they]];
  return (
    statsTableHTML(
      ['Player', ...columns.map(([heading]) => heading)],
      shown.map((p) => [`<span class="player-cell">${avatar(p.id, 'sm')}<span>${esc(p.name)}${twinTag(p.id)}</span></span>`, ...columns.map(([, cell]) => cell(p))])
    ) + (all.length > shown.length ? showAllHTML('people', all.length) : '')
  );
}

/** With 2, with 3, with 4…: how many games, and how many you won. */
function byPlayerCountHTML(games) {
  const bySize = new Map();
  for (const g of versus(games)) bySize.set(g.results.length, [...(bySize.get(g.results.length) ?? []), g]);
  if (bySize.size < 2) return ''; // always as many of you: one row, saying what the page's top already says
  return statsTableHTML(
    ['Players', 'Played', 'You won'],
    [...bySize].sort(([a], [b]) => a - b).map(([n, list]) => [`<strong>${plural(n, 'player')}</strong>`, list.length, myTally(list).vs.won])
  );
}

/** Who you play with and by number of players (once it's varied), side by side when there's room. Only games against others. */
function versusHTML(games, title) {
  if (!versus(games).length) return '';
  const tables = [
    [title, playedWithHTML(games)],
    ['By number of players', byPlayerCountHTML(games)],
  ].filter(([, table]) => table);
  if (!tables.length) return '';
  return `<div class="st-cols">${tables.map(([heading, table]) => statsSectionHTML(heading, table)).join('')}</div>${versus(games).length < games.length ? '<p class="rule-note">Co-op and solo games aren’t in these: there you play against the game.</p>' : ''}`;
}

const STATS_SORTS = {
  played: ['Most played', (a, b) => b.played - a.played || b.won - a.won || byName(a, b)],
  won: ['Most wins', (a, b) => b.won - a.won || b.played - a.played || byName(a, b)],
  recent: ['Recently played', (a, b) => b.last.localeCompare(a.last) || byName(a, b)],
  name: ['A–Z', (a, b) => byName(a, b)],
};

/** Every game you've played: how often, and how many of those you won (the filled part of its bar). */
function statsGamesHTML(games) {
  const me = myPerson();
  const byGame = new Map();
  for (const g of games) byGame.set(g.gameId, [...(byGame.get(g.gameId) ?? []), g]);
  const rows = [...byGame].map(([id, list]) => ({ id, name: gameName(id), last: lastDate(list), ...myTally(list) })).sort(STATS_SORTS[state.statsSort][1]);
  const most = Math.max(...rows.map((r) => r.played));
  return `<li class="st-labels" aria-hidden="true"><div class="st-row"><span>Game</span><span class="st-n">Played</span><span class="st-n">Won</span></div></li>${rows
    .map((r) => {
      const lib = gameById(r.id);
      const about = [isCoopGame(lib) ? 'Co-op' : '', isCardGame(lib) ? 'Card game' : holdersOf(lib ?? {}).includes(me) ? '' : 'Not in your library'].filter(Boolean).join(' · ');
      return `<li ${accentOf(r.id)}><a class="st-row" href="#stats/${encodeURIComponent(r.id)}">
        <span class="lib-thumb st-tile" aria-hidden="true">${lib ? gameThumbHTML(lib) : thumbFallback(r.name)}</span>
        <span class="st-name"><strong>${esc(r.name)}</strong><span class="st-bar" style="width:${(100 * r.played) / most}%" aria-hidden="true"><i style="width:${(100 * r.won) / r.played}%"></i></span>${
          about ? `<small>${about}</small>` : ''
        }</span>
        <span class="st-n">${r.played}<span class="visually-hidden"> played</span></span>
        <span class="st-n st-won"${r.decided ? '' : ' title="Completed, not won or lost"'}>${r.decided ? `${r.won}<span class="visually-hidden"> won</span>` : '–'}</span>
      </a></li>`;
    })
    .join('')}`;
}

function renderStats(root) {
  const me = myPerson() && playerById(myPerson());
  if (!me) {
    root.innerHTML = emptyState('Sign in to see your statistics', 'They count every game you’ve played.', '#home', 'Go to the front page');
    return;
  }
  const games = sortGames(state.data.games.filter((g) => gamePlayers(g).includes(me.id))).reverse(); // newest first
  if (state.viewParam) return renderGameStats(root, state.viewParam, games.filter((g) => g.gameId === state.viewParam));
  const head = `<div class="view-head"><div><a class="back-link" href="#home">‹ Your page</a><h1>My statistics</h1></div></div>`;
  if (!games.length) {
    root.innerHTML = head + emptyState('No games yet', 'Your statistics start with the first game you play and record.');
    return;
  }
  const t = myTally(games);
  const favorite = mostOften(games);
  const best = mostOften(competitive(games).filter((g) => wonBy(g, me.id)));
  const others = againstTheGame(t);
  root.innerHTML = `${head}
    <section class="stats">
      ${statTile('Played', t.played, plural(new Set(games.map((g) => g.gameId)).size, 'different game'), false)}
      ${statTile('Won', t.vs.won, others ? `and ${others}` : '', false)}
      ${favorite.count > 1 ? statTile('Most played', nameListHTML(favorite.names), plural(favorite.count, 'time')) : '' /* once each: nothing to say yet */}
      ${best.count ? statTile('Most wins', nameListHTML(best.names), plural(best.count, 'win')) : ''}
    </section>
    ${statsSectionHTML(
      'My games',
      `<ol class="card st-games">${statsGamesHTML(games)}</ol>`,
      `<select id="stats-sort" aria-label="Sort my games">${Object.entries(STATS_SORTS)
        .map(([key, [label]]) => `<option value="${key}" ${state.statsSort === key ? 'selected' : ''}>${label}</option>`)
        .join('')}</select>`
    )}
    ${versusHTML(games, 'Who I play with')}`;
  $('#stats-sort', root).addEventListener('change', (e) => {
    state.statsSort = e.target.value;
    $('.st-games', root).innerHTML = statsGamesHTML(games);
  });
  fitNameLists(root);
}

/** Your points in a game, where they were noted: your best (the lowest, in a game where that wins) and your average. */
function myPointsHTML(lib, games) {
  const mine = games.map((g) => g.results.find((r) => r.playerId === myPerson())?.score).filter((x) => x != null);
  if (!mine.length) return '';
  const average = Math.round((10 * mine.reduce((a, b) => a + b, 0)) / mine.length) / 10;
  return statTile('Best points', (lib.lowWins ? Math.min : Math.max)(...mine), mine.length > 1 ? `average ${average} in ${plural(mine.length, 'game')}` : '', false);
}

/** One game's statistics: how you've done, with whom, by number of players, turn order, faction and setup, and the games
 * themselves. */
function renderGameStats(root, gameId, games) {
  const lib = gameById(gameId);
  const back = state.backFrom ?? { hash: '#stats', label: 'My statistics' };
  const backLink = `<a class="back-link" href="${esc(back.hash)}">‹ ${esc(back.label)}</a>`;
  if (!lib || !games.length) {
    root.innerHTML = `${backLink}${emptyState(lib ? `No games of ${lib.name} yet` : 'No such game', lib ? 'Once you’ve played it and it’s recorded, how you’ve done shows up here.' : 'It may have been removed.', '#stats', 'Go to My statistics')}`;
    return;
  }
  const t = myTally(games);
  const kinds = [t.vs, t.coop, t.solo].filter((x) => x.played).length;
  const missions = games.filter(isScenarioSession);
  const done = new Set(missions.flatMap((g) => (g.coop.won ? scenarioList(g) : scenarioList(g).slice(0, -1)))); // lost: all but the last
  const chips = [playerRange(lib), isCoopGame(lib) ? 'Co-op' : '', isCardGame(lib) ? 'Card game' : holdersOf(lib).includes(myPerson()) ? 'In your library' : 'Not in your library'].filter(Boolean);
  const shown = state.statsAll.has('games') ? games : games.slice(0, STATS_ROWS);
  root.innerHTML = `
    ${backLink}
    <div class="view-head st-game" ${accentOf(gameId)}>
      <div class="lib-thumb">${gameThumbHTML(lib)}</div>
      <div class="lib-info"><h1>${esc(lib.name)}</h1><div class="chips">${chips.map((c) => `<span class="chip">${esc(c)}</span>`).join('')}</div></div>
    </div>
    <section class="stats">
      ${statTile('Played', t.played, `last on ${fmtDate(games[0].date)}`, false)}
      ${t.decided ? statTile(t.coop.played && kinds === 1 ? 'Won together' : 'Won', t.won, kinds > 1 ? `with ${againstTheGame(t)}` : '', false) : ''}
      ${missions.length ? statTile(`${esc(many(scenarioLabel(lib)))} completed`, done.size, lib.scenarioCount ? `of ${lib.scenarioCount}` : '', false) : ''}
      ${myPointsHTML(lib, games)}
    </section>
    ${versusHTML(games, 'Who I play it with')}
    <div class="st-more">
      ${coopBoardHTML({ coop: games.filter((g) => g.coop) })}
      ${soloBoardHTML({ coop: games.filter((g) => g.coop) })}
      ${sideStatsHTML(games, myPerson())}
      ${roleStatsHTML(lib, games)}
      ${aimStatsHTML(games)}
      ${turnStatsHTML(games, lib)}
      ${setupStatsHTML(games)}
    </div>
    ${statsSectionHTML('Games', `<ol class="pf-games">${shown.map((g) => myGameHTML(g, myPerson(), { named: false })).join('')}</ol>${games.length > shown.length ? showAllHTML('games', games.length) : ''}`)}
    ${creditsHTML(lib)}`;
}

/** The front page for visitors and logins that aren't a player yet. */
function renderWelcome(root) {
  const { account } = state.db;
  root.innerHTML = `
    <div class="view-head"><div><h1>Welcome</h1></div></div>
    <section class="card pad welcome">
      ${
        account
          ? `<p>You’re signed in${account.email ? ` as <strong>${esc(account.email)}</strong>` : ''}, but not as a player yet.</p>
             <h2>Start playing</h2>
             <form class="inline-add" id="start-form">
               <input name="name" placeholder="Your name" maxlength="60" autocomplete="given-name" aria-label="Your name">
               <button class="btn small primary">Start</button>
             </form>
             <p class="muted small">Got an invite link from someone you play with? Open it on this device instead: you get your games so far.</p>
             <div class="btn-row"><button class="btn ghost" data-action="sign-out">Sign out</button></div>`
          : `<h2>Sign in</h2>
             <p>Sign in to see your games, your library and your friends. ${noPasswordText()}</p>
             ${signInFormHTML()}`
      }
    </section>`;
  bindSignInForms(root);
  $('#start-form', root)?.addEventListener('submit', (e) => {
    e.preventDefault();
    startPlaying(e.target.elements.name.value);
  });
}

/** A login with no player becomes one. */
async function startPlaying(raw) {
  const name = raw.trim();
  if (!name) return toast('Type your name first.', 'error');
  try {
    await db.startPlayer(name);
    await refreshFromDatabase();
    applyMode();
    route();
    toast(`Welcome, ${name}! Find your friends with + Add player.`);
  } catch (err) {
    toast(err.message, 'error');
  }
}

/** A tournament's own page: its leaderboard, its games, its players, and finishing it (for those who may). Open it
 * from your page; go back there for another one. A league's page shows its running season; a finished season has a
 * page of its own. */
const TOURNAMENT_GAMES = 5; // the latest games on its page; "Show all" for the rest
function renderTournament(root) {
  const t = tournamentById(state.viewParam);
  if (!t) {
    root.innerHTML = emptyState('No such tournament', 'It may have been deleted.', '#home', 'Go to your page');
    return;
  }
  if (isLeague(t) || (isSeason(t) && t.open && leagueOf(t))) return renderLeague(root, isLeague(t) ? t : leagueOf(t));
  if (isSeason(t) && leagueOf(t)) return renderSeason(root, t);
  state.board = t.id; // you can record a game for it (while it's running)
  const mark = t.open ? RUNNING : crown('tb-crown');
  const manage = [
    !t.open && canFinishTournament(t) ? `<button class="btn small needs-edit" data-action="reopen-tournament" data-id="${esc(t.id)}">Reopen</button>` : '',
    canDeleteTournament(t) ? `<button class="btn small ghost danger needs-edit" data-action="delete-tournament" data-id="${esc(t.id)}">Delete tournament</button>` : '',
  ].filter(Boolean);
  root.innerHTML = `
    <div class="view-head tp-head">
      <div>
        ${backToYourPage()}
        ${titleHTML(t, mark)}
      </div>
      ${headActionsHTML(t.open && canEdit() ? t : null, t)}
    </div>
    ${boardSectionHTML(t, { finish: false })}
    ${tournamentGamesHTML(t)}
    ${playersHTML(t)}
    ${manageHTML('Tournament settings', manage, '', rankSettingHTML(t) + finishHTML(t))}`;
  bindTournamentPage(root, t);
}

/** At the top right of a tournament's page: + Record a game (for `record`, while it runs) and Share (the summary of
 * `share`, once it has a leaderboard). */
function headActionsHTML(record, share) {
  const buttons = [
    record ? `<button class="btn primary needs-edit" data-action="record-for-tournament" data-id="${esc(record.id)}">+ Record a game</button>` : '',
    share && standingsFor(share).length ? `<button type="button" class="btn share-btn" data-action="share-summary" data-id="${esc(share.id)}">Share</button>` : '',
  ].filter(Boolean);
  return buttons.length ? `<div class="tp-actions">${buttons.join('')}</div>` : '';
}

/** The back link at the top of a tournament's (or a friend's) page: where you came from, or your page. */
const backToYourPage = () =>
  state.mode !== 'db'
    ? '<a class="back-link" href="#tournaments">‹ Tournaments</a>'
    : state.backFrom
      ? `<a class="back-link" href="${esc(state.backFrom.hash)}">‹ ${esc(state.backFrom.label)}</a>`
      : '<a class="back-link" href="#home">‹ Your page</a>';

/** Its games, latest first: the last few, or all of them. */
function tournamentGamesHTML(t) {
  const games = sortGames(tournamentGames(t.id)); // oldest first: game 1, game 2…
  if (!games.length) return '';
  const shown = state.tournamentAll ? games : games.slice(-TOURNAMENT_GAMES);
  return `<section class="pf-section tp-games">
      <div class="pf-section-head"><h2>Games</h2>${
        games.length > TOURNAMENT_GAMES
          ? `<button type="button" class="link-btn" data-action="tournament-all">${state.tournamentAll ? 'Show the latest' : `Show all ${games.length}`}</button>`
          : ''
      }</div>
      <ol class="pf-games tp-game-list">${shown
        .map((g) => tournamentGameHTML(g, t, games.slice(0, games.indexOf(g) + 1)))
        .reverse()
        .join('')}</ol>
    </section>`;
}

/** Buttons (reopen, delete…) at the bottom of its page, for those who may. */
function manageHTML(heading, buttons, note = '', extra = '') {
  if (!buttons.length && !extra) return '';
  return `<section class="pf-section tp-manage needs-edit">
      <h2>${heading}</h2>
      ${extra}
      ${buttons.length ? `<div class="btn-row tight">${buttons.join('')}</div>` : ''}
      ${note ? `<p class="muted small">${note}</p>` : ''}
    </section>`;
}

/** Ranked by: how a tournament's (or league's) leaderboard ranks its players, and so who wins it. For whoever started
 * it, and admins. */
function rankSettingHTML(t) {
  if (!canFinishTournament(t)) return '';
  const own = rankingOf(t);
  return `<label class="field rank-set"><span>Ranked by</span>
      <select data-role="rank-set" data-id="${esc(t.id)}">${RANKINGS.map((k) => `<option value="${k}" ${k === own ? 'selected' : ''}>${esc(RANKING[k].label)}</option>`).join('')}</select>
    </label>
    <p class="muted small">${isLeague(t) ? 'Decides who wins its running season (finished seasons keep theirs).' : 'Decides who wins it.'} Anyone can still look at the leaderboard another way with Rank by; this way has the crown there.</p>`;
}

/** Rank by (just for you) and Ranked by (the tournament's own way) on a page with a leaderboard. */
function bindRanking(root) {
  root.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.role === 'rank-view') {
      const t = tournamentById(el.dataset.id);
      if (t && el.value === rankingOf(t)) delete state.rankView[t.id];
      else state.rankView[el.dataset.id] = el.value;
      render();
    } else if (el.dataset.role === 'rank-set') {
      setRanking(el.dataset.id, el.value, el);
    }
  });
}

/** Change how a tournament (or league) ranks its players. A league's finished seasons keep the way they were played. */
async function setRanking(id, value, select) {
  const t = tournamentById(id);
  if (!t || !RANKINGS.includes(value)) return;
  if (!canFinishTournament(t)) {
    if (select) select.value = rankingOf(t);
    return toast(`Only whoever started ${t.name}, or an admin, can change how it’s ranked.`, 'error');
  }
  const before = rankingOf(t);
  if (value === before) return;
  const label = RANKING[value].label.toLowerCase();
  const saved = await persist(`Rank ${kindName(t)} ${t.name} by ${label}`, (data) => {
    const x = data.tournaments.find((y) => y.id === id);
    if (!x) return;
    if (x.kind === 'league') {
      for (const season of data.tournaments) if (season.kind === 'season' && season.league === id && !season.open && !season.ranking) season.ranking = before;
    }
    if (value === 'avg') delete x.ranking;
    else x.ranking = value;
  });
  if (!saved) {
    if (select) select.value = before;
    return;
  }
  delete state.rankView[t.id];
  for (const season of isLeague(t) ? seasonsOf(t) : []) delete state.rankView[season.id];
  toast(`${t.name} is now ranked by ${label}.`);
  render();
}

const PENCIL = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/><path d="M13.5 6.5l4 4" stroke="currentColor" stroke-width="2.4"/></svg>`;

/** A tournament's or league's name, with a pencil to rename it for whoever started it (or an admin); after a tap on
 * the pencil, a box to change it. */
function titleHTML(t, mark) {
  if (state.renaming === t.id && canRenameTournament(t)) {
    return `<form class="tp-rename" id="tp-rename">
          <input name="name" value="${esc(t.name)}" maxlength="40" aria-label="Its name" autocomplete="off" required>
          <button class="btn small primary">Save</button>
          <button type="button" class="btn small ghost" data-action="rename-cancel">Cancel</button>
        </form>`;
  }
  return `<h1><span class="tourney-mark">${mark}</span><span>${esc(t.name)}</span>${
    canRenameTournament(t)
      ? `<button type="button" class="icon-btn pencil-btn needs-edit" data-action="rename-tournament" data-id="${esc(t.id)}" aria-label="Rename ${esc(t.name)}" title="Rename">${PENCIL}</button>`
      : ''
  }</h1>`;
}

/** Its players. Whoever started it (or an admin) adds players with + Add player (theirs, or someone new) and takes them
 * out with ×. */
function playersHTML(t) {
  const roster = rosterIds(t);
  const manage = canManageRoster(t);
  const adding = manage && state.addingTo === t.id;
  const others = listedPlayers().filter((p) => !roster.includes(p.id)).sort(byName);
  const chip = (id) => `<span class="player-chip tp-player">${avatar(id, 'sm')}<span>${esc(playerName(id))}${twinTag(id)}</span>${
    manage
      ? `<button type="button" class="chip-x needs-edit" data-action="players-remove" data-tournament="${esc(t.id)}" data-id="${esc(id)}" aria-label="Take ${esc(playerName(id))} out of ${esc(t.name)}" title="Take out">×</button>`
      : ''
  }</span>`;
  return `<section class="pf-section tp-players">
      <div class="pf-section-head"><h2>Players <span class="tn-n">${roster.length}</span></h2>${
        manage ? `<button type="button" class="btn small needs-edit" data-action="players-add-open" data-id="${esc(t.id)}" aria-expanded="${adding}">${adding ? 'Done' : '+ Add player'}</button>` : ''
      }</div>
      <div class="tp-player-list">${roster.map(chip).join('') || '<span class="muted small">No players yet.</span>'}</div>
      ${
        adding
          ? `<div class="card pad tp-add needs-edit">
        ${
          others.length
            ? `<p class="exp-label">Add to ${esc(t.name)}</p><div class="owner-options">${others
                .map(
                  (p) => `<button type="button" class="owner-opt tp-add-opt" data-action="players-add" data-tournament="${esc(t.id)}" data-id="${esc(p.id)}">${avatar(p.id, 'sm')}<span>${esc(p.name)}${twinTag(p.id)}</span><span class="tp-plus" aria-hidden="true">+</span></button>`
                )
                .join('')}</div>`
            : ''
        }
        <div class="inline-add add-inline">
          <input id="tp-new-player" placeholder="New player’s name" maxlength="40" aria-label="New player’s name" autocomplete="off">
          <button type="button" class="btn small" data-action="players-add-new" data-id="${esc(t.id)}">Add</button>
        </div>
      </div>`
          : ''
      }
    </section>`;
}

/** A tournament's or league's page: the rename box and the new player's name answer Enter (and Escape). */
function bindTournamentPage(root, t) {
  fitNameLists(root);
  bindRanking(root);
  const form = $('#tp-rename', root);
  if (form) {
    const input = form.elements.name;
    input.focus();
    input.select();
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const problem = tournamentNameProblem(t.id, input.value.trim());
      if (problem) {
        toast(problem, 'error'); // the box stays open to fix it
        input.focus();
        return;
      }
      state.renaming = null;
      renameTournament(t.id, input.value, input);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      state.renaming = null;
      render();
    });
  }
  $('#tp-new-player', root)?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    addPlayer(e.target.value, () => {}, { into: t.id });
  });
}

/** A league's page: the running season's leaderboard and games, then the seasons before it, the champions and the
 * standings over every season, and its players. */
function renderLeague(root, league) {
  const season = currentSeason(league);
  state.board = season?.id ?? league.id; // you can record a game for the running season
  const past = seasonsOf(league).filter((x) => !x.open).reverse(); // latest first
  const manage = canDeleteTournament(league)
    ? [
        // The running season: only once it has games (an empty one has nothing to delete).
        season && tournamentGames(season.id).length
          ? `<button class="btn small ghost danger needs-edit" data-action="delete-tournament" data-id="${esc(season.id)}">Delete ${esc(season.name)}</button>`
          : '',
        `<button class="btn small ghost danger needs-edit" data-action="delete-tournament" data-id="${esc(league.id)}">Delete league</button>`,
      ].filter(Boolean)
    : [];
  root.innerHTML = `
    <div class="view-head tp-head">
      <div>
        ${backToYourPage()}
        ${titleHTML(league, RUNNING)}
      </div>
      ${headActionsHTML(season && canEdit() ? season : null, season)}
    </div>
    ${season ? `<h2 class="lg-season">${esc(season.name)}</h2>${boardSectionHTML(season, { finish: false })}${tournamentGamesHTML(season)}` : ''}
    ${past.length ? pastSeasonsHTML(past) + allTimeHTML(league) : ''}
    ${playersHTML(league)}
    ${manageHTML('League settings', manage, '', rankSettingHTML(league) + (season ? finishHTML(season) : ''))}`;
  bindTournamentPage(root, league);
}

/** The seasons a league has had, latest first: who won each, how many games, when. */
function pastSeasonsHTML(past) {
  const row = (x) => {
    const games = tournamentGames(x.id);
    const champions = tournamentLeaders(x.id);
    const facts = games.length ? [champions ? `Won by ${champions}` : 'No winner', plural(games.length, 'game'), dateSpan(games)] : ['No games'];
    return `<button type="button" class="card pf-row tourney-row" data-action="show-board" data-board="${esc(x.id)}">
      <span class="tourney-mark">${crown('tb-crown')}</span>
      <span class="pf-row-text"><strong>${esc(x.name)}</strong><span class="muted">${esc(facts.join(' · '))}</span></span>
      <span class="pf-arrow" aria-hidden="true">›</span>
    </button>`;
  };
  return `<section class="pf-section lg-seasons">
      <h2>Past seasons</h2>
      <div class="pf-list">${past.map(row).join('')}</div>
    </section>`;
}

/** Every season together: how many seasons each player has won, and the standings over all their games. */
function allTimeHTML(league) {
  const titles = new Map();
  for (const x of seasonsOf(league).filter((s) => !s.open)) {
    for (const r of standingsFor(x)) {
      if (r.position === 1) titles.set(r.playerId, (titles.get(r.playerId) ?? 0) + 1);
    }
  }
  const champions = [...titles].sort(([a, m], [b, n]) => n - m || playerName(a).localeCompare(playerName(b)));
  const rows = standingsFor(league);
  return `<section class="pf-section lg-alltime">
      <h2>All-time</h2>
      ${
        champions.length
          ? `<div class="lg-titles" aria-label="Seasons won">${champions
              .map(([id, n]) => `<span class="player-chip">${avatar(id, 'sm')}${esc(playerName(id))}<span class="lg-title-count">${crown('lg-crown')}${n > 1 ? `×${n}` : ''}</span></span>`)
              .join('')}</div>`
          : ''
      }
      ${rows.length ? standingsHTML(rows, undefined, rankingOf(league)) : ''}
    </section>`;
}

/** A finished season's page: its champion and final standings (and how each player did against the season before),
 * its stats, who won each game most, and its games. */
function renderSeason(root, season) {
  const league = leagueOf(season);
  const seasons = seasonsOf(league);
  const at = seasons.indexOf(season);
  const previous = seasons[at - 1] ?? null;
  const next = seasons[at + 1];
  state.board = currentSeason(league)?.id ?? null; // you can record a game for the running season
  // Ended too soon? Whoever may end it can reopen it, while the season after it is the running one and has no games.
  const reopen = canFinishTournament(season) && next?.open && at + 2 === seasons.length && !tournamentGames(next.id).length;
  root.innerHTML = `
    <div class="view-head tp-head">
      <div>
        <a class="back-link" href="#tournament/${encodeURIComponent(league.id)}">‹ ${esc(league.name)}</a>
        <h1><span class="tourney-mark">${crown('tb-crown')}</span>${esc(season.name)}</h1>
      </div>
      ${headActionsHTML(null, season)}
    </div>
    ${boardSectionHTML(season, { previous, champions: true })}
    ${tournamentGamesHTML(season)}
    ${manageHTML(
      'Season settings',
      [
        reopen ? `<button class="btn small needs-edit" data-action="reopen-tournament" data-id="${esc(season.id)}">Reopen ${esc(season.name)}</button>` : '',
        canDeleteTournament(season) ? `<button class="btn small ghost danger needs-edit" data-action="delete-tournament" data-id="${esc(season.id)}">Delete ${esc(season.name)}</button>` : '',
      ].filter(Boolean),
      reopen ? `${esc(next.name)} has no games yet: reopening takes it away, and new games count for ${esc(season.name)} again.` : ''
    )}`;
  bindTournamentPage(root, season);
}

/** A tournament's players: tick boxes for those who may change them (anyone in the group), else names. */
function rosterHTML(t) {
  const roster = rosterIds(t);
  return canManageRoster(t) && !isLeague(t) // a league's players are changed on its page

    ? `<div class="owner-options">${listedPlayers(roster)
        .map(
          (p) => `<label class="owner-opt"><input type="checkbox" data-role="roster" data-tournament="${esc(t.id)}" data-player="${esc(p.id)}" ${
            roster.includes(p.id) ? 'checked' : ''
          }>${avatar(p.id, 'sm')}<span>${esc(p.name)}${twinTag(p.id)}</span></label>`
        )
        .join('')}</div>`
    : `<div class="chips">${roster.map((id) => `<span class="player-chip">${avatar(id, 'sm')}${esc(playerName(id))}</span>`).join('') || '<span class="muted small">No players</span>'}</div>`;
}

/** A tournament's leaderboard: open one from your profile or the Tournaments page. */
function renderLeaderboard(root) {
  const t = selectedTournament();
  const head = `
    <div class="view-head">
      <div>
        <h1>Leaderboard</h1>
      </div>
      <div class="head-tools">
        ${t ? tournamentPickerHTML(t) : ''}
        ${t ? '<a class="btn" href="#history">History</a>' : ''}
      </div>
    </div>`;

  root.innerHTML = t
    ? head + boardSectionHTML(t)
    : head + emptyState('Nothing running', 'Start a tournament or a season and pick who’s playing.', '#tournaments', 'Go to tournaments');
  bindBoardPicker(root);
  bindRanking(root);
  fitNameLists(root);
}

/** Rank by: look at a leaderboard another way, just for you. The tournament's own way, which decides who wins it, has
 * the crown. */
function rankPickerHTML(t, ranking) {
  const own = rankingOf(t);
  return `<div class="rank-by">
      <label><span>Rank by</span>
        <select data-role="rank-view" data-id="${esc(t.id)}" aria-label="Rank the leaderboard by (the crowned way decides who wins)">${RANKINGS.map(
          (k) => `<option value="${k}" ${k === ranking ? 'selected' : ''}>${esc(RANKING[k].label)}${k === own ? ' 👑' : ''}</option>`
        ).join('')}</select>
      </label>
    </div>`;
}

/** One tournament's standings, tie rule and stats (its name is in the Showing menu above). A finished season can show
 * how each player did against the season before (`previous`) and who won each game most (`champions`). */
function boardSectionHTML(t, { previous = null, champions = false, finish = true } = {}) {
  const games = tournamentGames(t.id);
  const ranking = viewRankingOf(t);
  const rows = previous ? standingsAgainst(t, previous, ranking) : standingsWithMovement(competitive(games), state.data.players, rankedIn(t), ranking);
  const since = previous ? { since: `since ${previous.name}`, fresh: `Didn’t play in ${previous.name}`, then: previous.name } : undefined;
  const coop = games.filter((g) => g.coop);
  const plainCoop = coop.filter((g) => !isScenarioSession(g) && !isSolo(g));
  const solo = coop.filter((g) => !isScenarioSession(g) && isSolo(g));
  const completed = new Map(); // library game → scenarios completed in this tournament
  for (const g of coop.filter(isScenarioSession)) {
    const list = scenarioList(g);
    completed.set(g.gameId, (completed.get(g.gameId) ?? 0) + (g.coop.won ? list.length : list.length - 1));
  }
  const coopParts = [
    ...(plainCoop.length ? [`<strong>Co-op games:</strong> ${coopTally(plainCoop)}`] : []),
    ...(solo.length ? [`<strong>Solo games:</strong> ${coopTally(solo)}`] : []),
    ...[...completed].map(([id, n]) => `<strong>${esc(gameName(id))}:</strong> ${plural(n, scenarioLabel(gameById(id)).toLowerCase())} completed`),
  ];
  const lost = games.filter((g) => g.nobodyWon);
  if (lost.length) coopParts.push(`<strong>Nobody won:</strong> ${plural(lost.length, 'game')}`);
  const coopNote = coopParts.length ? `<p class="coop-note">${coopParts.join(' · ')}</p>` : '';
  let body;
  if (!games.length) {
    const names = joinNames(rosterIds(t).map(playerName));
    body = `<p class="card pad board-empty">No games yet.${names ? ` Playing: ${esc(names)}.` : ''}${canEdit() ? ` <a href="#record" data-action="record-for-tournament" data-id="${esc(t.id)}">Record the first one</a>` : ''}</p>`;
  } else if (!rows.length) {
    const kinds = [coop.some((g) => !isSolo(g)) ? 'co-op games' : '', coop.some(isSolo) ? 'solo games' : '', lost.length ? 'games nobody won' : ''].filter(Boolean);
    body = `<p class="card pad board-empty">Only ${joinNames(kinds).replace(' & ', ' and ')} so far, and they don’t count for the leaderboard.</p>${coopNote}`;
  } else {
    // Co-op and solo games don't count here; they're in the games below.
    const how = RANKING[ranking];
    body =
      standingsHTML(rows, since, ranking) +
      rankPickerHTML(t, ranking) +
      `<p class="rule-note"${how.more ? ` title="${esc(how.more)}"` : ''}>${esc(how.rule)}</p>${statsHTML(games, rows)}${champions ? gameChampionsHTML(games, rankedIn(t)) : ''}`;
  }
  return `<section class="board-section">${body}${finish ? finishHTML(t) : ''}</section>`;
}

/** Finish & crown the winner (a league's season: End Season 2 & crown the champion, once it has games), for those who
 * may. On a tournament's page it's in its settings at the bottom, out of the way until the night is over. */
function finishHTML(t) {
  if (!t.open || isLeague(t) || !canFinishTournament(t)) return '';
  if (isSeason(t)) {
    if (!tournamentGames(t.id).length || !leagueOf(t)) return '';
    return `<div class="finish-row needs-edit">
          <button class="btn" data-action="finish-tournament" data-id="${esc(t.id)}">End ${esc(t.name)} &amp; crown the champion</button>
          <p class="muted small">The league’s next game starts ${esc(nextSeasonName(leagueOf(t)))}.</p>
        </div>`;
  }
  return `<div class="finish-row needs-edit">
          <button class="btn" data-action="finish-tournament" data-id="${esc(t.id)}">Finish &amp; crown the winner</button>
          <p class="muted small">After this, new games stop counting for ${esc(t.name)}.</p>
        </div>`;
}

/** A stat tile. small: words rather than a number. */
const statTile = (label, value, foot, small = true) =>
  `<div class="card stat"><span class="stat-label">${label}</span><span class="stat-value ${small ? 'sm' : ''}">${value}</span>${
    foot ? `<span class="stat-foot">${foot}</span>` : ''
  }</div>`;
/** A list of names in a tile: up to three, fewer if they don't fit (fitNameLists, once it's on screen). */
const nameListHTML = (list) => `<span class="name-list" data-names="${esc(JSON.stringify(list))}">${esc(shortList(list))}</span>`;

/** Which game is in a list of recorded games most often: { count, names }. Tied: the most recently played first (they're
 * the ones a short list shows). */
function mostOften(games) {
  const counts = new Map();
  const last = new Map();
  for (const g of games) {
    counts.set(g.gameId, (counts.get(g.gameId) ?? 0) + 1);
    if (!(last.get(g.gameId) > g.date)) last.set(g.gameId, g.date);
  }
  const count = Math.max(0, ...counts.values());
  const names = [...counts]
    .filter(([, n]) => n === count)
    .map(([id]) => id)
    .sort((a, b) => last.get(b).localeCompare(last.get(a)) || gameName(a).localeCompare(gameName(b)))
    .map(gameName);
  return { count, names };
}

function statsHTML(games, rows) {
  const maxWins = Math.max(...rows.map((r) => r.wins));
  const winLeaders = rows.filter((r) => r.wins === maxWins).map((r) => r.name);
  const favorite = mostOften(games);
  return `<section class="stats">
    ${statTile('Games played', games.length, plural(new Set(games.map((g) => g.date)).size, 'game night'), false)}
    ${statTile('Most wins', nameListHTML(winLeaders), plural(maxWins, 'win'))}
    ${favorite.count > 1 ? statTile('Most played', nameListHTML(favorite.names), plural(favorite.count, 'time')) : '' /* once each: nothing to say yet */}
  </section>`;
}

/**
 * Lists of names in the stat tiles: three if they fit, else two, else one, then "and 4 more". "Fits" means two lines
 * at most. The full list is the tooltip whenever some are left out.
 */
function fitNameLists(root = document) {
  for (const el of root.querySelectorAll('.stat-value .name-list')) {
    const all = JSON.parse(el.dataset.names);
    const box = el.parentElement;
    const lineHeight = parseFloat(getComputedStyle(box).lineHeight) || parseFloat(getComputedStyle(box).fontSize) * 1.2;
    for (let shown = Math.min(3, all.length); shown >= 1; shown--) {
      el.textContent = shortList(all, shown);
      const lines = Math.round(box.getBoundingClientRect().height / lineHeight);
      if (lines <= 2 || shown === 1) break;
    }
    if (el.textContent === joinNames(all)) box.removeAttribute('title');
    else box.title = joinNames(all);
  }
}
/* The "+ New" menu (a popover: closes on a tap outside or Escape), placed just under its button. */
const newMenu = document.querySelector('#new-menu');
let newMenuButton = null; // the + New that opened it
document.addEventListener('click', (e) => (newMenuButton = e.target.closest?.('.new-btn') ?? newMenuButton), true);
/** Under the + New that opened it, moved left only as far as needed to stay on screen. */
function placeNewMenu() {
  const button = newMenuButton?.isConnected && newMenuButton.offsetParent ? newMenuButton : [...document.querySelectorAll('.new-btn')].find((b) => b.offsetParent);
  if (!button) return;
  const r = button.getBoundingClientRect();
  const width = newMenu.offsetWidth || 260; // not shown yet: about its width
  newMenu.style.top = `${r.bottom + 8}px`;
  newMenu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - width - 8))}px`;
}
// Placed before it shows (no flash in a corner), then once more with its real width.
newMenu?.addEventListener('beforetoggle', (e) => e.newState === 'open' && placeNewMenu());
newMenu?.addEventListener('toggle', (e) => e.newState === 'open' && placeNewMenu());
newMenu?.addEventListener('click', (e) => {
  if (e.target.closest('[role="menuitem"]')) newMenu.hidePopover();
});

let refitSoon = null;
addEventListener('resize', () => {
  clearTimeout(refitSoon);
  refitSoon = setTimeout(() => fitNameLists(), 150);
});
// The page's fonts arrive a moment after it shows (wider than the stand-in font): measure again then.
document.fonts?.addEventListener?.('loadingdone', () => fitNameLists());
document.fonts?.ready.then(() => fitNameLists());

/** ▲2, ▼1, – or new: the change in place since the last game (or, for a finished season, since the season before). */
function movementHTML(m, { since = 'since the last game', fresh = 'First game on this board' } = {}) {
  if (m === null || m === undefined) return '';
  if (m === 'new') return `<span class="move new" title="${esc(fresh)}">new</span>`;
  if (m > 0) return `<span class="move up" title="Up ${m} ${esc(since)}">▲${m}</span>`;
  if (m < 0) return `<span class="move down" title="Down ${-m} ${esc(since)}">▼${-m}</span>`;
  return `<span class="move same" title="No change ${esc(since)}">–</span>`;
}

/** A season's standings, with each player's change in place since the season before and their average there. */
function standingsAgainst(t, previous, ranking = rankingOf(t)) {
  const earlier = standingsFor(previous, undefined, ranking);
  const then = new Map(earlier.map((r) => [r.playerId, r]));
  return standingsFor(t, undefined, ranking).map((r) => ({
    ...r,
    movement: !earlier.length ? null : then.has(r.playerId) ? then.get(r.playerId).position - r.position : 'new',
    was: then.has(r.playerId) ? RANKING[ranking].value(then.get(r.playerId)) : null,
  }));
}

/** What a league's next season will be called. */
const nextSeasonName = (league) => `Season ${seasonsOf(league).length + 1}`;

/** For each game played in a season: who (of those ranked) won it most often, and how many of its games that was. */
function gameChampionsHTML(games, ranked) {
  const byGame = new Map();
  for (const g of competitive(games)) {
    const entry = byGame.get(g.gameId) ?? { plays: 0, wins: new Map() };
    entry.plays++;
    for (const r of g.results) if (r.rank === 1 && ranked.has(r.playerId)) entry.wins.set(r.playerId, (entry.wins.get(r.playerId) ?? 0) + 1);
    byGame.set(g.gameId, entry);
  }
  const rows = [...byGame]
    .map(([id, { plays, wins }]) => {
      const most = Math.max(0, ...wins.values());
      return { id, plays, most, who: [...wins].filter(([, n]) => n === most).map(([pid]) => pid) };
    })
    .filter((x) => x.most > 0)
    .sort((a, b) => b.plays - a.plays || gameName(a.id).localeCompare(gameName(b.id)));
  if (!rows.length) return '';
  return `<section class="card table-card champs-card">
    <h3 class="champs-title">Game champions</h3>
    <table class="standings champs">
      <thead><tr><th scope="col">Game</th><th scope="col">Most wins</th><th class="c-num" scope="col">Won</th></tr></thead>
      <tbody>${rows
        .map(
          (x) => `<tr>
            <td class="champ-game">${esc(gameName(x.id))}</td>
            <td><span class="champ-who">${x.who.map((pid) => `<span class="player-cell">${avatar(pid, 'sm')}<span>${esc(playerName(pid))}</span></span>`).join('')}</span></td>
            <td class="c-num">${x.most} of ${x.plays}</td>
          </tr>`
        )
        .join('')}</tbody>
    </table>
  </section>`;
}

/** A leader table: place (and how it moved), player, the number it's ranked by, and on wider screens games, wins (or
 * the average, when ranked by wins) and the last five finishes. */
function standingsHTML(rows, since, ranking = 'avg') {
  const how = RANKING[ranking] ?? RANKING.avg;
  const extra = ranking === 'wins' ? { column: 'Avg', value: (r) => r.avg.toFixed(2) } : { column: 'Wins', value: (r) => r.wins };
  return `<section class="card table-card">
    <table class="standings">
      <thead><tr>
        <th class="c-pos" scope="col">#</th>
        <th scope="col">Player</th>
        <th class="c-num" scope="col" title="${esc(how.label)}">${how.column}</th>
        <th class="c-num hide-sm" scope="col">Games</th>
        <th class="c-num hide-sm" scope="col">${extra.column}</th>
        <th class="hide-sm" scope="col">Last 5</th>
      </tr></thead>
      <tbody>${rows
        .map((r) => {
          return `<tr class="${r.position === 1 ? 'is-leader' : ''}">
            <td class="c-pos"><span class="pos">${r.position}</span>${movementHTML(r.movement, since)}</td>
            <td><span class="player-cell">${avatar(r.playerId)}<span>${esc(r.name)}</span></span></td>
            <td class="c-num"><span class="pts-big">${how.value(r)}</span>${r.was != null ? `<span class="pts-was" title="In ${esc(since?.then ?? '')}">was ${esc(r.was)}</span>` : ''}</td>
            <td class="c-num hide-sm">${r.played}</td>
            <td class="c-num hide-sm">${extra.value(r)}</td>
            <td class="hide-sm"><span class="form-badges" aria-label="Last finishes: ${r.form.map((n) => (n ? ordinal(n) : 'didn’t win')).join(', ')}">${r.form.map((rank) => placeBadge(rank)).join('')}</span></td>
          </tr>`;
        })
        .join('')}</tbody>
    </table>
  </section>`;
}

/* =========================================================================
   Record a game
   ========================================================================= */
function newDraft(previous) {
  return {
    id: null, // the game's, once it's been sent to be saved
    tried: false, // that went wrong: no answer, or refused
    date: null, // when it was played; null = today
    gameId: '',
    tournaments: [], // what it counts for: nothing, unless you say so (or record it from a tournament's page)
    out: [], // players in the tournament who didn't play this game
    casual: previous?.casual ?? (myPerson() ? [myPerson()] : []), // no tournament: who played, picked by hand
    guests: previous?.guests ?? [], // a tournament game: players from outside it who dropped in
    whoDone: previous?.casual?.length > 1, // "Who played?" is answered; it is when the last game's players are still there
    places: {}, // playerId → place (1, 2, 3…)
    expansions: [], // expansions ticked: the ones that add nothing to pick (the rest follow from the roles and setup)
    boxes: [], // expansions nobody here has, but that are on the table (names): what they add can be picked too
    roles: {}, // playerId → role (faction, character…) for games that have them
    picks: {}, // playerId → what they picked for that role, a list of names (the Vagabond's character)
    aims: {}, // playerId → what they played for instead of points: { way, picks, with }, way '' while that's still to pick
    turnOrder: [], // the players' rows in the order they took their turns, once someone put them in order; [] = not noted
    turnsOpen: null, // is that asked: true once it's tapped, false when it needn't be noted; null = as in the last game of it
    scores: {}, // in a game that scores points: playerId (or in a team game the team) → the points typed; the places follow
    picked: {}, // the same games: playerId (or team) → place picked by hand, whatever the points say
    winnersPicked: false, // the same for games where only the winner is noted: who won was picked by hand
    wonBy: '', // how, when it wasn't on points: "4 mermaids"
    nobodyWon: false, // games that can beat everyone: they did
    teamCount: null, // team games: how many teams, once that's picked (draftTeamCount)
    anySplit: false, // the game says how many are in a team, but this time it was different
    teamOf: {}, // team games: playerId → team letter (A, B, C…), or the team's name in a game where they're always the same
    teamPlaces: {}, // team games: team → place
    winners: [], // winner-only games: who won
    teamWinners: [], // team games where the winner is ticked (draftPicksWinner): which team(s) won
    coopWon: null, // co-op games: true = won together, false = lost, null = not picked yet
    coopScore: '', // co-op games: optional team score
    scoreOpen: false, // its box is there: asked for (see coopScoreOpen)
    setup: {}, // setup choice → option, e.g. { Map: 'Lake' }
    setupDone: [], // the setup choices (by label; EXPANSIONS for those) that were answered or skipped: they're asked one by one
    setupOpen: null, // one of those, tapped to change it
    campaign: null, // scenario-driven games: the group it counts for (an id, 'p:…' for an unsaved group, or 'new')
    campaignManual: false, // picked by hand (someone missing or joining), so it no longer follows who's playing
    campaignName: '', // the group's name, typed in the form
    scenarios: [], // …and the scenarios played this session, as typed: from one to another, or just the one: [[2, ''], [5, 7]]
    groupOpen: false, // the group is being changed, or named
    notes: '',
  };
}

const isSubset = (a, b) => a.every((id) => b.includes(id)); // every id in a is also in b
const intersect = (a, b) => a.filter((id) => b.includes(id));

/** The day it was played: today, until another one is picked. */
const draftDate = () => draft.date ?? todayISO();
/** Another game in the form: who played, when and what it counts for stay; everything about the last game goes. */
function chooseGame(id) {
  const { date, tournaments, out, casual, guests, whoDone, places, turnOrder, notes } = draft;
  draft = { ...newDraft(), date, tournaments, out, casual, guests, whoDone, places, turnOrder, notes, gameId: id };
  if (tooMany()?.stuck) draft.whoDone = false; // the last game's players don't fit this one: ask
  resetDraftScenarios();
}
/** Where the form is. Each step shows once the one before it is done: which game, who played, its setup, how it ended. */
function recordStep() {
  if (!draft.gameId) return 'game';
  if (!draft.whoDone || tooFew()) return 'who';
  return setupStep() ? 'setup' : 'result';
}
/** Show the steps as far as the form is, and what was answered before as a line (who) or chips (the setup). */
function renderSteps() {
  const step = recordStep();
  $('#record-rest').hidden = step === 'game';
  $('#setup-picker').hidden = $('#expansion-picker').hidden = step === 'game' || step === 'who';
  $('#record-result').hidden = step !== 'result';
  renderWho();
  renderSetupPicker();
  renderExpansionPicker();
}
/** On to the next step (or back to one), after a tap: the keyboard goes on from there, and it's on the screen. */
function goToStep() {
  renderPlaceGrid();
  const el = $({ who: '.who-step', setup: '.setup-step', result: draftCompletes() ? '.scenario-pick' : '#places' }[recordStep()]);
  if (!el) return;
  el.focus({ preventScroll: true });
  const { top } = el.getBoundingClientRect();
  if (top < 0 || top > window.innerHeight * 0.7) el.scrollIntoView({ block: 'start', behavior: 'instant' });
}
/** The game menu: board games, then card games, each in its own group once there are card games. */
function gameOptionsHTML(library) {
  const option = (g) => `<option value="${esc(g.id)}" ${g.id === draft.gameId ? 'selected' : ''}>${esc(g.name)}</option>`;
  const cards = library.filter(isCardGame);
  if (!cards.length) return library.map(option).join('');
  return `<optgroup label="Board games">${library.filter((g) => !isCardGame(g)).map(option).join('')}</optgroup>
    <optgroup label="Card games">${cards.map(option).join('')}</optgroup>`;
}
/** Running tournaments, plus (when editing) the ones the game already counted for, even if they've finished since. */
function canCountFor(id) {
  const t = tournamentById(id);
  const editing = state.editingRecord?.tournaments.includes(id);
  return Boolean(t && !isLeague(t) && (t.open || editing) && (isMine(t) || editing || id === state.board));
}
/** What the game in the form counts for: the ticked running tournaments, as long as they share two players or more. */
function countsFor() {
  const kept = [];
  let common = null;
  for (const id of draft.tournaments.filter(canCountFor)) {
    const next = common ? intersect(common, rosterIds(tournamentById(id))) : rosterIds(tournamentById(id));
    if (next.length < 2) continue;
    kept.push(id);
    common = next;
  }
  return kept;
}
/** Who's here to play: the players in everything the game counts for; with no tournament, the ones picked by hand. */
function draftPlayers() {
  if (!countsFor().length) return (draft.casual ?? []).map(playerById).filter(Boolean);
  const [first, ...rest] = countsFor().map(tournamentById);
  const ids = rest.reduce((acc, t) => intersect(acc, rosterIds(t)), rosterIds(first));
  // When editing, keep everyone who played it, even if they've left the tournament since.
  if (first && state.editingRecord) for (const id of state.editingRecord.players) if (!ids.includes(id) && playerById(id)) ids.push(id);
  // Anyone who dropped in for this game, from outside the tournament.
  for (const id of draft.guests ?? []) if (!ids.includes(id) && playerById(id) && !isRemoved(id)) ids.push(id);
  return ids.map(playerById);
}
/** The players in the form who aren't in what the game counts for: they dropped in (+ Add player). */
function draftGuestIds() {
  if (!countsFor().length) return [];
  const [first, ...rest] = countsFor().map(tournamentById);
  const regulars = rest.reduce((acc, t) => intersect(acc, rosterIds(t)), rosterIds(first));
  return draftPlayers().map((p) => p.id).filter((id) => !regulars.includes(id));
}
/** Who played: those players, minus whoever was taken out. */
function draftPlaying() {
  return draftPlayers().filter((p) => !draft.out.includes(p.id));
}
/** A solo game in the form: only one player played a game that can be played alone. (An edited solo game stays
 * allowed even if the library changed since.) */
function draftIsSolo() {
  const game = gameById(draft.gameId);
  const editing = state.editingRecord;
  const allowed = canPlaySolo(game) || Boolean(editing?.solo && draft.gameId === editing.gameId);
  return !isCoopGame(game) && allowed && draftPlaying().length === 1;
}
/** Is the game in the form cooperative, or solo, which is recorded the same way? (An edited co-op game stays one
 * even if the library changed since.) */
function draftIsCoop() {
  const editing = state.editingRecord;
  return isCoopGame(gameById(draft.gameId)) || Boolean(editing?.coop && draft.gameId === editing.gameId) || draftIsSolo();
}
/** Games that end with winners and losers: nobody has a place. Follows the game as it is now, also when editing one
 * recorded before it changed: say on the game that it ends with places, and its old games can be given them. */
function draftWinnerOnly() {
  if (draftIsCoop()) return false;
  return gameById(draft.gameId)?.winnerOnly === true;
}
/** In a game where the teams are always the same (Mr. X against the detectives): their names, or null. An edited game keeps those it was recorded with. */
function draftSides() {
  if (draftIsCoop()) return null;
  const game = gameById(draft.gameId);
  const editing = state.editingRecord;
  if (editing && draft.gameId === editing.gameId && (editing.sides || editing.teams)) return editing.sides;
  return sidesOf(game);
}
/** Team games (pairs against pairs, three against two…). An edited one stays one. */
function draftInTeams() {
  if (draftIsCoop()) return false;
  const editing = state.editingRecord;
  return Boolean(draftSides() || (editing?.teams && draft.gameId === editing.gameId) || inTeams(gameById(draft.gameId)));
}
/** How many teams there can be: two at least, and fewer than there are players (or nobody is in one with anyone). */
const mostTeams = () => Math.min(TEAMS.length, Math.max(2, draftPlaying().length - 1, draft.teamCount ?? 0));
/** The last game of this one that was recorded (and that fits). */
const lastOf = (gameId, fits = () => true) => state.data.games.filter((g) => g.gameId === gameId && fits(g)).reduce((a, b) => (a && a.date > b.date ? a : b), null);
/** How many go in each team, where the game says so (see splitOf), or null. (An edited game stays as it was recorded.) */
const draftSplit = () =>
  draft.anySplit || !draftInTeams() || state.editingRecord?.gameId === draft.gameId ? null : splitOf(sizesOf(gameById(draft.gameId)), draftSides()?.filter(teamThere) ?? null, draftPlaying().length);
/** Who's in a team, in the order they joined it. */
const inTeam = (team) => Object.keys(draft.teamOf).filter((id) => draft.teamOf[id] === team);
/** No more in a team than go in it: whoever came last is without one again. And with room left in just one, everyone else is in that one. */
function fillTeams() {
  const split = draftSplit();
  if (!split) return;
  for (const [team, n] of Object.entries(split)) for (const id of n ? inTeam(team).slice(n) : []) delete draft.teamOf[id];
  const room = Object.keys(split).filter((team) => !split[team] || inTeam(team).length < split[team]);
  if (room.length === 1) for (const { id } of draftPlaying()) draft.teamOf[id] ??= room[0];
}
/** Someone is in this team. Is it full? Then whoever was in it first goes where they were. With two players and two teams, the other one is in
 * the other. Whoever has a role that isn't for their team is without one again. */
function joinTeam(pid, team) {
  const playing = draftPlaying().map((p) => p.id);
  const [letters, sides] = [teamLetters(), draftSides()];
  const was = draft.teamOf[pid];
  if (was !== team && inTeam(team).length === draftSplit()?.[team]) {
    const [first] = inTeam(team);
    delete draft.teamOf[first];
    if (was) draft.teamOf[first] = was;
  }
  delete draft.teamOf[pid]; // (the last one in it now)
  draft.teamOf[pid] = team;
  fillTeams();
  if (playing.length === 2 && letters.length === 2) draft.teamOf[playing.find((id) => id !== pid)] = letters.find((l) => l !== team);
  for (const el of document.querySelectorAll('#place-grid [data-role="team"]')) el.checked = draft.teamOf[el.dataset.player] === el.value;
  for (const id of sides ? playing : []) {
    if (draft.roles[id] && draft.teamOf[id] && !teamsFor(sharedGame(draft.gameId), draft.roles[id], sides).includes(draft.teamOf[id])) giveRole(id, '');
  }
  $('#record-error').textContent = '';
  applyPoints(); // a team more, or fewer
  renderTeamPlaces();
  renderRolePickers(); // the roles of that team
  aimsChanged(); // (and what it can go for)
}
/** How many there are, when they have no names: as many as the game says, or as picked, else as many as in the last one of this game, else two. */
function draftTeamCount() {
  const split = draftSplit();
  if (split) return Object.keys(split).length;
  if (draft.teamCount) return Math.max(2, draft.teamCount);
  const last = lastOf(draft.gameId, teamsIn);
  return Math.min(last ? teamsIn(last).length : 2, mostTeams());
}
/** Is this team there, with this many players? (An edited game keeps the ones it was recorded with.) */
const teamThere = (name) => state.editingRecord?.gameId === draft.gameId || enoughFor(sharedGame(draft.gameId), name, OF_TEAMS, draftPlaying().length);
/** The teams the players who played can be in: by their names, or A, B, C… */
const teamLetters = () => draftSides()?.filter(teamThere) ?? (draftInTeams() ? TEAMS.slice(0, draftTeamCount()).split('') : []);
/** A co-op game with scenarios: the session records the scenarios completed, with no won/lost to pick. */
const draftCompletes = () => draftIsCoop() && (gameById(draft.gameId)?.scenarioCount ?? 0) > 0;
/** For how many players the game is at most, with the expansions in play (one you'd tick: once it's ticked). */
const draftMost = () => mostPlayers(sharedGame(draft.gameId), draftBoxes().here.filter((b) => addsChoices(b) || boxNamed(draft.expansions, b)).map((b) => b.name));
/** How many places to offer: one per player who played, but never more than the game is for. Co-op games have
 * none, and in team games the teams are placed instead (renderTeamPlaces). */
function placeCount() {
  if (draftIsCoop() || draftInTeams() || draftWinnerOnly()) return 0;
  const max = draftMost();
  const n = draftPlaying().length;
  return max ? Math.min(n, max) : n;
}

/** A game that can beat everyone: "Nobody won" can be ticked. (An edited one that nobody won stays so.) */
const draftCanLose = () => !draftIsCoop() && (gameById(draft.gameId)?.canLose === true || Boolean(state.editingRecord?.nobodyWon && draft.gameId === state.editingRecord.gameId));
const draftNobodyWon = () => draftCanLose() && draft.nobodyWon;
/** Does this game score points? It says so on the game. (An edited one that had them keeps them.) */
const draftHasPoints = () => hasPoints(gameById(draft.gameId)) || Boolean(state.editingRecord?.hadPoints && draft.gameId === state.editingRecord.gameId);
/** Then there's a box for everyone's, to fill in or not. (Co-op games have their team score; and something in the setup may exclude them.) */
const draftPoints = () => draftHasPoints() && !draftIsCoop() && !noPointsBy(sharedGame(draft.gameId), {}, draftSetup()).length;
/** Do they only count for a team that needs so many, each for itself? And for this one? (An edited game keeps the ones it was recorded with.) */
const draftApart = () => pointsApart(gameById(draft.gameId));
const pointsCountFor = (id) =>
  !draftApart() || goalsOf(gameById(draft.gameId)).some((x) => x.team === id) || Boolean(state.editingRecord?.gameId === draft.gameId && state.editingRecord.scored.includes(id));
/** Is the winner ticked, rather than everyone's place? When there are only winners and losers, and with two teams: the other one is 2nd then. */
const draftPicksWinner = () => draftWinnerOnly() || teamLetters().length === 2;
/** Who the points and places are for: the players, or in a team game the teams with someone in them. */
function draftIds() {
  const playing = draftPlaying().map((p) => p.id);
  return draftInTeams() ? teamLetters().filter((l) => playing.some((id) => draft.teamOf[id] === l)) : playing;
}
/** The points typed so far, as numbers. */
function draftScores() {
  const typed = draftIds().filter((id) => draft.scores[id] != null && draft.scores[id] !== '' && Number.isFinite(Number(draft.scores[id])) && !gaveUpPoints(id));
  return Object.fromEntries(typed.map((id) => [id, Number(draft.scores[id])]));
}
const lowWins = () => gameById(draft.gameId)?.lowWins === true;
/** Where everyone finishes on points alone. */
const placesOnPoints = () => placesFromPoints(draftIds(), draftScores(), {}, lowWins(), draftAside());

/* Other ways to win than on points (see waysOf): each player's row has a link to say they went for one; in a team game each team's, and then
   the id here is the team, as for the points. */
/** The ones this player (or team) could go for. While their role isn't noted, the ones for a role are there too; for a team it's enough
 * when one of them can. Joining another player is nothing for a team. */
function draftWays(id) {
  if (draftIsCoop() || draftNobodyWon() || !draftIds().includes(id)) return [];
  const game = sharedGame(draft.gameId);
  const teams = draftInTeams();
  const who = teams ? draftPlaying().filter((p) => draft.teamOf[p.id] === id).map((p) => ({ ...draftRole(p.id), team: id })) : [draftRole(id)];
  return waysOf(game)
    .filter(
      (c) => who.some((me) => canGoFor(game, c, me, draftPlaying().length)) && (!c.options.length || draft.aims[id]?.way === c.label || wayOptions(c).length > 0) // (all of it from expansions that aren't here)
    )
    .map((c) => (teams && c.win.shares ? { ...c, win: {} } : c));
}
const wayOf = (id) => draftWays(id).find((c) => c.label === draft.aims[id]?.way);
/** What keeps them from having points: Dominance excludes them. */
const draftNoPoints = (id) => noPointsBy(sharedGame(draft.gameId), { ...(draftInTeams() ? { team: id } : draftRole(id)), aim: draftAim(id) }, draftSetup());
/** What a player or team in the form is called. */
const draftName = (id) => (draftInTeams() ? teamName(id) : playerName(id));
/** Then there's no box for theirs; nor when they joined another player, whose place it is, or when points are nothing for their team. */
const gaveUpPoints = (pid) => Boolean(wayOf(pid)?.win.shares) || draftNoPoints(pid).length > 0 || !pointsCountFor(pid);
/** What it can be: the Fox, Mouse… of dominance, and what an expansion that's here adds (the Frog, with Homeland). Whatever roles are
 * noted so far: they may come later, so that's only looked at when it's saved (againstRestrictions). */
function wayOptions(c) {
  const game = sharedGame(draft.gameId);
  const { here } = draftBoxes();
  const picked = draftIds().flatMap((id) => (draft.aims[id]?.way === c.label ? draft.aims[id].picks ?? [] : []));
  return optionsNow(game, c, picked).filter((o) => {
    const from = optionBoxes(game, c.label, o);
    return !from.length || picked.includes(o) || here.some((b) => from.some((x) => x.id === b.id));
  });
}
/** What doesn't add up by the game's restrictions, a line each: two that can't be in the same game ("Ada is noted as Marquise de Cat and
 * Forest Patrol is in play, but …"), or with the same player; one without what it requires ("Ben won with Dominance (Frog), but nobody is
 * noted as Lilypad Diaspora": any of them will do when there are more on the same list, and one from each of two lists); and one with too
 * few players. What a way to win itself requires of a player is about whoever goes for it. Where the game doesn't say what an expansion's
 * way to win requires, that's any role from the same expansion. */
function againstRestrictions(game, results, setup) {
  /** That it was there; '' when it isn't noted. those: whose it is. */
  const said = (x, those = x.who && results.filter(x.who)) => {
    if (!x.who) return x.there(setup) ? `${x.text} is in play` : '';
    if (!those.length) return '';
    const names = joinNames(those.map((r) => playerName(r.playerId)));
    const many = those.length > 1;
    if (x.points) return `${names} ${many ? 'have' : 'has'} points`;
    if (x.team) return `${names} ${many ? 'are' : 'is'} in ${x.text}`;
    return x.way ? `${names} ${those.every((r) => r.rank === 1) ? 'won with' : 'went for'} ${x.text}` : `${names} ${many ? 'are' : 'is'} noted as ${x.text}`;
  };
  const as = ([x]) => (x.team ? 'in' : 'noted as');
  /** That none of them was: they're from the same list. */
  const unsaid = (things) => {
    const any = things.map((x) => x.text).join(' or ');
    const [{ who, points }] = things;
    if (points && things.length === 1) return 'nobody has points';
    return !who ? `${any} isn’t noted` : things.some((x) => x.way || x.points) ? `nobody went for ${any}` : `nobody is ${as(things)} ${any}`;
  };
  const all = restrictionsOf(game).map((r) => ({ ...r, two: r.options.map((name, i) => thingIn(game, name, r.of[i])) }));
  const some = (kind) => all.filter((x) => x.kind === kind);
  const together = some('apart').flatMap(({ two: [a, b] }) => {
    if (!oneCanHaveBoth(a, b)) return said(a) && said(b) ? [`${said(a)} and ${said(b)}, but those can’t be in the same game.`] : [];
    return results.filter((r) => a.who(r) && b.who(r)).map((r) => {
      const noted = ![a, b].some((x) => x.way || x.points || x.team);
      const [way, other] = a.way || a.points || b.team ? [a, b] : [b, a]; // "went for … and is noted as …"
      return `${noted ? `${said(a, [r])} and ${b.text}` : `${said(way, [r])} and ${said(other, [r]).slice(playerName(r.playerId).length + 1)}`}, but those can’t go together.`;
    });
  });
  const needs = new Map(); // what it's about, and the list of what it requires → those
  for (const { options, of, two } of some('needs')) {
    const key = JSON.stringify([options[0], of[0], two[1].list]);
    needs.set(key, [...(needs.get(key) ?? []), two]);
  }
  const without = [...needs.values()].flatMap((list) => {
    const [one] = list[0];
    const others = list.map(([, other]) => other);
    const own = (one.whole && others.every((x) => x.slot && !x.way && !x.points)) || (one.who && others[0].team); // for whoever goes for it, or plays it
    if (!own && others.some((x) => said(x))) return [];
    const those = one.who && results.filter((r) => one.who(r) && !(own && others.some((x) => x.who(r))));
    const there = said(one, those);
    return there ? [`${there}, but ${own ? `${those.length > 1 ? 'aren’t' : 'isn’t'} ${as(others)} ${others.map((x) => x.text).join(' or ')}` : unsaid(others)}.`] : [];
  });
  const few = some('from').flatMap(({ from, two: [one] }) => (results.length < from && said(one) ? [`${said(one)}, but that’s from ${plural(from, 'player')}.`] : []));
  const asked = (o, way) => some('needs').some((x) => x.options[0] === o && x.of[0] === way);
  const alone = results.flatMap(({ playerId, rank, aim }) => {
    const boxes = (aim?.picks ?? []).flatMap((o) => (asked(o, aim.way) ? [] : optionBoxes(game, aim.way, o))).filter((b) => b.roles?.length);
    if (!boxes.length || results.some((r) => boxes.some((b) => b.roles.includes(r.role)))) return [];
    return [`${playerName(playerId)} ${rank === 1 ? 'won with' : 'went for'} ${aimText(aim)}, but nobody is noted with any ${roleLabelOf(game).toLowerCase()} from ${boxes.map((b) => b.name).join(' or ')}.`];
  });
  return [...together, ...without, ...few, ...alone];
}
/** Who they can be in it with: not someone who's in one themselves, or in one with somebody else. */
function wayPartners(pid) {
  const others = draftPlaying().map((p) => p.id).filter((id) => id !== pid);
  const taken = others.filter((id) => wayOf(id)?.win.shares).flatMap((id) => [id, draft.aims[id].with]);
  return others.filter((id) => !taken.includes(id));
}
/** What someone played for instead of points, as it's noted: { way, picks, with }, or null. */
function draftAim(pid) {
  const c = wayOf(pid);
  if (!c) return null;
  const aim = draft.aims[pid];
  const picks = wayOptions(c).filter((o) => aim.picks?.includes(o)).slice(0, 1);
  return { way: c.label, ...(picks.length && { picks }), ...(c.win.shares && wayPartners(pid).includes(aim.with) && { with: aim.with }) };
}
/** What else the places go by besides points (see placesFromPoints): `last`, who can't have any; `along`, who shares someone else's place;
 * `goals`, how many it takes to win; `apart`, whether that's each team's own. */
function draftAside() {
  const ids = draftIds();
  return {
    last: ids.filter((id) => !wayOf(id)?.win.shares && gaveUpPoints(id)),
    along: Object.fromEntries(ids.map((id) => [id, draftAim(id)?.with]).filter(([, other]) => other)),
    goals: draftPoints() ? goalsFor(gameById(draft.gameId), ids, draftPlaying().length) : {},
    apart: draftApart(),
  };
}
/** The teams that have the points they need, when that's each team's own. */
function madeTheirs() {
  const { goals, apart } = draftAside();
  const scores = draftScores();
  return apart ? draftIds().filter((id) => scores[id] >= goals[id]) : [];
}
/** Everyone's points are in, and nobody has what it takes to win (or more than one has their own): that, to say with what to do; '' otherwise. */
function nobodyMadeIt() {
  const { last, along, goals } = draftAside();
  const needed = [...new Set(Object.values(goals))];
  const scores = draftScores();
  const made = madeTheirs();
  if (made.length > 1) return `${joinNames(made.map(draftName))} ${made.length === 2 ? 'both' : 'all'} have the points to win`;
  const waiting = (id) => scores[id] == null && !last.includes(id) && !along[id];
  if (!needed.length || !Object.keys(scores).length || draftIds().some((id) => waiting(id) || scores[id] >= goals[id])) return '';
  const players = goalsOf(gameById(draft.gameId)).some((x) => byCount(x.points)) ? ` with ${plural(draftPlaying().length, 'player')}` : '';
  return `${draftInTeams() ? 'No team' : 'Nobody'} has the ${needed.length > 1 ? 'points' : plural(needed[0], 'point')} to win${players}`;
}
/** Everyone (or every team) that won, as the form stands. */
function draftWinnerIds() {
  const teams = draftInTeams();
  if (draftPicksWinner()) return draftIds().filter((id) => (teams ? draft.teamWinners : draft.winners).includes(id));
  return draftIds().filter((id) => (teams ? draft.teamPlaces : draft.places)[id] === 1);
}
/** In a game with points, the places (or who won) follow from them, except what's been picked by hand. */
function applyPoints() {
  if (!draftPoints() || draftNobodyWon()) return;
  const ids = draftIds();
  const teams = draftInTeams();
  if (draftPicksWinner()) {
    if (draft.winnersPicked) return;
    const places = placesOnPoints();
    const best = draftApart() || Object.keys(places).length === ids.length ? ids.filter((id) => places[id] === 1) : []; // once everyone's are in
    draft[teams ? 'teamWinners' : 'winners'] = best;
    return;
  }
  for (const [id, r] of Object.entries(draft.picked)) if (!ids.includes(id) || r > ids.length) delete draft.picked[id];
  draft[teams ? 'teamPlaces' : 'places'] = placesFromPoints(ids, draftScores(), draft.picked, lowWins(), draftAside());
}
/** Who won without having the best points, and it isn't noted how (four mermaids), once the form is complete. */
function wonAnotherWay() {
  if (!draftPoints() || draftNobodyWon() || !checkPlaces().results) return [];
  if (!Object.keys(draftScores()).length && !draft.wonBy) return []; // no points filled in: nothing to explain
  const places = placesOnPoints();
  return draftWinnerIds().filter((id) => places[id] !== 1 && !wayOf(id) && !madeTheirs().includes(id));
}
/** Have places been picked by hand that the points don't give? */
function placesDiffer() {
  if (!draftPoints() || draftNobodyWon() || !Object.keys(draftScores()).length) return false;
  if (!Object.keys(placesOnPoints()).length) return false; // (they don't say)
  if (draftPicksWinner()) {
    const best = placesOnPoints();
    return draft.winnersPicked && !draftWinnerIds().some(wayOf) && draftIds().some((id) => (best[id] === 1) !== draftWinnerIds().includes(id));
  }
  // (Someone's place for another way to win says so itself.)
  const forWay = Object.fromEntries(Object.entries(draft.picked).filter(([id]) => wayOf(id) || togetherWith(id).length));
  const places = placesFromPoints(draftIds(), draftScores(), forWay, lowWins(), draftAside());
  const now = draftInTeams() ? draft.teamPlaces : draft.places;
  return Object.keys(places).some((id) => now[id] !== places[id]);
}

/** Not enough players yet: what to say, or ''. */
function tooFew() {
  const n = draftPlaying().length;
  const game = gameById(draft.gameId);
  if (n < (draftIsCoop() ? 1 : 2)) {
    // One player in a game that can't be played alone yet: say how to allow solo games.
    const solo = n === 1 && game && !game.minPlayers ? ` (Alone? Set ${game.name}’s min players to 1 in the library.)` : '';
    return `Tap who ${n ? 'else ' : ''}played.${solo}`;
  }
  return game?.minPlayers > n && !state.editingRecord ? `${game.name} needs at least ${plural(game.minPlayers, 'player')}.` : '';
}
/** More players than the game is for: { most, n (too many), helps (an expansion here that's for this many, to tick), stuck
 * (no expansion that could be on the table either) }, or null. */
function tooMany() {
  const n = draftPlaying().length;
  const most = draftMost();
  if (!most || n <= most) return null;
  const { here, others } = draftBoxes();
  const helps = here.find((b) => b.players >= n);
  return { most, n: n - most, helps, stuck: !helps && !others.length && !state.editingRecord };
}

/** Where the place picker stands: { waiting, problem } while it isn't done, or { results } when it adds up. */
function checkPlaces() {
  const playing = draftPlaying();
  const game = gameById(draft.gameId);
  const coop = draftIsCoop();
  if (tooFew()) return { waiting: true, problem: tooFew() };
  const over = tooMany();
  if (over) return { problem: `${game.name} is for up to ${plural(over.most, 'player')}. ${over.helps ? `Played with ${over.helps.name}? Tap Expansions. Or take` : 'Take'} ${over.n} out: tap Change by who played.` };
  if (game?.minPlayers && playing.length < game.minPlayers) return { problem: `${game.name} needs at least ${plural(game.minPlayers, 'player')}.` };
  if (coop) {
    if (draftCompletes()) {
      const runs = draftRuns();
      if (!runs.length) return { waiting: true, problem: `Which ${scenarioWord(game)} did you complete? Type the number.` };
      const off = runs.flat().find((n) => !(Number.isInteger(n) && n >= 1 && n <= game.scenarioCount));
      if (off !== undefined) return { problem: `There’s no ${scenarioWord(game, 1)} ${off}: they go from 1 to ${game.scenarioCount}.` };
      const back = runs.find(([from, to]) => to < from);
      if (back) return { waiting: true, problem: `${back[0]} to ${back[1]}? Put the lowest number first.` };
      return { results: playing.map((p) => ({ playerId: p.id })) };
    }
    if (draft.coopWon == null) return { waiting: true, problem: 'Did you win or lose?' };
    return { results: playing.map((p) => ({ playerId: p.id })) };
  }
  if (draftNobodyWon()) {
    const teams = teamLetters();
    return { results: playing.map((p) => ({ playerId: p.id, ...(teams.includes(draft.teamOf[p.id]) && { team: draft.teamOf[p.id] }) })) };
  }
  if (draftInTeams()) {
    // Team games: everyone in a team, then each team gets a place that its players share (with two: which one won).
    const letters = teamLetters();
    const teams = letters.filter((l) => playing.some((p) => draft.teamOf[p.id] === l));
    const unassigned = playing.filter((p) => !letters.includes(draft.teamOf[p.id]));
    if (unassigned.length) return { waiting: true, problem: `Put ${joinNames(unassigned.map((p) => p.name))} in a team.` };
    if (teams.length < 2) return { problem: letters.length === 2 ? 'Each team needs someone.' : 'There need to be at least two teams.' };
    if (draftPicksWinner()) {
      const won = teams.filter((l) => draft.teamWinners.includes(l));
      if (!won.length) return { waiting: true, problem: nobodyMadeIt() ? `${nobodyMadeIt()}: tap the one that won.` : `${draftPoints() ? 'Type the points, or tap' : 'Tap'} the team that won.` };
      if (won.length === teams.length && draftWinnerOnly()) return { problem: 'Not every team can win: untick one.' };
      const results = playing.map((p) => {
        const team = draft.teamOf[p.id];
        const rank = won.includes(team) ? 1 : won.length + 1;
        return { playerId: p.id, rank, points: rank, team };
      });
      return { results: results.sort((a, b) => a.rank - b.rank || a.team.localeCompare(b.team)) };
    }
    const unplaced = teams.filter((l) => !draft.teamPlaces[l]);
    if (unplaced.length && nobodyMadeIt()) return { waiting: true, problem: `${nobodyMadeIt()}: pick 1st for the one that won.` };
    if (unplaced.length) return { waiting: true, problem: `Pick a place for ${draftSides() ? '' : 'team '}${joinNames(unplaced)}.` };
    const problem = placesProblem(teams.map((l) => ({ playerId: l, rank: draft.teamPlaces[l] })), teamName);
    if (problem) return { problem };
    const results = playing.map((p) => {
      const team = draft.teamOf[p.id];
      return { playerId: p.id, rank: draft.teamPlaces[team], points: draft.teamPlaces[team], team };
    });
    return { results: results.sort((a, b) => a.rank - b.rank || a.team.localeCompare(b.team)) };
  }
  const alone = playing.find((p) => wayOf(p.id)?.win.shares && !draftAim(p.id).with);
  if (alone) return { waiting: true, problem: `Tap who ${alone.name} was in the ${wayOf(alone.id).label.toLowerCase()} with.` };
  if (draftWinnerOnly()) {
    const won = playing.filter((p) => draft.winners.includes(p.id));
    if (!won.length) return { waiting: true, problem: nobodyMadeIt() ? `${nobodyMadeIt()}: tap who won.` : draftPoints() ? 'Type everyone’s points, or tap who won.' : 'Tap who won: one, or more.' };
    if (won.length === playing.length) return { problem: 'Not everyone can win: untick someone.' };
    const results = playing.map((p) => {
      const rank = won.includes(p) ? 1 : won.length + 1; // the others share the places after the winners
      return { playerId: p.id, rank, points: rank };
    });
    return { results: results.sort((a, b) => a.rank - b.rank) };
  }
  const missing = playing.filter((p) => !draft.places[p.id]);
  if (missing.length) {
    if (nobodyMadeIt()) return { waiting: true, problem: `${nobodyMadeIt()}: pick 1st for whoever won.` };
    const points = draftPoints() ? missing.filter((p) => !gaveUpPoints(p.id) && !(p.id in draftScores())) : [];
    return { waiting: true, problem: points.length ? `Type the points of ${joinNames(points.map((p) => p.name))}, or pick a place.` : `Pick a place for ${joinNames(missing.map((p) => p.name))}.` };
  }
  const entries = playing.map((p) => ({ playerId: p.id, rank: draft.places[p.id] }));
  const problem = placesProblem(entries, playerName);
  return { problem, results: problem ? null : resultsFromPlaces(entries) };
}

function renderRecord(root) {
  if (!canEdit()) {
    root.innerHTML =
      state.mode === 'db'
        ? emptyState('Sign in to record', 'Recording games needs a login linked to your player. Sign in on the front page.', '#home', 'Go to sign-in')
        : emptyState('Scorekeepers only', 'Recording games needs the scorekeeper’s sign-in. If that’s you, sign in on the Players page.', '#players', 'Go to sign-in');
    return;
  }
  const editing = state.editingRecord;
  if (!draft) draft = newDraft();
  const library = [...state.data.library].sort(byName);

  root.innerHTML = `
    <div class="view-head">
      <div>
        <h1>${editing ? 'Edit game' : 'Record a game'}</h1>
      </div>
    </div>
    <form class="card form" id="record-form" novalidate>
      <div class="field">
        <label for="record-game">Game</label>
        <select id="record-game" name="gameId" required>
          <option value="">Choose a game…</option>
          ${gameOptionsHTML(library)}
        </select>
        <a class="field-hint" href="#library" data-action="add-game-from-record" ${draft.gameId ? 'hidden' : ''}>Not in the library? Add it</a>
      </div>

      <div id="record-rest" ${draft.gameId ? '' : 'hidden'}>
        <details class="when-for" id="when-for" ${state.whenOpen ? 'open' : ''}>
          <summary><span id="when-for-now"></span><span class="link-btn"></span></summary>
          <label class="field"><span>Date</span><input type="date" name="date" value="${esc(draftDate())}" required></label>
          <div id="tournament-picker"></div>
        </details>
        <div id="who-picker"></div>
        <div id="setup-picker"></div>
        <div id="expansion-picker"></div>

        <div id="record-result">
          <div id="scenario-picker"></div>
          <fieldset id="places" tabindex="-1">
            <legend id="places-legend">Finishing places</legend>
            <div id="coop-result"></div>
            <p class="muted small turn-note" id="turn-note"></p>
            <div class="ask team-count" id="team-count" role="radiogroup" aria-label="How many teams?"></div>
            <p class="muted small turn-note" id="team-split"></p>
            <div class="place-grid" id="place-grid"></div>
            <div class="team-places" id="team-places"></div>
            <div id="nobody-won"></div>
            <div class="points-note" id="points-note"></div>
            <p class="muted small" id="boxes-needed" aria-live="polite"></p>
          </fieldset>
          <p class="place-status" id="place-status" aria-live="polite"></p>

          <label class="field"><span>Notes <em>(optional)</em></span>
            <textarea name="notes" rows="2" maxlength="300" placeholder="Epic comebacks, table flips, disputed rules…">${esc(draft.notes)}</textarea>
          </label>

          <div class="form-foot">
            <p class="form-error" id="record-error" role="alert"></p>
            <div class="btn-row">
              ${editing ? '<button class="btn ghost big" type="button" data-action="cancel-edit">Cancel</button>' : ''}
              <button class="btn primary big" type="submit">${editing ? 'Save changes' : 'Save result'}</button>
            </div>
          </div>
        </div>
      </div>
    </form>`;

  renderTournamentPicker();
  renderPlaceGrid();
  renderScenarioPicker();
  const form = $('#record-form', root);
  form.addEventListener('input', (e) => {
    const { name, value } = e.target;
    if (['date', 'notes'].includes(name)) draft[name] = value;
    if (name === 'date') renderWhenFor();
    if (name === 'coop-score') draft.coopScore = value;
    if (name === 'won-by') draft.wonBy = value;
    if (e.target.dataset.role === 'points') {
      draft.scores[e.target.dataset.id] = value;
      $('#record-error').textContent = '';
      applyPoints();
      updatePlaces();
    }
    if (name === 'campaign-name') draft.campaignName = value;
    if (e.target.dataset.role === 'scenario-number') {
      draft.scenarios = [...document.querySelectorAll('.sc-run')].map((run) => {
        const [from, to] = run.querySelectorAll('.sc-number');
        to.placeholder = from.value;
        return [from, to].map((el) => (el.value === '' ? '' : Number(el.value)));
      });
      $('#record-error').textContent = '';
      updatePlaces();
    }
    if (name === 'gameId') {
      chooseGame(value);
      $('[data-action="add-game-from-record"]', form).hidden = Boolean(value);
      $('#record-error').textContent = '';
      renderScenarioPicker();
      renderPlaceGrid(); // its player limit can change the places, and its roles the pickers
    }
  });
  form.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.role === 'tournament') {
      const before = draftPlaying().map((p) => p.id);
      const byHand = countsFor().length ? [] : before;
      draft.tournaments = [...form.querySelectorAll('[data-role="tournament"]:checked')].map((el) => el.value);
      if (byHand.length > 1 && countsFor().length) {
        const theirs = draftPlayers().map((p) => p.id); // who played was picked already: not everyone in the tournament
        draft.out = theirs.filter((id) => !byHand.includes(id));
        draft.guests = byHand.filter((id) => !theirs.includes(id));
      }
      if (draftPlaying().map((p) => p.id).sort().join() !== [...before].sort().join()) draft.whoDone = false; // others now: ask
      renderTournamentPicker();
      syncGroup();
      renderScenarioPicker();
      renderPlaceGrid();
      return;
    }
    if (t.dataset.role === 'team-count') {
      draft.teamCount = Number(t.value);
      $('#record-error').textContent = '';
      renderPlaceGrid();
      $(`#team-count input[value="${t.value}"]`).focus();
      return;
    }
    if (t.dataset.role === 'team') {
      joinTeam(t.dataset.player, t.value);
      return;
    }
    if (t.dataset.role === 'winner' || t.dataset.role === 'team-winner') {
      const key = t.dataset.role === 'winner' ? 'winners' : 'teamWinners';
      const id = t.dataset.player ?? t.dataset.team;
      const both = [id, ...togetherWith(id)]; // whoever is in it with them wins too, or doesn't
      draft[key] = !t.checked ? draft[key].filter((x) => !both.includes(x)) : key === 'teamWinners' && draftWinnerOnly() && teamLetters().length === 2 ? [id] /* one of the two */ : [...new Set([...draft[key], ...both])];
      draft.winnersPicked = true;
      $('#record-error').textContent = '';
      updatePlaces();
      return;
    }
    if (t.dataset.role === 'team-place') {
      pickPlace(draft.teamPlaces, t.dataset.team, Number(t.value));
      $('#record-error').textContent = '';
      updatePlaces();
      return;
    }
    if (t.name === 'coop-won') {
      draft.coopWon = t.value === 'won';
      renderScenarioPicker();
      $('#record-error').textContent = '';
      updatePlaces();
      return;
    }
    if (t.dataset.role === 'nobody-won') {
      draft.nobodyWon = t.checked;
      $('#record-error').textContent = '';
      renderPlaceGrid();
      return;
    }
    if (t.dataset.role === 'expansion') {
      draft.expansions = t.checked ? [...draft.expansions, t.value] : draft.expansions.filter((x) => !sameName(x, t.value));
      setupNextSays(draft.expansions.length);
      return;
    }
    if (t.dataset.role === 'campaign') {
      const game = gameById(draft.gameId);
      draft.campaign = t.value;
      draft.campaignManual = t.value !== autoGroup(); // back on the players' own group = follow the players again
      draft.campaignName = groupsOf(game).find((g) => g.id === t.value)?.name ?? '';
      const next = nextScenario(game, draft.campaign);
      draft.scenarios = next ? [[next, '']] : [];
      renderScenarioPicker();
      $('[data-role="campaign"]').focus({ preventScroll: true });
      updatePlaces();
      return;
    }
    if (t.dataset.role === 'setup-many') {
      const { label } = t.dataset;
      const others = pickedIn(draft.setup[label]).filter((x) => x !== t.value);
      draft.setup[label] = t.checked ? [...others, t.value] : others;
      setupNextSays(draft.setup[label].length);
      renderNeededBoxes();
      return;
    }
    if (t.dataset.role === 'player-role') {
      const { player } = t.dataset;
      giveRole(player, t.value);
      pickedTile(t);
      const [team, more] = (t.value && draftSides() && teamsFor(sharedGame(draft.gameId), t.value, draftSides())) || [];
      if (team && !more && draft.teamOf[player] !== team) {
        joinTeam(player, team); // it's only in that one: then so are they
        $(`#place-grid .place-row[data-player="${CSS.escape(player)}"] .role-slot :is(select, summary)`)?.focus({ preventScroll: true });
        return;
      }
      renderRolePick(t.closest('.role-slot'));
      renderNeededBoxes();
      aimsChanged(); // what they can go for goes with it
      return;
    }
    if (['aim-way', 'aim-pick', 'aim-with'].includes(t.dataset.role)) {
      const { player } = t.dataset;
      const aim = draft.aims[player];
      if (t.dataset.role === 'aim-way') draft.aims[player] = { way: t.value };
      else if (t.dataset.role === 'aim-with') joinWith(player, t.value);
      else aim.picks = t.type === 'checkbox' ? [...(aim.picks ?? []).filter((x) => x !== t.value), ...(t.checked ? [t.value] : [])] : [t.value];
      aimsChanged();
      return;
    }
    if (t.dataset.role === 'player-pick') {
      const { player, choice } = t.dataset;
      const had = draft.picks[player] ?? [];
      if (t.type === 'checkbox') {
        const others = had.filter((x) => x !== t.value);
        draft.picks[player] = t.checked ? [...others, t.value] : others;
        pickManySays(t.closest('.pick-many'));
      } else {
        const { options } = choicesOf(sharedGame(draft.gameId)).find((c) => c.label === choice);
        draft.picks[player] = [...had.filter((x) => !options.includes(x)), ...(t.value ? [t.value] : [])];
        pickedTile(t);
      }
      renderNeededBoxes();
      aimsChanged(); // it may keep them from something
      return;
    }
    if (t.type !== 'radio') return;
    pickPlace(draft.places, t.dataset.player, Number(t.value));
    $('#record-error').textContent = '';
    updatePlaces();
  });
  $('#when-for', form).addEventListener('toggle', (e) => (state.whenOpen = e.target.open));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (recordStep() === 'result') saveRecord();
  });
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.id !== 'add-player-name') return;
    e.preventDefault(); // add the player, don't save the game
    addNewPlayer();
  });
  form.addEventListener('click', (e) => {
    if (!e.target.closest('[data-action="follow-points"]')) return;
    draft.picked = {};
    draft.winnersPicked = false;
    applyPoints();
    updatePlaces();
  });
  bindTurnOrder($('#place-grid', root));
}
/** Someone's place (or a team's), tapped. In a game with points it stays, and the others move over. A coalition goes together: the
 * partner's place is for both, and 1st is, whoever you tap it for. */
function pickPlace(places, id, place) {
  const partner = draftAside().along[id];
  if (partner && place !== 1) {
    places[id] = place;
    if (draftPoints()) draft.picked[id] = place;
  } else {
    for (const x of [id, ...togetherWith(id)]) {
      places[x] = place;
      delete draft.picked[x];
    }
    if (draftPoints()) draft.picked[partner ?? id] = place;
  }
  applyPoints();
}
/** Whoever is in a coalition with someone, either way round. */
function togetherWith(id) {
  const { along } = draftAside();
  const partner = along[id] ?? id;
  return [partner, ...Object.keys(along).filter((x) => along[x] === partner)].filter((x) => x !== id);
}
/** In a coalition with someone: their place, whatever it was before. */
function joinWith(id, partner) {
  draft.aims[id].with = partner;
  delete draft.picked[id];
  if (draft.places[partner]) draft.places[id] = draft.places[partner];
  else delete draft.places[id];
  draft.winners = draft.winners.filter((x) => x !== id || draft.winners.includes(partner));
  if (draft.winners.includes(partner)) draft.winners = [...new Set([...draft.winners, id])];
}
/** What someone (or a team) goes for, or who plays what, changed: their rows, and the places that follow from it. */
function aimsChanged() {
  $('#record-error').textContent = '';
  for (const [id, aim] of Object.entries(draft.aims)) {
    const ways = draftWays(id); // the Vagabond after all: then it can only have been a coalition
    if (ways.length && !wayOf(id)) aim.way = ways.length === 1 ? ways[0].label : '';
  }
  applyPoints();
  renderAims();
  renderNeededBoxes();
  updatePlaces();
}

/** The running tournaments and seasons. Ones that share fewer than two players with what's ticked are greyed out. */
function renderTournamentPicker() {
  const box = $('#tournament-picker');
  if (!box) return;
  const chosen = countsFor();
  const common = chosen.length ? draftPlayers().map((p) => p.id) : null;
  let blocked = 0;
  const options = countableInOrder()
    .filter((t) => canCountFor(t.id))
    .map((t) => {
      const fits = !common || chosen.includes(t.id) || intersect(common, rosterIds(t)).length >= 2;
      if (!fits) blocked++;
      return `<label class="owner-opt ${fits ? '' : 'is-off'}" ${fits ? '' : 'title="Not enough players in common"'}>
        <input type="checkbox" data-role="tournament" value="${esc(t.id)}" ${chosen.includes(t.id) ? 'checked' : ''} ${fits ? '' : 'disabled'}>
        <span>${esc(leagueOf(t)?.name ?? t.name)}</span>${isSeason(t) ? `<em>${esc(t.name)}</em>` : ''}${t.open ? '' : '<em>finished</em>'}</label>`;
    })
    .join('');
  const hint = !chosen.length
    ? options
      ? 'Nothing ticked: it counts for no tournament, only in the players’ games and the library.'
      : 'No tournament is running, so it counts for none: it shows in the players’ games and the library.'
    : `Everyone in it is down as playing: tap out who didn’t.${blocked ? ' Greyed out: fewer than two players in common.' : ''}`;
  box.innerHTML = `<fieldset class="plain tourney-pick">
    <legend>Counts for</legend>
    ${options ? `<div class="owner-options">${options}</div>` : ''}
    <p class="muted small">${hint} <a class="field-hint" href="#tournaments">Start a new one</a></p>
  </fieldset>
`;
  renderWhenFor();
}
/** The line those are folded under: "Today · counts for no tournament". */
function renderWhenFor() {
  const el = $('#when-for-now');
  if (!el) return;
  const date = draftDate();
  const when = date === todayISO() ? 'Today' : date ? fmtDate(date) : 'No date';
  el.textContent = `${when} · counts for ${joinNames(countsFor().map((id) => tournamentTitle(tournamentById(id)))) || 'no tournament'}`;
}

/** Who played: tap everyone who did. In a tournament they're all in to start with (tap out who didn't play), then everyone else
 * you play with, who'd drop in for this game only; or find someone, or add someone new. Once done it's a line with their names. */
function renderWho() {
  const box = $('#who-picker');
  if (!box) return;
  const playing = new Set(draftPlaying().map((p) => p.id));
  if (recordStep() !== 'who') {
    box.innerHTML = `<p class="step-said"><span>${esc(joinNames([...playing].map(playerName)))}</span><button type="button" class="link-btn" data-action="who-open" aria-label="Change who played">Change</button></p>`;
    return;
  }
  const drops = draftGuestIds();
  const theirs = countsFor().length ? draftPlayers().filter((p) => !drops.includes(p.id)) : [];
  const others = [...new Set([...draftPlayers(), ...listedPlayers()])].filter((p) => !theirs.includes(p));
  const mineFirst = (a, b) => (b.id === myPerson()) - (a.id === myPerson()) || byName(a, b);
  const options = (list) =>
    `<div class="owner-options">${[...list]
      .sort(mineFirst)
      .map((p) => {
        const on = playing.has(p.id);
        return `<button type="button" class="owner-opt who-opt" data-action="player-${on ? 'out' : 'in'}" data-id="${esc(p.id)}" aria-pressed="${on}">${avatar(p.id, 'sm')}<span>${esc(p.name)}${p.id === myPerson() ? ' (you)' : twinTag(p.id)}</span></button>`;
      })
      .join('')}</div>`;
  // Where a tournament's players are changed: its page (a season's: its league's).
  const holders = [...new Set(countsFor().map((id) => pageOf(id)))].map(tournamentById).filter(Boolean);
  const pages = joinNames(holders.map((t) => `<a href="#tournament/${encodeURIComponent(t.id)}">${esc(t.name)}</a>`));
  const byWhom = holders.every(canManageRoster) ? '' : ' (whoever started it, or an admin, does that)';
  const few = tooFew();
  const over = tooMany();
  const says = few || (over ? `${gameName(draft.gameId)} is for up to ${plural(over.most, 'player')}${over.helps ? `, or more with ${over.helps.name}: that’s asked next` : `: tap ${over.n} out`}.` : '');
  box.innerHTML = `<fieldset class="plain">
    <legend>Who played?</legend>
    <div class="who-step" role="group" aria-label="Who played?" tabindex="-1">
      ${theirs.length ? `<p class="exp-label">In ${esc(joinNames(holders.map((t) => t.name)))}</p>${options(theirs)}` : ''}
      ${holders.length && others.length ? '<p class="exp-label">Dropping in</p>' : ''}
      ${others.length ? options(others) : ''}
      ${drops.some((id) => playing.has(id)) ? `<p class="muted small drop-note">Dropping in is for this game only: not on the leaderboard. To have them on it, add them on ${pages}’s page${byWhom}.</p>` : ''}
      <div class="inline-add add-inline">
        <input id="add-player-name" placeholder="${state.mode === 'db' ? 'Find or add…' : 'New name'}" maxlength="40" aria-label="${state.mode === 'db' ? 'Find someone who has joined, or type a new player’s name' : 'New player’s name'}" autocomplete="off">
        <button type="button" class="btn small" data-action="player-new">Add new</button>
      </div>
      <ul class="find-results" id="add-player-found" aria-live="polite"></ul>
      <p class="who-note" aria-live="polite">${esc(says)}</p>
      ${few || over?.stuck ? '' : '<button type="button" class="btn primary" data-action="who-done">Next</button>'}
    </div>
  </fieldset>`;
  if (state.mode === 'db') bindFind($('#add-player-name'), $('#add-player-found'), { pick: true });
}
/** Someone new, straight into the game. */
const addNewPlayer = () => addPlayer($('#add-player-name').value, putIn);
/** Put someone in the game: back in, or picked for it, or dropping in from outside what it counts for. */
function putIn(id) {
  draft.out = draft.out.filter((x) => x !== id);
  if (!draftPlayers().some((p) => p.id === id)) {
    const list = countsFor().length ? 'guests' : 'casual';
    draft[list] = [...(draft[list] ?? []), id];
  }
}
/** Take them out again. (Their points and faction are still there if that was a mistake.) */
function takeOut(id) {
  const list = countsFor().length ? 'guests' : 'casual';
  draft[list] = (draft[list] ?? []).filter((x) => x !== id);
  if (draftPlayers().some((p) => p.id === id)) draft.out = [...new Set([...draft.out, id])]; // in the tournament, but didn't play
}
/** Who plays has changed: the places, the group and all that. */
function playersChanged() {
  $('#record-error').textContent = '';
  syncGroup();
  renderScenarioPicker();
  renderPlaceGrid();
}

/** "1st" on a button; next to the points, on a phone, just "1". */
const placeText = (r) => `${r}<i class="ord">${ordinal(r).slice(String(r).length)}</i>`;

/** One row per player who played, with a button per place. */
function renderPlaceGrid() {
  const grid = $('#place-grid');
  if (!grid) return;
  const players = draftRows();
  const turns = draftHasTurns();
  const count = placeCount();
  const inGame = new Set(players.map((p) => p.id));
  // Forget places that no longer exist: the player was taken out, or there are fewer places now.
  for (const [pid, r] of Object.entries(draft.places)) if (r > count || !inGame.has(pid)) delete draft.places[pid];
  const lost = draftNobodyWon(); // no places then, only who played (and on which side)
  const places = Array.from({ length: lost ? 0 : count }, (_, i) => i + 1);
  // Team games: each player picks a team (A, B…) here; the teams are placed below.
  const letters = teamLetters();
  for (const [pid, l] of Object.entries(draft.teamOf)) if (!letters.includes(l) || !inGame.has(pid)) delete draft.teamOf[pid];
  fillTeams();
  $('#team-split').innerHTML = splitHTML();
  const counts = letters.length && !draftSides() && !draftSplit() ? Array.from({ length: mostTeams() - 1 }, (_, i) => i + 2) : [];
  $('#team-count').innerHTML = counts.length > 1
    ? `<p class="exp-label">How many teams?</p><div class="owner-options">${counts
        .map((n) => `<label class="owner-opt"><input type="radio" class="visually-hidden" name="team-count" data-role="team-count" value="${n}" ${n === letters.length ? 'checked' : ''}><span>${n}</span></label>`)
        .join('')}</div>`
    : '';
  applyPoints();
  const buttons = letters.length || places.length || (draftWinnerOnly() && !lost ? 1 : 0);
  draft.winners = draft.winners.filter((id) => inGame.has(id));
  // On phones the buttons wrap into even rows of at most 4 (6 players: two rows of 3).
  const cols = buttons ? Math.ceil(buttons / Math.ceil(buttons / 4)) : 1;
  const guests = new Set((draft.guests ?? []).filter((id) => draftGuestIds().includes(id))); // dropped in
  grid.innerHTML = players
    .map((p) => {
      const options = !letters.length && draftWinnerOnly() && !lost
          ? `<label class="place-opt p1 win-opt"><input type="checkbox" data-role="winner" data-player="${esc(p.id)}" ${draft.winners.includes(p.id) ? 'checked' : ''}><span>Won</span></label>`
          : letters.length
          ? letters
              .map(
                (l) => `<label class="place-opt team-opt ${teamClass(l)}"><input type="radio" name="team-${esc(p.id)}" value="${esc(l)}" data-role="team" data-player="${esc(p.id)}" ${
                  draft.teamOf[p.id] === l ? 'checked' : ''
                }><span${draftSides() ? ' class="side-opt"' : ''}>${esc(l)}</span></label>`
              )
              .join('')
          : places
              .map(
                (r) => `<label class="place-opt p${r}"><input type="radio" name="place-${esc(p.id)}" value="${r}" data-player="${esc(p.id)}" ${
                  draft.places[p.id] === r ? 'checked' : ''
                }><span>${placeText(r)}</span></label>`
              )
              .join('');
      return `<div class="place-row" data-player="${esc(p.id)}">
        <span class="player-cell">${turns ? gripHTML('row-grip', p.name) : ''}<span class="place-wrap">${avatar(p.id)}<span class="turn-dot"></span></span><span>${esc(p.name)}${twinTag(p.id)}${guests.has(p.id) ? ' <em class="twin-tag">dropped in</em>' : ''}</span></span>
        ${aimLinkHTML(p.id)}
        <div class="place-line">${letters.length ? '' : pointsInHTML(p.id, p.name)}<div class="place-options" style="--places:${buttons};--cols:${cols}" role="radiogroup" aria-label="${esc(p.name)}’s ${letters.length ? 'team' : 'place'}">${options}</div></div>
        <div class="role-slot"></div>
        <div class="aim-slot"></div>
      </div>`;
    })
    .join('');
  // Co-op games: no places, just who played and how it went.
  const coop = draftIsCoop();
  $('#places-legend').textContent = draftIsSolo() ? 'Solo game' : coop ? 'Who played' : lost ? 'Who played' : letters.length ? (draftPicksWinner() ? 'Teams and the winner' : 'Teams and places') : draftWinnerOnly() ? 'Who won' : 'Finishing places';
  $('#nobody-won').innerHTML = draftCanLose()
    ? `<label class="turn-toggle"><input type="checkbox" data-role="nobody-won" ${lost ? 'checked' : ''}><span>Nobody won <em>it beat you all</em></span></label>`
    : '';
  $('#places').classList.toggle('just-names', draftCompletes());
  renderCoopResult();
  renderTeamPlaces();
  renderSteps(); // whose expansions are on the table depends on who plays, and so does what there is to pick
  renderRolePickers();
  applyPoints(); // now that the setup is there: which deck it was says whether points were kept
  renderAims();
  renderTurns();
  updatePlaces();
}

/** How many are in each team, when that's known and there's a choice left: "Teams of 2", "1 in Free Peoples, 2 in Shadow". */
function splitHTML() {
  const sizes = Object.entries(draftSplit() ?? {}).filter(([, n]) => n);
  if (!sizes.length || draftPlaying().length <= teamLetters().length) return '';
  return `${draftSides() ? esc(sizes.map(([team, n]) => `${n} in ${team}`).join(', ')) : `Teams of ${sizes[0][1]}`}. <button type="button" class="link-btn" data-action="any-split">Not this time?</button>`;
}
const aimLinkHTML = (id) => `<button type="button" class="link-btn aim-link" data-action="aim" data-id="${esc(id)}" hidden></button>`;
/** A team's colour, by its letter; those with a name have them in their order. */
const teamClass = (team) => `team-${teamName(team) === team ? TEAMS[Math.max(0, (draftSides() ?? []).indexOf(team))] : team}`;
/** In a game with points: the box for a player's (or a team's), and how many it takes to win when that's not the same for all. */
function pointsInHTML(id, name) {
  if (!draftPoints() || !pointsCountFor(id)) return '';
  const { goals, apart } = draftAside();
  const goal = (apart || new Set(Object.values(goals)).size > 1) && goals[id];
  return `<input type="number" step="any" class="points-in" data-role="points" data-id="${esc(id)}" value="${esc(draft.scores[id] ?? '')}" placeholder="Points" aria-label="${esc(name)}’s points">${goal ? `<span class="points-goal">of ${goal}</span>` : ''}`;
}

/** Team games: one row per team with its players, and place buttons for the team. */
function renderTeamPlaces() {
  const box = $('#team-places');
  if (!box) return;
  const letters = teamLetters();
  if (!letters.length) {
    box.innerHTML = '';
    return;
  }
  const playing = draftPlaying();
  const teams = letters.map((l) => ({ l, members: playing.filter((p) => draft.teamOf[p.id] === l) })).filter((t) => t.members.length);
  for (const [l, r] of Object.entries(draft.teamPlaces)) if (!teams.some((t) => t.l === l) || r > teams.length) delete draft.teamPlaces[l];
  const lost = draftNobodyWon();
  if (lost && !draftPoints()) {
    box.innerHTML = '';
    return;
  }
  const places = teams.map((_, i) => i + 1);
  const cols = places.length ? Math.ceil(places.length / Math.ceil(places.length / 4)) : 1;
  const winnerOnly = draftPicksWinner();
  const sides = Boolean(draftSides());
  draft.teamWinners = draft.teamWinners.filter((l) => teams.some((t) => t.l === l));
  box.innerHTML = teams.length
    ? `<p class="team-places-title">${lost ? 'Points' : winnerOnly ? 'Which team won?' : 'Team places'}</p>${teams
        .map(
          (t) => `<div class="place-row team-row" data-team="${esc(t.l)}">
            <span class="player-cell">${
              sides ? `<span class="side-text"><span class="side-name ${teamClass(t.l)}">${esc(t.l)}</span> ` : `<span class="team-badge ${teamClass(t.l)}">${t.l}</span><span>`
            }${esc(joinNames(t.members.map((p) => p.name)))}</span></span>
            ${aimLinkHTML(t.l)}
            <div class="place-line">${pointsInHTML(t.l, teamName(t.l))}<div class="place-options" style="--places:${winnerOnly ? 1 : places.length};--cols:${winnerOnly ? 1 : cols}" role="radiogroup" aria-label="${esc(teamName(t.l))}’s place">${
              lost
                ? ''
                : winnerOnly
                ? `<label class="place-opt p1 win-opt"><input type="checkbox" data-role="team-winner" data-team="${esc(t.l)}" ${draft.teamWinners.includes(t.l) ? 'checked' : ''}><span>Won</span></label>`
                : places
                    .map(
                      (r) => `<label class="place-opt p${r}"><input type="radio" name="tplace-${t.l}" value="${r}" data-role="team-place" data-team="${t.l}" ${
                        draft.teamPlaces[t.l] === r ? 'checked' : ''
                      }><span>${placeText(r)}</span></label>`
                    )
                    .join('')
            }</div></div>
            <div class="aim-slot"></div>
          </div>`
        )
        .join('')}`
    : `<p class="muted small">${sides ? 'Put everyone in a team' : 'Tap A, B… to put everyone in a team'}, then ${winnerOnly ? 'tap the one that won' : 'place the teams'} here.</p>`;
}

/** Is the box for a co-op game's score there? Once it was noted for a game it always is (or when a game you play alone is won on points);
 * else it's a tap away. */
const coopScoreOpen = () =>
  draft.scoreOpen || (draftHasPoints() && !isCoopGame(gameById(draft.gameId))) || state.data.games.some((g) => g.gameId === draft.gameId && g.coop?.score != null);
/** Co-op games: did the group beat the game? Plus an optional team score. Solo games: the same for one player. */
function renderCoopResult() {
  const box = $('#coop-result');
  if (!box) return;
  if (!draftIsCoop() || draftCompletes()) {
    box.innerHTML = '';
    return;
  }
  const alone = draftPlaying().length === 1;
  box.innerHTML = `<div class="coop-result">
    <div class="seg coop-seg" role="radiogroup" aria-label="Result">
      <label><input type="radio" name="coop-won" value="won" ${draft.coopWon === true ? 'checked' : ''}><span>${alone ? 'Won' : 'Won together'}</span></label>
      <label><input type="radio" name="coop-won" value="lost" ${draft.coopWon === false ? 'checked' : ''}><span>Lost</span></label>
    </div>
    ${coopScoreOpen() ? `<label class="field coop-score"><span>${alone ? 'Score' : 'Team score'} <em>(optional)</em></span><input type="number" name="coop-score" value="${esc(draft.coopScore)}" inputmode="numeric"></label>` : '<button type="button" class="link-btn" data-action="score-open">+ Add a score</button>'}
  </div>`;
}

/* Turn order: the rows of the players, dragged into the order they took their turns. Only noted once someone did (or said
   it's right as it is), so an order nobody looked at is never recorded. */
/** Do you note it for this game? As in the last one: it means nothing when everyone plays at once, and nobody has to say so. */
const notesTurns = (gameId) => Boolean(lastOf(gameId)?.results.some((r) => r.turn));
/** Can there be one? Not when you're all against the game. */
const draftCanHaveTurns = () => Boolean(draft.gameId) && !draftIsCoop() && draftPlaying().length > 1;
/** Is it asked for in the form? Once it's tapped, or there already, or when you note it for this game; else it's a tap away. */
const draftHasTurns = () => draftCanHaveTurns() && (draft.turnsOpen ?? (draft.turnOrder.length > 0 || notesTurns(draft.gameId)));
/** The players' rows: in turn order once that's noted (whoever came later at the end), else as they are. */
function draftRows() {
  const players = draftPlaying();
  if (!draftHasTurns() || !draft.turnOrder.length) return players;
  const at = (p) => (draft.turnOrder.includes(p.id) ? draft.turnOrder.indexOf(p.id) : draft.turnOrder.length);
  return [...players].sort((a, b) => at(a) - at(b));
}
/** Who played, in turn order; [] when that isn't noted. */
const draftTurnOrder = () => (draftHasTurns() && draft.turnOrder.length ? draftRows().map((p) => p.id) : []);
/** Everyone's turn on their face, and the line above the rows. */
function renderTurns() {
  const turns = draftTurnOrder();
  for (const row of document.querySelectorAll('#place-grid .place-row')) {
    const turn = turns.indexOf(row.dataset.player) + 1;
    const dot = row.querySelector('.turn-dot');
    dot.textContent = turn || '';
    dot.title = turn ? `Went ${ordinal(turn)}` : '';
  }
  if ($('#place-grid').classList.contains('sorting')) return; // not while dragging: another line of text would move the rows
  $('#turn-note').innerHTML = !draftHasTurns()
    ? draftCanHaveTurns() ? '<button type="button" class="link-btn" data-action="turns-open">+ Add turn order</button>' : ''
    : turns.length
      ? `In turn order: <strong>${esc(playerName(turns[0]))}</strong> went first. <button type="button" class="link-btn" data-action="turns-clear">Don’t note it</button>`
      : 'Turn order? Drag the players. <button type="button" class="link-btn" data-action="turns-right">Already right</button>';
}
/** On a phone the rows fold to just the names while one is dragged, around the finger; so nothing jumps, and it's never far. */
function bindTurnOrder(grid) {
  const top = (row) => row.getBoundingClientRect().top;
  const inOrder = () => {
    draft.turnOrder = [...grid.children].map((row) => row.dataset.player);
    renderTurns();
  };
  bindReorder(grid, {
    item: '.place-row',
    grip: '.row-grip',
    lifted: (row) => {
      const was = top(row);
      grid.style.height = `${grid.offsetHeight}px`;
      grid.classList.add('sorting');
      grid.style.paddingTop = `${Math.max(0, was - top(row))}px`;
    },
    moved: inOrder,
    landed: (row) => {
      const was = top(row);
      grid.classList.remove('sorting');
      grid.style.height = grid.style.paddingTop = '';
      renderTurns();
      window.scrollBy({ top: top(row) - was, behavior: 'instant' });
    },
  });
  $('#team-split').addEventListener('click', (e) => {
    if (!e.target.closest('[data-action="any-split"]')) return;
    Object.assign(draft, { teamCount: teamLetters().length, anySplit: true });
    renderPlaceGrid();
    $('#places').focus({ preventScroll: true });
  });
  $('#turn-note').addEventListener('click', (e) => {
    const { action } = e.target.closest('[data-action]')?.dataset ?? {};
    if (action === 'turns-right') inOrder();
    if (!['turns-open', 'turns-clear'].includes(action)) return;
    draft.turnsOpen = action === 'turns-open';
    draft.turnOrder = [];
    renderPlaceGrid();
    $('#turn-note button').focus({ preventScroll: true });
  });
}
/** What to drag something by. */
const gripHTML = (what, name) => `<button type="button" class="${what}" aria-label="Move ${esc(name)}: drag it, or use the up and down arrow keys"><span class="turn-grip"></span></button>`;
/**
 * Drag to reorder a list, with a mouse or a finger (pointer events, since built-in drag and drop doesn't work on
 * phones), or move the focused one with the arrow keys. `grip`: what you drag it by, when that isn't all of it; `lists`:
 * the lists inside this one it can go between; moved(): it's somewhere else now; dropped(it): you let go, or used a key.
 */
function bindReorder(list, { item, grip = item, lists = null, lifted = () => {}, moved, landed = () => {}, dropped = () => {} }) {
  const into = () => (lists ? [...list.querySelectorAll(lists)] : [list]);
  list.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest(grip);
    if (!handle || e.button > 0) return;
    const card = handle.closest(item);
    e.preventDefault(); // no text selection or scrolling while dragging
    handle.focus({ preventScroll: true });
    card.classList.add('dragging');
    let [up, went] = [false, false];
    const move = (ev) => {
      if (!up) lifted(card);
      up = true;
      const home = into().findLast((l) => l.getBoundingClientRect().top <= ev.clientY) ?? into()[0];
      const others = [...home.querySelectorAll(`${item}:not(.dragging)`)];
      const before = others.find((o) => {
        const r = o.getBoundingClientRect();
        return ev.clientY < r.top + r.height / 2;
      });
      if (card.parentElement !== home || (before ? before !== card.nextElementSibling : card !== home.lastElementChild)) {
        home.insertBefore(card, before ?? null);
        went = true;
        moved();
      }
    };
    const end = () => {
      if (up) landed(card);
      setTimeout(() => {
        card.classList.remove('dragging'); // after the click that letting go may give
        if (went) dropped(card);
      });
      handle.focus({ preventScroll: true }); // moving it in the list lost it: the arrow keys carry on from here
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  });
  list.addEventListener('keydown', (e) => {
    const handle = e.target.closest(grip);
    const card = handle?.closest(item);
    if (!card) return;
    const at = into().indexOf(card.parentElement);
    const [above, below] = [into()[at - 1], into()[at + 1]]; // from the top of one list to the end of the one above
    if (e.key === 'ArrowUp' && card.previousElementSibling) card.previousElementSibling.before(card);
    else if (e.key === 'ArrowDown' && card.nextElementSibling) card.nextElementSibling.after(card);
    else if (e.key === 'ArrowUp' && above) above.append(card);
    else if (e.key === 'ArrowDown' && below) below.prepend(card);
    else return;
    e.preventDefault();
    handle.focus();
    moved();
    dropped(card);
  });
}

/** The expansions of the game being recorded. here: in play, as someone at the table has them, they were put on the
 * table by hand, or something from them is picked. What those add can be
 * picked. plain: the ones that add nothing to pick, to tick. others: nobody's here, to put on the table. */
function draftBoxes() {
  const game = sharedGame(draft.gameId);
  const table = [myPerson(), ...draftPlaying().map((p) => p.id)];
  const has = (b) => {
    if (!dbRows()) return boxNamed(game.expansions ?? [], b);
    return copiesOf(game, b.id).some((copy) => copy.some((id) => table.includes(id)));
  };
  const results = draftPlaying().map((p) => ({ role: notedRole(p.id), picks: draft.picks[p.id] }));
  const gone = draft.expansions.filter((name) => !boxesOf(game).some((b) => sameName(b.name, name))).map((name) => ({ name })); // noted on an older game
  const all = [...boxesOf(game), ...gone];
  const there = all.filter((b) => boxNamed([...draft.boxes, ...draft.expansions], b) || (!gone.includes(b) && has(b)));
  const picked = usedBoxes(game, results, draft.setup, draft.expansions, there.map((b) => b.name));
  const here = all.filter((b) => there.includes(b) || picked.includes(b));
  return { here, plain: here.filter((b) => !addsChoices(b)), others: all.filter((b) => !here.includes(b)) };
}
const draftTable = () => draftBoxes().here.map((b) => b.name);
/** An expansion nobody here has, but that's on the table: to put there. */
function renderExpansionPicker() {
  const box = $('#expansion-picker');
  if (!box) return;
  const { others } = draftBoxes();
  const ask = 'Someone else’s expansion on the table?';
  const links = others.map((b) => `<button type="button" class="link-btn" data-action="box-on-table" data-id="${esc(b.name)}">+ ${esc(b.name)}</button>`).join(' ');
  box.innerHTML =
    others.length > 3
      ? `<details class="muted small box-more"><summary>${ask}</summary>${links}</details>` // a long list: folded
      : others.length
        ? `<p class="muted small box-more">${ask} ${links}</p>`
        : '';
  renderNeededBoxes();
}
/** "Played with Riverfolk & Underworld": the expansions that what's picked comes from. */
function renderNeededBoxes() {
  const el = $('#boxes-needed');
  if (!el) return;
  const record = draftRecord();
  record.results = draftPlaying().map((p) => ({ ...draftRole(p.id), aim: draftAim(p.id) }));
  const needed = boxesToTell(record, draftTable()).filter((name) => boxesOf(sharedGame(draft.gameId)).some((b) => sameName(b.name, name) && addsChoices(b)));
  el.textContent = needed.length ? `Played with ${joinNames(needed)}.` : '';
}
/** Someone's role, as far as it's there with this many players: with one fewer there's no Sauron any more. An edited game keeps the one it
 * was recorded with. */
function notedRole(pid) {
  const role = draft.roles[pid];
  const editing = state.editingRecord;
  const kept = editing?.gameId === draft.gameId && editing.roles[pid] === role;
  return role && (kept || enoughFor(sharedGame(draft.gameId), role, '', draftPlaying().length)) ? role : undefined;
}
/** What there is to pick of a choice with this many players, and what's picked already. */
const optionsNow = (game, c, picked = []) => c.options.filter((o) => picked.includes(o) || enoughFor(game, o, c.label, draftPlaying().length));
/** Someone's role, or '' for none. What went with another one goes. */
function giveRole(pid, role) {
  if (role) draft.roles[pid] = role;
  else delete draft.roles[pid];
  draft.picks[pid] = playerChoices(sharedGame(draft.gameId)).flatMap((c) => picksOf({ picks: draft.picks[pid] }, c));
}
/** Someone's role in the game being recorded, and what they picked: { role, picks }, each only when noted. */
function draftRole(pid) {
  const game = sharedGame(draft.gameId);
  const role = rolesOf(game).find((x) => x === notedRole(pid));
  const picks = playerChoices(game, role).flatMap((c) => picksOf({ picks: draft.picks[pid] }, c));
  return { ...(role && { role }), ...(picks.length && { picks }) };
}
/** What's picked so far, as far as it says which expansions were used. */
function draftRecord() {
  const game = sharedGame(draft.gameId);
  const setup = draftSetup();
  const results = draftPlaying().map((p) => draftRole(p.id));
  return { gameId: draft.gameId, results, setup, expansions: draft.expansions };
}
/** What there is to pick from a list: the game's own first, then what each expansion in play adds, each thing once. from: the expansions
 * something comes with. */
function onOffer(names, from, picked) {
  const all = [...new Set([...names.filter((x) => !from(x).length), ...draftBoxes().here.flatMap((b) => names.filter((x) => from(x).some((y) => y.id === b.id)))])];
  return all.filter((x) => {
    const same = all.filter((y) => alike(x, y)); // spelled two ways: the one that's picked, else the first
    return x === (same.find((y) => picked.includes(y)) ?? same[0]);
  });
}
const choicesHTML = (names, from, current) =>
  onOffer(names, from, [current]).map((x) => `<option value="${esc(x)}" ${x === current ? 'selected' : ''}>${esc(x)}</option>`).join('');
/** The deck when there's nothing to choose: the others are expansions that aren't on the table, so it's the game's own.
 * Not in a game recorded before: what wasn't noted then stays that way. (null for any other setup choice.) */
function onlyDeck(game, c) {
  if (state.editingRecord || !boxesOf(game).some((b) => isDeck(b) && b.setup?.[c.label]?.length)) return null;
  const { here } = draftBoxes();
  const own = c.options.filter((o) => !optionBoxes(game, c.label, o).length);
  return own.length === 1 && !here.some((b) => b.setup?.[c.label]?.length) ? own[0] : null;
}
/** The game setup as it's picked, or can only be. */
function draftSetup() {
  const game = sharedGame(draft.gameId);
  const value = (c) => {
    const picked = c.options.filter((o) => pickedIn(draft.setup[c.label]).includes(o));
    return c.several || picked.length > 1 ? picked : (picked[0] ?? onlyDeck(game, c));
  };
  return Object.fromEntries(setupOf(game).map((c) => [c.label, value(c)]).filter(([, v]) => v?.length));
}

/** What's typed in the form, each as its first and last: with one of the two boxes empty it's just the one. */
const draftRuns = () => draft.scenarios.filter((run) => run.some((n) => n !== '')).map(([from, to]) => [from === '' ? to : from, to === '' ? from : to]);
/** …and every scenario in those. */
function draftScenarios() {
  const runs = draftRuns();
  return Array.from({ length: gameById(draft.gameId)?.scenarioCount ?? 0 }, (_, i) => i + 1).filter((n) => runs.some(([from, to]) => n >= from && n <= to));
}
/** The one you'd do next, after those in the form: the next one this group hasn't done; null when there's none left. */
function scenarioAfter() {
  const { count, done } = scenarioProgress(gameById(draft.gameId), draft.campaign);
  const now = draftScenarios();
  const toDo = Array.from({ length: count }, (_, i) => i + 1).filter((n) => !done.has(n) && !now.includes(n));
  return toDo.find((n) => n > Math.max(0, ...now)) ?? toDo[0] ?? null;
}
/** Scenario-driven games: which ones were played this session, from one number to another. The next one is filled in, and it's just that
 * one until you say how far you got. Ones that aren't in a row go on a line of their own. Above it which ones this group has done, and
 * the group itself to change or name. */
function renderScenarioPicker() {
  const box = $('#scenario-picker');
  if (!box) return;
  const game = gameById(draft.gameId);
  const { count, done } = scenarioProgress(game, draft.campaign);
  if (!count) {
    box.innerHTML = '';
    return;
  }
  const label = scenarioLabel(game);
  // The group: whoever is playing, or another group picked by hand (someone missing or joining).
  const groups = groupsOf(game);
  const own = autoGroup();
  const players = draftPlaying();
  const option = (id, text) => `<option value="${esc(id)}" ${id === draft.campaign ? 'selected' : ''}>${esc(text)}</option>`;
  const ownOption =
    own === 'new'
      ? option('new', players.length ? `New group: ${joinNames(players.map((p) => p.name))}` : 'New group')
      : option(own, `${groupLabel(groups.find((g) => g.id === own))} (these players)`);
  const others = groups.filter((g) => g.id !== own).map((g) => option(g.id, `Count it for ${groupLabel(g)}${g.name ? ` (${groupNames(g)})` : ''}`));
  const group = groups.find((g) => g.id === draft.campaign);
  const name = draft.campaignName.trim();
  const who = name || (group ? groupLabel(group) : joinNames(players.map((p) => p.name)));
  const has = name || (group?.players ?? players).length === 1 ? 'has' : 'have';
  const far = done.size ? `${has} done ${scenarioWord(game, done.size)} ${numberRuns([...done])} of ${count}` : `${has}n’t done any of the ${count} yet`;
  const number = (n, says, instead = '') =>
    `<input type="number" class="sc-number" data-role="scenario-number" min="1" max="${count}" inputmode="numeric" value="${n}" placeholder="${instead}" aria-label="${esc(says)}">`;
  const runs = draft.scenarios.length ? draft.scenarios : [['', '']];
  const more = scenarioAfter() ? `<button type="button" class="link-btn" data-action="scenario-add">${runs.length === 1 ? 'Not in a row?' : '+ Add another'}</button>` : '';
  const lines = runs.map(
    ([from, to], i) => `<div class="sc-run">${number(from, label)} to ${number(to, `Up to ${label.toLowerCase()}`, from)}${i === runs.length - 1 ? more : ''}</div>`
  );
  box.innerHTML = `<fieldset class="plain scenario-pick" tabindex="-1">
    <legend>Which ${esc(scenarioWord(game))} did you ${draftCompletes() ? 'complete' : 'play'}?</legend>
    <p class="muted small">${esc(who)} ${far}. <button type="button" class="link-btn" data-action="scenario-group" aria-expanded="${draft.groupOpen}">Change group</button></p>
    ${
      draft.groupOpen
        ? `<div class="sc-group">
      <label class="field"><span>Group</span><select data-role="campaign">${ownOption}${others.join('')}</select></label>
      <label class="field"><span>Group name <em>(optional)</em></span><input name="campaign-name" value="${esc(draft.campaignName)}" placeholder="e.g. Family" maxlength="30" autocomplete="off"></label>
      <p class="muted small">Progress is kept per group of players. Someone missing or joining? Pick the group this counts for.</p>
    </div>`
        : ''
    }
    <div class="sc-numbers">${lines.join('')}</div>
  </fieldset>`;
  // The number that's filled in is a guess: typing replaces it.
  for (const el of box.querySelectorAll('.sc-number')) el.addEventListener('focus', () => el.select());
}

/** The options of a choice with more than one to pick (hirelings), to tap: the game's own, then each expansion's in play.
 * input: the checkboxes' attributes. */
function manyHTML(game, c, picked, input) {
  if (byPlayer(c) && c.options.some((o) => pictureOf(game, o))) return tilesHTML(game, optionsNow(game, c, picked), (o) => optionBoxes(game, c.label, o), picked, `type="checkbox" ${input}`);
  return onOffer(optionsNow(game, c, picked), (o) => optionBoxes(game, c.label, o), picked)
    .map((o) => `<label class="owner-opt"><input type="checkbox" class="visually-hidden" ${input} value="${esc(o)}" ${picked.includes(o) ? 'checked' : ''}><span>${esc(o)}</span></label>`)
    .join('');
}
/** What there is to pick, as pictures with their names: the game's own, then each expansion's in play. input: each one's attributes. */
function tilesHTML(game, names, from, picked, input) {
  return onOffer(names, from, picked)
    .map((x) => `<label class="tile"><input class="visually-hidden" ${input} value="${esc(x)}" ${picked.includes(x) ? 'checked' : ''}>${picHTML(pictureOf(game, x), x)}<span>${esc(x)}</span></label>`)
    .join('');
}
/** One to pick, by whoever has this row: a list; or when you have a picture of some, tiles that unfold. blank: what it says with nothing
 * picked. choice: which of a player's choices it is, if it's one of those. '' when there's nothing to pick. */
function pickOneHTML(game, { names, from, current, role, player, what, blank, choice = '' }) {
  const attrs = `data-role="${role}" data-player="${esc(player)}"${choice && ` data-choice="${esc(choice)}"`}`;
  const group = `name="${esc([role, player, choice].filter(Boolean).join('-'))}"`;
  const label = `${esc(playerName(player))}’s ${esc(what.toLowerCase())}`;
  const tiles = names.some((x) => pictureOf(game, x)) && tilesHTML(game, names, from, [current], `type="radio" ${group} ${attrs}`);
  if (tiles) {
    return `<details class="pick-many" name="pick-one" data-blank="${esc(blank)}"><summary><span class="visually-hidden">${label}: </span><span class="picked">${pickedHTML(game, [current]) || esc(blank)}</span></summary>
      <div class="tiles">${tiles}<label class="tile none"><input class="visually-hidden" type="radio" ${group} ${attrs} value=""><span class="pic"></span><span>None</span></label></div></details>`;
  }
  const options = choicesHTML(names, from, current);
  return options && `<select ${attrs} aria-label="${label}"><option value="">${esc(blank)}</option>${options}</select>`;
}
/** What's picked, each with its picture if it has one. */
const pickedHTML = (game, names) => {
  const list = names.filter(Boolean);
  if (!list.some((x) => pictureOf(game, x))) return esc(list.join(', '));
  return list.map((x) => `<span class="pic-name">${picHTML(pictureOf(game, x), x)}${esc(x)}</span>`).join('');
};
/** One of the tiles was tapped: it's what the row says now, and they fold away (not with the arrow keys: those go on to the next). */
function pickedTile(input) {
  const list = input.closest('details');
  if (!list) return;
  list.querySelector('.picked').innerHTML = pickedHTML(sharedGame(draft.gameId), [input.value]) || esc(list.dataset.blank);
  if (input.matches(':focus-visible')) return;
  list.open = false;
  list.querySelector('summary').focus({ preventScroll: true });
}
/** The expansions that add nothing to pick (Catan's Seafarers) are asked last, like a setup choice with this label. */
const EXPANSIONS = '+expansions';
/** Choices made once for the whole game (Root's map, its deck…), in order: the ones with something to pick. Nothing to pick: it all
 * comes with expansions that aren't here, or it can only be the game's own deck. */
function setupToAsk() {
  const game = sharedGame(draft.gameId);
  const { plain } = draftBoxes();
  return [
    ...setupOf(game).filter((c) => !onlyDeck(game, c) && onOffer(optionsNow(game, c, pickedIn(draft.setup[c.label])), (o) => optionBoxes(game, c.label, o), pickedIn(draft.setup[c.label])).length),
    ...(plain.length ? [{ label: EXPANSIONS, several: true, plain }] : []),
  ];
}
/** The one that's asked now: one tapped to change it, else the first that wasn't answered or skipped. */
const setupStep = (choices = setupToAsk()) => choices.find((c) => c.label === draft.setupOpen) ?? choices.find((c) => !draft.setupDone.includes(c.label));
/** The game setup, one choice at a time; the ones before it shrink to what was picked, to tap when it should be another. */
function renderSetupPicker() {
  const box = $('#setup-picker');
  if (!box) return;
  const game = gameById(draft.gameId);
  const choices = setupToAsk();
  const now = setupStep(choices);
  const pickedFor = (c) => (c.plain ? c.plain.map((b) => b.name).filter((name) => boxNamed(draft.expansions, { name })) : pickedIn(draft.setup[c.label]));
  const picked = now ? pickedFor(now) : [];
  const said = choices
    .filter((c) => c !== now && draft.setupDone.includes(c.label))
    .map((c) => {
      const value = pickedText(c.plain ? pickedFor(c) : draftSetup()[c.label]);
      return `<button type="button" class="chip setup" data-action="setup-open" data-id="${esc(c.label)}" title="Change"><b>${c.plain ? 'Expansions' : esc(c.label)}:</b> ${esc(value) || `<em>${c.several ? 'none' : 'not noted'}</em>`}</button>`;
    })
    .join('');
  const options = !now
    ? ''
    : now.plain
      ? byTypeHTML(now.plain, (b) => boxTickHTML(b, `data-role="expansion" value="${esc(b.name)}" ${picked.includes(b.name) ? 'checked' : ''}`))
      : now.several
      ? manyHTML(game, now, picked, `data-role="setup-many" data-label="${esc(now.label)}"`)
      : onOffer(optionsNow(game, now, picked), (o) => optionBoxes(game, now.label, o), picked.slice(0, 1))
          .map((o) => `<button type="button" class="owner-opt" data-action="setup-pick" data-label="${esc(now.label)}" data-id="${esc(o)}" aria-pressed="${picked.includes(o)}">${esc(o)}</button>`)
          .join('');
  const what = now?.plain ? 'Expansions played with' : now?.label;
  const next = !now ? '' : now.several ? (picked.length ? 'Next' : 'None') : picked.length ? 'Don’t note it' : 'Skip';
  const toGo = choices.filter((c) => !draft.setupDone.includes(c.label)).length; // with more to come, one tap past them all
  box.innerHTML = choices.length
    ? `<fieldset class="plain setup-pick">
        <legend>Game setup</legend>
        ${said ? `<div class="setup-said">${said}</div>` : ''}
        ${
          now
            ? `<div class="setup-step${now.several ? ' several' : ''}" data-label="${esc(now.label)}" role="group" aria-label="${esc(what)}" tabindex="-1">
          <p class="exp-label">${esc(what)}</p>
          <div class="owner-options">${options}<button type="button" class="btn small ${now.several && picked.length ? 'primary' : 'ghost'}" data-action="setup-next" data-label="${esc(now.label)}">${next}</button></div>
          ${toGo > 1 && !draft.setupOpen ? `<button type="button" class="link-btn setup-skip" data-action="setup-skip">Skip ${said ? 'the rest' : 'the setup'}</button>` : ''}
        </div>`
            : ''
        }
      </fieldset>`
    : '';
}
/** A setup choice was answered or skipped, or (open) tapped to change it: on to the next one. */
function setupGoOn(label, open = false) {
  draft.setupOpen = open ? label : null;
  draft.setupDone = [...new Set([...draft.setupDone, label])];
  goToStep();
}
/** The button that goes on, below something with more than one to tick. */
function setupNextSays(ticked) {
  const el = $('[data-action="setup-next"]');
  el.textContent = ticked ? 'Next' : 'None';
  el.className = `btn small ${ticked ? 'primary' : 'ghost'}`;
}

/** For games with roles (e.g. Root's factions), or something else each player picks: a picker in each player's row. There are just the
 * ones for this many players, and in a team with a name for that one. */
function renderRolePickers() {
  const game = gameById(draft.gameId);
  const label = singular(roleLabelOf(game));
  const sides = draftSides();
  document.querySelectorAll('#place-grid .place-row').forEach((row) => {
    const pid = row.dataset.player;
    const slot = row.querySelector('.role-slot');
    const current = notedRole(pid) ?? '';
    const team = sides && draft.teamOf[pid];
    const names = rolesOf(game).filter((r) => r === current || (enoughFor(game, r, '', draftPlaying().length) && (!team || teamsFor(game, r, sides).includes(team))));
    const pick = pickOneHTML(game, { names, from: (r) => roleBoxes(game, r), current, role: 'player-role', player: pid, what: label, blank: `${label}…` });
    slot.innerHTML = `${pick}<div class="role-pick"></div>`;
    renderRolePick(slot);
    if (!pick && !slot.textContent) slot.innerHTML = ''; // nothing to pick
  });
}
/** What else someone picks, if anything: what goes with their role, like the Vagabond's character (a list) or the Knaves' three captains
 * (to tap), and what every player does. */
function renderRolePick(slot) {
  const game = sharedGame(draft.gameId);
  const el = slot.querySelector('.role-pick');
  const { player } = slot.closest('.place-row').dataset;
  el.innerHTML = playerChoices(game, notedRole(player))
    .map((c) => {
      const picked = picksOf({ picks: draft.picks[player] }, c);
      if (!(c.pick > 1)) return pickOneHTML(game, { names: optionsNow(game, c, picked), from: (o) => optionBoxes(game, c.label, o), current: picked[0], role: 'player-pick', player, what: c.label, blank: `${c.label} (optional)`, choice: c.label });
      const options = manyHTML(game, c, picked, `data-role="player-pick" data-player="${esc(player)}"`);
      const what = c.label.toLowerCase();
      return options && `<details class="pick-many" name="pick-one" data-pick="${c.pick}" data-what="${esc(what)}"><summary><span class="visually-hidden">${esc(playerName(player))}’s ${esc(what)}: </span><span class="picked"></span></summary><div class="${
        options.includes('class="tile"') ? 'tiles' : 'owner-options'
      }">${options}</div></details>`;
    })
    .join('');
  el.querySelectorAll('.pick-many[data-pick]').forEach(pickManySays);
}
/** Three captains: what's picked, how many of them, and with all three no other can be tapped. */
function pickManySays(list) {
  const boxes = [...list.querySelectorAll('input')];
  const picked = boxes.filter((x) => x.checked).map((x) => x.value);
  const left = Number(list.dataset.pick) - picked.length;
  for (const x of boxes) x.disabled = !x.checked && left <= 0;
  list.querySelector('.picked').innerHTML = picked.length
    ? pickedHTML(sharedGame(draft.gameId), picked) + (left > 0 ? ` (${picked.length} of ${list.dataset.pick})` : '')
    : `${left} ${esc(list.dataset.what)} (optional)`;
}

/** The rows with a player's place, and in a team game those with a team's. */
const placeRows = () => [...document.querySelectorAll('#place-grid .place-row, #team-places .place-row')];
const rowFor = (row) => row.dataset.player ?? row.dataset.team;
/** In each player's row, or team's: the link to say they went for another way to win, and once they did, which one, and which suit or with whom. */
function renderAims() {
  for (const row of placeRows()) {
    const player = rowFor(row);
    const ways = draftWays(player);
    const open = Boolean(draft.aims[player]) && ways.length > 0;
    const link = row.querySelector('.aim-link');
    link.hidden = !ways.length;
    const points = draftPoints() && pointsCountFor(player);
    const only = draftPoints() && !points; // its ways to win are all it has
    link.textContent = open ? (points ? 'On points after all' : 'Never mind') : points ? 'Not on points?' : !only ? 'Another way to win?' : ways.length === 1 ? `Won with ${ways[0].label}?` : 'How did they win?';
    const box = row.querySelector('.points-in');
    if (box) box.hidden = gaveUpPoints(player);
    const slot = row.querySelector('.aim-slot');
    const html = open ? aimHTML(player, ways) : '';
    if (slot.shown === html) continue;
    const { role, value } = slot.contains(document.activeElement) ? { role: document.activeElement.dataset.role, value: document.activeElement.value } : {};
    slot.innerHTML = slot.shown = html;
    if (role) [...slot.querySelectorAll('input')].find((x) => x.dataset.role === role && x.value === value)?.focus({ preventScroll: true });
  }
}
function aimHTML(pid, ways) {
  const c = wayOf(pid);
  const aim = draftAim(pid);
  const chips = (role, list, picked, text = String) =>
    `<div class="owner-options">${list
      .map((x) => `<label class="owner-opt"><input type="radio" class="visually-hidden" name="${role}-${esc(pid)}" data-role="${role}" data-player="${esc(pid)}" value="${esc(x)}" ${picked.includes(x) ? 'checked' : ''}><span>${esc(text(x))}</span></label>`)
      .join('')}</div>`;
  const options = c ? wayOptions(c) : [];
  return `<div role="group" aria-label="What ${esc(draftName(pid))} played for">
    ${ways.length > 1 ? chips('aim-way', ways.map((x) => x.label), [c?.label]) : ''}
    ${!c || (ways.length > 1 && !options.length && !c.win.shares) ? '' : `<p class="exp-label">${esc(c.label)}${c.win.shares ? ' with' : ''}</p>`}
    ${options.length ? chips('aim-pick', options, aim.picks ?? []) : ''}
    ${c?.win.shares ? chips('aim-with', wayPartners(pid), [aim.with], playerName) : ''}
  </div>`;
}
/** The link in someone's row: they went for another way to win (the only one there is, straight away), or didn't after all. Of two teams
 * that's the one that won, until you tap the other. */
function toggleAim(pid) {
  const won = draftInTeams() && draftPicksWinner();
  if (draft.aims[pid]) {
    delete draft.aims[pid];
    if (won) draft.teamWinners = draft.teamWinners.filter((x) => x !== pid);
    if (Object.keys(draftScores()).length) {
      delete draft.picked[pid]; // that was for winning this way
      if (won) draft.winnersPicked = false;
    }
  } else {
    const ways = draftWays(pid);
    draft.aims[pid] = { way: ways.length === 1 ? ways[0].label : '' };
    if (won) [draft.teamWinners, draft.winnersPicked] = [[pid], true];
  }
  aimsChanged();
}

/** Under the places, in a game with points: how someone won if it wasn't on points, and back to what the points say. */
function renderPointsNote() {
  const box = $('#points-note');
  const who = wonAnotherWay();
  // Typing in it redraws nothing: it's only drawn again when it's about someone else.
  // The game knows its other ways to win: tap one, and the rest is asked in their row. Else in your own words.
  const known = !draft.wonBy && who.length === 1 ? draftWays(who[0]) : [];
  const key = JSON.stringify([draft.gameId, who, placesDiffer(), known.map((c) => c.label)]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  const before = [...new Set(state.data.games.filter((g) => g.gameId === draft.gameId && g.wonBy).map((g) => g.wonBy))];
  box.innerHTML = `${
    known.length
      ? `<p class="exp-label">How did ${esc(draftName(who[0]))} win?</p><div class="owner-options">${known
          .map((c) => `<button type="button" class="btn small ghost" data-action="aim-won" data-id="${esc(who[0])}" data-label="${esc(c.label)}">${esc(c.label)}</button>`)
          .join('')}</div>`
      : who.length
      ? `<label class="field"><span>How did ${esc(joinNames(who.map(draftName)))} win? <em>(optional)</em></span><input name="won-by" list="won-by-list" maxlength="60" autocomplete="off" value="${esc(draft.wonBy)}" placeholder="e.g. 4 mermaids"><datalist id="won-by-list">${before
          .map((w) => `<option value="${esc(w)}"></option>`)
          .join('')}</datalist></label>`
      : ''
  }${placesDiffer() ? '<p class="muted small">Not by points alone. <button type="button" class="link-btn" data-action="follow-points">Go by the points</button></p>' : ''}`;
}

/** Refresh the picked places, tie hints and the status line without re-rendering (keeps focus). */
function updatePlaces() {
  const form = $('#record-form');
  if (!form) return;
  const holders = new Map(); // place → playerIds
  for (const [pid, r] of Object.entries(draft.places)) holders.set(r, [...(holders.get(r) ?? []), pid]);

  // What the points decided, and who won, as it stands now.
  for (const el of form.querySelectorAll('.place-opt input:not([data-role="team"])')) {
    const { role, player, team, value = el.value } = el.dataset;
    if (role === 'winner') el.checked = draft.winners.includes(player);
    else if (role === 'team-winner') el.checked = draft.teamWinners.includes(team);
    else if (role === 'team-place') el.checked = draft.teamPlaces[team] === Number(value);
    else el.checked = draft.places[player] === Number(value);
  }
  renderPointsNote();

  form.querySelectorAll('#place-grid .place-row').forEach((row) => {
    const pid = row.dataset.player;
    row.querySelectorAll('.place-opt').forEach((opt) => {
      const others = (holders.get(Number(opt.querySelector('input').value)) ?? []).filter((id) => id !== pid);
      opt.classList.toggle('taken', others.length > 0);
      opt.title = others.length ? `${joinNames(others.map(playerName))} already has this place. Pick it too for a tie.` : '';
    });
  });

  const status = $('#place-status');
  const { waiting, problem, results } = checkPlaces();
  if (results && draftCompletes()) {
    status.className = 'place-status good';
    status.textContent = `${scenarioText(gameById(draft.gameId), draftScenarios())} completed!`;
  } else if (results && draftIsCoop()) {
    status.className = `place-status ${draft.coopWon ? 'good' : 'wait'}`;
    const alone = results.length === 1;
    status.textContent = draft.coopWon ? (alone ? `${playerName(results[0].playerId)} beat the game!` : 'You won together!') : 'The game wins this time.';
  } else if (results && draftNobodyWon()) {
    status.className = 'place-status wait';
    status.textContent = 'Nobody won this time.';
  } else if (results) {
    const top = results.filter((r) => r.rank === 1);
    const winners = top.map((r) => playerName(r.playerId));
    const teams = [...new Set(top.map((r) => r.team).filter(Boolean))];
    status.className = 'place-status good';
    status.textContent = teams.length
      ? `${teams.length > 1 ? `${draftSides() ? '' : 'Teams '}${joinNames(teams)} share the win` : draftSides() ? `The win goes to ${teams[0]}` : `Team ${teams[0]} wins`}: ${joinNames(winners)}!`
      : winners.length > 1
        ? `${joinNames(winners)} share the win!`
        : `${winners[0]} takes the win!`;
  } else {
    status.className = `place-status ${waiting ? 'wait' : 'bad'}`;
    status.textContent = problem;
  }
}

async function saveRecord() {
  const errorEl = $('#record-error');
  const check = checkPlaces();
  if (!draftDate()) $('#when-for').open = true;
  const problem = !draftDate() ? 'Pick a date.' : !draft.gameId ? 'Choose which game you played.' : check.problem;
  errorEl.textContent = problem;
  if (problem) return;

  const tournaments = countsFor();
  const editing = state.editingRecord;
  const coop = draftIsCoop();
  const turns = draftTurnOrder();
  const record = {
    id: editing?.id ?? (draft.id ??= store.newId('r')),
    date: draftDate(),
    gameId: draft.gameId,
    tournaments,
    results: check.results.map((r) => {
      const turn = turns.indexOf(r.playerId) + 1;
      const score = draftPoints() ? draftScores()[draftInTeams() ? r.team : r.playerId] : undefined;
      const aim = draftAim(draftInTeams() ? r.team : r.playerId); // (a team's is with each of its players)
      return { ...r, ...(score !== undefined && { score }), ...draftRole(r.playerId), ...(turn && { turn }), ...(aim && { aim }) };
    }),
  };
  const setup = draftSetup();
  const odd = againstRestrictions(sharedGame(draft.gameId), record.results, setup);
  if (odd.length && !confirm(`${odd.join('\n')}\n\nSave it anyway?`)) return;
  if (draftNobodyWon()) record.nobodyWon = true;
  else if (!coop && draftWinnerOnly()) record.winnerOnly = true;
  if (wonAnotherWay().length && draft.wonBy.trim()) record.wonBy = draft.wonBy.trim();
  if (coop) {
    const score = draft.coopScore === '' ? null : Number(draft.coopScore);
    record.coop = draftCompletes() ? { won: true } : { won: draft.coopWon, ...(Number.isFinite(score) && score !== null && { score }) };
  }
  const played = gameById(draft.gameId);
  const scenarios = draftScenarios();
  let groupPlan = null;
  if (scenarios.length) {
    record.scenarios = scenarios;
    groupPlan = { choice: draft.campaign, name: draft.campaignName.trim(), players: record.results.map((r) => r.playerId) };
  }
  if (Object.keys(setup).length) record.setup = setup;
  const used = playedBoxes({ ...record, expansions: draft.expansions }, draftTable());
  if (used.length) record.expansions = used;
  if (draft.notes.trim()) record.notes = draft.notes.trim();

  const name = gameName(record.gameId);
  const extras = [
    ...(record.scenarios ? [scenarioText(played, record.scenarios)] : []),
    ...Object.entries(setup).map(([l, v]) => `${l}: ${v}`),
    ...(used.length ? [`with ${used.join(', ')}`] : []),
  ];
  const withExp = extras.length ? ` (${extras.join('; ')})` : '';
  const forWhat = joinNames(tournaments.map((id) => tournamentTitle(tournamentById(id))));
  const outcome = coop ? coopOutcome(record).toLowerCase() : winLine(record);
  if (editing) {
    const saved = await persist(`Edit ${name}${withExp} on ${record.date}${forWhat ? ` for ${forWhat}` : ''}: ${outcome}`, (data) => {
      const i = data.games.findIndex((g) => g.id === editing.id);
      if (i < 0) throw new Error('That game was deleted on another device, so there’s nothing to change.');
      data.games[i] = record; // same spot, so games on the same day keep their order
      if (groupPlan) assignGroup(data, record.gameId, record, groupPlan);
    });
    if (!saved) return;
    toast(`Saved changes to ${name}.`);
    const back = editing.from;
    stopEditing();
    location.hash = back;
    return;
  }
  // The last try went wrong, but it may have got through with only the answer lost: then it's that game, not a second one.
  if (draft.tried && state.mode === 'db' && !state.saving) await refreshFromDatabase().catch(() => {});
  const saved = await persist(`Record ${name}${withExp} on ${record.date}${forWhat ? ` for ${forWhat}` : ''}: ${outcome}`, (data) => {
    const there = data.games.findIndex((g) => g.id === record.id);
    if (there >= 0) data.games[there] = record;
    else data.games.push(record);
    if (groupPlan && there < 0) assignGroup(data, record.gameId, record, groupPlan);
  });
  if (!saved) {
    draft.tried = true;
    return;
  }
  toast(coop ? `Saved! ${name}: ${lowerFirst(coopOutcome(record))}.` : `Saved! ${winLine(record)} ${name}.`);
  draft = newDraft(draft);
  // Show the tournament this game counted for (a tournament before a season), or your page for a game for none.
  state.board = tournaments.find((id) => !isSeason(tournamentById(id))) ?? (tournaments.includes(state.board) ? state.board : tournaments[0]);
  if (state.mode !== 'db') location.hash = '#leaderboard';
  else location.hash = state.board ? `#tournament/${encodeURIComponent(pageOf(state.board))}` : '#home';
}

/** Open a game from History in the record form, filled in as it was recorded. */
function editResult(id) {
  const game = state.data.games.find((g) => g.id === id);
  if (!game) return;
  if (!state.editingRecord) newGameDraft = draft; // put the new-game form aside
  const players = gamePlayers(game);
  state.editingRecord = {
    id,
    from: location.hash && location.hash !== '#record' ? location.hash : '#history', // back here after saving
    tournaments: [...(game.tournaments ?? [])],
    players,
    coop: Boolean(game.coop) && !isSolo(game), // a solo game turns into a competitive one if more players are added
    solo: isSolo(game),
    teams: game.results.some((r) => r.team && teamName(r.team) !== r.team),
    sides: recordedSides(game),
    roles: Object.fromEntries(game.results.filter((r) => r.role).map((r) => [r.playerId, r.role])),
    nobodyWon: Boolean(game.nobodyWon),
    hadPoints: Boolean(game.wonBy || game.coop?.score != null || game.results.some((r) => r.score != null)),
    scored: [...new Set(game.results.filter((r) => r.score != null).map((r) => r.team ?? r.playerId))],
    winnerOnly: Boolean(game.winnerOnly),
    gameId: game.gameId,
  };
  draft = {
    date: game.date,
    gameId: game.gameId,
    tournaments: [...(game.tournaments ?? [])],
    out: [],
    casual: [...players],
    whoDone: true,
    places: Object.fromEntries(game.results.filter((r) => r.rank).map((r) => [r.playerId, r.rank])),
    teamCount: Math.max(0, ...game.results.map((r) => TEAMS.indexOf(r.team || '-') + 1)) || null,
    teamOf: Object.fromEntries(game.results.filter((r) => r.team).map((r) => [r.playerId, r.team])),
    teamPlaces: Object.fromEntries(game.results.filter((r) => r.team).map((r) => [r.team, r.rank])),
    winners: game.results.filter((r) => r.rank === 1).map((r) => r.playerId),
    teamWinners: [...new Set(game.results.filter((r) => r.rank === 1 && r.team).map((r) => r.team))],
    ...recordedPoints(game),
    wonBy: game.wonBy ?? '',
    nobodyWon: Boolean(game.nobodyWon),
    coopWon: game.coop ? game.coop.won : null,
    coopScore: game.coop?.score ?? '',
    expansions: [...(game.expansions ?? [])],
    boxes: [],
    roles: Object.fromEntries(game.results.filter((r) => r.role).map((r) => [r.playerId, r.role])),
    picks: Object.fromEntries(game.results.filter((r) => r.picks).map((r) => [r.playerId, [...r.picks]])),
    aims: Object.fromEntries(game.results.filter((r) => r.aim).map((r) => [r.team ?? r.playerId, structuredClone(r.aim)])),
    turnOrder: game.results.filter((r) => r.turn).sort((a, b) => a.turn - b.turn).map((r) => r.playerId),
    setup: { ...(game.setup ?? {}) },
    setupDone: [...setupOf(sharedGame(game.gameId)).map((c) => c.label), EXPANSIONS], // nothing to ask: it's all there, to change
    setupOpen: null,
    campaign: groupOfRecord(groupsOf(gameById(game.gameId)), game)?.id ?? null,
    campaignManual: true,
    campaignName: groupOfRecord(groupsOf(gameById(game.gameId)), game)?.name ?? '',
    scenarios: runsOf(scenarioList(game)).map(([from, to]) => [from, to === from ? '' : to]),
    notes: game.notes ?? '',
  };
  draft.guests = draftGuestIds(); // played it without being in the tournament: dropped in
  draft.out = draftPlayers().map((p) => p.id).filter((pid) => !players.includes(pid)); // in the tournament, but didn't play
  location.hash = '#record';
}
/** The teams with a name a recorded game was played with, or null: the game's own, when they're still called that. */
function recordedSides(game) {
  const names = [...new Set(game.results.map((r) => r.team).filter((t) => t && teamName(t) === t))];
  const now = sidesOf(gameById(game.gameId));
  if (!names.length) return null;
  return now && names.every((n) => now.includes(n)) ? now : names.length > 1 ? names : null;
}
/** The points of a recorded game, back in the form, and which of its places they don't explain (picked by hand). */
function recordedPoints(game) {
  const teams = game.results.some((r) => r.team);
  const places = Object.fromEntries(game.results.map((r) => [teams ? r.team : r.playerId, r.rank]));
  const scores = Object.fromEntries(game.results.filter((r) => r.score != null).map((r) => [teams ? r.team : r.playerId, r.score]));
  const ids = Object.keys(places);
  const low = gameById(game.gameId)?.lowWins === true;
  const ways = new Map(waysOf(sharedGame(game.gameId)).map((c) => [c.label, c.win]));
  const noPoints = (r) => noPointsBy(sharedGame(game.gameId), teams ? { team: r.team, aim: r.aim } : r, game.setup).length > 0;
  const aside = {
    last: game.results.filter((r) => r.score == null && (teams || !ways.get(r.aim?.way)?.shares) && noPoints(r)).map((r) => (teams ? r.team : r.playerId)),
    along: Object.fromEntries(game.results.filter((r) => !teams && r.aim?.with && ways.has(r.aim.way)).map((r) => [r.playerId, r.aim.with])),
    goals: goalsFor(gameById(game.gameId), ids, game.results.length),
    apart: teams && pointsApart(gameById(game.gameId)),
  };
  const best = placesFromPoints(ids, scores, {}, low, aside);
  return {
    scores,
    picked: game.winnerOnly || game.nobodyWon ? {} : pickedPlaces(ids, scores, places, low, aside),
    winnersPicked: ids.some((id) => (places[id] === 1) !== (best[id] === 1)),
  };
}
/** Leave edit mode and bring back the new-game form as it was. */
function stopEditing() {
  if (!state.editingRecord) return;
  state.editingRecord = null;
  draft = newGameDraft;
  newGameDraft = null;
  if (state.db?.stale) setTimeout(refreshWhenFree, 0); // others saved meanwhile: show it now
}

/* =========================================================================
   History
   ========================================================================= */
function renderHistory(root) {
  const t = selectedTournament();
  const head = `
    <div class="view-head">
      <div>
        <h1>History</h1>
      </div>
      ${t ? tournamentPickerHTML(t) : ''}
    </div>`;
  const order = t ? sortGames(tournamentGames(t.id)) : []; // oldest first: game 1, game 2…

  root.innerHTML = order.length
    ? `${head}<div class="history-list">${order
        .map((game, i) => historyCardHTML(game, t, order.slice(0, i + 1)))
        .reverse()
        .join('')}</div>`
    : head + emptyState('Nothing here yet', t ? `No games recorded in ${t.name}.` : 'No tournaments yet.', canEdit() ? (t ? '#record' : '#tournaments') : '', t ? 'Record a game' : 'Start a tournament', t ? `data-action="record-for-tournament" data-id="${esc(t.id)}"` : '');
  bindBoardPicker(root);
}

/**
 * Everyone in a game, best first: their place (turn order, role and points beside it; teams together) and how it was won if not on
 * points; or for a co-op game, or one nobody won, how it went and who played. tag(id): words after a name.
 */
function resultListHTML(game, { tag = () => '' } = {}) {
  if (game.coop) {
    return `${coopOutcomeHTML(game)}
    <ul class="result-list coop-list">${game.results
      .map((r) => `<li>${avatar(r.playerId, 'sm')}<span>${esc(playerName(r.playerId))}${tag(r.playerId)}</span>${roleText(r) && `<span class="rl-role">${esc(roleText(r))}</span>`}</li>`)
      .join('')}</ul>`;
  }
  const wonBy = game.wonBy ? `<p class="won-by">Won by: <strong>${esc(game.wonBy)}</strong></p>` : '';
  // Turn order: a small numbered circle on the place badge's top-right corner (in a team, on the player's face).
  const turnDot = (r) => (r.turn ? `<span class="turn-dot" title="Went ${ordinal(r.turn)}" aria-label="went ${ordinal(r.turn)}">${r.turn}</span>` : '');
  const shownRank = (rank) => (game.winnerOnly && rank > 1 ? 0 : rank); // winner-only: the others didn't win
  const teams = teamsIn(game);
  if (teams) {
    // One block per team: its place, its side's name and points, and its players together.
    return `${game.nobodyWon ? '<p class="coop-outcome lost">Nobody won</p>' : ''}<ol class="team-list">${teams
      .map(({ team, rank, results }) => {
        const side = teamName(team) === team ? `<strong class="tm-side">${esc(team)}</strong>` : ''; // "Team A" says nothing
        const how = [aimText(results[0].aim), results[0].score != null ? plural(results[0].score, 'point') : ''].filter(Boolean).join(' · ');
        const points = how && `<span class="tm-points">${esc(how)}</span>`;
        return `<li>${game.nobodyWon ? '' : placeBadge(shownRank(rank))}<div class="tm-box"><div class="tm-players">${side}${results
          .map((r) => `<span class="tm-who"><span class="place-wrap">${avatar(r.playerId, 'sm')}${turnDot(r)}</span><span>${esc(playerName(r.playerId))}${tag(r.playerId)}</span>${roleText(r) && `<span class="rl-role">${esc(roleText(r))}</span>`}</span>`)
          .join('')}</div>${points}</div></li>`;
      })
      .join('')}</ol>${wonBy}`;
  }
  const about = (r) => [r.team ? teamName(r.team) : '', roleText(r), aimText(r.aim), r.score != null ? plural(r.score, 'point') : ''].filter(Boolean).join(' · ');
  if (game.nobodyWon) {
    return `<p class="coop-outcome lost">Nobody won</p>
    <ul class="result-list coop-list">${game.results
      .map((r) => `<li>${avatar(r.playerId, 'sm')}<span>${esc(playerName(r.playerId))}${tag(r.playerId)}</span>${about(r) ? `<span class="rl-role">${esc(about(r))}</span>` : ''}</li>`)
      .join('')}</ul>`;
  }
  const results = [...game.results].sort((a, b) => a.rank - b.rank);
  return `<ol class="result-list">${results
    .map((r) => {
      const label = about(r);
      return `<li><span class="place-wrap">${placeBadge(shownRank(r.rank))}${turnDot(r)}</span>${avatar(r.playerId, 'sm')}<span>${esc(playerName(r.playerId))}${tag(r.playerId)}</span>${
        label ? `<span class="rl-role">${esc(label)}</span>` : ''
      }</li>`;
    })
    .join('')}</ol>${wonBy}`;
}

/** `upTo` is the tournament's games up to and including this one, for its number and the leader table after it. */
function historyCardHTML(game, t, upTo) {
  const ranked = rankedIn(t);
  const snapshot = computeStandings(competitive(upTo), state.data.players, ranked);
  const droppedIn = (id) => (ranked.has(id) ? '' : ' <em class="twin-tag">dropped in</em>');
  // What else it counted for, choices for the whole game (map, deck…) and expansions used, shown at the top.
  const also = (game.tournaments ?? [])
    .filter((id) => id !== t.id)
    .map(tournamentById)
    .filter(Boolean)
    .map((x) => `<span class="chip tourney">${esc(tournamentTitle(x))}</span>`)
    .join('');
  const scenario =
    scenarioList(game).length && !(isScenarioSession(game) && game.coop.won)
      ? `<span class="chip setup">${esc(scenarioText(gameById(game.gameId), scenarioList(game)))}</span>`
      : '';
  const choices = also + scenario + setupChips(game.setup) + expansionChips(boxesToTell(game));

  return `<article class="card game-card" ${accentOf(game.gameId)}>
    <header class="game-card-head">
      <div>
        <h2 class="game-title">${esc(gameName(game.gameId))}</h2>
        <p class="meta">${fmtDate(game.date, 'long')} · ${esc(tournamentTitle(t))}, game ${upTo.length}</p>
        ${choices ? `<div class="game-choices">${choices}</div>` : ''}
      </div>
      ${
        canEditPlay(game)
          ? `<div class="gc-actions needs-edit">
        <button class="btn small ghost" data-action="edit-result" data-id="${esc(game.id)}">Edit</button>
        <button class="btn small ghost danger" data-action="delete-result" data-id="${esc(game.id)}">Delete</button>
      </div>`
          : ''
      }
    </header>
    ${resultListHTML(game, { tag: droppedIn })}
    ${game.notes ? `<p class="notes">“${esc(game.notes)}”</p>` : ''}
    ${game.coop || game.nobodyWon ? '' : snapshotHTML(snapshot)}
  </article>`;
}

/** "Leader table after this game", folded: the standings once it was played. */
function snapshotHTML(snapshot) {
  if (!snapshot.length) return '';
  return `<details class="snapshot">
      <summary>Leader table after this game</summary>
      <table class="mini">
        <thead><tr><th>#</th><th>Player</th><th class="c-num">Avg</th><th class="c-num">Wins</th></tr></thead>
        <tbody>${snapshot
          .map((s) => `<tr><td>${s.position}</td><td>${esc(s.name)}</td><td class="c-num">${s.avg.toFixed(2)}</td><td class="c-num">${s.wins}</td></tr>`)
          .join('')}</tbody>
      </table>
    </details>`;
}

/** A game on a tournament's page. Closed: the game, who played, when and its number there. Tap it for how it went
 * (everyone's place, drop-ins marked) and the rest, as in My games history, with the leader table after it. */
function tournamentGameHTML(game, t, upTo) {
  const ranked = rankedIn(t);
  const tag = (id) => (ranked.has(id) ? '' : ' <em class="twin-tag">dropped in</em>');
  const snapshot = game.coop || game.nobodyWon ? '' : snapshotHTML(computeStandings(competitive(upTo), state.data.players, ranked));
  return `<li class="pf-game pf-expandable tp-game${canEditPlay(game) ? ' pf-editable' : ''}" ${accentOf(game.gameId)}><details>
      <summary>${boxAndPlaceHTML(game)}<span class="pf-game-text"><strong class="game-title">${esc(gameName(game.gameId))}</strong>
        <span class="pf-together">${esc(whoPlayed(game))}</span>
        <span class="muted">${esc(fmtDate(game.date, 'short'))} · game ${upTo.length}</span></span><span class="pf-more" aria-hidden="true">›</span></summary>
      ${gameDetailsHTML(game, { tag, extra: snapshot, on: pageOf(t.id) })}
    </details></li>`;
}

/* =========================================================================
   Sharing a tournament's summary: a picture (or text) to paste in a group chat
   ========================================================================= */
/** What a summary says: the tournament, how it stands (or who won), the leaderboard as you're looking at it, and the
 * core stats. */
function summaryOf(t) {
  const ranking = viewRankingOf(t);
  const how = RANKING[ranking];
  const games = tournamentGames(t.id);
  const rows = standingsFor(t, games, ranking);
  const nights = new Set(games.map((g) => g.date)).size;
  const leaders = tournamentLeaders(t.id); // by its own way, which decides the winner
  const status = t.open ? (leaders ? `Live · ${leaders} ${leaders.includes('&') ? 'lead' : 'leads'}` : 'Live') : leaders ? `Finished · won by ${leaders}` : 'Finished';
  const maxWins = Math.max(0, ...rows.map((r) => r.wins));
  const plays = new Map();
  for (const g of games) plays.set(g.gameId, (plays.get(g.gameId) ?? 0) + 1);
  const mostPlays = Math.max(0, ...plays.values());
  const facts = [
    maxWins ? ['Most wins', `${joinNames(rows.filter((r) => r.wins === maxWins).map((r) => r.name))} · ${plural(maxWins, 'win')}`] : null,
    mostPlays > 1 ? ['Most played', `${joinNames([...plays].filter(([, n]) => n === mostPlays).map(([id]) => gameName(id)))} · ${plural(mostPlays, 'time')}`] : null,
  ].filter(Boolean);
  return {
    title: tournamentTitle(t),
    finished: !t.open,
    status,
    when: [plural(games.length, 'game'), plural(nights, 'game night'), dateSpan(games)].filter(Boolean).join(' · '),
    ranking: how.label.toLowerCase(),
    column: how.column,
    games: games.length,
    label: how.label,
    rows: rows.map((r) => ({ position: r.position, name: r.name, initials: initials(r.name), color: playerColor(r.playerId), value: how.value(r), trend: r.trend })),
    facts,
  };
}

/** The summary as text, for any chat, Wordle-style: a medal (or 👑 for the winner), the name and the number, and a
 * square for each of their last five games (🟩 won, 🟨 in between, ⬛ last, or didn't win). */
const KEYCAPS = ['0️⃣', '1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];
const SQUARES = { win: '🟩', mid: '🟨', last: '⬛' };
function summaryText(s) {
  const mark = (position) => (s.finished && position === 1 ? '👑' : ['🥇', '🥈', '🥉'][position - 1] ?? KEYCAPS[position] ?? `${position}.`);
  return [
    `${s.finished ? '🏁' : '🎲'} ${s.title} · ${plural(s.games, 'game')}`,
    ...s.rows.map((r) => `${mark(r.position)} ${r.name} ${r.value} ${r.trend.map((m) => SQUARES[m]).join('')}`),
    `${s.label} · BBBGBB`,
  ].join('\n');
}

/** The summary as a picture, in the site's colours and fonts: the card you see in Share, and what's copied or sent. */
async function drawSummary(s) {
  const css = getComputedStyle(document.documentElement);
  const v = (name) => css.getPropertyValue(name).trim();
  const [ink, paper, muted, bg, tint, line] = ['--ink', '--paper', '--muted', '--bg', '--leader-tint', '--line-soft'].map(v);
  const DISPLAY = `'Bungee', 'Arial Black', sans-serif`;
  const BODY = `'Rubik', system-ui, sans-serif`;
  await Promise.all([`40px Bungee`, `600 30px Rubik`, `700 30px Rubik`].map((f) => document.fonts?.load(f).catch(() => {})));

  const W = 1080, pad = 56, inner = W - 2 * pad, rowH = 82;
  const shown = s.rows.slice(0, 12);
  const more = s.rows.length - shown.length;
  const H = pad + 210 + 60 + shown.length * rowH + (more ? 56 : 0) + 30 + s.facts.length * 58 + 110 + pad;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext('2d');
  const box = (x, y, w, h, r) => (c.roundRect ? c.roundRect(x, y, w, h, r) : c.rect(x, y, w, h)); // older browsers: square corners
  const fit = (text, font, max) => {
    c.font = font;
    if (c.measureText(text).width <= max) return text;
    let t = text;
    while (t.length > 1 && c.measureText(`${t}…`).width > max) t = t.slice(0, -1);
    return `${t}…`;
  };

  // The table, and the card on it (with the site's hard shadow).
  c.fillStyle = bg;
  c.fillRect(0, 0, W, H);
  const card = { x: pad - 16, y: pad - 16, w: inner + 32 - 10, h: H - 2 * pad + 32 - 10 };
  c.fillStyle = ink;
  c.beginPath();
  box(card.x + 10, card.y + 10, card.w, card.h, 28);
  c.fill();
  c.fillStyle = paper;
  c.strokeStyle = ink;
  c.lineWidth = 6;
  c.beginPath();
  box(card.x, card.y, card.w, card.h, 28);
  c.fill();
  c.stroke();

  let y = pad + 40;
  const left = pad + 24, right = pad + inner - 34;
  // Title (smaller if it's long), then how it stands and when.
  let size = 64;
  c.font = `${size}px ${DISPLAY}`;
  while (size > 34 && c.measureText(s.title.toUpperCase()).width > right - left) c.font = `${(size -= 4)}px ${DISPLAY}`;
  c.fillStyle = ink;
  c.textBaseline = 'middle';
  c.fillText(fit(s.title.toUpperCase(), c.font, right - left), left, y + 20);
  y += 84;
  c.font = `700 32px ${BODY}`;
  c.fillStyle = s.finished ? ink : v('--good') || ink;
  c.fillText(fit(s.status, c.font, right - left), left, y);
  y += 46;
  c.font = `500 28px ${BODY}`;
  c.fillStyle = muted;
  c.fillText(fit(s.when, c.font, right - left), left, y);
  y += 60;

  // The leaderboard.
  c.font = `700 22px ${BODY}`;
  c.fillStyle = muted;
  c.fillText('#', left + 8, y);
  c.fillText('PLAYER', left + 150, y);
  c.textAlign = 'right';
  c.fillText(s.ranking.toUpperCase(), right, y);
  c.textAlign = 'left';
  y += 30;
  for (const [i, r] of shown.entries()) {
    const top = y + i * rowH;
    if (r.position === 1) {
      c.fillStyle = tint;
      c.fillRect(left - 10, top, right - left + 20, rowH);
    }
    if (i > 0) {
      c.strokeStyle = line;
      c.lineWidth = 3;
      c.setLineDash([10, 8]);
      c.beginPath();
      c.moveTo(left - 10, top);
      c.lineTo(right + 10, top);
      c.stroke();
      c.setLineDash([]);
    }
    const mid = top + rowH / 2;
    c.fillStyle = ink;
    c.font = `38px ${DISPLAY}`;
    c.fillText(String(r.position), left + 8, mid + 2);
    c.beginPath();
    c.arc(left + 100, mid, 27, 0, Math.PI * 2);
    c.fillStyle = r.color;
    c.fill();
    c.lineWidth = 3;
    c.strokeStyle = ink;
    c.stroke();
    c.fillStyle = ink;
    c.font = `700 22px ${BODY}`;
    c.textAlign = 'center';
    c.fillText(r.initials, left + 100, mid + 1);
    c.textAlign = 'left';
    c.font = `600 34px ${BODY}`;
    c.fillText(fit(r.name, c.font, right - left - 360), left + 150, mid + 1);
    c.font = `40px ${DISPLAY}`;
    c.textAlign = 'right';
    c.fillText(String(r.value), right, mid + 2);
    c.textAlign = 'left';
  }
  y += shown.length * rowH;
  if (more) {
    c.font = `500 26px ${BODY}`;
    c.fillStyle = muted;
    c.fillText(`and ${plural(more, 'more player')}`, left + 150, y + 30);
    y += 56;
  }
  y += 40;

  // The core stats.
  for (const [label, value] of s.facts) {
    c.font = `700 24px ${BODY}`;
    c.fillStyle = muted;
    c.fillText(label.toUpperCase(), left, y);
    c.font = `600 30px ${BODY}`;
    c.fillStyle = ink;
    c.fillText(fit(value, c.font, right - left - 230), left + 230, y);
    y += 58;
  }

  // Signed.
  c.font = `26px ${DISPLAY}`;
  c.fillStyle = muted;
  c.textAlign = 'center';
  c.fillText('BBBGBB', W / 2, H - pad - 34);
  c.textAlign = 'left';
  return canvas;
}

let shared = null; // the summary in the Share dialog: { title, text, canvas }
let shareKind = 'picture'; // what the Share dialog shows and sends: 'picture' or 'text' (the last one picked)

/** Share: the summary as a picture or as text (Picture | Text), with Share… (phones: straight to WhatsApp and the
 * like) and Copy. */
async function openShare(id) {
  const t = tournamentById(id);
  if (!t) return;
  const s = summaryOf(t);
  const canvas = await drawSummary(s);
  shared = { title: s.title, text: summaryText(s), canvas };
  $('#share-preview').src = canvas.toDataURL('image/png');
  $('#share-preview').alt = `${s.title}: the leaderboard and its stats`;
  $('#share-text').textContent = shared.text;
  showShareKind();
  $('#share-dialog').showModal();
}
/** Picture or Text: its preview, and its buttons (Share… only where this phone or browser can send it). */
function showShareKind() {
  const text = shareKind === 'text';
  $(`#share-dialog input[name="share-kind"][value="${shareKind}"]`).checked = true;
  $('#share-preview').hidden = text;
  $('#share-text').hidden = !text;
  $('#share-dialog [data-action="share-copy-picture"]').hidden = text;
  $('#share-dialog [data-action="share-copy-text"]').hidden = !text;
  const probe = new File([new Blob()], 'summary.png', { type: 'image/png' });
  $('#share-dialog [data-action="share-send"]').hidden = text ? !navigator.share : !(navigator.canShare && navigator.canShare({ files: [probe] }));
}
$('#share-dialog').addEventListener('change', (e) => {
  if (e.target.name !== 'share-kind') return;
  shareKind = e.target.value;
  showShareKind();
});
const sharedBlob = () => new Promise((resolve) => shared.canvas.toBlob(resolve, 'image/png'));
const sharedFileName = () => `${shared.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'summary'}.png`;

async function shareSend() {
  if (!shared) return;
  try {
    if (shareKind === 'text') return await navigator.share({ text: shared.text });
    const file = new File([await sharedBlob()], sharedFileName(), { type: 'image/png' });
    await navigator.share({ files: [file], title: shared.title });
  } catch (err) {
    if (err?.name !== 'AbortError') toast('Couldn’t share it from here: copy it instead.', 'error');
  }
}
function shareCopyPicture() {
  if (!shared) return;
  try {
    // Made straight away (Safari wants that), with the picture to follow.
    navigator.clipboard
      .write([new ClipboardItem({ 'image/png': sharedBlob() })])
      .then(() => toast('Picture copied: paste it in the chat.'))
      .catch(() => toast('This browser can’t copy pictures: try Share…, or Text.', 'error'));
  } catch {
    toast('This browser can’t copy pictures: try Share…, or Text.', 'error');
  }
}
function shareCopyText() {
  if (!shared) return;
  navigator.clipboard
    .writeText(shared.text)
    .then(() => toast('Copied: paste it in the chat.'))
    .catch(() => toast('Couldn’t copy here.', 'error'));
}

async function deleteResult(id) {
  const game = state.data.games.find((g) => g.id === id);
  if (!game) return;
  const name = gameName(game.gameId);
  if (!confirm(`Delete the ${name} result from ${fmtDate(game.date)}? This can't be undone.`)) return;
  const saved = await persist(`Delete ${name} result from ${game.date}`, (data) => {
    data.games = data.games.filter((g) => g.id !== id);
  });
  if (!saved) return;
  toast('Result deleted.');
  render();
}

/* =========================================================================
   Game library
   ========================================================================= */
/**
 * Whose recorded games a library's numbers come from: everyone who must have played in a game for it to count. Your
 * own library: the games you played. Anyone else's, joined or not: only the games you both played (what they play
 * without you is theirs). Everyone's library: every game (an empty list).
 */
function libraryPeople(own = state.libOwner) {
  if (!own) return [];
  const me = myPerson();
  return state.mode === 'db' && me && own !== me ? [me, own] : [own];
}
/** Your own library: how you've done is behind My stats on each card, on the game's statistics page. */
const inMyLibrary = () => Boolean(state.libOwner) && state.libOwner === myPerson();
/** A friend's library: the two of you (you first), whose games together its numbers come from; else null. */
const libraryPair = () => (libraryPeople().length === 2 ? libraryPeople() : null);
/** Whether a recorded game counts in the library on screen. */
function countsInLibrary(record, people = libraryPeople()) {
  const played = gamePlayers(record);
  return people.every((p) => played.includes(p));
}

/** Per library game, across all seasons: how often it was played, when last, and its all-time leaderboard (from the
 * games that count in the library on screen, see libraryPeople). */
function libraryStats() {
  const people = libraryPeople();
  const plays = new Map(state.data.library.map((g) => [g.id, []]));
  for (const game of state.data.games) if (countsInLibrary(game, people)) plays.get(game.gameId)?.push(game);
  return new Map(
    [...plays].map(([id, games]) => [
      id,
      {
        plays: games.length,
        last: games.reduce((latest, g) => (!latest || g.date > latest ? g.date : latest), null),
        board: computeStandings(competitive(games), state.data.players),
        coop: games.filter((g) => g.coop),
        games,
      },
    ])
  );
}

/**
 * The Library: everyone's board games and the card games. With an owner, one person's games library (yours from your
 * page, a friend's from theirs): the board games they own, and in a tab of its own the card games they know, favorites
 * first then most played.
 */
function renderLibrary(root, { owner = null } = {}) {
  state.libOwner = owner && playerById(owner) ? owner : null;
  const own = state.libOwner;
  const entry = state.libGame && libraryEntry(state.libGame);
  if (entry) return renderLibraryPage(root, entry);
  if (state.libGame) {
    // It isn't in this library any more: the list.
    state.libGame = null;
    history.replaceState(null, '', libraryHash());
    state.hash = location.hash;
    document.title = `${libraryTitle()} · BBBGBB`;
  }
  const mine = own && own === myPerson();
  if (state.libWhose !== (own ?? 'everyone')) Object.assign(state, { libWhose: own ?? 'everyone', libQuery: '', libFilter: {} });
  const sort = own ? state.mySort : state.libSort;
  const filters = libraryFilters(gamesIn());
  // Back to the page the library belongs to: yours, or the friend's (which needs you signed in).
  const back = mine
    ? '<a class="back-link" href="#home">‹ Your page</a>'
    : own && myPerson()
      ? `<a class="back-link" href="#player/${encodeURIComponent(own)}">‹ ${esc(playerName(own))}’s page</a>`
      : '';
  root.innerHTML = `
    <div class="view-head">
      <div>
        ${back}
        <h1>${esc(libraryTitle())}</h1>
      </div>
      ${
        !own || canManagePerson(own)
          ? `<button class="btn primary needs-edit" data-action="add-game">+ Add game</button>`
          : state.mode === 'db' && isClaimed(own) && myPerson()
            ? `<button class="btn primary needs-edit" data-action="suggest-game">+ Suggest a game</button>` // theirs to say yes to
            : ''
      }
    </div>
    <div class="toolbar lib-tools">
      <input type="search" id="lib-search" placeholder="${own ? `Search ${plural(gamesIn().length, 'game')}…` : 'Search games or owners…'}" value="${esc(state.libQuery)}" aria-label="Search the library">
      ${
        filters.length
          ? `<div class="lib-filters">${filters
              .map(
                (f) => `<select data-filter="${f.key}" aria-label="Only games for: ${f.label.toLowerCase()}"><option value="">${f.label}</option>${f.options
                  .map(([v, label]) => `<option value="${v}" ${f.value === v ? 'selected' : ''}>${label}</option>`)
                  .join('')}</select>`
              )
              .join('')}</div>`
          : ''
      }
      <select id="lib-sort" aria-label="Sort library">
        ${LIBRARY_SORTS.filter(([v]) => v !== 'favorites' || myPerson())
          .map(([v, label]) => `<option value="${v}" ${sort === v ? 'selected' : ''}>${label}</option>`)
          .join('')}
      </select>
    </div>
    <p id="lib-count" class="lib-count" hidden></p>
    <div id="lib-grid"></div>
    <p id="lib-unsure" class="lib-unsure muted small" hidden></p>
`;

  keepPanelsOpen(root);
  renderLibraryGrid();
  $('#lib-search', root).addEventListener('input', (e) => {
    state.libQuery = e.target.value;
    renderLibraryGrid();
  });
  $('#lib-sort', root).addEventListener('change', (e) => {
    if (state.libOwner) state.mySort = e.target.value;
    else state.libSort = e.target.value;
    renderLibraryGrid();
  });
  for (const select of root.querySelectorAll('[data-filter]')) {
    select.addEventListener('change', () => {
      state.libFilter[select.dataset.filter] = select.value;
      renderLibraryGrid();
    });
  }
}

const LIBRARY_SORTS = [
  ['favorites', 'Favorites first'],
  ['name', 'A–Z'],
  ['added', 'Recently added'],
  ['plays', 'Most played'],
  ['least', 'Least played'],
  ['recent', 'Recently played'],
  ['time', 'Shortest first'],
  ['long', 'Longest first'],
  ['few', 'Fewest players'],
  ['many', 'Most players'],
];
const LIBRARY_KINDS = [
  ['all', 'Everyone for themselves', (g) => !isCoopGame(g) && !inTeams(g)],
  ['teams', 'In teams', (g) => !isCoopGame(g) && inTeams(g)],
  ['coop', 'Cooperative', isCoopGame],
  ['cards', 'Card games', isCardGame],
];
/** What a library can be narrowed down by, with the choices that leave you some of these games; one that couldn't leave any out isn't there.
 * knows: does the game say it? lacks: what it doesn't say, then. value: what's picked. */
function libraryFilters(games) {
  const most = Math.max(0, ...games.map((g) => mostPlayers(g, expansionsOf(g)) ?? g.minPlayers ?? 0));
  return [
    {
      key: 'players',
      label: 'Players',
      options: Array.from({ length: Math.min(most, 10) }, (_, i) => [i + 1, i ? `${i + 1} players` : 'Solo']),
      knows: (g) => Boolean(g.minPlayers || g.maxPlayers),
      fits: (g, n) => playableBy(g, n, expansionsOf(g)),
      lacks: () => 'how many can play',
    },
    {
      key: 'time',
      label: 'Time',
      options: TONIGHT_TIMES.slice(1),
      knows: (g) => Boolean(g.playTime),
      fits: (g, max) => g.playTime <= max,
      lacks: (n) => `how long ${n === 1 ? 'it takes' : 'they take'}`,
    },
    { key: 'kind', label: 'Kind', options: LIBRARY_KINDS, knows: () => true, fits: (g, kind) => LIBRARY_KINDS.find(([v]) => v === kind)[2](g) },
  ].flatMap((f) => {
    const known = games.filter(f.knows);
    const options = f.options.filter(([v]) => known.some((g) => f.fits(g, v)));
    if (!options.some(([v]) => !known.every((g) => f.fits(g, v)))) return [];
    return [{ ...f, options, value: options.find(([v]) => String(v) === String(state.libFilter[f.key]))?.[0] }];
  });
}

const libraryTitle = (own = state.libOwner) => (!own ? 'Game library' : own === myPerson() ? 'My games library' : `${playerName(own)}’s games library`);
/** A library's address, or that of a game's page in it. */
function libraryHash(own = state.libOwner, game = null) {
  const at = own && own === myPerson() ? '#mylibrary' : `#library${own || game ? `/${encodeURIComponent(own ?? 'everyone')}` : ''}`;
  return game ? `${at}/${encodeURIComponent(game)}` : at;
}

/** "2–4 players"; with these expansions (names), maybe more. */
function playerRange(g, expansions = []) {
  const max = mostPlayers(g, expansions);
  if (g.minPlayers && max) return g.minPlayers === max ? `${max} players` : `${g.minPlayers}–${max} players`;
  if (g.minPlayers) return `${g.minPlayers}+ players`;
  if (max) return `up to ${max} players`;
  return '';
}

/** Scenario progress on a library card: one block per group of players (named, or by their names). Each shows
 * how many are done, and every number to look through or tick off by hand. */
function scenarioBoxHTML(g) {
  if (!g.scenarioCount) return '';
  // A friend's library: only the groups you're both in (what they play without you is theirs). One you look after also
  // has the groups nobody has played, to tidy up, and a game's numbers before it has any group, to tick off. Yours: all.
  const pair = libraryPair();
  const lookAfter = pair && canManagePerson(pair[1]);
  const all = groupsOf(g);
  const groups = pair ? all.filter((group) => pair.every((p) => group.players?.includes(p)) || (lookAfter && canRemoveGroup(g, group))) : all;
  if (pair && !groups.length && (all.length || !lookAfter)) return '';
  const label = scenarioLabel(g);
  const parts = (groups.length ? groups : [null]).map((group) => {
    const { count, done, byGame, tried } = scenarioProgress(g, group?.id);
    const key = `sc:${g.id}:${group?.id ?? ''}`;
    const numbers = Array.from({ length: count }, (_, i) => i + 1)
      .map((n) => {
        const state = byGame.has(n) ? 'done' : done.has(n) ? 'done by-hand' : tried.has(n) ? 'tried' : '';
        const title = byGame.has(n)
          ? `${label} ${n}: done in a recorded game`
          : done.has(n)
            ? `${label} ${n}: ticked off by hand`
            : tried.has(n)
              ? `${label} ${n}: tried ${plural(tried.get(n), 'time')}, not done yet`
              : `${label} ${n}: not played`;
        return `<button type="button" class="sc-num ${state}" data-action="toggle-scenario" data-id="${esc(g.id)}" data-campaign="${esc(group?.id ?? '')}" data-n="${n}" title="${esc(title)}" ${canEditGame(g) ? '' : 'disabled'}>${n}</button>`;
      })
      .join('');
    const members = group?.name ? `<span class="sc-members">${esc(groupNames(group))}</span>` : '';
    return `<div class="sc-campaign-box">
      <div class="sc-head"><span class="sc-group-name">${
        group ? `<span><span class="fact-label">Group:</span> <span class="fact-value">${esc(groupLabel(group))}</span></span>` : esc(many(label))
      }${members}</span><span><b>${done.size}</b> of ${count} done</span></div>
      <div class="sc-bar" aria-hidden="true"><span style="width:${(100 * done.size) / count}%"></span></div>
      ${
        canRemoveGroup(g, group)
          ? `<p class="sc-remove needs-edit"><button type="button" class="link-btn" data-action="remove-group" data-id="${esc(g.id)}" data-campaign="${esc(group.id)}">Remove group</button><span class="muted small"> No recorded game counts for it.</span></p>`
          : ''
      }
      <details class="sc-details" data-panel="${esc(key)}" ${openPanels.has(key) ? 'open' : ''}>
        <summary>Show all</summary>
        <div class="sc-grid">${numbers}</div>
        <p class="muted small sc-legend">
          <span><span class="sc-num done">✓</span> done</span>
          <span><span class="sc-num done by-hand">✓</span> ticked off by hand</span>
          <span><span class="sc-num tried">·</span> tried, not done yet</span>
        </p>
        <p class="muted small sc-hint needs-edit">Tap a number to tick off one you finished before recording here.</p>
      </details>
    </div>`;
  });
  return `<div class="scenario-box">${groups.length ? `<span class="exp-label">${esc(many(label))}</span>` : ''}${parts.join('')}</div>`;
}

/** A saved group no recorded game counts for (started by mistake, or never played): it can go. Groups made from
 * recorded games always have games, so they stay. */
function canRemoveGroup(game, group) {
  if (!group || group.implicit || !canEdit()) return false;
  const groups = groupsOf(game);
  return !state.data.games.some((r) => r.gameId === game.id && groupOfRecord(groups, r)?.id === group.id);
}

async function removeScenarioGroup(gameId, groupId) {
  const game = gameById(gameId);
  const group = campaignsOf(game).find((c) => c.id === groupId);
  if (!game || !group || !canRemoveGroup(game, group)) return;
  const ticked = scenarioProgress(game, groupId).byHand.size;
  const label = scenarioLabel(game).toLowerCase();
  const lost = ticked ? `\n\nIts ${plural(ticked, label)} ticked off by hand go with it.` : '';
  if (!confirm(`Remove the group ${groupLabel(group)} from ${game.name}?${lost}`)) return;
  const saved = await persist(`Remove the group ${groupLabel(group)} from ${game.name}`, (data) => {
    const g = data.library.find((x) => x.id === gameId);
    if (!g) return;
    g.campaigns = (g.campaigns ?? []).filter((c) => c.id !== groupId);
    if (!g.campaigns.length) delete g.campaigns;
  });
  if (!saved) return;
  render();
  toast(`Removed the group ${groupLabel(group)}.`);
}

/** Tick a scenario off by hand (or untick it) for a group, for ones finished before recording games here. */
async function toggleScenario(gameId, n, groupId) {
  const game = gameById(gameId);
  if (!game) return;
  const label = scenarioLabel(game);
  const progress = scenarioProgress(game, groupId);
  if (progress.byGame.has(n)) return toast(`${label} ${n} was done in a recorded game. Edit that game in History to change it.`);
  const on = !progress.byHand.has(n);
  const where = progress.group ? ` (${groupLabel(progress.group)})` : '';
  const firstGroup = groupsOf(game)[0];
  const saved = await persist(`${on ? 'Tick off' : 'Untick'} ${game.name} ${label.toLowerCase()} ${n}${where}`, (data) => {
    const g = data.library.find((x) => x.id === gameId);
    if (!g) return;
    let holder = g; // no groups yet: the game's own list
    if (progress.group) {
      g.campaigns ??= [];
      holder = g.campaigns.find((c) => c.id === progress.group.id);
      if (!holder) {
        // An unsaved group (from sessions recorded before groups): save it now, with its players.
        holder = { id: store.newId('c'), players: progress.group.players };
        g.campaigns.push(holder);
        for (const r of data.games) if (r.gameId === gameId && !r.campaign && sameIds(gamePlayers(r), holder.players)) r.campaign = holder.id;
      }
    }
    const key = holder === g ? 'scenariosDone' : 'done';
    // The game's list from before groups belongs to the first group: fold it in when that group is ticked.
    const legacy = holder !== g && progress.group === firstGroup ? g.scenariosDone ?? [] : [];
    const set = new Set([...(holder[key] ?? []), ...legacy]);
    if (on) set.add(n);
    else set.delete(n);
    if (legacy.length) delete g.scenariosDone;
    if (set.size) holder[key] = [...set].sort((a, b) => a - b);
    else delete holder[key];
  });
  if (saved) render();
}

/** A co-op game's record on its library card: how often the group won, and the best team score. */
function coopBoardHTML(stats, together = null) {
  const s = { ...stats, coop: stats.coop.filter((g) => !isScenarioSession(g) && !isSolo(g)) }; // scenario progress is shown above
  if (!s.coop.length) return '';
  const won = s.coop.filter((g) => g.coop.won).length;
  const scores = s.coop.map((g) => g.coop.score).filter((x) => x != null);
  return `<div class="game-board coop-board">
    <div class="gb-row gb-head"><span class="gb-title">Co-op record</span></div>
    <p class="coop-line"><strong>${Math.round((100 * won) / s.coop.length)}%</strong> won · ${coopTally(s.coop)}${scores.length ? ` · best score ${Math.max(...scores)}` : ''}</p>
    <p class="gb-foot">Played${together ? ' together' : ''} ${s.coop.length}× · last on ${fmtDate(lastDate(s.coop))}</p>
  </div>`;
}

/** Solo games on a library card: each player's wins and losses against the game, and their best score. */
function soloBoardHTML(stats) {
  const solo = stats.coop.filter((g) => isSolo(g) && !isScenarioSession(g));
  if (!solo.length) return '';
  const byPlayer = new Map();
  for (const g of solo) {
    const id = g.results[0].playerId;
    if (!byPlayer.has(id)) byPlayer.set(id, []);
    byPlayer.get(id).push(g);
  }
  const rows = [...byPlayer]
    .sort(([a], [b]) => playerName(a).localeCompare(playerName(b)))
    .map(([id, games]) => {
      const scores = games.map((g) => g.coop.score).filter((x) => x != null);
      return `<li class="solo-row">${avatar(id, 'sm')}<span class="gb-name">${esc(playerName(id))}</span><span class="solo-tally">${coopTally(games)}${
        scores.length ? ` · best ${Math.max(...scores)}` : ''
      }</span></li>`;
    });
  return `<div class="game-board coop-board">
    <div class="gb-row gb-head"><span class="gb-title">Solo record</span></div>
    <ol class="solo-list">${rows.join('')}</ol>
    <p class="gb-foot">Played solo ${solo.length}× · last on ${fmtDate(solo.reduce((a, g) => (g.date > a ? g.date : a), ''))}</p>
  </div>`;
}

/** A leaderboard's rows: place (a crown on top), face, name, wins and average place. */
function boardRowsHTML(board) {
  return board
    .map(
      (r) => `<li class="gb-row ${r.position === 1 ? 'top' : ''}">
          <span class="gb-pos">${r.position === 1 ? crown('crown-sm') : r.position}</span>
          ${avatar(r.playerId, 'sm')}
          <span class="gb-name">${esc(r.name)}</span>
          <span class="gb-num">${r.wins}</span>
          <span class="gb-num">${r.avg.toFixed(1)}</span>
        </li>`
    )
    .join('');
}

/** The day the newest of some recorded games was played. */
function lastDate(games) {
  return games.reduce((a, g) => (g.date > a ? g.date : a), '');
}

/**
 * A game's numbers on its library card (your own library has My stats instead, see gameActionsHTML). Someone
 * else's, joined or not: just the games you played together, the two of you head to head on top and everyone in those
 * games folded away under it. Everyone's library (local test mode): its all-time leaderboard, with co-op and solo records.
 */
function gameBoardHTML(s, game) {
  const pair = libraryPair();
  if (!s.plays) return pair ? '<p class="gb-none">Not played together yet</p>' : ''; // not played yet: no leaderboard
  if (!versus(s.games).length) return coopBoardHTML(s, pair) + soloBoardHTML(s); // only played as a co-op or solo game
  if (!s.board.length) return `<p class="gb-none">Nobody has won yet · played ${s.plays}×</p>`; // the game beat everyone, every time
  const head = (title) => `<div class="gb-row gb-head"><span class="gb-title">${title}</span><span class="gb-num">Wins</span><span class="gb-num">Avg</span></div>`;
  if (!pair) {
    return coopBoardHTML(s) + soloBoardHTML(s) + `<div class="game-board">
    ${head('All-time leaderboard')}
    <ol>${boardRowsHTML(s.board)}</ol>
    <p class="gb-foot">Played ${s.plays - s.coop.length}× · last on ${fmtDate(s.last)}</p>
  </div>`;
  }
  // Everyone at the table in those games, when there was anyone else: folded, the head to head says enough at a glance.
  const key = `gb:${game.id}:${pair[1]}`;
  const everyone =
    s.board.length > 2
      ? `<details class="gb-more" data-panel="${esc(key)}" ${openPanels.has(key) ? 'open' : ''}>
      <summary>Everyone in those games</summary>
      <div class="game-board">${head('Leaderboard')}<ol>${boardRowsHTML(s.board)}</ol></div>
    </details>`
      : '';
  return coopBoardHTML(s, pair) + headToHeadHTML(versus(s.games), pair) + everyone;
}

/**
 * You and a friend in the games of it you played together. Against each other: how often each of you won, and how often
 * each finished ahead of the other (a tie, like neither winning a winner-only game, or nobody winning at all, counts for
 * nobody). In one team: how often you won together, on a line of its own.
 */
function headToHeadHTML(games, [me, them]) {
  const place = (game, id) => {
    const r = game.results.find((x) => x.playerId === id);
    return game.winnerOnly && r.rank > 1 ? 2 : r.rank; // winner-only: everyone who didn't win finished level
  };
  const rows = [me, them].map((id) => ({ id, name: id === me ? 'You' : playerName(id), wins: 0, ahead: 0 }));
  let ties = 0;
  const asTeam = games.filter((g) => teammates(g, me, them));
  const against = games.filter((g) => !asTeam.includes(g));
  for (const game of against) {
    const [a, b] = [place(game, me), place(game, them)];
    if (a === 1) rows[0].wins += 1;
    if (b === 1) rows[1].wins += 1;
    if (a < b) rows[0].ahead += 1;
    else if (b < a) rows[1].ahead += 1;
    else ties += 1;
  }
  rows.sort((x, y) => y.ahead - x.ahead || y.wins - x.wins);
  const leads = rows[0].ahead > rows[1].ahead || rows[0].wins > rows[1].wins; // else level: no crown
  const teamRow = `<li class="gb-row gb-team">
          <span class="avatar-stack">${avatar(me, 'sm')}${avatar(them, 'sm')}</span>
          <span class="gb-name">As a team</span>
          <span class="gb-num">${asTeam.filter((g) => wonBy(g, me)).length}</span>
          <span class="gb-num">${against.length ? '–' : ''}</span>
        </li>`;
  return `<div class="game-board h2h">
    <div class="gb-row gb-head"><span class="gb-title">You and ${esc(playerName(them))}</span><span class="gb-num">Wins</span><span class="gb-num" title="Games where they finished ahead of the other">${against.length ? 'Ahead' : ''}</span></div>
    <ol>${(against.length ? rows : [])
      .map(
        (r, i) => `<li class="gb-row ${i === 0 && leads ? 'top' : ''}">
          <span class="gb-pos">${i === 0 && leads ? crown('crown-sm') : leads ? 2 : 1}</span>
          ${avatar(r.id, 'sm')}
          <span class="gb-name">${esc(r.name)}</span>
          <span class="gb-num">${r.wins}</span>
          <span class="gb-num">${r.ahead}</span>
        </li>`
      )
      .join('')}${asTeam.length ? teamRow : ''}</ol>
    <p class="gb-foot">Played together ${games.length}×${asTeam.length && against.length ? ` (${asTeam.length} as a team)` : ''}${ties ? ` · ${plural(ties, 'tie')}` : ''} · last on ${fmtDate(lastDate(games))}</p>
  </div>`;
}

/** In a game where the teams are always the same: how often each won, and with `me`, how often you won as each. */
function sideStatsHTML(games, me = null) {
  const stats = new Map();
  for (const game of versus(games)) {
    for (const side of new Set(game.results.map((r) => r.team).filter((t) => t && teamName(t) === t))) {
      const s = stats.get(side) ?? { side, played: 0, wins: 0, you: 0, youWon: 0 };
      const theirs = game.results.filter((r) => r.team === side);
      const won = theirs[0].rank === 1;
      s.played += 1;
      if (won) s.wins += 1;
      if (me && theirs.some((r) => r.playerId === me)) {
        s.you += 1;
        if (won) s.youWon += 1;
      }
      stats.set(side, s);
    }
  }
  if (!stats.size) return '';
  const rows = [...stats.values()].sort((a, b) => b.wins - a.wins || a.side.localeCompare(b.side));
  return `<details class="role-stats">
    <summary>By team</summary>
    <table class="mini">
      <thead><tr><th>Team</th><th class="c-num">Won</th>${me ? '<th class="c-num">You won</th>' : ''}</tr></thead>
      <tbody>${rows
        .map((s) => `<tr><td>${esc(s.side)}</td><td class="c-num">${s.wins} of ${s.played}</td>${me ? `<td class="c-num">${s.you ? `${s.youWon} of ${s.you}` : '–'}</td>` : ''}</tr>`)
        .join('')}</tbody>
    </table>
  </details>`;
}

/** How each faction/character has done in this game, if roles were recorded, and each of what else every player picks. */
function roleStatsHTML(game, games) {
  const results = versus(games).flatMap((g) => g.results);
  /** How often each was there, and won, best first. of: what someone had (names). */
  const tally = (list, of) =>
    [...new Set(list.flatMap(of))]
      .map((name) => {
        const theirs = list.filter((r) => of(r).includes(name));
        return { name, theirs, played: theirs.length, wins: theirs.filter((r) => r.rank === 1).length };
      })
      .sort((a, b) => b.wins - a.wins || b.played - a.played || a.name.localeCompare(b.name));
  const table = (label, rows) =>
    rows.length
      ? `<details class="role-stats">
    <summary>By ${esc(label.toLowerCase())}</summary>
    <table class="mini">
      <thead><tr><th>${esc(label)}</th><th class="c-num">Played</th><th class="c-num">Wins</th></tr></thead>
      <tbody>${rows
        .map((s) => `<tr${s.sub ? ' class="sub"' : ''}><td>${esc(s.name)}</td><td class="c-num">${s.played}</td><td class="c-num">${s.wins}</td></tr>`)
        .join('')}</tbody>
    </table>
  </details>`
      : '';
  const each = choicesOf(game).filter((c) => c.each);
  // Under a role, what was picked for it: the Vagabond's characters.
  const forRole = (r) => (r.picks ?? []).filter((x) => !each.some((c) => c.options.includes(x)));
  const roles = tally(results, (r) => (r.role ? [r.role] : [])).flatMap((s) => [s, ...tally(s.theirs, forRole).map((x) => ({ ...x, sub: true }))]);
  return table(singular(roleLabelOf(game)), roles) + each.map((c) => table(c.label, tally(results, (r) => picksOf(r, c)))).join('');
}

/** In a game with other ways to win: how often each was tried, and how often it worked, beside winning on points. (A team does that once.) */
function aimStatsHTML(games) {
  const results = versus(games).flatMap((g) => teamsIn(g)?.map((t) => t.results[0]) ?? g.results);
  if (!results.some((r) => r.aim)) return '';
  const tally = (name, list) => ({ name, played: list.length, wins: list.filter((r) => r.rank === 1).length });
  const names = (list) => [...new Set(list)].sort((a, b) => a.localeCompare(b));
  const rows = names(results.map((r) => r.aim?.way).filter(Boolean)).flatMap((way) => {
    const theirs = results.filter((r) => r.aim?.way === way);
    return [tally(way, theirs), ...names(theirs.flatMap((r) => r.aim.picks ?? [])).map((x) => ({ ...tally(x, theirs.filter((r) => r.aim.picks?.includes(x))), sub: true }))];
  });
  return `<details class="role-stats">
    <summary>By way to win</summary>
    <table class="mini">
      <thead><tr><th>Played for</th><th class="c-num">Tried</th><th class="c-num">Won</th></tr></thead>
      <tbody>${[tally('Points', results.filter((r) => !r.aim)), ...rows]
        .map((s) => `<tr${s.sub ? ' class="sub"' : ''}><td>${esc(s.name)}</td><td class="c-num">${s.played}</td><td class="c-num">${s.wins}</td></tr>`)
        .join('')}</tbody>
    </table>
  </details>`;
}

/** Per setup choice (e.g. map): how often each option was played and who wins most on it. */
/** For games recorded with turn order: how each turn position does. Is going first an advantage? */
function turnStatsHTML(games, lib) {
  if (lib.noTurns && !notesTurns(lib.id)) return ''; // (from when a game said it has none)
  const stats = new Map();
  for (const record of versus(games)) {
    for (const r of record.results) {
      if (!r.turn) continue;
      const s = stats.get(r.turn) ?? { turn: r.turn, played: 0, wins: 0 };
      s.played += 1;
      if (r.rank === 1) s.wins += 1;
      stats.set(r.turn, s);
    }
  }
  if (!stats.size) return '';
  const rows = [...stats.values()].sort((a, b) => a.turn - b.turn);
  return `<details class="role-stats">
    <summary>By turn order</summary>
    <table class="mini">
      <thead><tr><th>Went</th><th class="c-num">Played</th><th class="c-num">Wins</th></tr></thead>
      <tbody>${rows
        .map((s) => `<tr><td>${ordinal(s.turn)}</td><td class="c-num">${s.played}</td><td class="c-num">${s.wins}</td></tr>`)
        .join('')}</tbody>
    </table>
  </details>`;
}
function setupStatsHTML(games) {
  const byLabel = new Map(); // label → Map(option → { option, played, wins: Map(playerId → n) })
  for (const record of games) {
    for (const [label, option] of Object.entries(record.setup ?? {}).flatMap(([l, v]) => pickedIn(v).map((o) => [l, o]))) {
      if (!byLabel.has(label)) byLabel.set(label, new Map());
      const options = byLabel.get(label);
      if (!options.has(option)) options.set(option, { option, played: 0, wins: new Map() });
      const s = options.get(option);
      s.played += 1;
      for (const r of record.results) if (r.rank === 1) s.wins.set(r.playerId, (s.wins.get(r.playerId) ?? 0) + 1);
    }
  }
  return [...byLabel]
    .map(([label, options]) => {
      const rows = [...options.values()].sort((a, b) => b.played - a.played || a.option.localeCompare(b.option));
      return `<details class="role-stats">
        <summary>By ${esc(label.toLowerCase())}</summary>
        <table class="mini">
          <thead><tr><th>${esc(label)}</th><th class="c-num">Played</th><th>Most wins</th></tr></thead>
          <tbody>${rows
            .map((s) => {
              const most = Math.max(0, ...s.wins.values());
              const best = [...s.wins].filter(([, n]) => n === most && n > 0).map(([id]) => playerName(id));
              return `<tr><td>${esc(s.option)}</td><td class="c-num">${s.played}</td><td>${best.length ? `${esc(joinNames(best))} (${most})` : '—'}</td></tr>`;
            })
            .join('')}</tbody>
        </table>
      </details>`;
    })
    .join('');
}

/** When a game came into the library on screen: into theirs (when they became an owner) in someone's games library,
 * else onto the site. Without the database, the library's own order. */
function addedAt(g) {
  const rows = dbRows();
  if (!rows) return state.data.library.indexOf(g);
  const owner = state.libOwner;
  const copies = new Set(rows.copies.filter((c) => c.game_id === g.id).map((c) => c.id));
  const times = owner ? rows.copy_owners.filter((o) => o.person_id === owner && copies.has(o.copy_id)).map((o) => Date.parse(o.created_at)) : [];
  return times.length ? Math.min(...times) : Date.parse(rows.games.find((x) => x.id === g.id)?.created_at ?? 0) || 0;
}

/** The card games a person knows, the way they play them: those they added to their games, and those they've played in a
 * recorded game (a friend's: those you played together). */
function cardGamesOf(person) {
  const people = libraryPeople(person);
  const played = new Set(state.data.games.filter((r) => countsInLibrary(r, people)).map((r) => r.gameId));
  return state.data.library.filter((g) => isCardGame(g) && (played.has(g.id) || ownersOf(g).includes(person))).map((g) => asPlayedBy(g, person));
}

function renderLibraryGrid() {
  const grid = $('#lib-grid');
  const stats = libraryStats();
  const own = state.libOwner;
  const all = gamesIn();
  const q = state.libQuery.trim().toLowerCase();
  const filters = libraryFilters(all);
  const on = filters.filter((f) => f.value);
  for (const select of document.querySelectorAll('.lib-filters select')) select.classList.toggle('on', on.some((f) => f.key === select.dataset.filter));

  const named = (g) =>
    !q ||
    g.name.toLowerCase().includes(q) ||
    familyOf(g).toLowerCase().includes(q) ||
    ownersOf(g).some((id) => playerName(id).toLowerCase().includes(q)) ||
    expansionsOf(g).some((e) => e.toLowerCase().includes(q));
  const searched = all.filter(named);
  const shown = new Set(searched.filter((g) => on.every((f) => f.knows(g) && f.fits(g, f.value))));
  // How many are left; and those that could be too, but don't say: where to fill it in.
  const clear = '<button type="button" class="link-btn" data-action="library-clear">Clear</button>';
  $('#lib-count').hidden = !on.length;
  $('#lib-count').innerHTML = !on.length ? '' : `<span><strong>${shown.size}</strong> of ${plural(all.length, 'game')}</span> ${clear}`;
  const unsure = on.length ? searched.filter((g) => !shown.has(g) && on.every((f) => !f.knows(g) || f.fits(g, f.value))).sort(byName) : [];
  const links = unsure.slice(0, 3).map((g) => `<a href="${libraryHash(own, g.id)}">${esc(g.name)}</a>`);
  $('#lib-unsure').hidden = !unsure.length;
  $('#lib-unsure').innerHTML = !unsure.length ? '' : `Left out: ${unsure.length > 3 ? `${links.join(', ')} and ${unsure.length - 3} more` : joinNames(links)} ${unsure.length === 1 ? 'doesn’t' : 'don’t'} say ${on
    .filter((f) => unsure.some((g) => !f.knows(g)))
    .map((f) => f.lacks(unsure.length))
    .join(' or ')}.`;

  if (!all.length) {
    grid.className = '';
    grid.innerHTML = !own
      ? emptyState('The shelf is empty', 'Add the games in your collection to start tracking them.')
      : own === myPerson()
        ? emptyState('No games yet', 'Add the games you own, and the card games you know, with + Add game.')
        : emptyState(`${playerName(own)} has no games yet`, canManagePerson(own) ? 'Add their games with + Add game.' : 'Once they add some, they’ll show up here.');
    return;
  }
  grid.className = shown.size ? 'card shelf lib-shelf' : '';
  if (!shown.size) {
    grid.innerHTML = `<p class="muted">No games match${q ? ` “${esc(state.libQuery.trim())}”` : ''}${on.length ? `${q ? ' with' : ''} ${on.length === 1 ? 'that filter' : 'those filters'}` : ''}.</p>`;
    return;
  }

  // A family's card is about its games that are left: where it comes, and what it says.
  const sort = own ? state.mySort : state.libSort;
  const entries = libraryEntries(all).flatMap((e) => {
    const games = e.games.filter((g) => shown.has(g));
    // Of a family only the game it's called after: as if it were alone.
    return games.length ? [{ ...e, games: games.length === 1 && games[0].name === e.name ? games : e.games, about: libraryFacts(games, stats) }] : [];
  });
  const first = new Map([...shown].sort(favoritesFirst(new Map([...stats].map(([id, x]) => [id, x.plays])), own ?? myPerson())).map((g, i) => [g, i])); // whose library it is
  const sorters = {
    favorites: (a, b) => Math.min(...a.games.map((g) => first.get(g) ?? Infinity)) - Math.min(...b.games.map((g) => first.get(g) ?? Infinity)),
    added: (a, b) => b.about.added - a.about.added,
    plays: (a, b) => b.about.plays - a.about.plays,
    least: (a, b) => a.about.plays - b.about.plays || a.about.last.localeCompare(b.about.last),
    recent: (a, b) => b.about.last.localeCompare(a.about.last),
    time: (a, b) => a.about.time[0] - b.about.time[0],
    long: (a, b) => b.about.time[1] - a.about.time[1],
    few: (a, b) => a.about.players[0] - b.about.players[0],
    many: (a, b) => b.about.players[1] - a.about.players[1],
  };
  entries.sort((a, b) => sorters[sort]?.(a, b) || byName(a, b));
  // Looking for something that isn't the name on the card, or only some of a family's games are left: it says what.
  const found = (e) => {
    const games = e.games.filter((g) => shown.has(g));
    const said =
      q && !e.name.toLowerCase().includes(q)
        ? [...new Set(games.flatMap((g) => [...(e.games.length > 1 ? [g.name] : []), ...expansionsOf(g)]).filter((x) => x.toLowerCase().includes(q)))]
        : [];
    return said.length || !on.length || games.length === e.games.length ? said : games.map((g) => g.name);
  };
  const by = NOTED_BY[sort] ?? (on.some((f) => f.key === 'time') ? 'time' : '');
  grid.innerHTML = entries.map((e) => entryHTML(e, { found: found(e), note: by && libraryNote(e, by) })).join('');
}
/** What games are sorted by, for one game or those of a family. Unknown times and numbers of players come last. */
function libraryFacts(games, stats) {
  const of = games.map((g) => stats.get(g.id));
  const range = (numbers) => [Math.min(...numbers), Math.max(...numbers)]; // none: [Infinity, -Infinity]
  return {
    plays: of.reduce((n, x) => n + x.plays, 0),
    last: of.reduce((last, x) => ((x.last ?? '') > last ? x.last : last), ''),
    added: Math.max(...games.map(addedAt)),
    time: range(games.map((g) => g.playTime).filter(Boolean)),
    least: Math.min(...games.map((g) => g.minPlayers).filter(Boolean)),
    players: range(games.map((g) => mostPlayers(g, expansionsOf(g))).filter(Boolean)),
  };
}
/** What a card says with each order, so you see why it's there. */
const NOTED_BY = { plays: 'plays', least: 'plays', recent: 'last', added: 'added', time: 'time', long: 'time', few: 'players', many: 'players' };
function libraryNote({ about, games }, by) {
  const day = (iso) => fmtDate(iso, iso > isoDay(new Date(Date.now() - 330 * 864e5)) ? 'short' : 'month'); // "20 Dec", and longer ago "Jul 2025"
  const [from, to] = by === 'players' ? [Math.min(about.least, about.players[0]), about.players[1]] : about.time;
  if (by === 'plays') return about.plays ? `Played ${about.plays}×` : 'Not played yet';
  if (by === 'last') return about.last ? `Played ${day(about.last)}` : 'Not played yet';
  if (by === 'added') return dbRows() && about.added ? `Added ${day(isoDay(new Date(about.added)))}` : '';
  if (by === 'players') return games.length > 1 && to > 0 ? `${from === to ? to : `${from}–${to}`} players` : ''; // (a game says it anyway)
  return to > 0 ? `~${from === to ? to : `${from}–${to}`} min` : 'No play time yet';
}

/* ---------- The library's cards ----------
   A card is a game, or a family of them, and opens a page of its own (renderLibraryPage). */
/** The games in a library: everyone's, or one person's (the one on screen, unless said): the board games they have something of, and the card
 * games they know. */
const gamesIn = (person = state.libOwner) =>
  person ? [...boardGames().filter((g) => holdersOf(g).includes(person)), ...cardGamesOf(person)] : state.data.library.map((g) => asPlayedBy(g));
/** What a card with these games is called: a family by its name, as the game it's called after writes it; one game by its own. */
const entryName = (key, games) => (games.length === 1 ? games[0].name : games.find((g) => g.name.trim().toLowerCase() === key)?.name ?? familyOf(games.find(familyOf)));
/** Games as cards: [{ key, name, games }], a family's games together: first the one it's called after, then A–Z. */
function libraryEntries(games) {
  const entries = new Map();
  for (const g of games) entries.set(familyKey(g), [...(entries.get(familyKey(g)) ?? []), g]);
  return [...entries].map(([key, list]) => {
    const first = (g) => g.name.trim().toLowerCase() === key;
    const games = list.sort((a, b) => first(b) - first(a) || byName(a, b));
    return { key, games, name: entryName(key, games) };
  });
}
let pageSeen = null; // the page that was open last: { id: the game's in its address, key: its family's }
/** The card a game is on in the library on screen: its own, or its family's (also when that game itself isn't there any more). */
function libraryEntry(id) {
  const game = sharedGame(id);
  const key = game ? familyKey(game) : pageSeen?.id === id ? pageSeen.key : null;
  if (!key) return null;
  const entries = libraryEntries(gamesIn());
  return entries.find((e) => e.games.some((g) => g.id === id)) ?? entries.find((e) => e.key === key) ?? null;
}
/** Is the game itself in the library on screen, or only an expansion for it? */
const hadHere = (g) => !state.libOwner || isCardGame(g) || ownersOf(g).includes(state.libOwner);
/** Whose picture and colour a card has: the first of its games with one. */
const pictured = (e) => e.games.find((x) => x.image) ?? e.games[0];
const entryThumb = (e) => (isCardGame(pictured(e)) || pictured(e).image ? gameThumbHTML(pictured(e)) : thumbFallback(e.name));
/** A card's tile, on your page and in the list: its box (see widthFor) with the name under it, and its page behind it. facts: each on a line
 * of its own. to: the game of a family it's about, when it isn't the first. */
const tileHTML = (e, owner, { facts = [], loved = false, to = e.games[0] } = {}) => `<a class="shelf-game" href="${libraryHash(owner, to.id)}" ${accentOf(pictured(e).id)}>
    <span class="lib-thumb" style="--w:${widthFor(pictureShapes.get(pictureKey(pictured(e))))}" aria-hidden="true">${entryThumb(e)}</span>
    <span class="shelf-text"><span class="shelf-name"><span>${loved ? `<span class="shelf-heart" role="img" aria-label="A favorite">${HEART}</span>` : ''}${esc(e.name)}</span></span>${facts
      .map((fact) => `<span class="shelf-fact">${esc(fact)}</span>`)
      .join('')}</span>
  </a>`;
/** One in the list: with what it's for. found: what you were looking for, when it's in there. note: about the order they're in. */
function entryHTML(e, { found = [], note = '' } = {}) {
  const [one, more] = [e.games[0], e.games.length > 1];
  const boxes = e.games.flatMap((x) => expansionsOf(x));
  const had = e.games.filter(hadHere).length;
  const facts = found.length
    ? [shortList(found, 2), note].filter(Boolean)
    : !had
      ? [`Only ${boxes.length === 1 ? boxes[0] : plural(boxes.length, 'expansion')}`]
      : [
          more ? plural(had, 'game') : playerRange(one, boxes),
          note || (boxes.length ? plural(boxes.length, 'expansion') : !more && one.playTime ? `~${one.playTime} min` : ''),
          !note && !more && isCardGame(one) ? plural(one.decks ?? 1, 'deck') : '',
        ].filter(Boolean);
  return tileHTML(e, state.libOwner, { facts, to: e.games.find((x) => found.includes(x.name)), loved: e.games.some((x) => isFavorite(x.id, state.libOwner ?? myPerson())) });
}

/** The rest of a family: the games that go with these, that aren't in this library (that you know of: someone you play with has them). */
function restOfFamily(entry) {
  const here = new Set(entry.games.map((g) => g.id));
  return boardGames().filter((g) => familyKey(g) === entry.key && !here.has(g.id)).sort(byName);
}
/** A card's page: each of its games, with the expansions there are for it; in your library (or that of a player you look after) also the
 * others there are, in grey. */
function renderLibraryPage(root, entry) {
  const own = state.libOwner;
  const stats = libraryStats();
  const cards = entry.key === CARD_GAMES.toLowerCase();
  pageSeen = { id: state.libGame, key: entry.key };
  const more = canEdit() && (!own || canManagePerson(own));
  const games = [...entry.games, ...(own && more ? restOfFamily(entry) : [])];
  const name = entryName(entry.key, games);
  document.title = `${name} · BBBGBB`;
  root.innerHTML = `
    <div class="view-head">
      <div>
        <a class="back-link" href="${libraryHash()}">‹ ${esc(libraryTitle())}</a>
        <h1>${esc(name)}</h1>
      </div>
    </div>
    <div class="lib-page${cards && games.length > 1 ? ' lib-deck' : ''}">
      ${games.map((g) => gameCardHTML(g, stats.get(g.id), { alone: games.length === 1 })).join('')}
      ${more ? `<button type="button" class="add-tile needs-edit" data-action="add-relative" ${cards ? 'data-kind="cards"' : `data-family="${esc(familyOf(entry.games[0]) || entry.games[0].name)}"`}>+ Add a ${cards ? 'card game' : `game that goes with ${esc(name)}`}</button>` : ''}
    </div>`;
  keepPanelsOpen(root);
}

/** A game's picture: yours of its box, two cards for a card game, or its initials on its colour. */
function gameThumbHTML(g) {
  if (isCardGame(g)) return CARDS;
  if (!g.image) return thumbFallback(g.name);
  return `<img class="lib-img" src="${esc(pictureSrc(g.image))}" alt="" data-name="${esc(g.name)}" data-key="${esc(pictureKey(g))}" loading="lazy"${g.imageCredit ? ` title="${esc(g.imageCredit)}"` : ''}>`;
}

/** Whose expansions a game's page is about: the library on screen's; in everyone's yours, if you have something of it, else all there are.
 * may: for you to say which. names: the ones they have. */
function boxHere(g) {
  const holders = holdersOf(g);
  const owner = !dbRows() ? null : state.libOwner ?? [myPerson(), ...holders].find((p) => holders.includes(p) && canManagePerson(p)) ?? null;
  const may = canEdit() && (!dbRows() || Boolean(owner && canManagePerson(owner)));
  return { owner, may, names: expansionsOf(g, owner ?? undefined) };
}
/** "I have it", or about the player whose library this is: "Cleo has it". */
const iHaveIt = (person) => (person && person !== myPerson() ? `${esc(playerName(person))} has it` : 'I have it');
/** What an expansion brings, by what it is, in the game's order: [['Faction', ['Lizard Cult']], ['Map', ['Lake']]]. */
function bringsOf(g, b) {
  const labels = choicesOf(g).map((c) => c.label);
  const place = ([label]) => (labels.includes(label) ? labels.indexOf(label) : labels.length);
  return [[roleLabelOf(g), b.roles ?? []], ...Object.entries(b.setup ?? {}).sort((x, y) => place(x) - place(y))].filter(([, names]) => names.length);
}
/** Does it only add itself (a deck to swap in)? Its name says it all then. */
const addsItself = (b) => ([, names]) => names.every((n) => sameName(n, b.name));
/** That in two lines, for its row: the first of it by name, the rest in numbers. */
function boxSays(g, b) {
  const [first, ...others] = bringsOf(g, b).filter((x) => !addsItself(b)(x));
  const rest = [...others.map(([label, names]) => plural(names.length, oneOf(label))), b.players ? `up to ${plural(b.players, 'player')}` : ''].filter(Boolean);
  return [first?.[1].join(', ') ?? '', rest.length > 3 ? `${rest.slice(0, 2).join(' · ')} and more` : rest.join(' · ')];
}
/** All of it, by name; with the faces of those you have pictures of. */
function boxBringsHTML(g, b) {
  const brings = bringsOf(g, b);
  const itself = brings.find(addsItself(b));
  const lines = brings.filter((x) => x !== itself).map(([label, names]) => [
    names.length === 1 ? oneOf(label) : many(oneOf(label)),
    names.some((n) => pictureOf(g, n)) ? names.map((n) => `<span class="pic-name">${picHTML(pictureOf(g, n), n)}${esc(n)}</span>`).join('') : esc(names.join(', ')),
  ]);
  if (b.players) lines.push(['players', `up to ${b.players}`]);
  return `${itself ? `<p>One more ${esc(oneOf(itself[0]))} to pick.</p>` : ''}${
    lines.length ? `<dl>${lines.map(([what, html]) => `<dt>${esc(what)}</dt><dd>${html}</dd>`).join('')}</dl>` : itself ? '' : '<p class="muted">What it adds isn’t filled in yet.</p>'
  }`;
}
/** The expansions they have for a game, by type: a row for each, with what it adds. All of that, who has it (when that's not the same as for
 * the game) and what you can do with it is right under the one you tap. When it's for you to say, the others there are come with
 * "+ Add an expansion" (state.libAdding): a + on each, and a field for one that isn't there yet. */
function expansionsHTML(g) {
  if (isCardGame(g)) return '';
  const { owner, may, names } = boxHere(g);
  const open = state.libBox?.game === g.id ? state.libBox.box : null;
  const at = (b) => `data-id="${esc(g.id)}" data-box="${esc(b.id)}"`;
  const panel = (b, have) => {
    const copies = copiesOf(g, b.id);
    const notes = have && owner ? copyOf(g, owner, b.id)?.notes : '';
    return `<div class="box-panel" id="box-panel" style="--accent:${boxColor(b)}">
      ${boxBringsHTML(g, b)}
      ${copies.length && !sameCopies(copies, copiesOf(g)) ? ownersHTML(copies, g, b.id) : ''}
      ${notes ? `<p class="lib-notes">${esc(notes)}</p>` : ''}
      <div class="btn-row tight needs-edit">
        ${may && have && owner ? `<button type="button" class="btn small ghost" data-action="edit-copy" ${at(b)}>${esc(copyTitle(owner))}</button>` : ''}
        ${mayOpenGame(g) ? `<button type="button" class="btn small ghost" data-action="box-adds" ${at(b)}>${bringsOf(g, b).length || b.players ? 'Change' : 'Say'} what it adds</button>` : ''}
        ${may && have && !owner ? `<button type="button" class="btn small ghost danger" data-action="box-gone" ${at(b)}>Remove</button>` : ''}
      </div>
    </div>`;
  };
  const row = (b) => {
    const have = boxNamed(names, b);
    const [what, rest] = boxSays(g, b);
    return `<div class="exp-row${have ? '' : ' none'}" style="--accent:${boxColor(b)}">
        <button type="button" class="exp-tap" data-action="box-tile" ${at(b)} aria-expanded="${open === b.id}" aria-label="${esc(b.name)}${have ? '' : ', not in the library'}">${picHTML(have ? b : null, b.name)}<span class="exp-text"><strong>${esc(nameUnderType(b))}</strong>${what ? `<span>${esc(what)}</span>` : ''}${rest ? `<small>${esc(rest)}</small>` : ''}</span></button>
        ${have ? '' : `<button type="button" class="exp-plus" data-action="box-have" ${at(b)} aria-label="${iHaveIt(owner)}: ${esc(b.name)}">+</button>`}
      </div>${open === b.id ? panel(b, have) : ''}`;
  };
  const rows = (boxes, main) =>
    boxGroups(boxes).map(([type, list]) => `${type || main ? `<p class="exp-label">${esc(type || main)}</p>` : ''}<div class="exp-rows">${list.map(row).join('')}</div>`).join('');
  const all = boxesOf(g);
  const others = may ? all.filter((b) => !boxNamed(names, b)) : [];
  const adding = others.length > 0 && state.libAdding?.game === g.id;
  const field = `<input class="list-new" data-id="${esc(g.id)}" placeholder="E.g. Seafarers" maxlength="60" autocomplete="off" aria-label="New expansion for ${esc(g.name)}">
          <button type="button" class="btn small" data-action="box-new-have">Add</button>`;
  const add = !may || !(hadHere(g) || all.length)
    ? ''
    : adding
      ? `<div class="box-adding needs-edit">
        <div class="box-ask"><strong>Which ones ${!owner ? 'are there' : owner === myPerson() ? 'do you have' : `does ${esc(playerName(owner))} have`}?</strong><button type="button" class="btn small ghost" data-action="box-adding" data-id="${esc(g.id)}">Done</button></div>
        ${rows(others, '')}
        <p class="exp-label">Not here? Type its name</p>
        <div class="inline-add">${field}</div>
      </div>`
      : `<div class="add-row needs-edit">
        <button type="button" class="add-tile" data-action="${others.length ? 'box-adding' : 'add-open'}" data-id="${esc(g.id)}">+ Add an expansion</button>
        <div class="inline-add" hidden>${field}</div>
      </div>`;
  const mine = rows(all.filter((b) => boxNamed(names, b)), 'Expansions');
  return mine || add ? `<div class="lib-boxes">${mine}${add}</div>` : '';
}
/** An expansion goes in the library: a copy of its own, for whoever shares the game too (someone who has joined is asked). One that isn't on
 * the game's list yet goes on it, for everyone. Without the database it's only noted on the game, and comes off again the same way. */
async function haveBox(id, box, have = true) {
  const { owner } = boxHere(sharedGame(id));
  const listed = (g) => g.boxes?.some((b) => b.id === box.id);
  const whose = !owner ? 'the' : owner === myPerson() ? 'your' : `${playerName(owner)}’s`;
  let asked = [];
  if (!dbRows() || !listed(sharedGame(id))) {
    const saved = await persist(`${have ? 'Add' : 'Remove'} ${box.name} ${have ? 'to' : 'from'} ${dbRows() ? gameName(id) : 'the library'}`, (data) => {
      const g = data.library.find((x) => x.id === id);
      if (have && !listed(g)) g.boxes = [...(g.boxes ?? []), box];
      if (dbRows()) return;
      g.expansions = [...(g.expansions ?? []).filter((n) => !sameName(n, box.name)), ...(have ? [box.name] : [])];
      if (!g.expansions.length) delete g.expansions;
    });
    if (!saved) return;
  }
  if (dbRows()) {
    try {
      asked = (await db.ownGame(id, owner === myPerson() ? null : owner, box.id)).asked ?? [];
      await refreshFromDatabase();
    } catch (err) {
      return toast(err.message, 'error');
    }
  }
  state.libBox = null;
  if (!have) state.libAdding = null;
  toast(have ? `${box.name} is in ${whose} library now.${asked.length ? ` Asked ${joinNames(asked)} whether you share it.` : ''}` : `${box.name} is off ${whose} library.`);
  // From the list of the others there are: that stays where it is, for the next one.
  const list = () => $('.lib-page .box-adding');
  const others = () => [...(list()?.querySelectorAll('.exp-plus') ?? [])];
  const place = others().findIndex((el) => el.dataset.box === box.id);
  renderInPlace(list);
  const next = others().slice(0, place + 1).at(-1);
  if (next) next.focus({ preventScroll: true });
  else focusBox(id, box.id);
}
/** Draw the page again, with this part of it (a function that finds it) where it is on your screen: what's above it may get longer or shorter. */
function renderInPlace(find) {
  const was = find()?.getBoundingClientRect().top;
  render();
  const now = find()?.getBoundingClientRect().top;
  if (was !== undefined && now !== undefined) scrollBy({ top: now - was, behavior: 'instant' });
}
/** A game of the family that wasn't in this library yet. */
async function haveGame(id) {
  const owner = state.libOwner;
  const name = gameName(id);
  if (dbRows()) {
    try {
      await db.ownGame(id, owner === myPerson() ? null : owner);
      await refreshFromDatabase();
    } catch (err) {
      return toast(err.message, 'error');
    }
  } else if (!(await persist(`Add ${name} to ${playerName(owner)}’s library`, (data) => {
    const g = data.library.find((x) => x.id === id);
    g.owners = [...(g.owners ?? []), owner];
  }))) return;
  toast(`${name} is in ${owner === myPerson() ? 'your' : `${playerName(owner)}’s`} library now.`);
  state.libAdding = { page: state.libGame, game: id };
  render();
}
const boxRow = (id, box) => $(`.lib-page .exp-tap[data-id="${CSS.escape(id)}"][data-box="${CSS.escape(box)}"]`);
const focusBox = (id, box) => boxRow(id, box)?.focus({ preventScroll: true });
/** One that isn't among them: typed. */
async function haveNewBox(input) {
  const name = input.value.trim();
  if (!name) return input.focus();
  const { id } = input.dataset;
  await haveBox(id, boxesOf(sharedGame(id)).find((b) => sameName(b.name, name)) ?? { id: store.newId('x'), name });
  $('.lib-page .box-adding .list-new')?.focus({ preventScroll: true }); // maybe one more
}

/** A game on its card's page: picture, facts, owners, what you can do, expansions, standings and stats. In grey when it isn't in this library
 * (only an expansion for it is, or another game of its family). alone: the page has its name already. */
function gameCardHTML(g, s, { alone = false } = {}) {
  const copies = copiesOf(g);
  const players = playerRange(g, boxHere(g).names);
  const card = isCardGame(g);
  const have = hadHere(g);
  const chips = [
    players,
    g.playTime ? `~${g.playTime} min` : '',
    card ? plural(g.decks ?? 1, 'deck') : '',
    card && g.jokers ? 'Jokers' : '',
    isCoopGame(g) ? 'Co-op' : '',
    ...ruleChips(g),
  ].filter(Boolean);
  return `<article class="card lib-card${isWidePicture(g) ? ' wide-pic' : ''}${have ? '' : ' not-had'}" ${accentOf(g.id)}>
    <div class="lib-band"></div>
    ${have ? heartHTML(g) : ''}
    <div class="lib-body">
      <header class="lib-head">
        <div class="lib-thumb">${gameThumbHTML(g)}</div>
        <div class="lib-info">
          ${alone ? '' : `<h2 class="lib-name">${esc(g.name)}</h2>`}
          ${chips.length ? `<div class="chips">${chips.map((c) => `<span class="chip">${c}</span>`).join('')}</div>` : ''}
          ${card ? knownByHTML(g) : copies.length ? ownersHTML(copies, g) : ''}
        </div>
      </header>
      ${have && personalOf(g).notes ? `<p class="lib-notes">${esc(personalOf(g).notes)}</p>` : ''}
      ${gameActionsHTML(g, s.games)}
      ${expansionsHTML(g)}
      ${have ? scenarioBoxHTML(g) : ''}
      ${inMyLibrary() || (!have && !s.games.length) ? '' : gameBoardHTML(s, g) + sideStatsHTML(s.games) + roleStatsHTML(g, s.games) + turnStatsHTML(s.games, g) + setupStatsHTML(s.games)}
    </div>
  </article>`;
}

/** A friend's library, who looks after their own games. */
const theirLibrary = () => state.mode === 'db' && Boolean(state.libOwner) && !canManagePerson(state.libOwner);
/** May you open how a game is played, from the library on screen: to change it, or to suggest a change? */
const mayOpenGame = (g) =>
  theirLibrary() ? Boolean(myPerson()) && isClaimed(state.libOwner) && !isCardGame(g) : canEditGame(g) || (Boolean(myPerson()) && holdersOf(g).some((id) => isClaimed(id) && id !== myPerson()));
/** A card's buttons. How it's played is the same page for everyone: to change, or when you don't have it to suggest a change. Your copy (or
 * that of a player you look after) is another; one that isn't in this library yet goes in it: I have it. A card game is just known: how you play it, and in the corner Remove (from that library;
 * one you've played stays: you know it). In a friend's library it's how they play it, so there's nothing to do. games: the recorded ones. */
function gameActionsHTML(g, games) {
  const cards = isCardGame(g);
  const add = !hadHere(g) && canManagePerson(state.libOwner);
  if (!mayOpenGame(g) && !add) return '';
  // (A board game comes off someone's library on their copy's page.)
  const removable = canEditGame(g) && (state.libOwner && dbRows() ? cards && ownersOf(g).includes(state.libOwner) && !games.length : !cards || mayChange(g));
  return `<div class="lib-actions needs-edit">
      ${add ? `<button class="btn small primary" data-action="have-game" data-id="${esc(g.id)}">${iHaveIt(state.libOwner)}</button>` : ''}
      ${!theirLibrary() && hadHere(g) && hasCopyPage(g) ? `<button class="btn small ghost" data-action="edit-copy" data-id="${esc(g.id)}">${esc(copyTitle(copyOwner(g)))}</button>` : ''}
      ${mayOpenGame(g) ? `<button class="btn small ghost" data-action="edit-game" data-id="${esc(g.id)}">How it’s played</button>` : ''}
      ${inMyLibrary() && games.length ? `<a class="btn small ghost" href="#stats/${encodeURIComponent(g.id)}">My stats</a>` : ''}
      ${removable ? `<button class="btn small ghost danger lib-remove" data-action="remove-game" data-id="${esc(g.id)}">Remove</button>` : ''}
    </div>`;
}

const SMALL_WORDS = new Set(['&', 'a', 'an', 'and', 'of', 'the', 'to', 'in', 'on', 'for']);

/** Stand-in for a missing picture: the game's initials on its colour ("Ticket to Ride" → "TR"). */
function thumbFallback(name) {
  const words = name.trim().split(/\s+/).filter((w) => !SMALL_WORDS.has(w.toLowerCase()));
  const letters = words.length >= 2 ? words[0][0] + words[1][0] : (words[0] ?? name).slice(0, 2);
  return `<div class="lib-fallback" aria-hidden="true">${esc(letters)}</div>`;
}

// A picture link that fails to load falls back to the initials tile.
document.addEventListener(
  'error',
  (e) => {
    const img = e.target;
    if (img instanceof HTMLImageElement && img.matches('.lib-img, .box-img')) img.outerHTML = thumbFallback(img.dataset.name);
  },
  true
);

/** Shrink a photo or downloaded picture to a small JPEG data URL so it fits in the data file, without the white margins
 * shop pictures often put around the box (so the box shows as it is). */
async function shrinkImage(file, max = IMAGE_MAX_PX) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const { canvas } = trimmedCanvas(bitmap, Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  bitmap.close?.();
  return canvas.toDataURL('image/jpeg', 0.82);
}

/**
 * A picture drawn on white, without the plain white (or see-through) margins around it. A row or column is margin when
 * nearly all of it is nearly white (pictures are JPEGs: a few specks don't count). Leaves pictures that are mostly white.
 */
function trimmedCanvas(source, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  const white = (x, y) => {
    const i = (y * width + x) * 4;
    return data[i] > 236 && data[i + 1] > 236 && data[i + 2] > 236;
  };
  const rowBlank = (y, from, to) => {
    let n = 0;
    for (let x = from; x <= to; x++) if (!white(x, y)) n++;
    return n <= (to - from + 1) * 0.02;
  };
  const colBlank = (x, from, to) => {
    let n = 0;
    for (let y = from; y <= to; y++) if (!white(x, y)) n++;
    return n <= (to - from + 1) * 0.02;
  };
  let top = 0, bottom = height - 1, left = 0, right = width - 1;
  while (top < bottom && rowBlank(top, 0, width - 1)) top++;
  while (bottom > top && rowBlank(bottom, 0, width - 1)) bottom--;
  while (left < right && colBlank(left, top, bottom)) left++;
  while (right > left && colBlank(right, top, bottom)) right--;
  const w = right - left + 1;
  const h = bottom - top + 1;
  if ((w === width && h === height) || w < width * 0.25 || h < height * 0.25) return { canvas, trimmed: false };
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  out.getContext('2d').drawImage(canvas, left, top, w, h, 0, 0, w, h);
  return { canvas: out, trimmed: true };
}

// A box's own colour: the colour most of its coloured pixels have (greys, near-white and near-black left out), worked
// out from its picture once a visit. Pictures on other sites can only be read if the site allows it; else none.
const boxColors = new Map(); // picture key → '#rrggbb', or null when there's no telling
function dominantColor(img) {
  const n = 48;
  const canvas = document.createElement('canvas');
  canvas.width = n;
  canvas.height = n;
  const c = canvas.getContext('2d', { willReadFrequently: true });
  c.drawImage(img, 0, 0, n, n);
  const { data } = c.getImageData(0, 0, n, n); // throws for a picture another site won't share
  const buckets = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    if (a < 128 || max < 45 || min > 225 || (max - min) / max < 0.28) continue; // see-through, black, white or grey
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    const bucket = buckets.get(key) ?? { weight: 0, r: 0, g: 0, b: 0, n: 0 };
    bucket.weight += 1 + (max - min) / 255; // brighter colours count a little more
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
    bucket.n += 1;
    buckets.set(key, bucket);
  }
  const best = [...buckets.values()].sort((x, y) => y.weight - x.weight)[0];
  if (!best || best.n < 12) return null; // hardly any colour: no telling
  const hex = (v) => Math.round(v / best.n).toString(16).padStart(2, '0');
  return `#${hex(best.r)}${hex(best.g)}${hex(best.b)}`;
}
/** The colour of a picture (a link or a data: picture), or null. */
function pictureColor(src) {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const img = new Image();
    if (!src.startsWith('data:')) img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        resolve(dominantColor(img));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}
/** Work out the box colours not known yet, and colour what's on the page as each comes in. */
let learningColors = false;
async function learnBoxColors() {
  if (learningColors) return;
  learningColors = true;
  try {
    for (const g of state.data.library) {
      if (!g.image || boxColors.has(pictureKey(g))) continue;
      const color = await pictureColor(g.image);
      boxColors.set(pictureKey(g), color);
      if (color && !personalOf(g).color) document.querySelectorAll(`[data-accent="${CSS.escape(g.id)}"]`).forEach((el) => el.style.setProperty('--accent', color));
    }
  } finally {
    learningColors = false;
  }
}

// Pictures saved before margins were trimmed: trimmed as they're shown (kept for the visit, not saved).
const trimmedPictures = new Map(); // saved picture → the same without margins, or null when there were none
const pictureSrc = (image) => trimmedPictures.get(image) || image;
// A wide box (a picture at least 1.2 times as wide as tall) goes across the top of its card, to be seen at a good size;
// square and tall ones sit beside the name. Learned as each picture loads, kept for the visit.
const pictureShapes = new Map(); // picture key → how many times as wide as tall
/** On a shelf (your page, a library's list) every box has its own shape, and about the same area: how wide one is, next to a square one. */
const widthFor = (shape = 1) => Math.sqrt(shape).toFixed(3);
const pictureKey = (g) => `${g.id}:${g.image?.length ?? 0}`;
const isWidePicture = (g) => Boolean(g.image) && pictureShapes.get(pictureKey(g)) >= 1.2;
document.addEventListener(
  'load',
  (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.classList.contains('lib-img')) return;
    if (!img.dataset.trimmed) {
      img.dataset.trimmed = '1';
      const src = img.getAttribute('src');
      if (src?.startsWith('data:')) {
        if (!trimmedPictures.has(src)) {
          try {
            const { canvas, trimmed } = trimmedCanvas(img, img.naturalWidth, img.naturalHeight);
            trimmedPictures.set(src, trimmed ? canvas.toDataURL('image/jpeg', 0.85) : null);
          } catch {
            trimmedPictures.set(src, null);
          }
        }
        const out = trimmedPictures.get(src); // (a game played often has its picture on the page many times)
        if (out) {
          img.src = out; // its shape is learned when the trimmed one loads
          return;
        }
      }
    }
    const shape = img.naturalWidth / img.naturalHeight;
    if (img.dataset.key) pictureShapes.set(img.dataset.key, shape);
    img.closest('.lib-card')?.classList.toggle('wide-pic', shape >= 1.2);
    img.closest('.shelf .lib-thumb')?.style.setProperty('--w', widthFor(shape));
  },
  true
);

/** The folded sections' headings say what's in them: "· Bohnanza", "· 3", "· 8 factions", "· 2 choices". */
function updateSectionCounts() {
  const form = $('#game-form');
  const count = (n, word) => (n ? ` · ${word ? plural(n, word) : n}` : '');
  // "· 4 factions + 9 from expansions": the game's own, and how many of all of them aren't.
  const split = (all, theirs, word) => count(all - theirs, word) + (theirs ? `${all > theirs ? ' +' : ' ·'} ${theirs} from expansions` : '');
  const { choices } = readSetup();
  const setup = setupOf({ setup: choices });
  const everyones = choices.filter((c) => c.each).length;
  const onlyTheirs = [...document.querySelectorAll('#setup-list .setup-choice[data-for-boxes] .setup-label')].map((el) => el.value.trim());
  const roles = [...rowsIn($('#role-list')).filter((li) => !onCard(li)).map((li) => ({ name: nameInRow(li), box: li.dataset.box })), ...typedFor($('#role-list')).filter((x) => !x.there && !x.team)].filter((x) => x.name);
  const family = form.elements.family.value.trim();
  const texts = {
    family: family ? ` · ${family}` : '',
    expansions: formBoxes.length + (typedBox() ? 1 : 0) ? ` · ${formBoxes.length + (typedBox() ? 1 : 0)}` : '',
    roles: split(roles.length, roles.filter((x) => x.box).length, roleWord()) + (everyones ? ` · ${plural(everyones, 'choice')} each` : ''),
    setup: split(setup.length, setup.filter((c) => onlyTheirs.includes(c.label)).length, 'choice'),
  };
  for (const el of form.querySelectorAll('.sum-count')) el.textContent = texts[el.dataset.count] ?? '';
}

/* ---------- How it's played and won, in the form ----------
   Only what applies is there (css: .teams-only, .not-coop, .coop-only); the rest stays as it was, and is saved like that. Points are a way to
   win like the others: a line on that list, with its restrictions. So is that nobody may win: then it's the game that does. The others are
   setup choices marked with `win` (see addSetupChoice). */
let formTeamSize; // what was saved for that when the form opened: it stays as it is
let formNoTurns; // the same: from when a game said it has no turn order (see notesTurns)
let formScenarios; // the same: { count, label, text }, text as it's in the form ("Missions")
const against = () => $('#game-form').elements.against.value; // 'all' (everyone for themselves), 'teams' or 'game'
const pointsRow = () => $('#way-list .points-row');
const nobodyRow = () => $('#way-list .nobody-row');
const GAME_WINS = 'The game beats you all';
const POINTS_ROW = 'points'; // its data-row
/** A line with a name that's set. */
const setLineHTML = (name, action, label) =>
  `<div class="row-line"><input value="${name}" readonly aria-label="${label}"><button type="button" class="icon-btn" data-action="${action}" aria-label="Remove ${name}">✕</button></div>`;
/** low: the fewest win; null: it isn't won on points. With the most, its panel has how many it takes to win (goalsFollow). Do they only count for
 * the teams that need so many (that's on their cards), then the line is there but not shown: points can still be in a restriction. */
function setPointsWay(low) {
  pointsRow()?.remove();
  formGoals.clear();
  goalsByCount = false;
  const apart = low === null && against() === 'teams' && teamCards().some((li) => teamGoal(li).value);
  if (low === null && !apart) return;
  const goals = low ? '' : '<p class="exp-label">Points needed to win, if there’s a number</p><div class="goals"></div>';
  $('#way-list').insertAdjacentHTML('afterbegin', `<li class="points-row has-panel" data-row="${POINTS_ROW}" ${low ? 'data-low' : ''}>${setLineHTML(POINTS_WAYS[low ? 1 : 0], 'remove-points', 'Way to win')}${rowPanelHTML(POINTS_ROW, false, goals)}</li>`);
  pointsRow().hidden = apart;
}
/** Is that line on the list: does whoever has the most win, or the fewest? */
const pointsSaid = () => Boolean(pointsRow()) && !pointsRow().hidden;
/** How many points it takes to win: one number, or one for each number of players. (One for just one team is on its card.) */
const formGoals = new Map(); // what's typed: '' or "with 3" → the number, also while it isn't there
let goalsByCount = false;
const withCount = (n) => `with ${n}`;
const goalInputs = () => [...document.querySelectorAll('#way-list .goals input')];
function goalsFollow() {
  const box = pointsRow()?.querySelector('.goals');
  if (!box) return;
  for (const x of goalInputs()) formGoals.set(x.dataset.goal, x.value);
  const counts = goalCounts();
  const way = goalsByCount ? 'count' : '';
  const field = ({ row, name }) =>
    `<label>${name ? `<span>${esc(name)}</span>` : ''}<input type="number" data-goal="${row}" min="1" step="any" inputmode="decimal" aria-label="Points needed to win${name ? `: ${esc(name)}` : ''}"></label>`;
  const rows = { count: counts.map(({ n, name }) => ({ row: withCount(n), name })), '': [{ row: '', name: '' }] }[way];
  const other = !way && counts.length < 2 ? '' : `<button type="button" class="link-btn" data-action="goals-by-count">${way ? 'The same however many play?' : 'Depends on how many play?'}</button>`;
  const html = rows.map(field).join('') + other;
  if (box.dataset.shown !== html) {
    box.innerHTML = box.dataset.shown = html;
    box.dataset.for = way;
    for (const x of goalInputs()) x.value = formGoals.get(x.dataset.goal) ?? '';
  }
  // Left empty, it's the same as with fewer players: that number is in the box, in grey.
  if (way === 'count') goalInputs().reduce((before, x) => (x.placeholder = before, x.value || before), '');
}
/** For how many the game in the form is, with its expansions: [2, 4]; [2, Infinity] when it doesn't say. */
const formSeats = () => [Number($('#game-form').elements.minPlayers.value) || 2, seats(Number($('#game-form').elements.maxPlayers.value), formBoxes)];
/** The numbers of players to ask something for: what the game and its expansions are for, and those that have a number already (typed). Ten will
 * do: the last is for more as well. */
function askedCounts([min, most], typed) {
  const last = Math.min(most === Infinity ? 4 : most, min + 9);
  const counts = [...new Set([...Array.from({ length: Math.max(1, last - min + 1) }, (_, i) => min + i), ...typed])].sort((a, b) => a - b);
  return counts.map((n, i) => ({ n, more: most > n && i === counts.length - 1 }));
}
const goalCounts = () =>
  askedCounts(
    formSeats(),
    [...formGoals].filter(([row, points]) => row.startsWith('with ') && (points || document.activeElement?.dataset.goal === row)).map(([row]) => Number(row.slice(5)))
  ).map(({ n, more }) => ({ n, name: more ? `${n}+ players` : plural(n, 'player') }));
/** What's typed for each number of players, [[2, 40], [3, 35], …], as it's saved (see numberWith): what's the same as with fewer says nothing, and
 * when that leaves one for all of them it's just that number. first: the first it's asked for. */
function countsToSave(typed, first) {
  const steps = typed.filter(([, x], i) => x !== typed[i - 1]?.[1]);
  return steps.length === 1 && steps[0][0] === first ? steps[0][1] : Object.fromEntries(steps);
}
/** One number, or one for each number of players: what's there goes along, as the first. */
function switchGoals() {
  const [from, to] = [goalInputs().find((x) => x.value)?.value, goalsByCount ? '' : withCount(goalCounts()[0].n)];
  goalsFollow(); // what's typed is kept
  goalsByCount = !goalsByCount;
  if (from || !to) formGoals.set(to, from ?? '');
  goalsFollow();
  (goalInputs().find((x) => !x.value) ?? goalInputs()[0]).focus();
}
/** Those filled in there, as goalsOf has them. */
function typedGoals() {
  const typed = goalInputs().map((x) => [x.dataset.goal, Number(x.value)]).filter(([, points]) => points > 0);
  if (pointsRow()?.querySelector('.goals')?.dataset.for !== 'count') return typed.map(([, points]) => ({ points }));
  const players = (row) => Number(row.slice(5));
  return typed.length ? [{ points: countsToSave(typed.map(([row, points]) => [players(row), points]), players(goalInputs()[0].dataset.goal)) }] : [];
}
/** And on the teams' cards. */
const teamGoals = () =>
  against() === 'teams' && goalsAsked() ? teamCards().map((li) => ({ points: Number(teamGoal(li).value), team: nameInRow(li) })).filter((x) => x.points > 0 && x.team) : [];
/** Does every team with a name have its own? */
const everyTeamsOwn = () => teamGoals().length > 1 && teamGoals().length === teamCards().filter(nameInRow).length;
/** Is there a number that wins it? Not where the fewest points do. */
const goalsAsked = () => Boolean(pointsRow()) && !('low' in pointsRow().dataset);
const goalEntry = ({ points, team }) => ({ label: 'Points to win', options: [POINTS_WAYS[0], ...(team ? [team] : [])], goal: points, of: [POINTS_WAYS[0], ...(team ? [OF_TEAMS] : [])] });
/** The game can beat everyone (canLose): the last line. */
function setNobodyWay(on) {
  nobodyRow()?.remove();
  if (on) $('#way-list > .add-row').insertAdjacentHTML('beforebegin', `<li class="nobody-row">${setLineHTML(GAME_WINS, 'remove-nobody', 'How it can end')}</li>`);
}
/** What you pick for a way to win is another player, whose place you share: a line on its list. */
const joinsRow = (div) => div.querySelector('.joins-row');
function setJoins(div) {
  if (!joinsRow(div)) div.querySelector('.setup-options').insertAdjacentHTML('afterbegin', `<li class="joins-row">${setLineHTML('Joins another player', 'remove-joins', 'What they do')}</li>`);
}
function howFollow() {
  const [teams, points, nobody] = [against() === 'teams', pointsSaid(), Boolean(nobodyRow())];
  for (const el of document.querySelectorAll('#way-taps button')) el.hidden = el.dataset.action === 'way-points' ? points : nobody;
  $('#way-taps').hidden = points && nobody;
  for (const div of document.querySelectorAll('.way-choice')) div.querySelector('.taps').hidden = teams || Boolean(joinsRow(div)) || optionsOf(div).length > 0;
  $('#way-new').placeholder = points ? 'E.g. Dominance' : 'Or another way: its name';
  goalsFollow();
}
$('#game-form').addEventListener('change', (e) => {
  if (e.target.name === 'against') formTouched();
  const { scenarioCount } = e.currentTarget.elements;
  if (e.target.value === 'scenarios' && e.target.name === 'coopEnds' && !scenarioCount.value) scenarioCount.focus();
});
// How many are in a team; the same for all of them without a name. (Before the form's own: see formTouched.)
$('#team-list').addEventListener('input', ({ target }) => {
  if (target.dataset.size == null) return;
  for (const li of teamsAlike() ? teamCards() : [target.closest('.team-card')]) li.sizes.set(target.dataset.size, target.value);
});
// Tapping one of those leaves the field beside them as it is: what's empty closes when you leave it, and they'd be gone before the tap is over.
$('#way-list').addEventListener('mousedown', (e) => e.target.closest('.taps button') && e.preventDefault());

const formTouched = () => {
  howFollow();
  rolesFollow();
  boxesFollowLists();
  updateSectionCounts();
  updateVoteNote();
};
$('#game-form').addEventListener('input', formTouched);
$('#game-form').addEventListener('click', () => setTimeout(formTouched)); // after adding or removing from a list
// Roles, setup, family and expansions: + opens them, and with nothing there yet you're straight away adding the first.
const ADD_FIRST = {
  'roles-section': () => !readList(editorFor('role')).names.length && openAdd($('#role-new')),
  'setup-section': () => !$('#setup-list .setup-choice') && addSetupChoice().querySelector('.setup-label'),
  'family-section': () => !$('#game-form').elements.family.value && $('#game-form').elements.family,
  'exp-section': () => !formBoxes.length && openAdd($('#exp-new')),
};
document.querySelectorAll('.plus-section > summary').forEach((el) =>
  el.addEventListener('click', (e) => {
    e.preventDefault(); // opened here, not a moment later: a phone only brings up its keyboard within the tap
    const section = el.parentElement;
    section.open = !section.open;
    if (section.open) (ADD_FIRST[section.id]?.() || null)?.focus();
  })
);

/* ---------- A game's colour: from its box, or picked ---------- */
let formColor = ''; // the colour picked in the form; '' = from the box (or a set colour, without a picture)
/** home: where it's asked, on your copy or for a card game on the game itself. id: the game's (its set colour goes by that). */
function renderColorOptions(home, id) {
  const custom = formColor && !GAME_COLORS.includes(formColor);
  const option = (value, color, label) =>
    `<label class="color-opt${value === '' ? ' color-auto' : ''}" title="${esc(label)}"><input type="radio" name="game-color" value="${value}" ${formColor === value ? 'checked' : ''}><span class="color-swatch" style="--c:${color}"></span>${
      value === '' ? `<span class="color-label">${esc(label)}</span>` : ''
    }</label>`;
  $('#color-options').innerHTML = `${option('', hashColor(id ?? 'new', GAME_COLORS), 'Set colour')}${GAME_COLORS.map((c) => option(c, c, c)).join('')}
    <label class="color-opt color-custom${custom ? ' is-picked' : ''}" title="Any colour"><span class="color-swatch"${custom ? ` style="--c:${esc(formColor)}"` : ''}></span><input type="color" id="color-custom" value="${custom ? esc(formColor) : '#888888'}" aria-label="Any colour"></label>`;
  $(home).append($('#color-field'));
  showBoxColor();
}
/** The first option: the box's own colour, worked out from the picture in the form (or the set colour, without one). */
let boxColorAsked = 0;
async function showBoxColor() {
  const src = copyPictures.game?.image ?? '';
  const asked = ++boxColorAsked;
  const color = src ? await pictureColor(src) : null;
  if (asked !== boxColorAsked) return; // the picture changed meanwhile
  const auto = $('#color-options .color-auto');
  if (!auto) return;
  if (color) auto.querySelector('.color-swatch').style.setProperty('--c', color);
  auto.querySelector('.color-label').textContent = color ? 'From the box' : src ? 'Set colour (can’t read this picture)' : 'Set colour';
  auto.title = auto.querySelector('.color-label').textContent;
}
$('#color-options').addEventListener('change', (e) => {
  if (e.target.name !== 'game-color') return;
  formColor = e.target.value;
  $('#color-options .color-custom').classList.remove('is-picked');
});
// Any colour: the rainbow opens the colour picker; what's picked shows in its place.
$('#color-options').addEventListener('input', (e) => {
  if (e.target.id !== 'color-custom') return;
  formColor = e.target.value;
  $('#color-options').querySelectorAll('input[name="game-color"]').forEach((el) => (el.checked = false));
  const any = $('#color-options .color-custom');
  any.classList.add('is-picked');
  any.querySelector('.color-swatch').style.setProperty('--c', formColor);
});

/* ---------- Your pictures, on your copy's page: of its box, and of what players pick ----------
   What one is of is as in the database (pictureKeys): 'game', 'box:<id>' or 'name:Thief'. Each is something to tap; what you can do with
   it then is right under it (#picture-options, which goes there). What an expansion brings is on that one's page. */
let copyPictures = {}; // { 'name:Thief': { image, credit } }
let pictureFor = null; // the one you tapped
const isBoxPicture = (what) => what === $('#image-preview').dataset.what; // that of the box the page is about: big, at the top
const pictureButton = (what) => $(`#copy-form [data-action="picture-options"][data-what="${CSS.escape(what)}"]`);
/** What you can do with a picture (find, take, upload, paste or remove one): there once you tap it, until there's another. null: folded away. */
function showPictureOptions(what) {
  const options = $('#picture-options');
  const was = pictureFor && pictureButton(pictureFor);
  const wasIn = options.contains(document.activeElement);
  closePictureSearch();
  was?.setAttribute('aria-expanded', false);
  pictureFor = what;
  options.hidden = !what;
  if (!what) {
    $('#picture-home').append(options);
    if (wasIn) was?.focus({ preventScroll: true });
    return;
  }
  const button = pictureButton(what);
  const picture = copyPictures[what];
  button.setAttribute('aria-expanded', true);
  if (isBoxPicture(what)) $('#picture-home').append(options);
  else button.after(options);
  $('#image-url').value = picture && !picture.image.startsWith('data:') ? picture.image : '';
  const copy = copiesOf(sharedGame(copyFor.id), copyFor.box).find((c) => c.includes(myPerson())) ?? [];
  const seenBy = `Only ${joinNames(['you', ...copy.filter((id) => id !== myPerson()).map(playerName)])} see it`;
  $('#image-credit').textContent = [dbRows() && seenBy, picture?.credit].filter(Boolean).join(' · ');
  $('[data-action="clear-image"]').hidden = !picture;
}
/** Another picture of something, or none. What you could do with it folds away, unless it can't be shown. */
function setPicture(what, image, credit = '') {
  if (image) copyPictures[what] = { image, ...(credit && { credit }) };
  else delete copyPictures[what];
  const done = () => pictureFor === what && showPictureOptions(null);
  if (isBoxPicture(what)) {
    drawBoxPicture(done);
    return showBoxColor();
  }
  const name = pictureButton(what).lastElementChild.textContent;
  const focused = pictureFor === what;
  done();
  pictureButton(what).outerHTML = pictureTileHTML([what, name]);
  if (focused) pictureButton(what).focus({ preventScroll: true });
  countPictures();
}
/** The picture of the box (the game's, or the expansion's), big. done: once it's there (or there's none). */
function drawBoxPicture(done = () => {}) {
  const box = $('#image-preview');
  const src = copyPictures[box.dataset.what]?.image;
  // Without white margins, if trimmed.
  box.innerHTML = src ? `<img src="${esc(pictureSrc(src))}" alt="">` : '<span class="plus"></span><span>Add a picture</span>';
  box.setAttribute('aria-label', src ? 'Change the picture' : 'Add a picture');
  box.classList.remove('is-wide');
  const img = box.querySelector('img');
  if (!img) return done();
  img.onerror = () => (box.innerHTML = '<span>Couldn’t load that picture</span>'); // what you can do about it stays
  img.onload = () => {
    box.classList.toggle('is-wide', img.naturalWidth >= img.naturalHeight * 1.2); // a wide box: bigger
    done();
  };
}
/** What else you can have a picture of: of an expansion, what it brings (factions, what players pick: characters, captains); of the game, what
 * comes with itself, and anything else there's a picture of already without having what it comes with. By what they are: [[title, [[what, name]]]]. */
function picturable(game) {
  const { box } = copyFor;
  const there = new Set(); // (the Thief is a character and a captain: once)
  const names = (title, all, from) => [
    many(title),
    all
      .map((name) => [pictureKeys.name(name), name])
      .filter(([what, name]) => {
        const boxes = from(name);
        const here = box ? boxes.some((b) => b.id === box) : !boxes.length || (what in copyPictures && !boxes.some((b) => ownBoxes.has(b.id)));
        return here && !there.has(what) && there.add(what);
      }),
  ];
  return [
    names(game.roleLabel || 'Faction', rolesOf(game), (x) => roleBoxes(game, x)),
    ...playerPicks(game).map((c) => names(c.label, c.options, (x) => optionBoxes(game, c.label, x))),
  ].filter(([, list]) => list.length);
}
const pictureTileHTML = ([what, name]) => {
  const picture = copyPictures[what];
  return `<button type="button" class="tile${picture ? '' : ' none'}" data-action="picture-options" data-what="${esc(what)}" aria-expanded="false" aria-controls="picture-options" aria-label="${picture ? 'Change' : 'Add'} the picture of ${esc(name)}">${
    picture ? picHTML(picture, name) : '<span class="pic"></span>'
  }<span>${esc(name)}</span></button>`;
};
function renderPictureTiles() {
  if (pictureFor && !isBoxPicture(pictureFor)) showPictureOptions(null);
  const groups = picturable(sharedGame(copyFor.id));
  $('#copy-pictures').hidden = !groups.length;
  $('#pictures-what').textContent = `of ${joinNames(groups.map(([title]) => title.toLowerCase()))}`;
  $('#picture-tiles').innerHTML = groups.map(([title, list]) => `<p class="exp-label">${esc(title)}</p><div class="tiles">${list.map(pictureTileHTML).join('')}</div>`).join('');
  countPictures();
}
function countPictures() {
  const n = document.querySelectorAll('#picture-tiles .tile:not(.none)').length;
  $('#pictures-count').textContent = n ? ` · ${n}` : '';
}

/* ---------- Finding a picture ---------- */
function closePictureSearch() {
  pictureSearch?.abort();
  pictureResults = [];
  $('#picture-search').hidden = true;
  $('#picture-results').innerHTML = '';
  $('#picture-status').textContent = '';
}

function openPictureSearch() {
  const name = [gameName(copyFor.id), !isBoxPicture(pictureFor) ? pictureButton(pictureFor).lastElementChild.textContent : copyFor.box && $('#copy-name').textContent].filter(Boolean).join(' ');
  $('#picture-search').hidden = false;
  $('#picture-query').value = name;
  runPictureSearch(name);
}

async function runPictureSearch(rawQuery) {
  const query = rawQuery.trim();
  if (!query) return;
  pictureSearch?.abort();
  const controller = (pictureSearch = new AbortController());
  const status = $('#picture-status');
  const grid = $('#picture-results');
  status.textContent = `Looking for “${query}”…`;
  grid.innerHTML = '';
  try {
    pictureResults = await findPictures(query, controller.signal);
  } catch (err) {
    pictureResults = [];
    if (!controller.signal.aborted) status.textContent = err.message;
    return;
  }
  if (controller.signal.aborted) return;
  status.textContent = pictureResults.length ? 'Free photos. Tap one to use it.' : `No free photos of “${query}”. Take one yourself?`;
  grid.innerHTML = `<div class="ps-grid">${pictureResults
    .map(
      (p, i) => `<button type="button" class="ps-item" data-action="choose-picture" data-index="${i}" title="${esc(p.credit)}" aria-label="Use ${esc(p.title)}: ${esc(p.credit)}">
        <img src="${esc(p.url)}" alt=""><span>${esc(p.title)}</span>
      </button>`
    )
    .join('')}</div>`;
}

async function choosePicture(button) {
  const picture = pictureResults[Number(button.dataset.index)];
  const what = pictureFor;
  if (!picture) return;
  document.querySelectorAll('.ps-item').forEach((b) => b.classList.toggle('chosen', b === button));
  button.classList.add('loading');
  try {
    // Keep our own small copy, so the picture can't disappear from the site later.
    setPicture(what, await smallPicture(what, await downloadPicture(picture.url)), picture.credit);
  } catch {
    setPicture(what, picture.url, picture.credit); // couldn't copy it: link to it
  } finally {
    button.classList.remove('loading');
  }
}

/** As big as it's shown: of the game's box, an expansion, or a faction or character. */
const smallPicture = (what, file) => shrinkImage(file, { game: IMAGE_MAX_PX, box: BOX_MAX_PX, name: PIC_MAX_PX }[what.split(':')[0]]);
async function useImageFile(file, what = pictureFor) {
  try {
    setPicture(what, await smallPicture(what, file));
    return true;
  } catch {
    toast('Couldn’t read that picture. Try a JPG or PNG.', 'error');
    return false;
  }
}

/** Paste a picture copied from anywhere (e.g. long-press → Copy in a web image search). */
async function pastePicture(what = pictureFor) {
  if (!navigator.clipboard?.read) {
    toast('This browser can’t paste pictures from a button. Long-press the link box and choose Paste.', 'error');
    return;
  }
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (type) return void (await useImageFile(await item.getType(type), what));
    }
    for (const item of items) {
      if (!item.types.includes('text/plain')) continue;
      const text = (await (await item.getType('text/plain')).text()).trim();
      if (/^https?:\/\//.test(text)) return setPicture(what, text);
    }
    toast('There’s no picture on the clipboard. Long-press a picture and choose Copy first.', 'error');
  } catch {
    toast('Pasting was blocked. Long-press the link box and choose Paste instead.', 'error');
  }
}

/* ---------- Name lists in the form: player roles, setup options ---------- */
const NAME_LISTS = {
  role: { list: '#role-list', input: '#role-new', what: 'role' },
  team: { list: '#team-list', what: 'team' }, // (see addTeam)
  way: { list: '#way-list', input: '#way-new', what: 'way to win' },
};
const editorFor = (kind) => ({ list: $(NAME_LISTS[kind].list), input: NAME_LISTS[kind].input && $(NAME_LISTS[kind].input), what: NAME_LISTS[kind].what });

/** The list and its "add" box, for any button or box inside an editor. */
function editorOf(el) {
  const { box, team } = el.closest('.add-row')?.dataset ?? {};
  if (team) {
    const input = el.closest('.add-row').querySelector('.list-new');
    return { ...editorFor(input.dataset.list), input, team }; // on that team's card
  }
  if (box) return { ...editorOf(el.closest('.by-box').previousElementSibling), input: el.closest('.add-row').querySelector('.list-new'), box }; // under that expansion's name
  if (el.dataset.list || el.id === 'role-list') return editorFor(el.dataset.list ?? 'role');
  const choice = el.closest('.setup-choice');
  return { list: choice.querySelector('.setup-options'), input: choice.querySelector('.setup-new'), what: 'option' };
}

/* What a row comes with is its data-box: the id of the expansion, or of each one, with spaces between them, when any of them will do; ''
   when it's the game's own. It's under their names (groupRows), and on each of the expansions themselves (addsHTML). */
const idsOf = (boxes) => boxes.map((b) => b.id).join(' ');
const inBox = (key, id) => (key ?? '').split(' ').includes(id);
/** With more than one, they're in the order of the list, so the same ones read the same. */
function boxesInOrder() {
  for (const li of document.querySelectorAll('#game-form li[data-box*=" "]')) li.dataset.box = idsOf(formBoxes.filter((b) => inBox(li.dataset.box, b.id)));
}
/** "Underworld or Landmarks". */
const boxNames = (key) => formBoxes.filter((b) => inBox(key, b.id)).map((b) => b.name).join(' or ');
/** It comes with this expansion (or these) as well; what a role picks comes along with it. The game's own until now: it's that one's. */
function comesWith(li, box) {
  const was = li.dataset.box;
  for (const x of [li, ...(was ? li.querySelectorAll('li[data-row]') : [])]) if (x.dataset.box === was) x.dataset.box = [...new Set([...was.split(' '), ...box.split(' ')])].filter(Boolean).join(' ');
  if (was !== li.dataset.box && was) toast(`${nameInRow(li)} comes with ${boxNames(li.dataset.box)} now.`);
}
/** Taken off an expansion: it's gone, unless it comes with another one. */
function takeOff(li, id) {
  const was = li.dataset.box;
  const rest = was.split(' ').filter((x) => x !== id).join(' ');
  if (!rest) return removeRow(li);
  for (const x of [li, ...li.querySelectorAll('li[data-row]')]) if (x.dataset.box === was) x.dataset.box = rest;
}
let rowCount = 0;
function addListRow(editor, name, original = '', box = '') {
  const li = document.createElement('li');
  li.dataset.box = box;
  li.dataset.row = String(++rowCount);
  const line = `<input value="${esc(name)}" data-original="${esc(original)}" maxlength="60" autocomplete="off" aria-label="${editor.what} name">
    <button type="button" class="icon-btn" data-action="remove-list-item" aria-label="Remove ${esc(name)}">✕</button>`;
  li.className = 'has-panel';
  li.innerHTML = `<div class="row-line">${rowPicHTML(editor.list, original, name)}${line}</div>${rowPanelHTML(li.dataset.row, editor.list.id === 'role-list')}`;
  placeRow(editor.list, li);
  return li;
}
/** On a list, after the others and before the place to add one. */
const placeRow = (list, li) => list.insertBefore(li, list.querySelector(':scope > :is(.nobody-row, .add-row, .team-come, .team-new)'));
/** "+ Add a faction" is in the first free place on its list, and in the one under each expansion's name: there it's for that one. Tapped,
 * there's a field to type in there instead, for as long as you're adding. */
function openAdd(input) {
  input.parentElement.hidden = false;
  const first = input.parentElement.querySelector('.taps [data-action="way-points"]:not([hidden])') ?? input; // (points to tap, most of the time: no keyboard over them)
  first.focus();
  return first;
}
const closeAdd = (input) => (input.parentElement.hidden = true);
const addText = (what) => `+ Add ${/^[aeiou]/i.test(what) ? 'an' : 'a'} ${what}`;
/** What goes on a list: a faction, a map; an option, when that doesn't say (another way to win, with nothing to choose). div: the card of a
 * setup choice, or none for the roles. */
const addWord = (div, list) => (list?.id === 'way-list' ? 'way to win' : !div ? roleWord() : ((!div.win || optionsOf(div).length) && oneOf(div.querySelector('.setup-label').value.trim())) || 'option');
/** The place to add one under the name of an expansion, { box }, or a team, { team: its row }: like the list's own. */
function addRowFor(list, where) {
  const li = list.querySelector(':scope > .add-row').cloneNode(true);
  const input = li.querySelector('.list-new');
  Object.assign(li.dataset, where);
  input.removeAttribute('id');
  if (where.team) input.placeholder = '';
  input.classList.remove('setup-new');
  li.querySelector('.taps')?.remove();
  input.value = '';
  closeAdd(input);
  return li;
}
/** The buttons say what they add, by what the list is called now. */
function addsFollow() {
  for (const list of [...formLists(), $('#way-list')]) {
    const what = addWord(list.closest('.setup-choice'), list);
    for (const li of addRowsOf(list)) {
      const tile = li.querySelector('.add-tile');
      if (tile.textContent !== addText(what)) tile.textContent = addText(what);
      const from = boxNames(li.dataset.box);
      const whose = li.dataset.team ? `for ${teamTitle(rowOf(li.dataset.team))}` : from && `from ${from}`;
      if (!whose) continue;
      tile.setAttribute('aria-label', `${addText(what)} ${whose}`);
      li.querySelector('.list-new').setAttribute('aria-label', `New ${what} ${whose}`);
    }
  }
}
const formLists = () => [$('#role-list'), ...document.querySelectorAll('#game-form .setup-options')];
/** The roles and the ways to win for one team are on its card, in a list of its own there. */
const onCards = (list, what) => (['role-list', 'way-list'].includes(list.id) ? [...document.querySelectorAll(`#team-list [data-part="${list.id}"] > .exp-list > ${what}`)] : []);
const onCard = (li) => Boolean(li.closest('#team-list'));
const addRowsOf = (list) => [...list.parentElement.querySelectorAll(':scope > .exp-list > .add-row, :scope > .by-box > .exp-list > .add-row'), ...onCards(list, '.add-row')];
/** Typed to go on a list, but "Add" not tapped yet: that counts as well. box: the expansion it comes with, if any; team: the one it's for.
 * there: it's on the list already, and comes with that one too. */
function typedFor(list) {
  const kind = list.closest('.setup-choice')?.querySelector('.setup-label').value.trim();
  const here = [...addRowsOf(list)].map((li) => ({ name: li.querySelector('.list-new').value.trim(), box: li.dataset.box ?? homeOf(list), team: li.dataset.team }));
  const there = kind === '' || ['team-list', 'way-list'].includes(list.id) ? [] : [...document.querySelectorAll(`#box-list .box-new[data-kind="${CSS.escape(kind ?? '')}"]`)]; // on the expansions themselves
  const typed = [...here, ...there.map((el) => ({ name: el.value.trim(), box: el.closest('.box-item').dataset.box }))].filter((x) => x.name);
  return typed.map((x) => {
    const li = x.box && rowsIn(list).find((row) => sameName(nameInRow(row), x.name));
    return li && !inBox(li.dataset.box, x.box) ? { ...x, name: nameInRow(li), there: true } : x;
  });
}

/** The rows of a list, in the order they're saved: the game's own, those from expansions under it (groupRows), and those on a team's card. */
const rowsIn = (list) => [...list.parentElement.querySelectorAll(':scope > .exp-list > li[data-row], :scope > .by-box > .exp-list > li[data-row]'), ...onCards(list, 'li[data-row]')].sort((a, b) => rowNumber(a) - rowNumber(b));
const rowNumber = (li) => Number(/\d+$/.exec(li.dataset.row) ?? 0); // (points come first)
const optionsOf = (choice) => rowsIn(choice.querySelector('.setup-options'));
/** The expansion a list itself comes with: what the Knaves pick is Homeland's, like they are. '' for the game's own. */
function homeOf(list) {
  const who = list.closest('.role-choice')?.querySelector('.choice-for').value;
  return (who && rowOf(who)?.dataset.box) || '';
}
/** Taken off a list. What a role picks isn't gone with it: that asks who picks it now. */
function removeRow(li) {
  for (const part of li.querySelectorAll('.team-part')) for (const row of part.querySelectorAll(':scope > .exp-list > li[data-row]')) placeRow($(`#${part.dataset.part}`), row); // a team's are for any, then
  $('#role-picks').append(...li.querySelectorAll('.role-choice'));
  li.remove();
}
/** What an expansion's things go under, on a list and in one to choose from: its name, or "Underworld or Landmarks" when they come with
 * either; a deck is one itself, so those are together under Decks. */
function boxHeading(key) {
  const names = formBoxes.filter((b) => inBox(key, b.id)).map((b) => (isDeck(b) ? b.type : b.name));
  return [...new Set(names)].join(' or ') || $('#game-form').elements.name.value.trim() || 'The game itself';
}
/* The teams: a card each, two as soon as it's played in teams. Without a name they're A and B, and any number of them when you record a game. On
   a card is what's for that team: its roles, its ways to win, the points it needs and its restrictions; what's for every team is on the
   lists. A role or a way to win is a team's when it requires it. That's a restriction like any other (so that's what's saved), only shown
   another way: chosen on its line, it goes to that card, and one that requires either of two teams has those as lines. */
const teamCards = () => rowsIn($('#team-list'));
/** Without names they're all alike. */
const teamsAlike = () => teamCards().every((li) => !nameInRow(li));
const teamGoal = (li) => li.querySelector('.team-goal input');
/** What it's called, or "Team A". */
const teamTitle = (li) => nameInRow(li) || `Team ${TEAMS[teamCards().indexOf(li)]}`;
function addTeam(name = '') {
  const li = document.createElement('li');
  const row = (li.dataset.row = String(++rowCount));
  li.className = 'team-card';
  li.sizes = new Map(!name && teamsAlike() ? teamCards()[0]?.sizes : []); // (see sizesFollow)
  li.innerHTML = `<div class="row-line"><input class="team-name" value="${esc(name)}" data-original="${esc(name)}" maxlength="30" autocomplete="off" aria-label="Team name"><button type="button" class="icon-btn" data-action="remove-list-item">✕</button></div>
    <div class="team-players"><div class="team-size"></div><button type="button" class="link-btn size-more" data-action="sizes-by-count" hidden></button></div>
    <div class="team-part" data-part="way-list"><p class="exp-label">Ways to win</p><ul class="exp-list"><li class="team-goal" hidden><label><span>Points needed</span><input type="number" min="1" step="any" inputmode="decimal"></label><button type="button" class="icon-btn" data-action="remove-team-goal">✕</button></li></ul></div>
    <div class="team-part board-only" data-part="role-list"><input class="exp-label role-called" maxlength="30" autocomplete="off" placeholder="Faction" aria-label="What roles are called"><ul class="exp-list"></ul></div>
    <div class="panel-lines" data-of="${row}"></div>
    <div class="team-adds"><button type="button" class="link-btn board-only" data-action="team-add" data-part="role-list"></button><button type="button" class="link-btn" data-action="team-add" data-part="way-list">+ way to win</button><button type="button" class="link-btn" data-action="team-goal">+ points needed</button>${restrictLinkHTML(row)}</div>`;
  for (const part of li.querySelectorAll('.team-part')) part.querySelector('.exp-list').append(addRowFor($(`#${part.dataset.part}`), { team: row }));
  placeRow($('#team-list'), li);
  return li;
}
function loadTeams(names) {
  for (const li of teamCards()) li.remove();
  names.forEach((name) => addTeam(name));
  while (teamCards().length < 2) addTeam();
}
/* How many players are in each team: nothing typed is any number. Teams without a name are alike, so a number on one is on all of them, and that says
   how many teams there are: a third one with 6 players, in pairs. Teams with a name have their own, and the one that says nothing gets the others
   (see splitOf): that's in the box, in grey. For each number of players, if it depends on that (sizesByCount), for all teams at once.
   What's typed is kept with the card: li.sizes, '' or the number of players → the number. */
let sizesByCount = false;
const sizesOn = (li) => (teamsAlike() ? teamCards()[0] : li).sizes;
/** What's typed on a card, now that it does or doesn't depend on how many play: [[2, 1], [3, 2]], or [['', 2]]. */
const sizesTyped = (li) => [...sizesOn(li)].filter(([n, x]) => Boolean(n) === sizesByCount && Number(x) > 0).map(([n, x]) => [n && Number(n), Math.round(Number(x))]).sort(([a], [b]) => a - b);
/** As sizesOf has them, with a team's row for its name. */
const typedSizes = () =>
  (teamsAlike() ? teamCards().slice(0, 1) : teamCards()).map((li) => ({ li, typed: sizesTyped(li) })).filter((x) => x.typed.length)
    .map(({ li, typed }) => ({ size: sizesByCount ? Object.fromEntries(typed) : typed[0][1], ...(!teamsAlike() && { team: li.dataset.row }) }));
/** From how many players a team is there, by its restrictions. */
const teamFrom = (li, lines = restrictionLines()) => Math.max(2, ...lines.filter((x) => x.kind === 'from' && x.two[0]?.row === li.dataset.row).map((x) => x.players));
/** The numbers of players the game is for, each with how many are in each team then (splitOf). Doesn't it say how many can play, then as many as make a third team. */
function formSplits(lines) {
  const sizes = typedSizes();
  const [min, most] = formSeats();
  const from = new Map(teamCards().map((li) => [li.dataset.row, teamFrom(li, lines)]));
  const last = most === Infinity ? Math.max(4, 3 * (sizesByCount ? 0 : sizes[0]?.size ?? 0)) : most;
  const all = Array.from({ length: Math.max(0, last - Math.max(2, min) + 1) }, (_, i) => Math.max(2, min) + i);
  return new Map(all.map((n) => [n, splitOf(sizes, teamsAlike() ? null : [...from.keys()].filter((row) => from.get(row) <= n), n)]));
}
function sizesFollow(lines = restrictionLines()) {
  const [min, most] = formSeats();
  const cards = teamCards();
  const alike = teamsAlike();
  const splits = formSplits(lines);
  const typing = document.activeElement?.dataset.size;
  const counts = askedCounts([Math.max(2, min), most], [...new Set([...cards.flatMap((li) => (sizesByCount ? sizesTyped(li).map(([n]) => n) : [])), ...(typing ? [Number(typing)] : [])])]);
  const canDiffer = sizesByCount || (counts.length > 1 && cards.some((li) => sizesTyped(li).length));
  cards.forEach((li, i) => {
    const box = li.querySelector('.team-size');
    const field = (n, name = '') => `<label>${name && `<small>${name}</small>`}<input type="number" data-size="${n}" min="1" step="1" inputmode="numeric" aria-label="Players in ${esc(teamTitle(li))}${name && ` ${name}`}"></label>`;
    const from = teamFrom(li, lines);
    const html = `<span>Players</span>${sizesByCount ? counts.filter(({ n }) => n >= from).map(({ n, more }) => field(n, `with ${n}${more ? '+' : ''}`)).join('') : field('')}`;
    if (box.dataset.shown !== html) box.innerHTML = box.dataset.shown = html;
    const mine = sizesByCount ? Object.fromEntries(sizesTyped(li)) : undefined;
    const left = (n) => splits.get(n)?.[alike ? 'A' : li.dataset.row];
    for (const x of box.querySelectorAll('input')) {
      if (x !== document.activeElement) x.value = sizesOn(li).get(x.dataset.size) ?? '';
      x.placeholder = sizesByCount ? numberWith(mine, Number(x.dataset.size)) ?? left(Number(x.dataset.size)) ?? 'any' : rangeText([...splits.keys()].map(left).filter(Boolean), most);
    }
    const more = li.querySelector('.size-more');
    more.hidden = !canDiffer; // (it's for all teams: on each card, so they stay alike)
    more.textContent = sizesByCount ? 'one number' : 'by player count';
    more.title = sizesByCount ? 'The same however many play' : 'Another number when more play';
    // A third team without a name is there when enough play.
    const when = alike && i > 1 ? teamWhen(splits, i, most) : '';
    if (when) box.dataset.when = `${when} players`;
    else delete box.dataset.when;
  });
  // And those that come by themselves: "Team C from 6 players, D with 8".
  const come = alike ? [...TEAMS].map((l, i) => [l, i >= cards.length && teamWhen(splits, i, most)]).filter(([, when]) => when) : [];
  const html = come.map(([l, when], i) => `<b>${i ? '' : 'Team '}${l}</b> ${i ? when : `${when} players`}`).join(', ');
  let li = $('#team-list > .team-come');
  if (!html) return li?.remove();
  if (!li) placeRow($('#team-list'), (li = Object.assign(document.createElement('li'), { className: 'team-come' })));
  if (li.innerHTML !== html) li.innerHTML = html;
}
/** "2", "1–3", "2+": what it can be; "any" when there's nothing to go by. */
function rangeText(numbers, most) {
  const [low, high] = [Math.min(...numbers), Math.max(...numbers)];
  return !numbers.length ? 'any' : most === Infinity ? `${low}+` : low === high ? String(low) : `${low}–${high}`;
}
/** With how many players there's a team more than this many: "from 6", "with 6" when that's all it's for, or ''. */
function teamWhen(splits, many, most) {
  const n = [...splits.keys()].find((x) => Object.keys(splits.get(x) ?? {}).length > many);
  return !n ? '' : n === most ? `with ${n}` : `from ${n}`;
}
/** One number for a team, or one for each number of players: what's there goes along, as the first. */
function switchSizes(card) {
  const cards = teamCards();
  const first = new Map(cards.map((li) => [li, String(Math.max(formSeats()[0], teamFrom(li)))]));
  const typed = cards.map((li) => [li, sizesTyped(li)[0]?.[1]]);
  sizesByCount = !sizesByCount;
  for (const [li, x] of typed) if (x) li.sizes.set(sizesByCount ? first.get(li) : '', String(x));
  sizesFollow();
  const inputs = [...card.querySelectorAll('.team-size input')];
  (inputs.find((x) => !x.value) ?? inputs[0]).focus();
}
/** As they're saved. */
const sizeEntries = () =>
  against() !== 'teams' ? [] : typedSizes().filter((x) => !x.team || nameInRow(rowOf(x.team))).map(({ size, team }) => ({
    label: 'Players in a team',
    options: team ? [nameInRow(rowOf(team))] : [],
    size: byCount(size) ? countsToSave(Object.entries(size).map(([n, x]) => [Number(n), x]), Math.max(formSeats()[0], team ? teamFrom(rowOf(team)) : 2)) : size,
    ...(team && { of: [OF_TEAMS] }),
  }));
function loadSizes(game) {
  const sizes = sizesOf(game);
  sizesByCount = sizes.some((x) => byCount(x.size));
  for (const { size, team } of sizes) {
    for (const li of teamCards().filter((x) => !team || nameInRow(x) === team)) {
      for (const [n, x] of byCount(size) ? Object.entries(size) : [[sizesByCount ? Math.max(formSeats()[0], teamFrom(li)) : '', size]]) li.sizes.set(String(n), String(x));
    }
  }
}
/** What's typed there and can't be, or '': it's for up to 4, and the teams are of 3. By how many play, that's for each of those. */
function sizesProblem() {
  const sizes = typedSizes();
  const splits = formSplits();
  const [min, most] = formSeats();
  const say = (n, players) => {
    const these = sizes.map(({ size, team }) => [numberWith(size, n), team && teamTitle(rowOf(team))]).filter(([x]) => x);
    return `${teamsAlike() ? `Teams of ${these[0][0]} don’t` : `${joinNames(these.map(([x, team]) => `${team} with ${x}`))} ${these.length > 1 ? 'don’t' : 'doesn’t'}`} fit with ${players} players.`;
  };
  if (sizesByCount) {
    const wrong = [...splits.keys()].find((n) => !splits.get(n) && sizes.some(({ size }) => size[n]));
    return wrong ? say(wrong, wrong) : '';
  }
  return sizes.length && most !== Infinity && splits.size && ![...splits.values()].some(Boolean) ? say(most, Math.max(2, min) === most ? most : `${Math.max(2, min)}–${most}`) : '';
}
/** Is there something on it, besides a name? */
const hasItsOwn = (li) => Boolean(teamGoal(li).value && goalsAsked()) || Boolean(li.querySelector('.exp-list > li[data-row], .panel-lines > *')) || [...li.querySelectorAll('.list-new')].some((x) => x.value.trim());
/** The lines that say which team a role or a way to win is for (see restrictionLines), in a game that's played in teams. */
const linesForTeams = (lines = restrictionLines()) =>
  against() === 'teams' ? lines.filter(({ kind, two: [one, team] }) => kind === 'needs' && team?.of === OF_TEAMS && one && (one.whole || (!one.of && !one.choice))) : [];
/** For each of those that's on a card, its row → that line. (What comes with an expansion is under that one's name.) */
function teamLines(lines) {
  const all = linesForTeams(lines);
  return new Map(all.filter(({ two: [one] }) => !one.box && all.filter((x) => x.two[0].row === one.row).length === 1).map((line) => [line.two[0].row, line]));
}
/** These rows are on this list, in this order. Nothing moves unless it has to: someone may be typing in one. */
function settle(list, rows) {
  const there = [...list.querySelectorAll(':scope > li[data-row]')];
  if (there.length === rows.length && there.every((li, i) => li === rows[i])) return;
  const typing = rows.some((li) => li.contains(document.activeElement)) ? document.activeElement : null;
  for (const li of rows) placeRow(list, li);
  typing?.focus({ preventScroll: true });
}
/** The cards: at least two, with what's for each. */
function cardsFollow() {
  while (teamCards().length < 2) addTeam();
  const lines = teamLines();
  const cards = teamCards();
  const teamOf = (li) => lines.get(li.dataset.row)?.two[1].row;
  for (const part of document.querySelectorAll('#team-list .team-part')) {
    const { row } = part.closest('.team-card').dataset;
    settle(part.querySelector('.exp-list'), rowsIn($(`#${part.dataset.part}`)).filter((li) => teamOf(li) === row));
  }
  for (const list of [$('#way-list'), $('#role-list')]) settle(list, rowsIn(list).filter((li) => !teamOf(li) && !li.dataset.box)); // (an expansion's: see groupRows)
  const label = $('#role-label').value;
  const needed = against() === 'teams' && cards.some((li) => teamGoal(li).value || teamGoal(li) === document.activeElement);
  if (pointsRow() ? pointsRow().hidden && against() === 'teams' && !needed : needed) setPointsWay(null); // no team needs any now, or one does
  const low = Boolean(pointsRow()) && !goalsAsked();
  cards.forEach((li, i) => {
    const [name, remove] = li.querySelectorAll(':scope > .row-line > *');
    const goal = teamGoal(li);
    name.placeholder = `Team ${TEAMS[i]}`;
    remove.setAttribute('aria-label', `Remove ${teamTitle(li)}`);
    remove.hidden = cards.length === 2 && !nameInRow(li) && !hasItsOwn(li); // there are always two
    const called = li.querySelector('.role-called');
    if (called !== document.activeElement) called.value = label;
    called.size = Math.max(4, (called.value || called.placeholder).length); // (as wide as the word: css says so too, where it can)
    li.querySelector('.team-goal').hidden = low || !(goal.value || goal === document.activeElement);
    goal.setAttribute('aria-label', `Points ${teamTitle(li)} needs to win`);
    li.querySelector('[data-action="remove-team-goal"]').setAttribute('aria-label', `${teamTitle(li)} doesn’t win with points`);
    goal.placeholder = goalInputs().length === 1 ? goalInputs()[0].value : '';
    li.querySelector('[data-action="team-goal"]').hidden = !li.querySelector('.team-goal').hidden || low;
    li.querySelector('[data-action="team-add"][data-part="role-list"]').textContent = `+ ${label.trim() ? roleWord() : 'role'}`;
  });
  $('#team-list > .team-new').hidden = cards.length >= TEAMS.length;
  sizesFollow();
}
/** The points it takes this team: one of its ways to win. Whether the most points win as well is for the list for every team. */
function askTeamGoal(li) {
  if (!pointsRow()) {
    setPointsWay(false);
    pointsRow().hidden = true;
  }
  li.querySelector('.team-goal').hidden = false;
  teamGoal(li).focus();
}
/** This role, or way to win, is for that team, and no other. */
function setTeam(row, team) {
  for (const { div, two } of linesForTeams()) if (two[0].row === row) div.remove();
  addRestriction('needs', [row, team]);
}
/** What expansions add to a list is on it too, after the game's own: under a heading for each, with a place to add more of its. (A deck is
 * one itself: under Expansions.)
 * Nothing moves unless it has to: someone may be typing in one. */
function groupRows(list) {
  const at = list.parentElement.querySelector(':scope > .by-box');
  const rows = rowsIn(list);
  const home = homeOf(list);
  const roles = list.id === 'role-list';
  const inTeams = roles ? rows.filter(onCard) : []; // (see cardsFollow)
  const own = rows.filter((li) => ['', home].includes(li.dataset.box) && !inTeams.includes(li));
  if (own.some((li) => li.parentElement !== list)) for (const li of own) placeRow(list, li);
  const places = (li) => formBoxes.flatMap((b, i) => (inBox(li.dataset.box, b.id) ? [i] : [])); // in the expansions' order; what's in more of them after what's just in the first
  const theirs = rows.filter((li) => !own.includes(li) && !inTeams.includes(li)).map((li) => [li, places(li)]).filter(([, at]) => at.length);
  const groups = new Map(); // heading → its rows
  for (const [li] of theirs.sort(([, a], [, b]) => a[0] - b[0] || a.length - b.length)) {
    const title = li.dataset.deckOf ? 'Expansions' : boxHeading(li.dataset.box);
    groups.set(title, [...(groups.get(title) ?? []), li]);
  }
  const label = list.parentElement.querySelector(':scope > .own-label'); // nothing of its own there, just the place for it: that says whose it is
  if (roles) {
    label.hidden = against() !== 'teams' || !teamRows().some((x) => x.name);
    label.textContent = 'For any team';
  } else if (label) {
    label.hidden = own.length > 0 || !groups.size;
    label.textContent = boxHeading(home);
  }
  const shown = JSON.stringify([...groups].map(([title, theirs]) => [title, theirs.map((li) => li.dataset.row)]));
  if (at.dataset.shown === shown) return;
  at.dataset.shown = shown;
  const typing = at.contains(document.activeElement) ? document.activeElement : null;
  const adding = new Map([...at.querySelectorAll(':scope > .exp-list > .add-row')].map((li) => [li.dataset.box, li]));
  at.replaceChildren(
    ...[...groups].flatMap(([title, theirs]) => {
      const { box } = theirs[0].dataset;
      const [heading, ul] = [document.createElement('p'), document.createElement('ul')];
      heading.className = 'exp-label';
      heading.textContent = title;
      ul.className = 'exp-list';
      ul.setAttribute('aria-label', title);
      ul.append(...theirs);
      if (!formBoxes.some((b) => inBox(box, b.id) && isDeck(b))) ul.append(adding.get(box) ?? addRowFor(list, { box })); // (decks add nothing: see addsHTML)
      return [heading, ul];
    })
  );
  typing?.focus();
}

const rowOf = (row) => document.querySelector(`#game-form li[data-row="${row}"]`);
const nameInRow = (li) => li.querySelector('input').value.trim();
/* Your pictures of roles and what goes with them (characters, captains), in front of what's under Player roles; you change them on your copy.
   They go by the name a row had when the form opened. With none of this game's there are just the names. */
let formPictures = {};
const rowPicHTML = (list, original, name) =>
  list.closest('#roles-section, #team-list') && Object.keys(formPictures).length ? `<span class="row-pic">${picHTML(pictureOf({ pictures: formPictures }, original), name)}</span>` : '';
/** Your pictures go by name: when something's called something else now, its picture comes along (and stays with the old name too while the
 * new one is being voted on: keep); what's off the lists loses it. */
function picturesFollow(was, now, renamed, keep) {
  const names = (game) => new Set([...rolesOf(game), ...playerPicks(game).flatMap((c) => c.options)]);
  const [before, after] = [names(was), names(now)];
  const pictures = {};
  for (const [name, picture] of Object.entries(was.pictures)) {
    if (renamed.has(name)) pictures[renamed.get(name)] ??= picture;
    if (keep || after.has(name) || !before.has(name)) pictures[name] = picture;
  }
  return Object.keys(pictures).length ? pictures : undefined;
}

function loadList(editor, names, boxOf = () => '') {
  for (const li of rowsIn(editor.list)) li.remove();
  for (const li of addRowsOf(editor.list)) if (li.dataset.box) li.remove();
  editor.input.value = '';
  closeAdd(editor.input);
  for (const n of names) addListRow(editor, n, n, boxOf(n));
}

function addFromInput(editor) {
  const { input, list, box, team } = editor;
  const name = input.value.trim();
  if (!name) return input.focus();
  const there = rowsIn(list).find((li) => sameName(li.querySelector('input').value, name));
  const moves = team && there && !there.dataset.box && teamLines().get(there.dataset.row)?.two[1].row !== team; // it was for any, or another one
  if (there && !moves && (!box || box.split(' ').every((id) => inBox(there.dataset.box, id)))) {
    input.value = ''; // it's already there, so nothing is lost
    const from = boxNames(there.dataset.box);
    return toast(`${name} is already on the list${from ? `: it comes with ${from}` : ''}.`, 'error');
  }
  const onPoints = list.id === 'way-list' ? POINTS_WAYS.findIndex((x) => sameName(x, name)) : -1;
  if (onPoints >= 0) return tappedPoints(onPoints === 1);
  if (list.id === 'way-list' && sameName(GAME_WINS, name)) return tappedWay(() => setNobodyWay(true));
  const li = there ?? (list.id === 'way-list' ? addSetupChoice({ label: name, win: {} }, undefined, '') : addListRow(editor, name, '', box ?? homeOf(list)));
  if (there && box) comesWith(li, box);
  if (team) setTeam(li.dataset.row, team);
  if (['role-list', 'way-list'].includes(list.id)) rowAtHand = li.dataset.row; // with what can go with it (the options you add go on in one go)
  if (list.parentElement.querySelector(':scope > .by-box')) groupRows(list);
  input.value = '';
  openAdd(input); // maybe one more
  formTouched();
}

/** Most points: with its panel open, like any way to win you add, for how many it takes. Fewest points: that's all there is to it. */
const tappedPoints = (low) =>
  tappedWay(() => {
    setPointsWay(low);
    if (!low) rowAtHand = POINTS_ROW;
  });
/** Points, or that the game can win: on the list. */
function tappedWay(set) {
  set();
  $('#way-new').value = '';
  closeAdd($('#way-new'));
  formTouched();
  $('#way-list > .add-row .add-tile').focus({ preventScroll: true });
}
/** A list's names, the first duplicate (if any), and which existing names were renamed. */
function readList(editor) {
  const rows = rowsIn(editor.list).map((li) => li.querySelector('input')).map((el) => ({ name: el.value.trim(), original: el.dataset.original }));
  rows.push(...typedFor(editor.list).filter((x) => !x.there).map(({ name }) => ({ name, original: '' })));
  const kept = rows.filter((r) => r.name);
  const names = kept.map((r) => r.name);
  const duplicate = names.find((n, i) => names.findIndex((m) => sameName(m, n)) !== i);
  const renamed = new Map(kept.filter((r) => r.original && r.original !== r.name).map((r) => [r.original, r.name]));
  return { names, duplicate, renamed };
}

/* ---------- Game setup choices in the form (e.g. Root's map) ----------
   It's where one is that says who picks it: under Game setup once for the whole game, under Player roles every player (`each`), and under
   one role on that list whoever plays it (`for`: its name; see choicesOf). What only comes with expansions is there as well, under their
   names, and on them (see choicesFollow).
   A way to win (`win`) is a line on that list, with the rest in its panel, like a role's: which ones there are, or that you join another
   player, and its restrictions. */
let choiceCount = 0;
/** was: what it was called when the form opened ('' for a new one). */
function addSetupChoice({ label = '', options = [], several = false, for: role, each = false, pick = 1, win } = {}, boxOf = () => '', was = label) {
  const forRole = role !== undefined || each;
  const div = document.createElement(win ? 'li' : 'div');
  div.className = `setup-choice${forRole ? ' role-choice' : win ? ' way-choice has-panel' : ''}`;
  div.win = win;
  div.dataset.choice = String(++choiceCount);
  div.dataset.originalLabel = was;
  const name = (say, example) => `<input class="setup-label" value="${esc(label)}" placeholder="${example}" maxlength="30" autocomplete="off" aria-label="${say}">`;
  const remove = `<button type="button" class="icon-btn" data-action="remove-setup-choice" aria-label="Remove ${esc(label) || 'this choice'}">✕</button>`;
  const head = win
    ? ''
    : forRole
      ? `<div class="setup-head choice-who"><select class="choice-for" aria-label="Who picks it"></select></div>
    <div class="setup-head choice-pick"><span>picks</span><input type="number" min="1" max="20" value="${Number(pick) || 1}" inputmode="numeric" aria-label="How many">${name('What they pick', `What? E.g. ${each ? 'Player mat' : 'Character'}`)}${remove}</div>`
      : `<div class="setup-head">${name('Setup choice name', 'Name it, e.g. Map')}${remove}</div>
    <label class="setup-several"><input type="checkbox" ${several ? 'checked' : ''}><span>More than one per game</span></label>`;
  const inside = `${head}
    <p class="exp-label own-label" hidden></p>
    <ul class="exp-list setup-options">
      <li class="add-row">
        <button type="button" class="add-tile" data-action="add-open">+ Add an option</button>
        <div class="inline-add" hidden>
          ${win ? '<div class="owner-options taps"><button type="button" class="owner-opt" data-action="way-joins">Joins another player</button></div>' : ''}
          <input class="setup-new list-new" placeholder="E.g. ${win ? 'Fox' : each ? 'Industrial' : forRole ? 'Thief' : 'Autumn'}" maxlength="60" autocomplete="off" aria-label="New option">
          <button type="button" class="btn small" data-action="add-to-list">Add</button>
        </div>
      </li>
    </ul>
    <div class="by-box"></div>`;
  if (win) {
    div.dataset.row = wayRow(div);
    div.innerHTML = `<div class="row-line">${name('Way to win', '')}${remove}</div>${rowPanelHTML(wayRow(div), false, inside)}`;
    placeRow($('#way-list'), div);
    if (win.shares) setJoins(div);
  } else {
    div.innerHTML = inside;
    $(forRole ? '#role-picks' : '#setup-list').append(div);
  }
  if (forRole) {
    div.querySelector('.choice-for').innerHTML = `<option value="${each ? 'each' : roleRows().find((x) => role && x.name === role)?.row ?? ''}"></option>`;
    rolesFollow(); // the others to choose from
  }
  const editor = editorOf(div);
  for (const o of options) addListRow(editor, o, o, boxOf(o));
  return div;
}
/** The roles in the form, the game's own and the expansions': { row: the row on the list, name, box: the expansion's id }. */
const roleRows = () => rowsIn($('#role-list')).map((li) => ({ row: li.dataset.row, name: nameInRow(li), box: li.dataset.box }));
/** The cards for what players pick, for one role or every player, in the order they were added. */
const roleChoices = () => [...document.querySelectorAll('#game-form .role-choice')].sort((a, b) => a.dataset.choice - b.dataset.choice);
/* What goes with something on a list, a role or an option (a map, a hireling, a character): its restrictions, and what a role picks. That's in
   a panel under its line, all across the list, while you're at it: its own line is as high as the others, with a › at the end of its name when
   there's something (marksFollow). It's the same on the expansion it comes with. */
/** What you're at (its row): what you tapped, or the role you just added. */
let rowAtHand = '';
const restrictLinkHTML = (row) => `<button type="button" class="link-btn" data-action="row-restriction" data-of="${row}">+ restriction</button>`;
const rowPanelHTML = (row, isRole, inside = '') => `<div class="row-panel" role="group" hidden>
    <div class="panel-head"><b></b>${isRole ? '<button type="button" class="link-btn" data-action="role-pick">+ choice</button>' : ''}${restrictLinkHTML(row)}<button type="button" class="link-btn" data-action="row-close">Done</button></div>
    ${inside}<div class="panel-lines" data-of="${row}"></div>
  </div>`;
/** A way to win itself, among those rows. */
const wayRow = (div) => `way-${div.dataset.choice}`;
/** Which row a line is, on its list or on an expansion. */
const rowIdOf = (li) => li.dataset.row ?? li.querySelector('[data-box-row]').dataset.boxRow;
/** Its panel is open while you're at it, or at something in there: what a role picks has panels as well. */
const isOpen = (li) => rowIdOf(li) === rowAtHand || Boolean(li.querySelector(`.has-panel:is([data-row="${rowAtHand}"], :has(> .row-line > [data-box-row="${rowAtHand}"]))`));
/** The row whose panel this one is in, if any. */
function rowAround(li) {
  const around = li.parentElement.closest('.has-panel');
  return around ? rowIdOf(around) : '';
}
/** Go to a row ('': to none). tapped: what stays in its place on the screen, also when a panel above it closes. */
function goToRow(row, tapped) {
  const { top } = tapped.getBoundingClientRect();
  rowAtHand = row;
  rolesFollow();
  window.scrollBy(0, tapped.getBoundingClientRect().top - top);
}
/** The cards for what one role picks are in its panel. What every player picks is below the list, and so is one for nobody any more: that
 * asks who. */
function picksFollow() {
  let typing = null;
  for (const div of roleChoices()) {
    const row = div.querySelector('.choice-for').value;
    const panel = rowOf(row)?.querySelector('.row-panel');
    const home = panel ?? $('#role-picks');
    if (div.parentElement === home) continue;
    if (div.contains(document.activeElement)) {
      typing = document.activeElement;
      if (panel) rowAtHand = row;
      if (panel && typing.matches('.choice-for')) typing = div.querySelector('.setup-label'); // (who it's for is said now)
    }
    home.insertBefore(div, home.querySelector(':scope > .panel-lines'));
  }
  for (const li of document.querySelectorAll('#game-form .has-panel')) {
    const panel = li.querySelector('.row-panel');
    panel.hidden = !isOpen(li);
    panel.setAttribute('aria-label', `What goes with ${nameInRow(li)}`);
    panel.querySelector('.panel-head b').textContent = nameInRow(li);
  }
  typing?.focus();
}
/** A › at the end of a name when there's something in its panel; what that is, is for who can't see it, and with the mouse on it. */
function marksFollow(lines) {
  const cards = roleChoices();
  const theirs = teamLines(lines);
  for (const li of document.querySelectorAll('#game-form .has-panel')) {
    const row = rowIdOf(li);
    const limits = linesOf(row, lines, theirs).length;
    const options = li.win ? optionsOf(li).filter(nameInRow).length : 0;
    const goals = row === POINTS_ROW ? goalsText(typedGoals(), seats(Number($('#game-form').elements.maxPlayers.value), formBoxes)) : '';
    const there = [...(goals ? [goals] : []), ...(li.win && joinsRow(li) && against() !== 'teams' ? ['joins another player'] : []), ...(options ? [plural(options, 'option')] : []), ...cards.filter((div) => div.querySelector('.choice-for').value === row).map(picksText), ...(limits ? [plural(limits, 'restriction')] : [])];
    let mark = li.querySelector(':scope > .row-line > .row-has');
    if (!there.length) {
      mark?.remove();
      continue;
    }
    if (!mark) {
      mark = Object.assign(document.createElement('button'), { type: 'button', className: 'row-has' });
      mark.dataset.action = 'row-open';
      li.querySelector('input').after(mark);
    }
    mark.title = `${nameInRow(li)}: ${there.join(', ')}`;
    mark.setAttribute('aria-label', mark.title);
    mark.setAttribute('aria-expanded', !li.querySelector('.row-panel').hidden);
  }
}
/** What a card has a player pick: "picks 1 of 12 characters". */
function picksText(div) {
  const what = oneOf(div.querySelector('.setup-label').value.trim());
  const pick = Number(div.querySelector(CHOICE_FIELDS.pick).value) || 1;
  const n = optionsOf(div).filter(nameInRow).length;
  return `picks ${!what ? 'something' : n ? `${pick} of ${plural(n, what)}` : plural(pick, what)}`;
}
/** The restrictions on one thing (its row), with which of the two it is (at): what something else requires isn't, and neither is the team it's
 * under (theirs), or one about a team while it isn't played in teams. */
const linesOf = (row, lines, theirs = teamLines(lines)) =>
  lines.filter((line) => theirs.get(row)?.div !== line.div && line.two.every((x) => !x || applies(x))).map((line) => ({ ...line, at: line.two.findIndex((x) => x && x.row === row) })).filter(({ at, kind }) => at === 0 || (at > 0 && RELATIONS[kind].both));
/** The restrictions in the panels that are open (and on a deck). */
function panelLinesFollow(lines) {
  for (const el of document.querySelectorAll('#game-form .panel-lines')) {
    const { of } = el.dataset;
    const panel = el.closest('.row-panel');
    const there = panel?.hidden ? [] : linesOf(of, lines);
    const html = there.map(({ div, kind, at }) => `<div class="restriction">${restrictionHTML(kind, div.dataset.choice, at ? ENDS.toReversed() : ENDS, false)}</div>`).join('');
    if ((el.dataset.shown ?? '') !== html) {
      const all = () => [...el.querySelectorAll('select, input, button')];
      const at = all().indexOf(document.activeElement);
      el.innerHTML = el.dataset.shown = html;
      all()[at]?.focus();
    }
    for (const x of el.querySelectorAll('.restriction-players')) {
      const { value } = choiceField(x.dataset.choice, 'players');
      if (x.value !== value) x.value = value;
    }
  }
}
/** The options of these choices, the same way; of: which choice's, choice: its card, is: what they are ("map"), single: just one of
 * them is picked. A way to win comes first, as something itself. */
const optionRows = (divs) =>
  divs.flatMap((div) => {
    const of = div.querySelector('.setup-label').value.trim();
    const { choice } = div.dataset;
    const single = !div.win && !div.matches('.role-choice') && !div.querySelector('.setup-several input').checked;
    const options = optionsOf(div).map((li) => ({ row: li.dataset.row, name: nameInRow(li), box: li.dataset.box, of, choice, is: oneOf(of), single }));
    return div.win ? [{ row: wayRow(div), name: of, box: '', of, choice, is: 'way to win', whole: true }, ...options] : options;
  });

/* Restrictions: each a line that reads as one, something | how it goes with | something else: "Knaves of the Deepwood | excludes |
   Vagabond", "Frog | requires | Lilypad Diaspora"; or from how many players it is: "Dominance | from | 3 players". Either can be anything
   there is in a game. They're under what they're about
   (panelLinesFollow): both of two that exclude each other, and just the one that requires something. Each of those lines stands for the
   one in #restriction-list, which is never shown: those are the ones that count. */
const roleWord = () => oneOf($('#role-label').value.trim() || 'Faction');
const WHO_PICKS = { rows: roleRows, ask: () => 'Who picks it?', first: '<option value="each">Every player</option>' };
const ENDS = ['this', 'that'];
/** Everything a restriction can be about: points, the teams with a name, the roles, what's in the setup (maps, hirelings, decks), the other
 * ways to win, and what goes with a role. */
const entityRows = () => [...pointsEntity(), ...teamRows(), ...roleRows().map((x) => ({ ...x, of: '', is: '' })), ...optionRows([...document.querySelectorAll('#setup-list .setup-choice'), ...wayChoices(), ...roleChoices()])];
function pointsEntity() {
  const name = pointsRow()?.querySelector('input').value;
  return name ? [{ row: POINTS_ROW, name, box: '', of: name, is: '', ...(pointsRow().hidden && { say: 'Points' }) }] : [];
}
const teamRows = () => rowsIn($('#team-list')).map((li) => ({ row: li.dataset.row, name: nameInRow(li), box: '', of: OF_TEAMS, is: 'team' }));
/** Does it apply? A team, only in a game that's played in teams (otherwise it's kept while the form is open, and not saved). */
const applies = (x) => (x.of !== OF_TEAMS && !(x.row === POINTS_ROW && !pointsSaid())) || against() === 'teams';
/** Is there anything to say about these two? Not when it's one or the other already (two maps), or one is part of the other. */
const canMeet = (a, b) => a.row !== b.row && !(a.choice && a.choice === b.choice && (a.single || a.whole || b.whole));
/** The three lists, or a number of players for the last. ends: which of the two comes first. whole: all there is, as it counts; under what
 * it's about that's clear. */
function restrictionHTML(kind, choice, ends = ENDS, whole = true) {
  const list = (what, field, say, options = '') => `<select class="restriction-${what}" data-choice="${choice}" data-choice-field="${field}" aria-label="${say}">${options}</select>`;
  const relations = Object.entries(RELATIONS).map(([key, { say }]) => `<option value="${key}" ${key === kind ? 'selected' : ''}>${say}</option>`).join('');
  const players = `<label class="restriction-from"><input type="number" class="restriction-players" data-choice="${choice}" data-choice-field="players" min="2" max="30" inputmode="numeric" aria-label="From how many players"><span>players</span></label>`;
  return `${whole ? list('this', ends[0], 'Which one') : ''}${list('kind', 'kind', 'How they go together', relations)}${whole || kind !== 'from' ? list('that', ends[1], 'Which other one') : ''}${whole || kind === 'from' ? players : ''}<button type="button" class="icon-btn" data-action="remove-restriction" data-choice="${choice}" aria-label="Remove this restriction">✕</button>`;
}
/** Another line. two: the rows it's about, as far as that's known; players: from how many, for that kind. */
function addRestriction(kind, two = [], players = '') {
  const div = document.createElement('div');
  div.className = 'restriction';
  div.dataset.choice = String(++choiceCount);
  div.innerHTML = restrictionHTML(kind, div.dataset.choice);
  ENDS.forEach((end, i) => chooseRow(div.querySelector(`.restriction-${end}`), two[i] ?? ''));
  div.querySelector('.restriction-players').value = players;
  $('#restriction-list').append(div);
  return div;
}
/** A row as what's chosen in a list; the others to choose from come with fillList. */
function chooseRow(select, row) {
  select.innerHTML = `<option value="${esc(row)}"></option>`;
  select.dataset.shown = '';
}
/** The lines there are, as { div, kind, two: [the row, or undefined, twice], players: from how many, 0 when that isn't filled in }. */
const restrictionLines = (rows = entityRows()) =>
  [...document.querySelectorAll('#restriction-list .restriction')].map((div) => {
    const players = Number(div.querySelector('.restriction-players').value);
    return {
      div,
      kind: div.querySelector('.restriction-kind').value,
      two: ENDS.map((end) => rows.find((x) => x.row === div.querySelector(`.restriction-${end}`).value)),
      players: players > 0 ? Math.min(30, Math.max(2, Math.round(players))) : 0,
    };
  });
/** Those of a game that's opened: from its names to their rows. (One about something that isn't there any more goes.) */
function loadRestrictions(game) {
  const rows = entityRows();
  for (const { kind, options, of, from } of restrictionsOf(game)) {
    const two = options.map((name, i) => rows.find((x) => x.name === name && x.of === of[i])?.row);
    if (two.every(Boolean)) addRestriction(kind, two, from);
  }
}
/** What can be set on a choice (or in a restriction), and where it is on its card; on an expansion, and under a role, there's one of each
 * that stands for it (data-choice). */
const CHOICE_FIELDS = { label: '.setup-label', several: '.setup-several input', for: '.choice-for', pick: '.choice-pick input[type="number"]', this: '.restriction-this', kind: '.restriction-kind', that: '.restriction-that', players: '.restriction-players' };
const choiceField = (id, field) => document.querySelector(`#game-form :is(.setup-choice, .restriction)[data-choice="${id}"] ${CHOICE_FIELDS[field]}`);
/** A list to choose one from, filled in again: on its card, and on the expansion or under the role that shows it. offer: which ones, by that expansion ('': the
 * card). Under what they come with, on an expansion its own first; what isn't a role says what it is, unless the heading does: "Forest
 * Patrol (hireling)" under Marauder. A deck is its expansion, so those are together under Decks. By row: something that gets another name is still what was chosen. */
function fillList(div, field, { rows, ask, first = '' }, offer) {
  const real = div.querySelector(CHOICE_FIELDS[field]);
  const { value } = real;
  const all = rows();
  const kinds = all.some((x) => x.is !== all[0].is); // all the same: nothing to say
  for (const select of [real, ...document.querySelectorAll(`#game-form :is(#box-list, .panel-lines) [data-choice="${div.dataset.choice}"][data-choice-field="${field}"]`)]) {
    const box = select.closest('.box-item')?.dataset.box ?? '';
    const shown = all.filter((x) => x.row === value || offer(x, box));
    const groups = new Map(); // heading → its options
    for (const id of new Set([box, '', ...formBoxes.map((b) => b.id), ...shown.map((x) => x.box)])) { // (a game that's being opened: its rows come before its expansions)
      const title = boxHeading(id);
      const saysIt = id ? title.split(/[^\p{L}\p{N}]+/u).map(oneOf) : []; // Riverfolk Hirelings
      const kind = (x) => (kinds && x.is && !saysIt.includes(x.is) ? ` (${x.is})` : '');
      const options = shown.filter((x) => x.box === id).map((x) => `<option value="${x.row}">${esc((x.say || x.name || '…') + kind(x))}</option>`).join('');
      if (options) groups.set(title, (groups.get(title) ?? '') + options);
    }
    const html = `<option value="">${esc(ask())}</option>${first}${[...groups].map(([title, options]) => (groups.size > 1 ? `<optgroup label="${esc(title)}">${options}</optgroup>` : options)).join('')}`;
    if (select.dataset.shown !== html) select.innerHTML = select.dataset.shown = html;
    select.value = value;
    if (select.selectedIndex < 0) select.value = ''; // it's gone
  }
}
/** The lists in the restrictions. */
function restrictionsFollow() {
  const rows = entityRows();
  const list = { rows: () => rows, ask: () => 'Which one?' };
  for (const { div, two } of restrictionLines(rows)) if (two.some((x, i) => !x && div.querySelector(`.restriction-${ENDS[i]}`).value)) div.remove(); // one of the two is gone
  const theirs = linesForTeams(restrictionLines(rows));
  if (teamRows().length === 2) theirs.filter((x, i) => theirs.slice(i + 1).some((y) => y.two[0].row === x.two[0].row)).forEach(({ div }) => div.remove()); // it goes to the other team
  const lines = restrictionLines(rows);
  panelLinesFollow(lines);
  marksFollow(lines);
  for (const { div, kind, two } of lines) {
    ENDS.forEach((end, i) => {
      if (i && kind === 'from') return; // a number, there
      const other = two[1 - i];
      // On an expansion one of the two is its own: with something else in one list, the other only has those.
      fillList(div, end, list, (x, box) => x.name && applies(x) && (!other || (canMeet(x, other) && (!box || [x.box, other.box].some((key) => inBox(key, box))))));
    });
  }
}
/** Who picks something, and the restrictions: lists of what there is now. */
function rolesFollow() {
  for (const div of roleChoices()) fillList(div, 'for', WHO_PICKS, (x, box) => !box || inBox(x.box, box)); // on an expansion, its own
  picksFollow();
  restrictionsFollow();
  cardsFollow();
  groupRows($('#role-list'));
  addsFollow();
}

/** The setup choices in the form, in the order they're saved: by each player, for the whole game, and the other ways to win. */
const choiceDivs = () => [...roleChoices(), ...document.querySelectorAll('#setup-list .setup-choice'), ...wayChoices()];
const wayChoices = () => rowsIn($('#way-list')).filter((li) => li.win);
/** All setup choices in the form, checked, plus what was renamed (to update past results). */
function readSetup() {
  const choices = [];
  const renamedLabels = new Map();
  const renamedOptions = new Map(); // new label → Map(old option → new option)
  let problem = '';
  let where = null; // the section with the problem,
  let atRow = null; // and what has it in its panel
  /** Something of the same name in two choices one player picks from: which of the two it was couldn't be told from the name. */
  const twice = (label, names, role) => {
    for (const c of choices.filter((x) => x.each || (role ? x.for === role : x.for))) {
      const both = names.find((n) => c.options.some((o) => sameName(o, n)));
      if (both) return `“${both}” is in both ${c.label} and ${label}, and one player can pick from both: give one of them another name.`;
    }
    return '';
  };
  for (const div of choiceDivs()) {
    const label = div.querySelector('.setup-label').value.trim();
    const { names, duplicate, renamed } = readList(editorOf(div));
    if (!names.length && (!label || 'forBoxes' in div.dataset)) continue; // an empty choice is simply dropped
    const who = div.querySelector('.choice-for');
    const role = who && roleRows().find((x) => x.row === who.value)?.name;
    const each = who?.value === 'each';
    const pick = who && Math.min(20, Math.max(1, Math.round(Number(div.querySelector('.choice-pick input[type=number]').value)) || 1));
    if (div.win) {
      if (!label) problem ||= 'Give each way to win a name, like “Dominance”.';
      else if (duplicate) problem ||= `“${duplicate}” is listed twice under ${label}.`;
      else if (choices.some((c) => sameName(c.label, label))) problem ||= `There are two called “${label}”: give one of them another name.`;
      else choices.push({ label, options: names, win: joinsRow(div) ? { shares: true } : {} });
    } else if (!label) problem ||= role ? `Say what the ${role} picks, like “Character”.` : who ? `Say what ${each ? 'every player picks, like “Player mat”' : 'there is to pick, like “Character”'}.` : 'Give each game setup choice a name, like “Map”.';
    else if (who && !role && !each) problem ||= `Say who picks “${label}”, or remove it.`;
    else if (!names.length) problem ||= `Add at least one option for “${label}”.`;
    else if (duplicate) problem ||= `“${duplicate}” is listed twice under ${label}.`;
    else if (choices.some((c) => sameName(c.label, label))) problem ||= `There are two setup choices called “${label}”: give one of them another name.`;
    else if (who && twice(label, names, role)) problem ||= twice(label, names, role);
    else {
      choices.push({ label, options: names, ...(each ? { each, pick } : who ? { for: role, pick } : div.querySelector('.setup-several input').checked && { several: true }) });
    }
    if (choices.at(-1)?.label === label) {
      const original = div.dataset.originalLabel;
      if (original && original !== label) renamedLabels.set(original, label);
      if (renamed.size) renamedOptions.set(label, renamed);
    }
    if (problem && !where) [where, atRow] = [div.closest('.plus-section, .form-part'), div.closest('.has-panel')?.dataset.row];
  }
  const notAdded = []; // a role or a way to win for a team, with "Add" not tapped yet
  const forTeam = (name, of, team) => team && against() === 'teams' && nameInRow(rowOf(team)) && notAdded.push(restrictionEntry('needs', [name, nameInRow(rowOf(team))], [of, OF_TEAMS]));
  for (const { name, team } of against() === 'game' ? [] : typedFor($('#way-list'))) {
    if ((team && against() !== 'teams') || [...choices.map((c) => c.label), ...POINTS_WAYS, GAME_WINS].some((x) => sameName(x, name))) continue;
    choices.push({ label: name, options: [], win: {} });
    forTeam(name, name, team);
  }
  for (const { name, team, there } of typedFor($('#role-list'))) if (!there) forTeam(name, '', team);
  const said = new Set(); // which restrictions there are already
  for (const { kind, two, players } of restrictionLines()) {
    if (two.some((x) => x && !applies(x))) continue;
    const [a, b] = two.map((x) => x?.name);
    if (a === '' || b === '' || (!a && !b)) continue; // about something that isn't there any more, or nothing yet
    if (!a || !(kind === 'from' ? players : b)) {
      const one = two.find(Boolean); // what it's under
      if (!problem) [where, atRow] = [rowOf(one.row).closest('.plus-section, .form-part'), one.row];
      problem ||= `Finish “${restrictionText(kind, [a ?? '…', b ?? '…'])}”, or remove it.`;
      continue;
    }
    const there = two.filter(Boolean);
    const rows = there.map((x) => x.row);
    const key = [kind, ...(RELATIONS[kind].both ? rows.sort() : rows), ...(kind === 'from' ? [players] : [])].join();
    if (!said.has(key)) choices.push(restrictionEntry(kind, there.map((x) => x.name), there.map((x) => x.of), kind === 'from' ? players : true));
    said.add(key);
  }
  choices.push(...notAdded);
  choices.push(...[...typedGoals(), ...teamGoals()].map(goalEntry), ...sizeEntries());
  return { choices, renamedLabels, renamedOptions, problem, where, atRow };
}

/* ---------- Expansions in the form ----------
   Which there are, and what each adds, the same for everyone. (Which of them you have is on your copy.) What one adds is marked on the lists
   above it (a role's or option's row knows its expansion: data-box). */
let formBoxes = []; // [{ id, name, type, image, credit, players, was: its name when the form opened }]
let openBox = null; // the one unfolded in the list

/* A deck is itself what you pick: an expansion under Decks is an option of the setup choice "Deck". Its row there follows it
   (data-deck-of): added, renamed and taken off with it, and in the list only named. */
const deckChoice = () => {
  const all = [...document.querySelectorAll('#setup-list .setup-choice')];
  return all.find((c) => c.querySelector('li[data-deck-of]')) ?? all.find((c) => /^decks?$/i.test(c.querySelector('.setup-label').value.trim()));
};
/** The first deck: a choice to put it in, with the deck in the game itself. */
function addDeckChoice() {
  const choice = addSetupChoice();
  choice.dataset.forDecks = '';
  choice.querySelector('.setup-label').value = 'Deck';
  addListRow(editorOf(choice), 'Standard');
  return choice;
}
function decksFollow() {
  const nameIn = (li) => li.querySelector('input').value.trim();
  for (const li of document.querySelectorAll('#setup-list li[data-deck-of]')) {
    const box = formBoxes.find((b) => b.id === li.dataset.deckOf);
    if (box && isDeck(box)) li.querySelector('input').value = box.name;
    else li.remove();
  }
  for (const b of formBoxes.filter(isDeck)) {
    if (document.querySelector(`#setup-list li[data-deck-of="${CSS.escape(b.id)}"]`)) continue;
    const deck = deckChoice();
    const rows = deck ? optionsOf(deck) : [];
    let row = rows.find((li) => sameName(nameIn(li), b.name) && ['', b.id].includes(li.dataset.box));
    if (!row && rows.some((li) => inBox(li.dataset.box, b.id))) continue; // it goes by another name there: that stays, in the list
    if (!row) {
      const choice = deckChoice() ?? addDeckChoice();
      row = addListRow(editorOf(choice), b.name);
    }
    if (row.contains(document.activeElement)) continue; // still being typed
    row.dataset.box = row.dataset.deckOf = b.id;
    row.querySelector('input').value = b.name;
    row.querySelector('input').readOnly = true; // (it's called what the expansion is)
  }
  for (const choice of document.querySelectorAll('#setup-list .setup-choice')) {
    if ('forDecks' in choice.dataset && !choice.querySelector('li[data-deck-of]') && optionsOf(choice).length < 2) choice.remove(); // only made for them
  }
}

/** Some choices are only there with expansions: what goes with a role one of them brings (the Knaves' captains: Homeland), and what only
 * they have options for (landmarks, hirelings). Those can be set on the expansions as well as on their card. (data-for-boxes: what the
 * first of it comes with.) */
function choicesFollow() {
  for (const div of [...roleChoices(), ...document.querySelectorAll('#setup-list .setup-choice')]) {
    const who = div.querySelector('.choice-for')?.value;
    const rows = optionsOf(div);
    const typed = div.querySelector('.setup-new').value.trim();
    const own = typed || rows.some((li) => !li.dataset.box || li.dataset.deckOf);
    const from = who === undefined || who === 'each' ? (own ? '' : rows[0]?.dataset.box) : who ? rowOf(who)?.dataset.box : undefined;
    if (from) div.dataset.forBoxes = from;
    else if (from === '') delete div.dataset.forBoxes; // (undefined, with no role or options yet, or any more: as it was)
  }
}
/** What an expansion can add to: the roles, each setup choice, and each other way to win (the frogs' dominance comes with Homeland), as
 * { kind: '' or the choice's name, what, title: that with whose it is ("Vagabond character"), one: one of them, rows }. alone: a way with
 * nothing to choose, like a coalition. from: only there with expansions, this one (or these) for a start (see choicesFollow); div: its card; pick: how
 * many a player picks. forRole: it goes with one role; each: every player picks. */
function boxLists() {
  const rows = (list) => rowsIn(list).map((li) => ({ li, name: li.querySelector('input').value.trim() })).filter((x) => x.name);
  const roles = { kind: '', what: $('#role-label').value.trim() || 'Faction', list: $('#role-list'), rows: rows($('#role-list')) };
  const setup = choiceDivs().map((div) => {
    const list = div.querySelector('.setup-options');
    const several = !div.win && (div.querySelector('.setup-several input')?.checked || Number(div.querySelector('.choice-pick input[type=number]')?.value) > 1);
    const there = rows(list);
    const who = div.querySelector('.choice-for');
    const role = who && roleRows().find((x) => x.row === who.value)?.name;
    return { div, from: div.dataset.forBoxes, forRole: Boolean(who) && who.value !== 'each', each: who?.value === 'each', pick: who && div.querySelector(CHOICE_FIELDS.pick).value, kind: div.querySelector('.setup-label').value.trim(), role, list, rows: there, several, decks: there.some((x) => x.li.dataset.deckOf), alone: Boolean(div.win) && !there.length };
  });
  return [roles, ...setup.filter((x) => x.kind).map((x) => ({ ...x, what: x.kind }))].map((x) => {
    const title = x.role ? roleChoiceName(x.what, x.role) : x.what;
    return { ...x, title, one: x.several ? oneOf(title) : title.toLowerCase() }; // Hirelings: "+ hireling"
  });
}
/** What's on one of those lists from this expansion (a deck is one itself). With a choice for its own role, what comes with none as well: it's shown nowhere else. */
const rowsFrom = (l, id) => l.rows.filter(({ li }) => !li.dataset.deckOf && (inBox(li.dataset.box, id) || (l.forRole && inBox(l.from, id) && !li.dataset.box)));
const typedBox = () => $('#exp-new').value.trim(); // typed but "Add" not tapped yet
/** The expansions as they're saved: `boxes`, with what each adds; and what was renamed. */
function readBoxes() {
  const typed = typedBox();
  const all = [...formBoxes, ...(typed ? [{ id: 'xtyped', name: typed }] : [])].map((b) => ({ ...b, name: b.name.trim() })).filter((b) => b.name);
  const lists = boxLists();
  const boxes = boxGroups(all).flatMap(([, list]) => list).map(({ id, name, type, image, credit, players }) => {
    const from = ({ list, rows }) => {
      const typedHere = typedFor(list).filter((x) => inBox(x.box, id));
      return [...rows.filter((x) => inBox(x.li.dataset.box, id) || typedHere.some((y) => y.there && y.name === x.name)), ...typedHere.filter((x) => !x.there)].map((x) => x.name);
    };
    const roles = lists.filter((l) => !l.kind).flatMap(from);
    const setup = Object.fromEntries(lists.filter((l) => l.kind).map((l) => [l.kind, from(l)]).filter(([, options]) => options.length));
    return {
      id: id === 'xtyped' ? store.newId('x') : id,
      name,
      ...(type && { type }),
      ...(image && { image, ...(credit && { credit }) }),
      ...(roles.length && { roles }),
      ...(Object.keys(setup).length && { setup }),
      ...(players && { players }),
    };
  });
  return {
    boxes,
    duplicate: all.map((b) => b.name).find((n, i, names) => names.findIndex((m) => sameName(m, n)) !== i),
    renamed: new Map(all.filter((b) => b.was && b.was !== b.name).map((b) => [b.was, b.name])),
  };
}
/** "New: 2 factions, 1 map · up to 6 players": what an expansion adds. */
function boxAddsText(box) {
  const counts = boxLists().map((l) => [rowsFrom(l, box.id).length, l.one]);
  const fresh = counts.filter(([n]) => n).map(([n, what]) => (n > 1 && what.endsWith('s') ? `${n} ${what}` : plural(n, what))); // (Tools: "3 tools")
  return [fresh.length ? `New: ${fresh.join(', ')}` : '', box.players ? `${fresh.length ? 'up' : 'Up'} to ${plural(box.players, 'player')}` : ''].filter(Boolean).join(' · ');
}
/** Under its name: what it adds; a new one, with nothing filled in yet, says where to do that. */
const boxLineText = (b) => boxAddsText(b) || (b.type ? '' : 'Tap for what it adds');
function renderBoxes() {
  boxesInOrder();
  decksFollow();
  rolesFollow();
  choicesFollow();
  for (const list of formLists()) groupRows(list);
  boxListsShown = boxListsNow(); // first: taking away a field that's being typed in says "changed" halfway, which mustn't draw it again
  const lists = boxLists();
  const groups = boxGroups(formBoxes);
  formBoxes = groups.flatMap(([, list]) => list);
  const typed = groups.some(([type]) => type);
  // The types there are, and two most games could use.
  const types = ['', ...groups.map(([type]) => type).filter(Boolean)];
  for (const type of ['Decks', 'Extras']) if (!types.some((t) => sameName(t, type))) types.push(type);
  const typeOf = (b) => `<p class="exp-label">Type</p>
          <div class="owner-options">${types
            .map((t) => `<label class="owner-opt"><input type="radio" class="visually-hidden" name="box-type-${esc(b.id)}" data-box-type value="${esc(t)}" ${sameName(t, b.type ?? '') ? 'checked' : ''}><span>${esc(t || 'Main')}</span></label>`)
            .join('')}<button type="button" class="link-btn" data-action="box-new" aria-label="Another type for ${esc(b.name)}">+ new</button></div>
          <div class="inline-add" hidden><input class="box-new" data-new-type maxlength="30" autocomplete="off" placeholder="e.g. Hirelings" aria-label="Another type for ${esc(b.name)}"><button type="button" class="btn small" data-action="box-add">Add</button></div>`;
  // A choice that's only there with expansions is set here, as the game's own are on their cards: each field stands for the one on its
  // card (data-choice).
  const choiceHTML = (l) => {
    const { choice } = l.div.dataset;
    const now = (field) => choiceField(choice, field);
    const at = (field) => `data-choice="${choice}" data-choice-field="${field}"`;
    const name = (say) => `<input ${at('label')} value="${esc(now('label').value)}" maxlength="30" autocomplete="off" aria-label="${say}">`;
    const remove = `<button type="button" class="icon-btn" data-action="box-choice-remove" data-choice="${choice}" aria-label="Remove ${esc(l.title)}">✕</button>`;
    return l.forRole || l.each
      ? `<div class="setup-head choice-who"><select class="choice-for" ${at('for')} aria-label="Who picks it"></select></div>
          <div class="setup-head choice-pick"><span>picks</span><input type="number" ${at('pick')} min="1" max="20" value="${esc(now('pick').value)}" inputmode="numeric" aria-label="How many">${name('What they pick')}${remove}</div>`
      : `<div class="setup-head">${name('Setup choice name')}${remove}</div>
          <label class="setup-several"><input type="checkbox" ${at('several')} ${now('several').checked ? 'checked' : ''}><span>More than one per game</span></label>`;
  };
  const things = entityRows();
  // What it adds, to change right there: each row stands for the one on the list of roles or options (data-box-row), with the same in its
  // panel as on the game's own list. A deck is one itself: its restrictions are right on it.
  const addsHTML = (b) => {
    const add = (attrs, what, label, max) =>
      `<div class="inline-add" hidden><input class="box-new" ${attrs} maxlength="${max}" autocomplete="off" placeholder="${esc(what)}" aria-label="${esc(label)}"><button type="button" class="btn small" data-action="box-add">Add</button></div>`;
    const addTo = (l) => add(`data-kind="${esc(l.kind)}"`, `Name of the ${l.one}`, `Another ${l.one} from ${b.name}`, 60);
    const canAdd = (l) => !isDeck(b) && !l.decks; // decks are expansions of their own
    const isHere = (l) => rowsFrom(l, b.id).length || (l.forRole && inBox(l.from, b.id));
    const roleOf = (l) => l.forRole && inBox(l.from, b.id) && l.div.querySelector('.choice-for').value;
    const its = rowsFrom(lists[0], b.id).map(({ li }) => li.dataset.row);
    const picksHTML = (row) =>
      lists
        .filter((l) => roleOf(l) === row)
        .map((l) => listHTML(l, rowsFrom(l, b.id)))
        .join('');
    const listHTML = (l, mine) => {
      const line = ({ li, name }) => `${rowPicHTML(l.list, li.querySelector('input').dataset.original, name)}<input data-box-row="${li.dataset.row}" value="${esc(name)}" maxlength="60" autocomplete="off" aria-label="${esc(l.title)} from ${esc(b.name)}"><button type="button" class="icon-btn" data-action="box-row-remove" aria-label="Remove ${esc(name)}">✕</button>`;
      const panel = ({ li: { dataset: { row } }, name }) =>
        rowPanelHTML(row, !l.kind, l.kind ? '' : add(`data-new-choice data-for="${row}"`, 'What? E.g. Character', `What ${name} picks`, 30) + picksHTML(row));
      // What comes with another expansion as well is after what's just in this one, and says so.
      const others = (x) => x.li.dataset.box.split(' ').filter((id) => id && id !== b.id).join(' ');
      const rowsHTML = (some) => some.map((x) => `<li class="has-panel"><div class="row-line">${line(x)}</div>${panel(x)}</li>`).join('');
      const also = [...new Set(mine.map(others).filter(Boolean))].map((key) => `<p class="exp-label">Also with ${esc(boxNames(key))}</p><ul class="exp-list">${rowsHTML(mine.filter((x) => others(x) === key))}</ul>`);
      const list = `<ul class="exp-list">${rowsHTML(mine.filter((x) => !others(x)))}${canAdd(l) ? `<li class="add-row"><button type="button" class="add-tile" data-action="box-new" data-kind="${esc(l.kind)}" aria-label="${esc(addText(addWord(l.div)))} from ${esc(b.name)}">${esc(addText(addWord(l.div)))}</button>${addTo(l)}</li>` : ''}</ul>${also.join('')}`;
      const set = l.forRole ? inBox(l.from, b.id) : l.from !== undefined;
      return set ? `<div class="box-choice">${choiceHTML(l)}${list}</div>` : `<p class="exp-label">${esc(l.title)}</p>${list}`;
    };
    const rows = lists
      .filter((l) => isHere(l) && !its.includes(roleOf(l)))
      .map((l) => listHTML(l, rowsFrom(l, b.id)))
      .join('');
    const adds = (links) => (links ? `<p class="box-adds"><span class="exp-label">Adds</span> ${links}</p>` : '');
    if (isDeck(b)) {
      const deck = things.find((x) => x.box === b.id);
      return `${rows || '<p class="muted small">You can pick it as the deck when you record a game.</p>'}${deck ? `<div class="panel-lines" data-of="${deck.row}"></div>${adds(restrictLinkHTML(deck.row))}` : ''}`;
    }
    const more = lists.filter((l) => canAdd(l) && !isHere(l) && !l.alone); // what it has none of yet
    const links = more.map((l) => `<button type="button" class="link-btn" data-action="box-new" data-kind="${esc(l.kind)}">+ ${esc(l.one)}</button>`);
    return `${rows}
          ${adds([...links, '<button type="button" class="link-btn" data-action="box-new" data-new-choice>+ choice per game</button>', '<button type="button" class="link-btn" data-action="box-new" data-new-choice data-for="each">+ choice per player</button>'].join(' '))}
          ${more.map(addTo).join('')}
          ${add('data-new-choice', 'What is it? E.g. Map', `Something to pick once per game, from ${b.name}`, 30)}
          ${add('data-new-choice data-for="each"', 'What is it? E.g. Player mat', `Something every player picks, from ${b.name}`, 30)}`;
  };
  const addsAny = (b) => lists.some((l) => rowsFrom(l, b.id).length);
  const itemHTML = (b) => `<details class="box-item" data-box="${esc(b.id)}" ${openBox === b.id ? 'open' : ''}>
        <summary>${boxThumbHTML(b)}<span><strong>${esc(b.name)}</strong><small>${esc(boxLineText(b))}</small></span>${formBoxes.length > 1 ? gripHTML('box-grip', b.name) : ''}</summary>
        <div class="box-body">
          <label class="field beside"><span>Name</span><input data-box-field="name" value="${esc(b.name)}" maxlength="60" autocomplete="off"></label>
          ${typeOf(b)}
          ${addsHTML(b)}
          ${isDeck(b) && !b.players ? '' : `<label class="field beside box-players"><span>Players, up to</span><input type="number" data-box-field="players" value="${b.players ?? ''}" min="1" max="30" inputmode="numeric" placeholder="as before"></label>`}
          <button type="button" class="link-btn danger" data-action="box-remove">Remove ${esc(b.name)}${addsAny(b) ? ' and what it adds' : ''}</button>
        </div>
      </details>`;
  $('#box-list').innerHTML = groups
    .map(
      ([type, list]) => `<section class="box-group" data-type="${esc(type)}">
        ${typed ? `<h4 class="exp-label">${esc(type || 'Main')}${groups.length > 1 ? gripHTML('group-grip', type || 'the main ones') : ''}</h4>` : ''}
        <div class="box-group-list">${list.map(itemHTML).join('')}</div>
      </section>`
    )
    .join('');
  rolesFollow(); // the lists of roles on them
}
/** Drawn again after something got another name, with what you went on to in hand: leaving a field for the next one, or for a button, is
 * what says it changed, so that comes first. */
let mouseIsDown = false;
let redrawAsked = false;
document.addEventListener('mousedown', () => (mouseIsDown = true), true);
document.addEventListener('mouseup', () => (mouseIsDown = false), true);
function redrawBoxes() {
  decksFollow(); // the lists themselves don't wait: Save game may be what's being tapped
  choicesFollow();
  if (redrawAsked) return;
  redrawAsked = true;
  const soon = () => setTimeout(() => {
    redrawAsked = false;
    const all = () => [...$('#box-list').querySelectorAll('input, select, button, summary')];
    const before = all();
    const adding = before.findIndex((el) => el.matches('.box-new') && !el.closest('.inline-add').hidden);
    const focused = before.indexOf(document.activeElement);
    const { selectionStart: from, selectionEnd: to } = before[focused] ?? {}; // where you are in it
    renderBoxes();
    const now = all();
    if (now.length !== before.length) return; // something else went on
    if (adding >= 0) {
      now[adding].closest('.inline-add').hidden = false;
      now[adding].value = before[adding].value;
    }
    if (focused >= 0) now[focused].focus();
    if (from != null) now[focused].setSelectionRange(from, to);
  });
  if (mouseIsDown) document.addEventListener('mouseup', soon, { once: true, capture: true }); // (the click comes right after)
  else soon();
}
/** The lists above changed (a role added, renamed, removed): so did what an expansion can add. */
let boxListsShown = '';
const boxListsNow = () => JSON.stringify([boxLists().map((l) => [l.kind, l.one, l.several, l.from, l.pick, l.rows.map((x) => [x.name, x.li.dataset.box])]), restrictionLines().map(({ kind, two }) => [kind, ...two.map((x) => x?.row)])]);
function boxesFollowLists() {
  if (!redrawAsked && boxListsNow() !== boxListsShown && !$('#box-list').contains(document.activeElement)) renderBoxes();
}
function loadBoxes(game) {
  formBoxes = boxesOf(game).map(({ id, name, type, image, credit, players }) => ({ id, name, type, image, credit, players, was: name }));
  openBox = null;
  $('#exp-new').value = '';
  closeAdd($('#exp-new'));
  renderBoxes();
}
function addBox() {
  const name = typedBox();
  const input = $('#exp-new');
  if (!name) return input.focus();
  input.value = '';
  if (formBoxes.some((b) => sameName(b.name, name))) {
    toast(`${name} is already on the list.`, 'error');
  } else {
    const id = store.newId('x');
    const deck = [...(deckChoice()?.querySelectorAll('li[data-row]:not([data-deck-of]) input') ?? [])].find((el) => sameName(el.value, name)); // there already, as an option
    formBoxes.push(deck ? { id, name: deck.value.trim(), type: formBoxes.find(isDeck)?.type ?? 'Decks' } : { id, name });
    renderBoxes();
    formTouched();
  }
  input.focus();
}
/** Another faction or map that comes with this expansion: onto its list too. */
function addToBox(input) {
  const name = input.value.trim();
  const { box } = input.closest('.box-item').dataset;
  if (!name) return input.focus();
  if ('newType' in input.dataset) return setBoxType(box, formBoxes.find((b) => sameName(b.type ?? '', name))?.type ?? name);
  if ('newChoice' in input.dataset) {
    // Something the game itself has no choice of: a setup choice for it, once per game, or by every player, or by a role of its own.
    const each = input.dataset.for === 'each';
    const who = rowOf(input.dataset.for);
    const there = boxLists().find((l) => sameName(l.what, name));
    if (there && (who || each)) return toast(`There’s “${there.what}” already: give this one another name.`, 'error');
    if (!there) {
      const choice = addSetupChoice(who ? { for: nameInRow(who) } : { each: each || undefined });
      choice.dataset.forBoxes = box;
      choice.querySelector('.setup-label').value = name;
      if (who) rowAtHand = input.dataset.for;
    }
    renderBoxes();
    formTouched();
    return typeNew(newInBox(box, boxLists().find((l) => sameName(l.what, name)).kind));
  }
  const { kind } = input.dataset;
  const list = boxLists().find((l) => l.kind === kind);
  const there = list.rows.find((x) => sameName(x.name, name));
  if (there) comesWith(there.li, box);
  const li = there?.li ?? addListRow({ list: list.list, what: kind ? 'option' : 'role' }, name, '', box);
  if (!kind) rowAtHand = li.dataset.row;
  renderBoxes();
  formTouched();
  typeNew(newInBox(box, kind)); // maybe one more
}
const newInBox = (box, kind) => document.querySelector(`.box-item[data-box="${CSS.escape(box)}"] .box-new[data-kind="${CSS.escape(kind)}"]`);
/** Another type: it goes to the end of those. */
function setBoxType(id, type) {
  const box = formBoxes.find((b) => b.id === id);
  box.type = sameName(type, 'Main') ? '' : type;
  formBoxes = [...formBoxes.filter((b) => b !== box), box];
  renderBoxes();
  document.querySelector(`.box-item[data-box="${CSS.escape(id)}"] [data-box-type]:checked`).focus(); // it's somewhere else now
  formTouched();
}
/** "+ new": the box to type it in. */
function typeNew(input) {
  for (const el of input.closest('.box-body').querySelectorAll('.inline-add')) if (!el.querySelector('input').value.trim()) el.hidden = true; // one at a time
  input.closest('.inline-add').hidden = false;
  input.focus();
}
$('#box-list').addEventListener('click', (e) => {
  const summary = e.target.closest('.box-item > summary');
  if (!summary) return;
  if (e.target.closest('.box-grip') || summary.parentElement.matches('.dragging')) return e.preventDefault(); // moved: not opened
  e.preventDefault(); // opened here: the one that was open folds, and what this one can add is up to date
  const { box } = summary.parentElement.dataset;
  openBox = openBox === box ? null : box;
  renderBoxes();
  document.querySelector(`.box-item[data-box="${CSS.escape(box)}"] > summary`)?.focus();
});
// Their order is the same everywhere: on the card, on your copy, and when you record a game.
// Dragged under another heading, one becomes that type; a heading takes all of its own along.
function boxesMoved() {
  formBoxes = [...document.querySelectorAll('#box-list .box-item')].map((el) => {
    const box = formBoxes.find((b) => b.id === el.dataset.box);
    box.type = el.closest('.box-group').dataset.type;
    return box;
  });
  formTouched();
}
/** Drawn again (a type nobody has any more goes), with the one you moved still in hand for the arrow keys. */
const boxesDropped = (grip) => {
  renderBoxes();
  document.querySelector(`#box-list ${grip}`)?.focus({ preventScroll: true });
};
bindReorder($('#box-list'), {
  item: '.box-item',
  grip: '.box-grip',
  lists: '.box-group-list',
  moved: boxesMoved,
  dropped: (el) => boxesDropped(`[data-box="${CSS.escape(el.dataset.box)}"] .box-grip`),
});
bindReorder($('#box-list'), {
  item: '.box-group',
  grip: '.group-grip',
  moved: boxesMoved,
  dropped: (el) => boxesDropped(`[data-type="${CSS.escape(el.dataset.type)}"] .group-grip`),
});
/** Changed in a field that stands for the one on a card or in a restriction (data-choice): there as well. */
function passOn(t) {
  const { choice, choiceField: field } = t.dataset;
  const real = choiceField(choice, field);
  const line = real.closest('.restriction');
  if (field === 'several') real.checked = t.checked;
  else if (field === 'kind') {
    // It's meant as it reads here, also under the second of the two: this one, how, and the other. It stays like that.
    const other = t.parentElement.querySelector('.restriction-that'); // (none: from how many players)
    if (other) other.dataset.choiceField = 'that';
    [t.closest('.panel-lines').dataset.of, t.value === 'from' ? '' : other?.value ?? ''].forEach((row, i) => chooseRow(line.querySelector(`.restriction-${ENDS[i]}`), row));
    real.value = t.value;
  } else if (real.matches('select')) chooseRow(real, t.value); // (rolesFollow fills in the rest)
  else if (field !== 'label' || t.value.trim()) real.value = t.value; // (it keeps a name)
}
for (const section of ['#roles-section', '#setup-section', '#way-list', '#team-list']) {
  $(section).addEventListener('input', (e) => {
    if (e.target.closest('.panel-lines')) passOn(e.target);
  });
}
// Tapped a name: its panel is open from then on. (After the tap: nothing moves away from under it.)
$('#game-form').addEventListener('focusin', (e) => {
  if (!e.target.matches('.has-panel > .row-line > input')) return;
  const row = rowIdOf(e.target.closest('.has-panel'));
  if (row === rowAtHand) return;
  const take = () => goToRow(row, e.target);
  if (mouseIsDown) document.addEventListener('mouseup', take, { once: true, capture: true });
  else take();
});
$('#box-list').addEventListener('input', (e) => {
  const box = formBoxes.find((b) => b.id === e.target.closest('.box-item')?.dataset.box);
  const { boxField, choiceField: field } = e.target.dataset;
  if (!box) return;
  if (field) passOn(e.target);
  if (e.target.dataset.boxRow) {
    document.querySelector(`#game-form li[data-row="${e.target.dataset.boxRow}"] input`).value = e.target.value;
    boxListsShown = boxListsNow(); // it's what is shown
  }
  if (boxField === 'name') box.name = e.target.value.trim() || box.name;
  if (boxField === 'players') box.players = e.target.value ? Math.min(30, Math.max(1, Math.round(Number(e.target.value)))) : undefined;
});
$('#box-list').addEventListener('change', (e) => {
  const t = e.target;
  const id = t.closest('.box-item')?.dataset.box;
  const box = formBoxes.find((b) => b.id === id);
  if (!box) return;
  if ('boxType' in t.dataset) {
    return setBoxType(id, t.value);
  } else if (t.dataset.choiceField === 'for') {
    if (rowOf(t.value)) rowAtHand = t.value; // it's under who that is now, with its name in hand
    renderBoxes();
    $(`#box-list [data-choice="${t.dataset.choice}"][data-choice-field="label"]`).focus();
  } else if (t.dataset.choiceField || t.dataset.boxField === 'name') {
    redrawBoxes(); // it's called something else everywhere
  } else if (t.dataset.boxField === 'players' || t.dataset.boxRow) {
    t.closest('.box-item').querySelector('summary small').textContent = boxLineText(box);
  }
  formTouched();
});
function updateRolePlaceholder() {
  const label = $('#role-label').value.trim() || 'Faction';
  $('#role-new').placeholder = label === 'Faction' ? 'E.g. Marquise de Cat' : '';
}

/* ---------- Adding a game: first which one ----------
   As its name is typed, the games already on the site, and their expansions: tap it and a copy goes in your library (or, a card game, you know
   it). None of them?
   Then it's a new one, and the rest of the form says how it's played. */
let gameSearchTimer = null;
function gameFoundHTML(list, q) {
  const mine = formOwner === myPerson();
  const known = new Set(cardGamesOf(formOwner).map((g) => g.id));
  const row = (pic, name, about, act) =>
    `<li class="find-row gf-row">${pic}<span class="find-name">${esc(name)}${about ? `<span class="muted small">${esc(about)}</span>` : ''}</span><span class="find-act">${act}</span></li>`;
  const gameRow = (g) => {
    const here = gameById(g.id);
    const cards = isCardGame(g);
    const have = known.has(g.id) || Boolean(here && (!dbRows() || ownersOf(here).includes(formOwner)));
    const players = g.min_players && g.max_players ? (g.min_players === g.max_players ? `${g.min_players} players` : `${g.min_players}–${g.max_players} players`) : '';
    const facts = [players, g.play_time ? `~${g.play_time} min` : '', g.family ? `${g.family} family` : '', g.coop ? 'Co-op' : ''].filter(Boolean).join(' · ');
    const pic = cards ? `<span class="gf-img">${CARDS}</span>` : here?.image ? `<img class="gf-img" src="${esc(here.image)}" alt="" loading="lazy">` : `<span class="gf-img">${esc(initials(g.name))}</span>`;
    const act = have
      ? `<span class="muted small">${cards && dbRows() ? `${mine ? 'You know' : `${esc(playerName(formOwner))} knows`} it` : 'In the library'}</span>`
      : formMode === 'suggest'
        ? `<button type="button" class="btn small primary" data-action="suggest-found" data-id="${esc(g.id)}">Suggest it</button>`
        : `<button type="button" class="btn small primary" data-action="own-game" data-id="${esc(g.id)}">${cards ? (mine ? 'I know it' : 'Knows it') : iHaveIt(formOwner)}</button>`;
    return row(pic, g.name, facts, act);
  };
  const boxRow = (g, b) => {
    const here = sharedGame(g.id);
    const have = Boolean(here) && copiesOf(here, b.id).some((c) => c.includes(formOwner));
    return row(
      `<span class="gf-img">${esc(initials(b.name))}</span>`,
      b.name,
      `Expansion for ${g.name}`,
      have ? '<span class="muted small">In the library</span>' : `<button type="button" class="btn small primary" data-action="own-game" data-id="${esc(g.id)}" data-box="${esc(b.id)}">${iHaveIt(formOwner)}</button>`
    );
  };
  // An expansion is found by its own name; its game only comes along when it's called that too.
  const named = (g) => !g.boxes?.length || g.name.toLowerCase().includes(q.toLowerCase());
  const found = list.flatMap((g) => [...(named(g) ? [gameRow(g)] : []), ...(formMode === 'suggest' ? [] : (g.boxes ?? []).slice(0, 5).map((b) => boxRow(g, b)))]);
  return `${found.length ? `<ul class="find-results">${found.join('')}</ul>` : ''}<button type="button" class="add-tile" data-action="new-game">+ ${found.length ? 'None of these: add' : 'Add'} a new ${$('#game-form').dataset.kind === 'cards' ? 'card game' : 'game'} called “${esc(q)}”</button>`;
}
function searchGamesAsTyped() {
  const box = $('#game-found');
  const form = $('#game-form');
  clearTimeout(gameSearchTimer);
  const q = form.elements.name.value.trim();
  box.hidden = true;
  if (form.dataset.step !== 'which' || q.length < 2) return;
  $('#game-error').textContent = '';
  const show = (list) => {
    box.innerHTML = gameFoundHTML(list, q);
    box.hidden = false;
  };
  const cards = form.dataset.kind === 'cards';
  // Card games are all here already, for everyone (as everything is without the database). They're found as a board game too: it's what you
  // type that says which. Only, nobody suggests one: you know it or you don't.
  const here = state.data.library
    .filter((g) => (isCardGame(g) ? formMode !== 'suggest' : !cards && !dbRows()) && [g.name, gameName(g.id)].some((n) => n.toLowerCase().includes(q.toLowerCase())))
    .map(({ id, name, kind, minPlayers, maxPlayers, playTime, family, coop }) => ({ id, name, kind, min_players: minPlayers, max_players: maxPlayers, play_time: playTime, family, coop }))
    .slice(0, 8);
  if (cards || !dbRows()) return show(here);
  if (here.length) show(here); // the rest in a moment
  gameSearchTimer = setTimeout(async () => {
    const list = await db.searchGames(q).catch(() => []);
    if (form.elements.name.value.trim() === q && form.dataset.kind !== 'cards' && form.dataset.step === 'which') show([...list, ...here]); // (not typed on, or a card game after all)
  }, 250);
}
$('#game-form').elements.name.addEventListener('input', searchGamesAsTyped);

/** Adding one starts with which; the rest of the form is for one that isn't here yet. */
function setFormStep(step) {
  $('#game-form').dataset.step = step;
  $('#name-label').textContent = step === 'which' ? 'Which game?' : 'Name';
}
/** It isn't here yet: how it's played. */
function addNewGame() {
  const form = $('#game-form');
  const name = form.elements.name.value.trim();
  const here = state.data.library.find((g) => [g.name, gameName(g.id)].some((n) => sameName(n, name)));
  $('#game-error').textContent = !name ? 'Type its name first.' : here ? `${here.name} is here already${$('#game-found').hidden ? '.' : ': tap it under the name.'}` : '';
  if (!name || here) return form.elements.name.focus();
  setFormStep('new');
  $('#game-found').hidden = true;
  window.scrollTo(0, 0);
  $('#game-title').focus({ preventScroll: true });
}

/** It's here: into the library you're adding to, and on to its page there (or back to the game you were recording). box: one of its expansions. */
async function ownGame(id, box = null) {
  const owner = formOwner;
  const family = box ? '' : formFamily;
  try {
    const result = await db.ownGame(id, owner === myPerson() ? null : owner, box);
    await refreshFromDatabase();
    const whose = owner === myPerson() ? 'your' : `${playerName(owner)}’s`;
    const game = sharedGame(id);
    // Added to go with others, and it doesn't say yet what it goes with: now it does.
    if (family && game && !familyOf(game) && familyKey(game) !== family.toLowerCase()) {
      await persist(`Put ${game.name} with ${family}`, (data) => void (data.library.find((g) => g.id === id).family = family));
    }
    toast(result.already ? `${result.name} is already in ${whose} library.` : `${result.name} is in ${whose} library now.${result.asked?.length ? ` Asked ${joinNames(result.asked)} whether you share it.` : ''}`);
    if (!box && !result.already) state.libAdding = { page: id, game: id };
    gameAdded(id, owner);
  } catch (err) {
    toast(err.message, 'error');
  }
}
function gameAdded(id, owner) {
  if (state.returnToRecord && draft) {
    chooseGame(id);
    leaveForm('#record');
  } else leaveForm(libraryHash(state.libOwner ?? (dbRows() ? owner : null), id));
}

/** Board game or card game: card games hide what only physical games have (expansions, roles), and have their notes and colour here. */
function setFormKind(kind) {
  const form = $('#game-form');
  form.dataset.kind = kind;
  form.elements.kind.value = kind;
  form.elements.family.placeholder = kind === 'cards' ? CARD_GAMES : 'e.g. Bohnanza'; // what it goes with unless you say
  if (formMode === 'new') $('#game-title').textContent = kind === 'cards' ? 'Add a card game' : 'Add a game';
}

/** What a game is and how it's played. owner: whose library a new one goes into (suggest: whether they want it is up to them), or who plays
 * a card game like this; else whose library you're in, or yours. */
let formMode = 'new'; // 'suggest' (a new one for a friend who has joined), 'edit', or 'propose' (you don't have it: all you can do is suggest a change)
let formOwner = null;
let formFamily = ''; // the family you're adding one to, from its page
function fillGameForm(id = null, { kind = 'board', owner = null, suggest = false, family = '' } = {}) {
  const form = $('#game-form');
  let game = id ? sharedGame(id) : null;
  formMode = suggest ? 'suggest' : !game ? 'new' : canEditDetails(game) ? 'edit' : 'propose';
  formFamily = family;
  formOwner = suggest ? owner : [owner, state.libOwner, myPerson()].find((p) => p && canManagePerson(p)) ?? null;
  if (isCardGame(game)) game = asPlayedBy(game, formOwner);
  $('#game-found').hidden = true;
  $('#game-found').innerHTML = '';
  state.editingGameId = id;
  form.reset();
  $('#game-error').textContent = '';
  form.dataset.mode = formMode;
  setFormStep(game ? '' : 'which');
  $('#game-title').textContent = game?.name ?? (suggest ? `Suggest a game for ${playerName(owner)}` : 'Add a game');
  const copy = hasCopyPage(game) && ` <a class="link-btn" href="#copy/${encodeURIComponent(id)}">${esc(copyTitle(copyOwner(game)))} ›</a>`;
  $('#game-note').hidden = !game || isCardGame(game);
  $('#game-note').innerHTML =
    formMode === 'propose' ? 'You don’t have it yourself: what you change goes to a vote among those who do.' : `How it’s played, the same for everyone who has it.${copy || ''}`;
  for (const key of ['name', 'family', 'minPlayers', 'maxPlayers', 'playTime', 'decks']) form.elements[key].value = game?.[key] ?? '';
  if (!game) form.elements.family.value = family;
  form.elements.notes.value = (isCardGame(game) && game.notes) || '';
  $('#family-list').innerHTML = families().map((f) => `<option value="${esc(f)}"></option>`).join('');
  form.elements.jokers.checked = Boolean(game?.jokers);
  form.elements.against.value = isCoopGame(game) ? 'game' : inTeams(game) ? 'teams' : 'all';
  form.elements.ends.value = game?.winnerOnly === true ? 'winner' : 'places';
  loadTeams(sidesOf(game) ?? []);
  formTeamSize = game?.teamSize;
  formNoTurns = game?.noTurns;
  formColor = (isCardGame(game) && game.color) || '';
  copyPictures = {};
  formScenarios = { count: game?.scenarioCount, label: game?.scenarioLabel, text: game?.scenarioCount ? many(scenarioLabel(game)) : '', versus: !isCoopGame(game) };
  form.elements.coopEnds.value = game?.scenarioCount ? 'scenarios' : 'won';
  form.elements.scenarioCount.value = game?.scenarioCount ?? '';
  form.elements.scenarioLabel.value = formScenarios.text;
  setFormKind(game ? (isCardGame(game) ? 'cards' : 'board') : kind);
  formPictures = game?.pictures ?? {};
  loadList(editorFor('role'), rolesOf(game), (x) => idsOf(roleBoxes(game, x)));
  rowAtHand = '';
  $('#setup-list').innerHTML = $('#role-picks').innerHTML = $('#restriction-list').innerHTML = '';
  loadList(editorFor('way'), []);
  setPointsWay(hasPoints(game) ? game.lowWins === true : null);
  if (pointsApart(game)) pointsRow().hidden = true;
  setNobodyWay(game?.canLose === true);
  for (const c of choicesOf(game)) {
    if (!isRestriction(c)) addSetupChoice(c, (o) => idsOf(optionBoxes(game, c.label, o)));
  }
  loadRestrictions(game);
  for (const { points, team } of goalsOf(game)) {
    if (byCount(points)) {
      goalsByCount = true;
      for (const [n, x] of Object.entries(points)) formGoals.set(withCount(n), String(x));
    } else if (!team) formGoals.set('', String(points));
    else if (teamCards().some((li) => nameInRow(li) === team)) teamGoal(teamCards().find((li) => nameInRow(li) === team)).value = points;
  }
  loadSizes(game);
  $('#setup-section').open = false;
  $('#role-label').value = game?.roleLabel ?? '';
  updateRolePlaceholder();
  loadBoxes(game);
  $('#roles-section').open = false;
  $('#family-section').open = false;
  $('#exp-section').open = false;
  // Card games aren't suggested; and a game someone else has (or knows) stays what it is.
  $('#game-form .game-kind').hidden =
    ['suggest', 'propose'].includes(formMode) || Boolean(game && dbRows() && (!mayChange(game) || holdersOf(game).some((p) => !canManagePerson(p))));
  $('#cards-note').hidden = Boolean(game); // editing one starts with its name, not an explanation
  $('#suggest-note').hidden = formMode !== 'suggest';
  $('#suggest-note').textContent =
    formMode === 'suggest' ? `${playerName(owner)} gets it on their page: they add it to their library (or change it first), or say no thanks.` : '';
  $('#game-save').textContent = ['suggest', 'propose'].includes(formMode) ? 'Send suggestion' : 'Save game';
  renderColorOptions('#cards-look', id);
  formTouched();
  // With room for it, what's filled in is open straight away; on a phone the headings say what's there.
  const roomy = matchMedia('(min-width: 900px)').matches;
  for (const section of form.querySelectorAll('.plus-section')) section.open = roomy && Boolean(section.querySelector('.sum-count').textContent);
  formAtOpen = gameFormNow();
  (game ? $('#game-title') : form.elements.name).focus({ preventScroll: true }); // a new game starts with its name; editing one doesn't pop up the keyboard
}

/* ---------- Pages with a form: #game to add a game, #game/<id> for how one is played, #copy/<id> for your copy of it (or /<expansion>) ----------
   They're in index.html beside #view, and only filled in when you come to them (route): drawing the rest again leaves them alone. */
const FORMS = {
  game: { now: gameFormNow, fill: fillGameForm },
  copy: { now: copyNow, fill: fillCopy },
};
let formAsked = null; // what it's for, from the button that opened it: { view, id, … }; none when it's opened by its address
let formFrom = { hash: '#home', label: 'Your page', y: 0 }; // where it goes back to, and how far down that was
let formAtOpen = null; // what it said when it opened, to ask before that's lost; null: nothing to lose
/** instead: in the place of the page you're on, so Back doesn't open that again. */
function openForm(view, id, { instead = false, box = null, ...asked } = {}) {
  formAsked = { view, id, ...asked };
  if (instead) formAtOpen = null;
  history[instead ? 'replaceState' : 'pushState'](null, '', `#${[view, id, box].filter(Boolean).map(encodeURIComponent).join('/')}`);
  route(); // right away, not a moment later: a phone only brings up its keyboard within the tap
}
const openGame = (id = null, asked) => openForm('game', id, asked);
const openCopy = (id, asked) => openForm('copy', id, asked);
/** The page in the address, for route. */
function showForm(view, id) {
  FORMS[view].fill(id, formAsked?.view === view && formAsked.id === id ? formAsked : {});
  formAsked = null;
  $(`#${view}-back`).href = formFrom.hash;
  $(`#${view}-back`).textContent = `‹ ${formFrom.label}`;
  document.title = `${$(`#${view}-title`).textContent} · BBBGBB`;
}
/** Everything in it, to tell whether something was changed. Looking for which game to add is nothing to lose. */
function gameFormNow() {
  const form = $('#game-form');
  return form.dataset.step === 'which' ? 'which' : JSON.stringify([readGameForm().fields, form.elements.changeNote.value]);
}
/** Going to another page: false when there's something to lose and you'd rather stay. */
function mayLeaveForm() {
  if (formAtOpen && FORMS[state.view].now() !== formAtOpen && !confirm('Leave without saving? What you changed here will be lost.')) {
    history.pushState(null, '', state.hash);
    return false;
  }
  formAtOpen = null;
  state.returnToRecord = false;
  closePictureSearch();
  if (state.db?.stale) setTimeout(refreshWhenFree, 0); // others saved something meanwhile
  return true;
}
/** Saved, or never mind: back to where you came from. (In its place, so Back doesn't open the form again.) */
function leaveForm(to = formFrom.hash) {
  formAtOpen = null;
  history.replaceState(null, '', to);
  route();
}

/* What changes in a game, shown the way git does: only what's different, each under what it's about, with what comes (+), what goes (−) and
   what's just somewhere else or called something else now (~). The lists themselves, mostly the same before and after, aren't repeated. */
/** The details that are one value, by column: what they're called, and what one says ('' for nothing). Several columns can be one thing. */
const yesNo = (v) => (v ? 'yes' : 'no');
const GAME_VALUES = [
  [['name'], 'Name'],
  [['family'], 'Family'],
  [['min_players'], 'Min players'],
  [['max_players'], 'Max players'],
  [['play_time'], 'Play time', (g) => g.play_time && `${g.play_time} min`],
  [['decks'], 'Decks'],
  [['jokers'], 'Jokers', (g) => yesNo(g.jokers)],
  [['coop', 'team_size'], 'Who plays against whom', (g) => (g.coop ? 'Cooperative' : g.team_size ? 'In teams' : 'Everyone for themselves')],
  [['sides'], 'Team names', (g) => g.sides?.join(' vs ')],
  [['setup'], 'Players in a team', (g) => sizesText(sizesOf(g), seats(g.max_players, g.boxes))],
  [['winner_only', 'scenario_count', 'scenario_label'], 'How it ends', (g) => {
    const chapters = g.scenario_count ? plural(g.scenario_count, (g.scenario_label || 'Scenario').toLowerCase()) : '';
    if (g.coop) return chapters ? `Chapter by chapter: ${chapters}` : 'Won or lost';
    return `${g.winner_only ? 'Winners and losers' : '1st, 2nd, 3rd…'}${chapters && `, ${chapters}`}`;
  }],
  [['no_turns'], 'No turn order', (g) => yesNo(g.no_turns)],
  [['role_label'], 'Roles are called'],
  [['notes'], 'Notes'],
];
const GAME_LISTS = ['roles', 'setup', 'boxes', 'scores_points', 'low_wins', 'can_lose'];
/** What's different between two rows of a game, in the order of its form: [{ title, tag, from, to }] for one value, or [{ title, tag, lines:
 * [{ sign: '+' | '−' | '~', text, note, n }] }] for a list. tag: 'new' or 'gone', for a whole choice; n: how many a line is about, if not one. */
function gameDiff(was, now) {
  const groups = [];
  for (const [cols, title, say = (g) => g[cols[0]]] of GAME_VALUES) {
    const [from, to] = [was, now].map((g) => String(say(g) || ''));
    if (from !== to) groups.push({ title, from, to });
  }
  const [a, b] = [was, now].map((g) => ({ ...g, roles: g.roles ?? [], boxes: g.boxes ?? [], setup: g.setup ?? [], scoresPoints: g.scores_points, lowWins: g.low_wins }));
  const gone = (from, to) => from.filter((x) => !to.includes(x));
  const moved = (from, to) => from.filter((x) => to.includes(x)).join('\n') !== to.filter((x) => from.includes(x)).join('\n');
  const inAnotherOrder = { sign: '~', text: 'In another order' };
  const group = (title, lines, tag = '') => lines.length && groups.push({ title, tag, lines });

  // Expansions: which there are, and what they're called; what each adds is on the lists it adds to.
  const newBoxes = b.boxes.filter((x) => !a.boxes.some((y) => y.id === x.id));
  const goneBoxes = a.boxes.filter((x) => !b.boxes.some((y) => y.id === x.id));
  const boxLines = [
    ...[['−', goneBoxes], ['+', newBoxes]].flatMap(([sign, boxes]) =>
      boxGroups(boxes).map(([note, list]) => ({ sign, note, n: list.length, text: list.map((x) => `${x.name}${x.players ? ` (up to ${plural(x.players, 'player')})` : ''}`).join(', ') }))
    ),
    ...b.boxes.flatMap((x) => {
      const old = a.boxes.find((y) => y.id === x.id);
      const what = old && [
        old.name !== x.name ? `now called ${x.name}` : '',
        (old.type ?? '') !== (x.type ?? '') ? (x.type ? `under ${x.type}` : 'a main expansion') : '',
        (old.players ?? 0) !== (x.players ?? 0) ? (x.players ? `up to ${plural(x.players, 'player')}` : 'no more players than without it') : '',
      ].filter(Boolean);
      return what?.length ? [{ sign: '~', text: `${old.name}: ${what.join(', ')}` }] : [];
    }),
    ...(moved(a.boxes.map((x) => x.id), b.boxes.map((x) => x.id)) ? [inAnotherOrder] : []),
  ];

  /** A list's names: what goes and comes, by the expansion it's with, and what's with another one now. boxes(x): those it's with, before
   * and now. An expansion that is what you pick (a deck) is among the expansions already. */
  const names = (from, to, boxes) => {
    const own = (x, list) => list.some((y) => sameName(y.name, x));
    const by = (sign, list, at, say) => {
      const notes = new Map();
      for (const x of list) {
        const note = say(boxes[at](x).filter((y) => !sameName(y.name, x)).map((y) => y.name));
        notes.set(note, [...(notes.get(note) ?? []), x]);
      }
      return [...notes].map(([note, xs]) => ({ sign, text: xs.join(', '), note, n: xs.length }));
    };
    const ids = (at, x) => boxes[at](x).map((y) => y.id).sort().join();
    return [
      ...by('−', gone(from, to).filter((x) => !own(x, goneBoxes)), 0, (from) => from.join(' or ')),
      ...by('+', gone(to, from).filter((x) => !own(x, newBoxes)), 1, (from) => from.join(' or ')),
      ...by('~', to.filter((x) => from.includes(x) && !own(x, newBoxes) && ids(0, x) !== ids(1, x)), 1, (from) => (from.length ? `now with ${from.join(' or ')}` : 'now in the game itself')),
      ...(moved(from, to) ? [inAnotherOrder] : []),
    ];
  };
  group('Player roles', names(a.roles, b.roles, [(x) => roleBoxes(a, x), (x) => roleBoxes(b, x)]));

  // The choices. One with another name and mostly the same in it is the same one, as with a file in git.
  const [before, after] = [a, b].map((g) => choicesOf(g).filter((c) => !isRestriction(c)));
  const old = new Map(); // a choice now → what it was
  for (const c of after) old.set(c, before.find((x) => x.label === c.label));
  for (const c of after.filter((x) => !old.get(x))) {
    const same = (x) => 2 * x.options.filter((o) => c.options.includes(o)).length;
    old.set(c, before.find((x) => ![...old.values()].includes(x) && Boolean(x.win) === Boolean(c.win) && same(x) > 0 && same(x) >= Math.max(x.options.length, c.options.length)));
  }
  const nowCalled = (label) => after.find((c) => old.get(c)?.label === label)?.label ?? label;
  const title = (c) => (c.for ? roleChoiceName(c.label, c.for) : c.label);
  const rules = (c) => [c?.several && 'More than one per game', c?.for && `${c.for} picks ${c.pick}`, c?.each && `Every player picks ${c.pick}`].filter(Boolean);
  const choice = (c, was) => {
    const label = was?.label ?? c?.label;
    group(
      title(c ?? was),
      [
        ...(c && was && c.label !== was.label && !c.win ? [{ sign: '~', text: `Was called ${was.label}` }] : []),
        ...(c ? gone(rules(was), rules(c)).map((text) => ({ sign: '−', text })) : []),
        ...gone(rules(c), rules(was)).map((text) => ({ sign: '+', text })),
        ...names(was?.options ?? [], c?.options ?? [], [(x) => optionBoxes(a, label, x), (x) => optionBoxes(b, c?.label, x)]),
      ],
      !was ? 'new' : !c ? 'gone' : ''
    );
  };
  const goneChoices = before.filter((c) => ![...old.values()].includes(c));
  after.filter((c) => !c.win).forEach((c) => choice(c, old.get(c)));
  goneChoices.filter((c) => !c.win).forEach((c) => choice(null, c));
  if (moved(before.map((c) => nowCalled(c.label)), after.map((c) => c.label))) group('Game setup', [inAnotherOrder]);

  // The ways to win, points and nobody among them, and what there is to pick for one.
  const ways = (g) => [
    ...(hasPoints(g) && !g.coop ? [`${pointsApart(g) ? 'Points' : pointsWay(g)}${goalsOf(g).length ? ` (${goalsText(goalsOf(g), seats(g.max_players, g.boxes))})` : ''}`] : []),
    ...waysOf(g).map((c) => `${c.label}${c.win.shares ? ' (joins another player)' : ''}`),
    ...(g.can_lose ? [GAME_WINS] : []),
  ];
  const wayLines = [['−', gone(ways(a), ways(b))], ['+', gone(ways(b), ways(a))]].flatMap(([sign, list]) => (list.length ? [{ sign, text: list.join(', '), n: list.length }] : []));
  group('Ways to win', wayLines);
  after.filter((c) => c.win).forEach((c) => choice(c, old.get(c)));
  goneChoices.filter((c) => c.win).forEach((c) => choice(null, c));
  group('Expansions', boxLines);

  // The restrictions, each thing's together: "Dominance excludes Vagabond, Most points".
  const restrictions = (g, called) =>
    restrictionsOf(g).map((r) => {
      const two = r.options.map((x, i) => (POINTS_WAYS.includes(r.of[i]) ? ' points' : `${called(r.of[i])}\n${x === r.of[i] ? called(x) : x}`));
      return { ...r, key: [r.kind, r.from, ...(RELATIONS[r.kind].both ? two.sort() : two)].join('\n') };
    });
  const [were, are] = [restrictions(a, nowCalled), restrictions(b, (x) => x)];
  const but = (list, other) => list.filter((r) => !other.some((x) => x.key === r.key));
  group(
    'Restrictions',
    [['−', but(were, are)], ['+', but(are, were)]].flatMap(([sign, list]) => {
      const lines = new Map();
      for (const r of list) {
        const key = `${r.kind}\n${r.options[0]}${r.kind === 'from' ? r.from : ''}`;
        const line = lines.get(key);
        lines.set(key, line ? { sign, text: `${line.text}, ${r.options[1]}`, n: line.n + 1 } : { sign, text: restrictionText(r.kind, r.options, r.from), n: 1 });
      }
      return [...lines.values()];
    })
  );
  return groups;
}
const DIFF_LINES = 12; // with more than these, each list is folded to how many come and go: tap it for which
/** Changes to a game, as that. `changes` and `was` by column: what it becomes, and was (a vote has just those columns); game: its id. */
function changeListHTML(changes, was, game) {
  const cols = [...GAME_VALUES.flatMap(([x]) => x), ...GAME_LISTS];
  if (!cols.some((col) => col in (changes ?? {}))) return '';
  const before = { ...gameRow({ id: game }), ...was };
  const signs = { '+': ['add', 'added'], '−': ['del', 'removed'], '~': ['mod', 'changed'] };
  const line = ({ sign, text, note }) =>
    `<span class="d-line d-${signs[sign][0]}"><b role="img" aria-label="${signs[sign][1]}">${sign}</b><span>${esc(text)}${note ? ` <small>${esc(note)}</small>` : ''}</span></span>`;
  const values = ({ from, to }) =>
    [from, to].some((x) => x.length > 40)
      ? [from && { sign: '−', text: from }, to && { sign: '+', text: to }].filter(Boolean).map(line).join('')
      : from && to
        ? `<span class="d-line"><span><del>${esc(from)}</del> → <ins>${esc(to)}</ins></span></span>`
        : line({ sign: to ? '+' : '−', text: to || from });
  const groups = gameDiff(before, { ...before, ...changes });
  const long = groups.length > 1 && groups.reduce((n, g) => n + (g.lines?.length ?? 1), 0) > DIFF_LINES;
  const counts = (g) =>
    Object.entries(signs).map(([sign, [look, says]]) => {
      const n = g.lines.filter((x) => x.sign === sign).reduce((sum, x) => sum + (x.n ?? 1), 0);
      return n ? `<b class="d-${look}" role="img" aria-label="${n} ${says}">${sign}${n}</b>` : '';
    }).join('');
  const html = groups.map((g) => {
    const title = `<span class="d-title">${esc(g.title)}${g.tag ? ` <em>${g.tag}</em>` : ''}</span>`;
    const lines = `<span class="d-lines">${g.lines ? g.lines.map(line).join('') : values(g)}</span>`;
    return long && g.lines ? `<li><details><summary>${title}${counts(g)}<span class="pf-more" aria-hidden="true">›</span></summary>${lines}</details></li>` : `<li>${title}${lines}</li>`;
  });
  return `<ul class="diff${long ? ' d-long' : ''}">${html.join('') || '<li>A small change</li>'}</ul>`;
}

/** In the form: what goes to a vote when you save (the rest is saved straight away), room to say why, and what's being
 * voted on already. For a card game others know too: that it's just your version. */
function updateVoteNote() {
  const game = state.editingGameId ? sharedGame(state.editingGameId) : null;
  if (isCardGame(game)) {
    const own = dbRows() && !mayChange(game) && houseRulesOf(game, readGameForm().fields);
    $('#vote-note').hidden = !own;
    $('#vote-note').textContent = own ? `${formOwner === myPerson() ? 'Your' : `${playerName(formOwner)}’s`} own version: the others keep theirs.` : '';
    $('#vote-why').hidden = true;
    return;
  }
  const changes = (game && forVote(game, readGameForm().fields)?.changes) || {};
  const list = changeListHTML(changes, null, game?.id);
  const open = game ? votesOf('vote', 'mine', 'settle', 'open').filter((c) => c.game === game.id) : [];
  $('#vote-note').hidden = !list && !open.length;
  $('#vote-note').innerHTML =
    (open.length ? `<p>Being voted on now:</p>${open.map((c) => changeListHTML(c.changes, c.was, c.game)).join('')}` : '') + (list ? `<p>Goes to a <strong>vote</strong>:</p>${list}` : '');
  $('#vote-why').hidden = !list;
}
/** What you changed on a game others have too (see splitFacts), or null when nobody else does. A game you don't have:
 * all of it goes to a vote, what was missing too. */
function forVote(game, fields) {
  if (!dbRows() || mayChange(game) || isCardGame(game)) return null;
  const against = (setup) => splitFacts({ ...game, boxes: boxesOf(game), setup }, fields);
  let split = against(choicesOf(game)); // as it's read: how it used to be kept is no change,
  if (split.keep.includes('setup') || 'setup' in split.missing) split = against(game.setup); // but that goes along with one
  return formMode === 'propose' ? { ...split, missing: {}, changes: { ...split.missing, ...split.changes } } : split;
}

/* ---------- Your copy of a game: a page of its own ----------
   What's in the library is a copy: who shares it, its picture, colour and notes. What the game is, is on its own page. An expansion you have
   is a copy of its own, with a page of its own (#copy/<game>/<expansion>): whether you have the game or not, and shared with whom you like.
   In the shared database it's about one copy, yours or that of a player you look after (who hasn't joined); without the database (local test
   mode) about everyone's, and only of games. */
let copyFor = null; // the one on the page: { id: the game's, box: the expansion's (null: the game itself), owner: whose (null without the database) }
let ownBoxes = new Set(); // the ids of the expansions they have
/** Whose copy of a game (or of an expansion) you'd change: the one asked for, that of the library you're in, yours, or another player's you look after. */
function copyOwner(game, asked = null, box = null) {
  if (!dbRows()) return null;
  const owners = box ? copiesOf(game, box).flat() : ownersOf(game);
  return [asked, state.libOwner, myPerson()].find((p) => p && owners.includes(p) && canManagePerson(p)) ?? owners.find(canManagePerson) ?? null;
}
const hasCopyPage = (game, box = null) => canEdit() && Boolean(game) && !isCardGame(game) && (dbRows() ? Boolean(copyOwner(game, null, box)) : !box);
const copyTitle = (owner) => (!owner ? 'Copies' : owner === myPerson() ? 'My copy' : `${playerName(owner)}’s copy`);
/** The expansions someone has for a game: [{ id, name, … }]. */
const boxesHad = (game, person) => boxesOf(game).filter((b) => copiesOf(game, b.id).some((c) => c.includes(person)));
/** Expansions along with something: "Homeland", or "its 3 expansions". */
const andBoxes = (boxes) => (boxes.length === 1 ? boxes[0].name : `its ${plural(boxes.length, 'expansion')}`);

function fillCopy(id, { owner: asked = null } = {}) {
  const form = $('#copy-form');
  const game = sharedGame(id);
  const box = state.viewSub;
  const b = boxesOf(game).find((x) => x.id === box);
  const name = b?.name ?? game.name;
  const owner = copyOwner(game, asked, box);
  const mine = owner === myPerson() && Boolean(owner);
  const copy = copiesOf(game, box).find((c) => c.includes(owner)) ?? [];
  copyFor = { id, owner, box };
  const own = dbRows() ? copyOf(game, owner, box) : game;
  form.reset();
  $('#copy-error').textContent = '';
  $('#copy-title').textContent = `${copyTitle(owner)} of ${name}`;
  $('#copy-name').textContent = name;
  const facts = [playerRange(game), game.playTime ? `~${game.playTime} min` : ''].filter(Boolean);
  $('#copy-facts').innerHTML = b
    ? `Expansion for <a class="link-btn" href="${libraryHash(owner, id)}">${esc(game.name)}</a> · <button type="button" class="link-btn" data-action="box-adds" data-id="${esc(id)}" data-box="${esc(box)}">What it adds ›</button>`
    : `${facts.map((x) => `${x} · `).join('')}<a class="link-btn" href="#game/${encodeURIComponent(id)}">How it’s played ›</a>`;
  const had = owner ? boxesHad(game, owner) : [];
  ownBoxes = new Set(had.map((x) => x.id));
  // Pictures are on a copy of yours, and only you see them (and who shares it).
  const pictured = !dbRows() || copy.includes(myPerson());
  form.dataset.pictures = pictured ? 'own' : 'none';
  copyPictures = pictured ? structuredClone(picturesOf(game)) : {};
  $('#image-preview').dataset.what = b ? pictureKeys.box(box) : pictureKeys.game;
  showPictureOptions(null);
  drawBoxPicture();
  $('#copy-pictures details').open = false;
  renderPictureTiles();
  formColor = own.color ?? '';
  $('#copy-look').hidden = Boolean(b); // (an expansion is in its own colour everywhere)
  renderColorOptions('#copy-look', id);
  form.elements.notes.value = own.notes ?? '';
  form.elements.notes.placeholder = b ? 'Missing pieces…' : 'House rules, missing pieces…';
  $('#own-copy-title').textContent = owner ? 'Shared with' : 'Who has it';
  if (owner) renderSharing(game, copy, b ? [] : had);
  else renderOwners(game);
  $('#own-copy').hidden = !$('#own-copy-who').innerHTML.trim();
  $('#copy-remove').hidden = !owner;
  $('#copy-remove').textContent = `Remove from ${mine ? 'my' : `${playerName(owner)}’s`} library`;
  // Its expansions go along, unless they stay.
  $('#copy-remove-boxes').hidden = Boolean(b) || !had.length;
  $('#copy-remove-boxes span').textContent = had.length ? `And ${andBoxes(had)}` : '';
  formAtOpen = copyNow();
  $('#copy-title').focus({ preventScroll: true });
}
/** Who owns the same box: your players straight away; someone who has joined says yes first. Other people's own copies are theirs. boxes: the
 * expansions that can go along with a game; they do as long as they're shared with the same people. */
function renderSharing(game, copy, boxes) {
  const { owner, box } = copyFor;
  const others = copiesOf(game, box).filter((c) => !c.includes(owner));
  const asked = new Set((dbRows().requests ?? []).filter((r) => r.kind === 'coown' && r.direction === 'out' && r.game === game.id && (r.box ?? null) === box).map((r) => r.person));
  // A joined player you play with: you can add them to a copy you look after (not give them one of their own).
  const canCoOwn = (pid) => pid !== myPerson() && isClaimed(pid) && inMyLists(pid);
  const candidates = listedPlayers(copy).filter((p) => p.id !== owner && (copy.includes(p.id) || canManagePerson(p.id) || canCoOwn(p.id)));
  const tick = (p) => {
    const on = copy.includes(p.id);
    const joined = !canManagePerson(p.id);
    const locked = joined && (on || asked.has(p.id)); // on it: only they take themselves off; asked: up to them now
    const tag = !joined || on ? '' : ` <em class="twin-tag">${asked.has(p.id) ? 'asked' : 'asks them'}</em>`;
    return `<label class="owner-opt ${locked ? 'is-off' : ''}"${locked && on ? ` title="Only ${esc(p.name)} can take themselves off"` : ''}><input type="checkbox" name="coowners" value="${esc(p.id)}" ${
      on || asked.has(p.id) ? 'checked' : ''
    } ${locked ? 'disabled' : ''}>${avatar(p.id, 'sm')}<span>${esc(p.name)}${twinTag(p.id)}${tag}</span></label>`;
  };
  const sameFor = boxes.every((b) => sameCopies([copiesOf(game, b.id).find((c) => c.includes(owner))], [copy]));
  $('#own-copy-who').innerHTML = `${candidates.length ? `<div class="owner-options">${candidates.map(tick).join('')}</div>` : ''}
    ${candidates.length && boxes.length ? `<label class="owner-opt small same-boxes"><input type="checkbox" name="same-boxes" ${sameFor ? 'checked' : ''}><span>The same for ${esc(andBoxes(boxes))}</span></label>` : ''}
    ${candidates.some((p) => !canManagePerson(p.id) && !copy.includes(p.id)) ? '<p class="muted small">Someone who has joined gets asked first; it’s in their library once they say yes.</p>' : ''}
    ${others.length ? `<p class="muted small">Also: ${esc(others.map((c) => `${joinNames(c.map(playerName))}’s copy`).join(' · '))}</p>` : ''}`;
}
/** What the form's copy comes to: the copies of the game (others' untouched), or of the expansion it's about, and who to ask to confirm they
 * co-own it. boxCopies: those of the expansions, when it goes for them as well. */
function sharingPlan(game) {
  const { owner, box } = copyFor;
  const copies = copiesOf(game, box);
  const before = copies.find((c) => c.includes(owner)) ?? [];
  const ticked = [...document.querySelectorAll('#own-copy input[name="coowners"]:checked:not(:disabled)')].map((el) => el.value);
  const theirs = ticked.filter((id) => canManagePerson(id));
  const sharedBy = (copy) => [owner, ...theirs, ...copy.filter((id) => id !== owner && !canManagePerson(id))]; // who has joined only takes themselves off
  const mine = sharedBy(before);
  const all = [...copies.filter((c) => c !== before), mine];
  const along = Boolean($('#own-copy input[name="same-boxes"]')?.checked);
  const has = (who, c) => (game.boxCopies ?? []).some((x) => x !== c && x.box === c.box && x.owners.includes(who)); // one of their own already
  const boxCopies = (game.boxCopies ?? []).map((c) =>
    (box ? c.box === box : along) && c.owners.includes(owner) ? { ...c, owners: sharedBy(c.owners).filter((id) => id === owner || c.owners.includes(id) || !has(id, c)) } : c
  );
  return { mine, owners: [...new Set(all.flat())], sharedCopies: all.filter((c) => c.length > 1), boxCopies, along, invite: ticked.filter((id) => !canManagePerson(id)) };
}

/* Without the database: everyone who has it, and which of them share a copy. Owners with the same key share one. */
let formCopy = new Map();
let copyKeys = 0;
function renderOwners(game) {
  const owners = new Set(ownersOf(game));
  const options = listedPlayers([...owners]).map(
    (p) => `<label class="owner-opt"><input type="checkbox" name="owners" value="${esc(p.id)}" ${owners.has(p.id) ? 'checked' : ''}>${avatar(p.id, 'sm')}<span>${esc(p.name)}${twinTag(p.id)}</span></label>`
  );
  $('#own-copy-who').innerHTML = `<div class="owner-options" id="owner-options">${options.join('')}</div><div class="copy-options" id="copy-options" hidden></div>`;
  formCopy = new Map(copiesOf(game).flatMap((copy, i) => copy.map((pid) => [pid, `c${i}`])));
  renderCopyOptions();
}
const formOwners = () => [...document.querySelectorAll('#owner-options input:checked')].map((el) => el.value);
function formCopies() {
  const owners = formOwners();
  const keys = [...new Set(owners.map((id) => formCopy.get(id)))];
  return keys.map((key) => owners.filter((id) => formCopy.get(id) === key));
}
/** With two or more owners: does each have a copy of their own, or do some share one (a couple, say)? */
function renderCopyOptions() {
  const box = $('#copy-options');
  const owners = formOwners();
  for (const id of [...formCopy.keys()]) if (!owners.includes(id)) formCopy.delete(id);
  for (const id of owners) if (!formCopy.has(id)) formCopy.set(id, `n${++copyKeys}`);
  box.hidden = owners.length < 2;
  const copies = formCopies();
  const rows = owners.map((id) => {
    const mine = copies.find((c) => c.includes(id));
    const options = [
      `<option value="own" ${mine.length === 1 ? 'selected' : ''}>Own copy</option>`,
      ...copies
        .map((c) => [c, c.filter((o) => o !== id)])
        .filter(([, others]) => others.length)
        .map(([c, others]) => `<option value="${esc(formCopy.get(c[0]))}" ${c === mine ? 'selected' : ''}>Shares with ${esc(joinNames(others.map(playerName)))}</option>`),
    ];
    return `<label class="copy-row">${avatar(id, 'sm')}<span class="copy-name">${esc(playerName(id))}</span>
      <select data-copy-owner="${esc(id)}" aria-label="${esc(playerName(id))}’s copy">${options.join('')}</select></label>`;
  });
  box.innerHTML = box.hidden ? '' : `<p class="copy-head"><span class="exp-label">Copies</span><strong>${copies.length} ${copies.length === 1 ? 'copy' : 'copies'}</strong><span class="muted small">A couple can share one</span></p>${rows.join('')}`;
}

/** What's on the page. */
function readCopy() {
  return {
    notes: $('#copy-form').elements.notes.value.trim(),
    color: formColor || undefined, // picked; none: the box's own
    pictures: copyPictures,
  };
}
function copyNow() {
  const who = [...$('#own-copy').querySelectorAll('input, select')].map((x) => (x.matches('select') ? x.value : x.checked));
  return JSON.stringify([readCopy(), Object.entries(copyPictures).sort(), who]);
}
async function saveCopy() {
  const { id, owner, box } = copyFor;
  const game = sharedGame(id);
  const name = $('#copy-name').textContent;
  const { notes, color, pictures } = readCopy();
  const pictured = $('#copy-form').dataset.pictures === 'own';
  const plan = owner ? sharingPlan(game) : { owners: formOwners(), sharedCopies: formCopies().filter((c) => c.length > 1), invite: [] };
  const saved = await persist(`Update ${name} in ${owner ? `${playerName(owner)}’s` : 'the'} library`, (data) => {
    const g = data.library.find((x) => x.id === id);
    const put = (key, value, to = g) => {
      if (value === undefined || value === '' || (Array.isArray(value) && !value.length)) delete to[key];
      else to[key] = value;
    };
    if (pictured) {
      for (const key of ['image', 'imageCredit', 'pictures']) delete g[key];
      Object.assign(g, picturesOnGame(g, pictures));
    }
    if (owner) put('boxCopies', structuredClone(plan.boxCopies));
    if (box) return put('notes', notes, g.boxCopies.find((c) => c.box === box && c.owners.includes(owner)));
    const was = owner && (g.copyDetails ?? []).find((d) => d.owners.includes(owner));
    put('owners', plan.owners);
    put('sharedCopies', plan.sharedCopies);
    if (owner) put('copyDetails', [...(g.copyDetails ?? []).filter((d) => d !== was), { ...was, owners: plan.mine, notes, color }]);
    else for (const [key, value] of Object.entries({ notes, color })) put(key, value);
  });
  if (!saved) return; // the page stays open, so nothing typed is lost
  let done = owner ? `${copyTitle(owner).replace(/^My/, 'Your')} of ${name} is saved.` : `${name} updated.`;
  try {
    done += await inviteCoowners(copyFor, plan);
  } catch (err) {
    toast(err.message, 'error');
  }
  toast(done);
  leaveForm();
}

/** Someone's copies of a game and its expansions, as the database has them. */
function copyRows(gameId, person) {
  const rows = dbRows();
  const theirs = new Set(rows.copy_owners.filter((o) => o.person_id === person).map((o) => o.copy_id));
  return rows.copies.filter((c) => c.game_id === gameId && theirs.has(c.id));
}
/** Ask the friends ticked as co-owners to confirm, now the copy is saved. along: for the expansions as well. */
async function inviteCoowners({ id, owner, box }, { invite, along }) {
  if (!invite.length) return '';
  const copies = copyRows(id, owner);
  const copy = copies.find((c) => c.box === box);
  if (!copy) return '';
  for (const person of invite) await db.inviteCoowner(copy.id, person, along ? copies.filter((c) => c.box).map((c) => c.id) : []);
  await refreshFromDatabase();
  return ` Asked ${joinNames(invite.map(playerName))} to confirm.`;
}

/** Take a game off a library (yours, or a player's you look after), with the expansions they have for it (alone: those stay), or only one
 * expansion (box); anyone sharing a copy keeps it, and the game stays on BBBGBB for others to add. */
async function removeFromLibrary(gameId, owner, { box = null, alone = false } = {}) {
  const g = gameById(gameId);
  if (!g || !owner) return;
  const rows = dbRows();
  const along = box || alone ? [] : boxesHad(g, owner);
  const name = box ? boxesOf(g).find((b) => b.id === box).name : `${g.name}${along.length ? ` and ${andBoxes(along)}` : ''}`;
  const copies = rows ? copyRows(gameId, owner).filter((c) => (box ? c.box === box : !c.box || along.length)) : [];
  const others = (c) => rows.copy_owners.filter((o) => o.copy_id === c.id && o.person_id !== owner && playerById(o.person_id)).map((o) => o.person_id);
  const rest = rows ? [...new Set(copies.flatMap(others))] : (copiesOf(g).find((c) => c.includes(owner)) ?? []).filter((id) => id !== owner);
  const whose = owner === myPerson() ? 'your' : `${playerName(owner)}’s`;
  // Whoever shares it and has joined gets a note (when it's yours you're leaving), and chooses whether to keep it.
  const told = owner === myPerson() && state.mode === 'db' ? rest.filter((id) => isClaimed(id)) : [];
  const kept = rest.filter((id) => !told.includes(id));
  const gone = copies.filter((c) => !others(c).length); // nobody's any more: what's on those goes too
  const lost = [
    gone.some((c) => c.notes) ? 'notes' : '',
    gone.some((c) => c.house_rules) ? 'house rules' : '',
    gone.some((c) => rows.copy_pictures?.some((p) => p.copy_id === c.id)) ? 'pictures' : '',
  ].filter(Boolean);
  const shared = along.length ? 'what’s shared' : 'it';
  const after = [
    lost.length ? `${owner === myPerson() ? 'Your' : `${playerName(owner)}’s`} ${joinNames(lost)} for ${along.length ? 'them' : 'it'} go too.` : '',
    told.length ? `${joinNames(told.map(playerName))} ${told.length === 1 ? 'gets' : 'get'} a note and ${told.length === 1 ? 'chooses' : 'choose'} whether to keep ${shared}.` : '',
    kept.length ? `${joinNames(kept.map(playerName))} keep${kept.length === 1 ? 's' : ''} ${along.length ? shared : 'the copy'}.` : '',
  ].filter(Boolean);
  // (One expansion is back with a tap, so only when something's lost or someone's told.)
  if ((!box || after.length) && !confirm(`Remove ${name} from ${whose} library?${after.length ? ` ${after.join(' ')}` : ''}`)) return;
  const off = `${name} ${along.length ? 'are' : 'is'} off ${whose} library.`;
  if (state.mode === 'db') {
    try {
      await db.leaveCopy(gameId, owner === myPerson() ? null : owner, { box, alone });
      await refreshFromDatabase();
    } catch (err) {
      return toast(err.message, 'error');
    }
    toast(`${off}${told.length ? ` ${joinNames(told.map(playerName))} ${told.length === 1 ? 'gets' : 'get'} a note.` : ''}`);
    return state.view === 'copy' ? leaveForm() : render();
  }
  const left = copiesOf(g).map((c) => c.filter((id) => id !== owner)).filter((c) => c.length);
  const saved = await persist(`Remove ${g.name} from ${playerName(owner)}’s library`, (data) => {
    const x = data.library.find((y) => y.id === gameId);
    if (!x) return;
    x.owners = [...new Set(left.flat())];
    x.sharedCopies = left.filter((c) => c.length > 1);
    if (!x.owners.length) delete x.owners;
    if (!x.sharedCopies.length) delete x.sharedCopies;
  });
  if (!saved) return;
  toast(off);
  if (state.view === 'copy') leaveForm();
  else render();
}

/** Send the suggestion: an existing game, or the one just added for it. */
async function sendSuggestion(gameId, name) {
  const friend = formOwner;
  try {
    await db.suggestGame(gameId, friend);
  } catch (err) {
    return toast(err.message, 'error');
  }
  await refreshFromDatabase();
  leaveForm();
  toast(`Suggested ${name} for ${playerName(friend)}’s library.`);
}

/** Everything in the game's form, as a library game's fields, with its lists (and what was renamed in them). */
/** How many chapters a game you play together has, and what one is called: "66 Missions" is { scenarioCount: 66, scenarioLabel: 'Mission' }.
 * A game you play against each other that had them (it could be said for any game) keeps them. */
function readScenarios() {
  const f = $('#game-form').elements;
  const as = ({ count, label }) => ({ scenarioCount: count, scenarioLabel: count ? label : undefined });
  if (against() !== 'game') return as(formScenarios.versus ? formScenarios : {});
  if (f.coopEnds.value !== 'scenarios') return as({});
  const text = f.scenarioLabel.value.trim();
  return as({ count: Math.max(0, Math.round(Number(f.scenarioCount.value))) || undefined, label: text && text === formScenarios.text ? formScenarios.label : singular(text || 'Chapters') });
}
function readGameForm() {
  const f = $('#game-form').elements;
  const num = (el) => (el.value === '' ? undefined : Math.max(1, Math.round(Number(el.value))));
  const expansions = readBoxes();
  const roles = readList(editorFor('role'));
  const teams = readList(editorFor('team'));
  const setup = readSetup();
  const cards = f.kind.value === 'cards';
  const typedFamily = f.family.value.trim();
  const family = families().find((x) => x.toLowerCase() === typedFamily.toLowerCase()) ?? typedFamily; // "bohnanza" joins Bohnanza
  const fields = {
    name: f.name.value.trim(),
    family,
    kind: cards ? 'cards' : undefined,
    decks: cards ? (num(f.decks) ?? 1) : undefined,
    jokers: cards && f.jokers.checked ? true : undefined,
    coop: against() === 'game' ? true : undefined,
    teamSize: against() === 'teams' ? formTeamSize ?? (teams.names.length ? undefined : 2) : undefined, // (see inTeams)
    sides: against() === 'teams' && teams.names.length ? teams.names : undefined,
    winnerOnly: f.ends.value === 'winner' ? true : undefined,
    canLose: nobodyRow() ? true : undefined,
    noTurns: formNoTurns,
    scoresPoints: pointsSaid() || everyTeamsOwn() ? true : undefined, // (see pointsApart)
    lowWins: pointsSaid() && 'low' in pointsRow().dataset ? true : undefined,
    ...readScenarios(),
    // Only board games have expansions and roles, and copies with what's personal; card games drop them, and have their notes and colour here.
    boxes: cards ? [] : expansions.boxes,
    ...(cards && { image: '', imageCredit: '', pictures: undefined, expansions: [], notes: f.notes.value.trim(), color: formColor || undefined }),
    roleLabel: !cards && roles.names.length ? $('#role-label').value.trim() || 'Faction' : '',
    roles: cards ? [] : roles.names,
    setup: cards ? setup.choices.filter((c) => !byPlayer(c) && (!isRestriction(c) || c.options.every((_, i) => c.of?.[i]))) : setup.choices,
    minPlayers: num(f.minPlayers),
    maxPlayers: num(f.maxPlayers),
    playTime: num(f.playTime),
  };
  return { fields, cards, expansions, roles, teams, setup };
}

/** What's wrong with the names of the teams, or ''. (A, B… are what teams without a name are called.) */
const teamsProblem = ({ names, duplicate }, without = teamCards().find((li) => !nameInRow(li) && hasItsOwn(li))) =>
  without ? `Give ${teamTitle(without)} a name: it has something of its own.`
    : duplicate ? `There are two teams called “${duplicate}”.`
    : names.length === 1 ? `Who does ${names[0]} play against? Name the other team as well, or leave the names out.`
    : names.some((n) => TEAMS.includes(n)) ? 'Give the teams names longer than one letter.'
    : names.length > TEAMS.length ? 'That’s more than 10 teams.'
    : sizesProblem();
async function saveGameForm() {
  if ($('#game-form').dataset.step === 'which') return addNewGame();
  const { fields, cards, expansions, roles, teams, setup } = readGameForm();
  const { name, minPlayers, maxPlayers } = fields;
  const { coopEnds, scenarioCount } = $('#game-form').elements;
  const noCount = fields.coop && coopEnds.value === 'scenarios' && !fields.scenarioCount;
  const duplicate = state.data.library.find((g) => g.id !== state.editingGameId && [g.name, gameName(g.id)].some((n) => sameName(n, name)));

  // Suggesting a game that's already on BBBGBB (same name): that one.
  if (formMode === 'suggest' && name) {
    const existing = state.data.library.find((g) => sameName(g.name, name) && !isCardGame(g));
    if (existing) return sendSuggestion(existing.id, existing.name);
  }

  const problem = !name
    ? 'Give the game a name.'
    : duplicate
      ? `${name} is already in the library.`
      : minPlayers && maxPlayers && minPlayers > maxPlayers
        ? 'Min players can’t be more than max players.'
        : expansions.duplicate
          ? `The expansion “${expansions.duplicate}” is on the list twice.`
          : roles.duplicate
            ? `“${roles.duplicate}” is on the roles list twice.`
            : (against() === 'teams' && teamsProblem(teams)) || (noCount ? 'How many chapters are there?' : '') || setup.problem;
  $('#game-error').textContent = problem;
  if (problem) {
    // A problem in a folded section: open it, so it can be fixed.
    if (problem === setup.problem) {
      if (setup.where.matches('details')) setup.where.open = true;
      if (setup.atRow) goToRow(setup.atRow, setup.where);
    } else if (expansions.duplicate && problem.includes(expansions.duplicate)) $('#exp-section').open = true;
    else if (roles.duplicate && problem.includes(roles.duplicate)) $('#roles-section').open = true;
    else if (noCount && problem.startsWith('How many')) scenarioCount.focus();
    return;
  }

  const editing = state.editingGameId ? sharedGame(state.editingGameId) : null;
  if (formMode === 'propose') return proposeChange(editing, fields);

  const wasCards = isCardGame(editing);
  if (cards) {
    fields.owners = dbRows() ? [...new Set([...(editing ? ownersOf(editing) : []), formOwner].filter(Boolean))] : []; // who knows it
    fields.sharedCopies = [];
  } else if (!editing) fields.owners = formMode !== 'suggest' && formOwner ? [formOwner] : []; // the rest of it is on its copy's page

  // A card game others know too stays as it is: what's different is this player's own version.
  let ownVersion = false;
  const split = editing && !cards ? forVote(editing, fields) : null;
  if (split && !split.keep.includes('setup') && !('setup' in split.missing)) fields.setup = editing.setup; // (no change: as it was kept)
  if (dbRows() && cards) {
    ownVersion = Boolean(editing) && !mayChange(editing);
    const others = wasCards ? (editing.copyDetails ?? []).filter((d) => !d.owners.includes(formOwner)) : [];
    const houseRules = ownVersion ? houseRulesOf(editing, fields) : null;
    if (ownVersion) for (const key of Object.keys(fields)) if (!['owners', 'sharedCopies'].includes(key)) delete fields[key];
    fields.copyDetails = [...others, ...(houseRules ? [{ owners: [formOwner], houseRules }] : [])];
  } else if (dbRows() && wasCards) {
    // A board game after all: its notes and colour were on the game, and are on a copy now.
    const { notes, color } = editing;
    for (const key of ['notes', 'color', 'expansions']) fields[key] = undefined;
    fields.owners = [...new Set([...ownersOf(editing), formOwner])];
    fields.copyDetails = [...(editing.copyDetails ?? []).filter((d) => !d.owners.includes(formOwner)), { owners: [formOwner], notes, color }];
  }
  // Others have it too: what you changed about the game goes to a vote, what was missing is saved with the rest.
  const voting = split && Object.keys(split.changes).length > 0;
  if (voting) {
    for (const key of split.keep) fields[key] = editing[key];
  }
  if (editing?.pictures && !cards) {
    const renamed = new Map([roles.renamed, ...setup.renamedOptions.values()].flatMap((names) => [...names]));
    fields.pictures = picturesFollow(editing, fields, renamed, Boolean(split && ['roles', 'setup'].some((key) => split.keep.includes(key))));
  }

  const isNew = !state.editingGameId;
  const id = state.editingGameId ?? store.newId('g');
  const rowsOf = () => JSON.stringify([gameRow({ id }), dbRows()?.copy_pictures]);
  const before = rowsOf();

  const saved = await persist(isNew ? `Add ${name} to the library` : `Update ${editing.name} in the library`, (data) => {
    let game = data.library.find((g) => g.id === id);
    if (!game) {
      game = { id };
      data.library.push(game);
    }
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined || value === '' || (Array.isArray(value) && !value.length)) delete game[key];
      else game[key] = value;
    }
    // Renamed expansions, roles and teams are renamed in past results too, in the recorded games that are yours to change.
    // Removed ones stay in history. (Your own version of a card game renames nothing: past results are everyone's.)
    if (ownVersion) return;
    // Which ones there are goes by name here. (In the database each is a copy of its own, by its id.)
    if (!dbRows() && !cards && game.expansions) game.expansions = game.expansions.map((e) => expansions.renamed.get(e) ?? e).filter((e) => game.boxes?.some((b) => sameName(b.name, e)));
    const renames = { roles: !split?.keep.includes('roles'), setup: !split?.keep.includes('setup') };
    const teamNames = !split?.keep.includes('sides') && fields.sides ? teams.renamed : new Map();
    for (const record of data.games) {
      if (record.gameId !== id || (dbRows() && !canEditPlay(record))) continue;
      if (record.expansions && expansions.renamed.size && !split?.keep.includes('boxes')) record.expansions = record.expansions.map((e) => expansions.renamed.get(e) ?? e);
      for (const r of record.results) if (teamNames.has(r.team)) r.team = teamNames.get(r.team);
      if (renames.roles && roles.renamed.size) for (const r of record.results) if (r.role && roles.renamed.has(r.role)) r.role = roles.renamed.get(r.role);
      if (renames.setup) {
        for (const r of record.results) {
          const now = playerChoices({ setup: setup.choices }, r.role).map((c) => setup.renamedOptions.get(c.label));
          if (r.picks) r.picks = r.picks.map((x) => now.find((names) => names?.has(x))?.get(x) ?? x);
          if (!r.aim) continue;
          const way = setup.renamedLabels.get(r.aim.way) ?? r.aim.way;
          const called = (x) => setup.renamedOptions.get(way)?.get(x) ?? x;
          r.aim = { ...r.aim, way, ...(r.aim.picks && { picks: r.aim.picks.map(called) }) };
        }
      }
      if (renames.setup && record.setup && (setup.renamedLabels.size || setup.renamedOptions.size)) {
        const next = {};
        for (const [label, value] of Object.entries(record.setup)) {
          const newLabel = setup.renamedLabels.get(label) ?? label;
          const now = (x) => setup.renamedOptions.get(newLabel)?.get(x) ?? x;
          next[newLabel] = Array.isArray(value) ? value.map(now) : now(value);
        }
        record.setup = next;
      }
    }
  });
  if (!saved) return; // the form stays open, so nothing typed is lost
  if (formMode === 'suggest') return sendSuggestion(id, name); // added to BBBGBB just now: suggest it
  let done = isNew ? `${name} added to the library.` : ownVersion ? `Your version of ${name} is saved.` : `${name} updated.`;
  if (voting) {
    const changed = rowsOf() !== before; // something besides what goes to a vote
    const asked = await startVote(editing, split.changes);
    if (!asked) return; // the form stays open; the rest is saved
    done = `${changed ? 'Saved. ' : ''}${asked}`;
  }
  toast(done);
  if (isNew) gameAdded(id, formOwner);
  else leaveForm();
}

/** Put changes to a game to a vote, with why. Returns what to say, or false (and says why) if it couldn't be. */
async function startVote(game, changes) {
  const button = $('#game-save');
  if (button.disabled) return false; // already on its way
  button.disabled = true;
  try {
    const asked = await db.proposeChange(game.id, changes, $('#game-form').elements.changeNote.value.trim() || null);
    await refreshFromDatabase();
    return `Your change to ${game.name} goes to a vote: ${asked === 1 ? '1 person is' : `${asked} people are`} asked.`;
  } catch (err) {
    toast(err.message, 'error');
    return false;
  } finally {
    button.disabled = false;
  }
}

/** Suggest a change to a game you don't have: everything changed in the form goes to a vote among those who do. */
async function proposeChange(game, fields) {
  const changes = forVote(game, fields)?.changes ?? {};
  if (!Object.keys(changes).length) {
    $('#game-error').textContent = 'Change what should be different first.';
    return;
  }
  const asked = await startVote(game, changes);
  if (!asked) return;
  leaveForm();
  toast(asked);
}

async function removeGame(id) {
  const game = gameById(id);
  const plays = state.data.games.filter((g) => g.gameId === id).length;
  if (plays) {
    toast(`${game.name} has ${plural(plays, 'recorded result')}. Delete those first.`, 'error');
    return;
  }
  if (!confirm(`Remove ${game.name} from the library?`)) return;
  const saved = await persist(`Remove ${game.name} from the library`, (data) => {
    data.library = data.library.filter((g) => g.id !== id);
  });
  if (!saved) return;
  toast(`${game.name} removed.`);
  render();
}

/* =========================================================================
   Scorekeeper sign-in and backups (shown on the Players page)
   ========================================================================= */
/** Shared database: sign in by email (a code, or the link in the email), or who you're signed in as. */
function accountHTML() {
  const { account, rows, email } = state.db;
  const me = rows.me.person ? playerById(rows.me.person) : null;
  if (account) {
    return `<section class="card pad">
      <h2>Signed in</h2>
      <div class="data-status clean">${esc(account.email || 'Signed in')}${me ? `, playing as <strong>${esc(me.name)}</strong>` : ''}.</div>
      ${
        me
          ? '<p class="muted small">You can record games in your groups. Every change is saved straight away, for everyone.</p>'
          : '<p class="muted small">Your login isn’t linked to a player yet, so you can look but not record. Ask someone you play with for an invite link, and open it on this device.</p>'
      }
      <div class="btn-row"><button class="btn ghost danger" data-action="sign-out">Sign out on this device</button></div>
    </section>`;
  }
  return `<section class="card pad">
    <h2>Sign in</h2>
    ${email ? '' : `<p>Sign in to record games. ${noPasswordText()}</p>`}
    ${signInFormHTML()}
  </section>`;
}

/** Sign-in without a password, in a sentence for above the form. */
const noPasswordText = () => (state.db.google ? 'No password: continue with Google, or we email you a code.' : 'No password: we email you a code.');
const GOOGLE_G = `<svg class="google-g" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;

/** Google (once it's switched on), or email and then the code from the email (or its link). Used on the front page,
 * the Players page and the invite page. */
function signInFormHTML() {
  const { email, google } = state.db;
  return email
    ? `<p>We emailed <strong>${esc(email)}</strong>. Type the code from it here, or open its link on this device.</p>
      <form class="inline-add" id="code-form">
        <input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="Code from the email" aria-label="Code from the email">
        <button class="btn small primary">Sign in</button>
      </form>
      <p class="muted small"><button type="button" class="link-btn" data-action="sign-in-again">Use another email</button></p>`
    : `${
        google
          ? `<button type="button" class="btn google-btn" data-action="sign-in-google">${GOOGLE_G}<span>Continue with Google</span></button>
             <p class="or-line"><span>or</span></p>`
          : ''
      }<form class="inline-add" id="email-form">
        <input type="email" name="email" autocomplete="email" placeholder="you@example.com" aria-label="Your email">
        <button class="btn small primary">Email me a code</button>
      </form>`;
}

function bindSignInForms(root) {
  $('#email-form', root)?.addEventListener('submit', (e) => {
    e.preventDefault();
    sendSignInEmail(e.target.elements.email.value);
  });
  $('#code-form', root)?.addEventListener('submit', (e) => {
    e.preventDefault();
    signInWithCode(e.target.elements.code.value);
  });
}

function scorekeeperHTML() {
  if (state.mode === 'db') return accountHTML();
  const repo = `${store.GITHUB.owner}/${store.GITHUB.repo}`;
  if (state.mode === 'github') {
    return `<section class="card pad">
      <h2>Scorekeeper</h2>
      <div class="data-status clean">Signed in on this device. Every change is saved to GitHub (${esc(repo)}) straight away.</div>
      <p class="muted small">Your GitHub key is stored only in this browser. If you lose the device, delete the key on GitHub and it stops working.</p>
      <div class="btn-row"><button class="btn ghost danger" data-action="sign-out">Sign out on this device</button></div>
    </section>`;
  }
  return `<section class="card pad">
    <h2>Scorekeeper sign-in</h2>
    <p>Recording games is for the scorekeeper. Sign in once on each device with your GitHub key.</p>
    <form class="inline-add" id="sign-in-form">
      <input type="password" name="token" placeholder="Paste your GitHub key" autocomplete="off" spellcheck="false" aria-label="GitHub key">
      <button class="btn small primary">Sign in</button>
    </form>
    <details class="howto">
      <summary>How do I get a key?</summary>
      <ol class="steps">
        <li>On GitHub, go to <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">Settings → Developer settings → Fine-grained tokens → Generate new token</a>.</li>
        <li>Name it “BBBGBB scorekeeper” and pick an expiry date.</li>
        <li>Repository access: <strong>Only select repositories</strong> → <code>${esc(store.GITHUB.repo)}</code>.</li>
        <li>Permissions → Repository permissions → <strong>Contents</strong>: <strong>Read and write</strong>.</li>
        <li>Generate the token, copy it, and paste it above.</li>
      </ol>
    </details>
  </section>`;
}

function dataHTML() {
  if (state.mode === 'db') {
    return `<section class="card pad">
      <h2>Backups</h2>
      <p>The scores live in the shared database${state.db.which === 'test' ? ' (the <strong>test</strong> copy)' : ''}. Every change is saved straight away and logged, with who made it.</p>
      <div class="btn-row"><button class="btn" data-action="export">Download a backup</button></div>
    </section>`;
  }
  const where = {
    github: 'The scores live in <code>data/bbbgbb.json</code> in the repo. Each change you make is a commit, so the full history is on GitHub.',
    local: `You’re running the site locally. Changes are saved in this browser only, so you can try things out safely.${
      state.testBase ? ` The test data comes from <code>${store.LOCAL_TEST_FILE}</code>, not the real scores.` : ''
    }`,
    readonly: 'The scores live in <code>data/bbbgbb.json</code> in the repo, and only the scorekeeper can change them.',
  }[state.mode];
  return `<section class="card pad">
    <h2>Backups</h2>
    <p>${where}</p>
    <div class="btn-row">
      <button class="btn" data-action="export">Download a backup</button>
      <label class="btn needs-edit">Restore a backup<input type="file" id="import-file" class="visually-hidden" accept=".json,application/json"></label>
      ${state.mode === 'local' ? `<button class="btn ghost danger" data-action="discard" ${localIsChanged() ? '' : 'disabled'}>Reset test data</button>` : ''}
    </div>
  </section>`;
}

/* =========================================================================
   Players: everyone, the games they own and the tournaments they're in
   ========================================================================= */
const openPanels = new Set(); // player cards opened on the Players page, so they stay open after each save

function keepPanelsOpen(root) {
  root.addEventListener(
    'toggle',
    (e) => {
      const key = e.target.dataset?.panel;
      if (key) e.target.open ? openPanels.add(key) : openPanels.delete(key);
    },
    true // 'toggle' doesn't bubble
  );
}
const chipList = (items, cls, label) =>
  items.length ? items.map((x) => `<span class="chip ${cls}">${esc(label(x))}</span>`).join('') : '<span class="muted small">None yet</span>';

/** The games someone owns; a copy they share says who with. */
function ownsChips(playerId, games) {
  if (!games.length) return chipList([], '', String);
  return games
    .map((g) => {
      const others = (copiesOf(g).find((c) => c.includes(playerId)) ?? []).filter((id) => id !== playerId);
      const shared = others.length ? ` <em>with ${esc(joinNames(others.map((id) => (id === myPerson() ? 'you' : playerName(id)))))}</em>` : '';
      return `<span class="chip owned">${esc(g.name)}${shared}</span>`;
    })
    .join('');
}

/** Someone who has joined, on their page: Remove friend (they're on your lists), or Ask to be friends (and where
 * that stands). */
function friendButtons(p) {
  if (state.mode !== 'db' || !myPerson() || p.id === myPerson() || !isClaimed(p.id)) return [];
  const f = friendships().find((x) => x.person === p.id);
  const id = esc(p.id);
  if (f?.accepted || inMyLists(p.id, { everyone: false })) return [`<button class="btn small ghost" data-action="friend-remove" data-id="${id}">Remove friend</button>`];
  if (f?.direction === 'out') return [`<span class="pf-asked muted small">Asked to be friends <button type="button" class="link-btn" data-action="friend-cancel" data-id="${id}">Cancel</button></span>`];
  if (f?.direction === 'in') return [`<button class="btn small primary" data-action="friend-accept" data-id="${id}">Accept as friend</button>`];
  return [`<button class="btn small" data-action="friend-ask" data-id="${id}">Ask to be friends</button>`];
}

/** What you may do with a player: edit (yourself, or someone without a login), invite, remove (whoever added them, or
 * an admin) or unlink (admins). extra: more buttons for the same row. */
function playerActionsHTML(p, extra = []) {
  if (isRemoved(p.id)) return '';
  const buttons = [
    canManagePerson(p.id) ? `<button class="btn small ghost" data-action="edit-player" data-id="${esc(p.id)}">Edit</button>` : '',
    canInvite(p.id) ? `<button class="btn small" data-action="invite-player" data-id="${esc(p.id)}">Invite</button>` : '',
    canMerge(p.id) ? `<button class="btn small ghost" data-action="merge-player" data-id="${esc(p.id)}">Merge…</button>` : '',
    canRemovePerson(p.id) ? `<button class="btn small ghost danger" data-action="remove-player" data-id="${esc(p.id)}">Remove</button>` : '',
    isClaimed(p.id) && p.id !== myPerson() && canAdminPerson(p.id)
      ? `<button class="btn small ghost danger" data-action="unlink-player" data-id="${esc(p.id)}">Unlink login</button>`
      : '',
    ...extra,
  ].filter(Boolean);
  return buttons.length ? `<div class="lib-actions needs-edit">${buttons.join('')}</div>` : '';
}

/** Each player gets a card, like the library's games: just their name. Tapping it shows what they play in and own. */
function playerCardHTML(p) {
  const key = `player:${p.id}`;
  const playsIn = competitionsInOrder().filter((t) => t.players.includes(p.id));
  const owns = boardGames().sort(byName).filter((g) => ownersOf(g).includes(p.id));

  return `<details class="card player-card" style="--accent:${playerColor(p.id)}" data-panel="${esc(key)}" ${openPanels.has(key) ? 'open' : ''}>
    <summary>
      <div class="lib-band"></div>
      <div class="pc-head">
        <div class="lib-thumb pc-tile"><div class="lib-fallback">${esc(initials(p.name))}</div></div>
        <div class="pc-title">
          <h2 class="lib-name">${esc(p.name)}</h2>
          ${p.id === myPerson() ? '<span class="pc-note">You</span>' : isClaimed(p.id) ? '<span class="pc-note">Joined</span>' : twinTag(p.id) ? `<span class="pc-note">${twinTag(p.id).replace(/<[^>]+>/g, '').trim()}</span>` : ''}
        </div>
      </div>
    </summary>
    <div class="lib-body pc-body">
      <div class="pc-section"><span class="exp-label">Plays in</span><div class="chips">${chipList(playsIn, 'tourney', (t) => t.name)}</div></div>
      <div class="pc-section"><span class="exp-label">Owns</span><div class="chips">${ownsChips(p.id, owns)}</div></div>
      ${playerActionsHTML(p)}
    </div>
  </details>`;
}

function renderPlayers(root) {
  const players = listedPlayers();
  root.innerHTML = `
    <div class="view-head">
      <div>
        <h1>Players &amp; data</h1>
      </div>
      <button class="btn primary needs-edit" data-action="add-player">+ Add player</button>
    </div>
    ${
      players.length
        ? `<div class="lib-grid player-grid">${players.map(playerCardHTML).join('')}</div>`
        : emptyState('No players yet', 'Add everyone who plays, then put them in a tournament.')
    }
    <div class="crew-grid">
      ${scorekeeperHTML()}
      ${dataHTML()}
    </div>`;

  keepPanelsOpen(root);
  root.addEventListener('change', onPlayersChange);
  $('#sign-in-form', root)?.addEventListener('submit', (e) => {
    e.preventDefault();
    signIn(e.target.elements.token.value);
  });
  bindSignInForms(root);
}

async function onPlayersChange(e) {
  const t = e.target;
  if (t.id === 'import-file' && t.files[0]) {
    const file = t.files[0];
    t.value = '';
    let imported;
    try {
      imported = await store.readJSONFile(file);
    } catch {
      return toast('That file doesn’t look like a BBBGBB backup.', 'error');
    }
    if (!confirm(`Replace all scores with ${file.name}? (${plural(imported.games.length, 'game')}, ${plural(imported.library.length, 'library game')})`)) return;
    if (await persist(`Restore backup ${file.name}`, () => imported)) {
      draft = null;
      state.board = null;
      toast('Backup restored.');
      render();
    }
  }
}

/* Add/edit player dialog: name, the running tournaments they play in, the games they own */
function openPlayerDialog(id = null) {
  const p = id ? playerById(id) : null;
  state.editingPlayerId = id;
  const form = $('#player-form');
  form.reset();
  $('#player-error').textContent = '';
  $('#player-dialog-title').textContent = p ? `Edit ${p.name}` : 'Add a player';
  form.elements.name.value = p?.name ?? '';
  const tick = (name, value, checked, label) =>
    `<label class="owner-opt"><input type="checkbox" name="${name}" value="${esc(value)}" ${checked ? 'checked' : ''}><span>${esc(label)}</span></label>`;
  const running = competitionsInOrder().filter((t) => t.open && canManageRoster(t) && isMine(t));
  $('#player-tournaments').innerHTML = running.length
    ? running.map((t) => tick('tournaments', t.id, p && t.players.includes(p.id), t.name)).join('')
    : '<p class="muted small">Nothing running right now.</p>';
  const earlier = p ? competitionsInOrder().filter((t) => !t.open && t.players.includes(p.id)) : [];
  $('#player-earlier').textContent = earlier.length ? `Earlier: ${joinNames(earlier.map((t) => t.name))}` : '';
  const library = boardGames().sort(byName);
  $('#player-owns').innerHTML = library.length
    ? library.map((g) => tick('owns', g.id, p && ownersOf(g).includes(p.id), g.name)).join('')
    : '<p class="muted small">No games in the library yet.</p>';
  $('#player-dialog').showModal();
  if (!p) form.elements.name.focus();
}

async function savePlayerFromDialog() {
  const form = $('#player-form');
  const id = state.editingPlayerId;
  const p = id ? playerById(id) : null;
  const name = form.elements.name.value.trim();
  const errorEl = $('#player-error');
  errorEl.textContent = !name ? 'Give them a name.' : '';
  if (errorEl.textContent) return;
  if ((!p || !sameName(name, p.name)) && nameTaken(name, id) && !confirm(sameNameQuestion(name, p ? 'Call them' : 'Add'))) return;

  const picked = (field) => [...form.querySelectorAll(`input[name="${field}"]:checked`)].map((el) => el.value);
  const wantIn = new Set(picked('tournaments'));
  const wantOwns = new Set(picked('owns'));
  const running = competitionsInOrder().filter((t) => t.open && canManageRoster(t) && isMine(t)); // tournaments and leagues: they have the players
  const joins = running.filter((t) => wantIn.has(t.id) && !(p && t.players.includes(p.id)));
  const leaves = p ? running.filter((t) => !wantIn.has(t.id) && t.players.includes(p.id)) : [];
  const gains = state.data.library.filter((g) => wantOwns.has(g.id) && !(p && ownersOf(g).includes(p.id)));
  const drops = p ? boardGames().filter((g) => !wantOwns.has(g.id) && ownersOf(g).includes(p.id)) : [];
  const renamed = p && name !== p.name;
  if (p && !renamed && !joins.length && !leaves.length && !gains.length && !drops.length) {
    $('#player-dialog').close();
    return;
  }

  // Leaving: they leave its leaderboard; their games there stay as played.
  const notes = [
    ...leaves
      .filter((t) => tournamentGames(t.id).some((g) => gamePlayers(g).includes(id)))
      .map((t) => `${name} leaves ${t.name}’s leaderboard; their games there stay as played, and new games won’t include them.`),
  ];
  if (notes.length && !confirm(`${notes.join('\n\n')}\n\nSave anyway?`)) return;

  const pid = id ?? store.newId('p');
  const changes = [
    renamed ? `rename ${p.name} to ${name}` : '',
    joins.length ? `join ${joinNames(joins.map((t) => t.name))}` : '',
    leaves.length ? `leave ${joinNames(leaves.map((t) => t.name))}` : '',
    gains.length ? `owns ${joinNames(gains.map((g) => g.name))}` : '',
    drops.length ? `no longer owns ${joinNames(drops.map((g) => g.name))}` : '',
  ].filter(Boolean);
  const message = p ? `${p.name}: ${changes.join('; ')}` : `Add player ${name}${changes.length ? ` (${changes.join('; ')})` : ''}`;
  const saved = await persist(message, (data) => {
    stampColors(data);
    const player = data.players.find((x) => x.id === pid);
    if (player) player.name = name;
    else data.players.push({ id: pid, name, color: unusedColor(data) });
    for (const t of data.tournaments) {
      if (joins.some((x) => x.id === t.id)) t.players = [...new Set([...t.players, pid])];
      if (leaves.some((x) => x.id === t.id)) t.players = t.players.filter((x) => x !== pid);
    }
    for (const g of data.library) {
      const owners = new Set(g.owners ?? []);
      if (gains.some((x) => x.id === g.id)) owners.add(pid);
      if (drops.some((x) => x.id === g.id)) {
        owners.delete(pid);
        for (const c of g.boxCopies ?? []) c.owners = c.owners.filter((x) => x !== pid); // with its expansions
      }
      if (owners.size) g.owners = [...owners];
      else delete g.owners;
      tidySharedCopies(g); // someone who no longer owns it no longer shares a copy
    }
  });
  if (!saved) return;
  $('#player-dialog').close();
  if (!p) openPanels.add(`player:${pid}`); // show the new card opened
  toast(p ? `${name} updated.` : `Welcome to the bonanza, ${name}!`);
  render();
}

/** Put a player in a tournament or take them out. Asks first when they already have games there. */
/** Put a player in a tournament or league, or take them out. `input`: the tick box that asked, if any. */
async function setMembership(tournamentId, playerId, on, input = null) {
  const t = tournamentById(tournamentId);
  const p = playerById(playerId);
  if (!t || !p) return;
  const undo = () => input && (input.checked = !on);
  if (!canManageRoster(t)) {
    undo();
    return toast(`Only whoever started ${t.name}, or an admin, can change its players.`, 'error');
  }
  const games = tournamentGames(tournamentId);
  const theirs = games.filter((g) => gamePlayers(g).includes(playerId)).length;
  let question = '';
  if (!on && theirs) {
    question = `Take ${p.name} out of ${t.name}? They leave its leaderboard; their ${plural(theirs, 'game')} there ${theirs === 1 ? 'stays' : 'stay'} as played, and new games won’t include them.`;
  } else if (!on && !input) {
    question = `Take ${p.name} out of ${t.name}?`;
  }
  if (question && !confirm(question)) {
    undo();
    return;
  }
  const saved = await persist(on ? `Add ${p.name} to ${t.name}` : `Remove ${p.name} from ${t.name}`, (data) => {
    const x = data.tournaments.find((y) => y.id === tournamentId);
    if (x) x.players = on ? [...new Set([...x.players, playerId])] : x.players.filter((id) => id !== playerId);
  });
  if (saved) toast(on ? `${p.name} is in ${t.name}.` : `${p.name} is out of ${t.name}.`);
  else undo();
  render();
}

/* =========================================================================
   Tournaments: start them, pick who's in, finish them
   ========================================================================= */
let newTourney = { name: '', kind: 'tournament', players: [] }; // the "Start something new" form

function newTournamentHTML() {
  const picked = new Set(newTourney.players);
  return `<form class="card form new-tourney" id="new-tournament-form" novalidate>
    <h2>Start something new</h2>
    <div class="form-grid two">
      <label class="field"><span>Name</span><input name="tourney-name" value="${esc(newTourney.name)}" placeholder="e.g. Christmas ${new Date().getFullYear()}" maxlength="40" autocomplete="off"></label>
      <div class="field"><span>Kind</span>
        <div class="seg" role="radiogroup" aria-label="Kind">
          <label><input type="radio" name="tourney-kind" value="tournament" ${newTourney.kind === 'league' ? '' : 'checked'}><span>Tournament</span></label>
          <label><input type="radio" name="tourney-kind" value="league" ${newTourney.kind === 'league' ? 'checked' : ''}><span>League</span></label>
        </div>
        <p class="muted small seg-hint">A tournament is a night, a weekend, a trip: finish it and crown the winner. A league keeps going: end a season when it feels right, crown its champion, and the next game starts the next season.</p>
      </div>
    </div>
    <fieldset class="plain">
      <legend>Who’s playing</legend>
      <div class="owner-options">${listedPlayers([...picked])
        .map(
          (p) => `<label class="owner-opt"><input type="checkbox" data-role="new-player" value="${esc(p.id)}" ${picked.has(p.id) ? 'checked' : ''}>${avatar(p.id, 'sm')}<span>${esc(p.name)}${twinTag(p.id)}</span></label>`
        )
        .join('')}</div>
      <div class="inline-add add-inline">
        <input id="new-player-inline" placeholder="Someone new? Type their name" maxlength="40" aria-label="New player’s name" autocomplete="off">
        <button type="button" class="btn small" data-action="add-player-inline">Add player</button>
      </div>
    </fieldset>
    <div class="form-foot">
      <p class="form-error" id="new-tournament-error" role="alert"></p>
      <button class="btn primary">Start</button>
    </div>
  </form>`;
}

function tournamentCardHTML(t) {
  if (state.mode === 'db') {
    return `<button type="button" class="card pf-row tourney-row" data-action="show-board" data-board="${esc(t.id)}">
      <span class="tourney-mark">${t.open ? RUNNING : crown('tb-crown')}</span>
      <span class="pf-row-text"><strong>${esc(t.name)}</strong><span class="muted">${esc(tournamentSummary(t))}</span></span>
      <span class="pf-arrow" aria-hidden="true">›</span>
    </button>`;
  }
  const players = rosterHTML(t);
  return `<article class="card pad tourney-card ${t.open ? 'is-open' : 'is-done'}">
    <header class="tc-head">
      <span class="tourney-mark">${t.open ? RUNNING : crown('tb-crown')}</span>
      <div class="crew-who">
        <strong class="readonly-only">${esc(t.name)}</strong>
        <input class="needs-edit" value="${esc(t.name)}" data-role="rename-tournament" data-id="${esc(t.id)}" maxlength="40" aria-label="Name of ${esc(t.name)}" autocomplete="off">
        <span class="muted">${esc(tournamentSummary(t))}</span>
      </div>
    </header>
    <div class="tc-fact"><span class="exp-label">Players</span>${players}</div>
    <div class="btn-row tight">
      <button class="btn small" data-action="show-board" data-board="${esc(t.id)}">${isLeague(t) ? 'Open' : 'Leaderboard'}</button>
      ${
        !canFinishTournament(t) || isLeague(t)
          ? ''
          : t.open
            ? `<button class="btn small needs-edit" data-action="finish-tournament" data-id="${esc(t.id)}">Finish</button>`
            : `<button class="btn small ghost needs-edit" data-action="reopen-tournament" data-id="${esc(t.id)}">Reopen</button>`
      }
      ${canDeleteTournament(t) ? `<button class="btn small ghost danger needs-edit" data-action="delete-tournament" data-id="${esc(t.id)}">Delete</button>` : ''}
    </div>
  </article>`;
}

function renderTournaments(root) {
  // In the shared database this is where + New starts one; the ones you're part of are on your page.
  const db = state.mode === 'db';
  const list = db ? [] : competitionsInOrder();
  root.innerHTML = `
    <div class="view-head">
      <div>
        ${db ? '<a class="back-link" href="#home">‹ Your page</a>' : ''}
        <h1>${db ? 'New tournament' : 'Tournaments'}</h1>
      </div>
    </div>
    ${canEdit() ? newTournamentHTML() : ''}
    ${db ? '' : list.length ? `<div class="tourney-grid">${list.map(tournamentCardHTML).join('')}</div>` : emptyState('No tournaments yet', 'The scorekeeper starts them here.', '', '')}`;

  root.addEventListener('input', (e) => {
    if (e.target.name === 'tourney-name') newTourney.name = e.target.value;
  });
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.role === 'new-player') {
      newTourney.players = [...root.querySelectorAll('[data-role="new-player"]:checked')].map((el) => el.value);
    } else if (t.name === 'tourney-kind') {
      newTourney.kind = t.value;
    } else if (t.dataset.role === 'rename-tournament') {
      renameTournament(t.dataset.id, t.value, t);
    } else if (t.dataset.role === 'roster') {
      setMembership(t.dataset.tournament, t.dataset.player, t.checked, t);
    }
  });
  $('#new-tournament-form', root)?.addEventListener('submit', (e) => {
    e.preventDefault();
    startTournament();
  });
  if (state.startFromHome) $('input[name="tourney-name"]', root)?.focus();
  $('#new-player-inline', root)?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); // add the player, don't start the tournament
    addPlayerToNewTournament();
  });
}

function addPlayerToNewTournament() {
  addPlayer($('#new-player-inline').value, (id) => newTourney.players.push(id));
}

/**
 * Start a tournament or a league (with its Season 1). Games already recorded today by exactly these players can join
 * it.
 */
async function startTournament() {
  const errorEl = $('#new-tournament-error');
  const name = newTourney.name.trim();
  const kind = newTourney.kind === 'league' ? 'league' : 'tournament';
  const players = newTourney.players.filter(playerById);
  const problem = !name
    ? 'Give it a name.'
    : state.data.tournaments.some((t) => !isSeason(t) && sameName(t.name, name))
      ? `There’s already one called ${name}.`
      : players.length < 2
        ? 'Pick at least two players.'
        : '';
  errorEl.textContent = problem;
  if (problem) return;

  const sameDay = sortGames(state.data.games.filter((g) => g.date === todayISO() && isSubset(gamePlayers(g), players)));
  const include =
    sameDay.length > 0 &&
    confirm(
      `${plural(sameDay.length, 'game')} already recorded today by these players (${joinNames(sameDay.map((g) => gameName(g.gameId)))}). Count ${
        sameDay.length === 1 ? 'it' : 'them'
      } towards ${name} too?`
    );
  const id = store.newId(kind === 'league' ? 'l' : 't');
  const season = kind === 'league' ? store.newId('s') : null; // a league starts with its Season 1, where games go
  const gameIds = new Set(include ? sameDay.map((g) => g.id) : []);
  const saved = await persist(`Start ${kind} ${name} with ${joinNames(players.map(playerName))}`, (data) => {
    data.tournaments.push({ id, name, kind, players, open: true });
    if (season) data.tournaments.push({ id: season, name: 'Season 1', kind: 'season', league: id, players: [], open: true });
    for (const g of data.games) if (gameIds.has(g.id)) g.tournaments = [...(g.tournaments ?? []), season ?? id];
  });
  if (!saved) return;
  newTourney = { name: '', kind: 'tournament', players: [] };
  state.board = season ?? id;
  toast(`${name} has begun! Good luck, everyone.`);
  // Started from + New, or in the shared database (where this page only starts them): show it.
  if (state.startFromHome || state.mode === 'db') {
    state.startFromHome = false;
    location.hash = state.mode === 'db' || season ? `#tournament/${encodeURIComponent(id)}` : '#leaderboard';
  } else {
    render();
  }
}

async function finishTournament(id) {
  const t = tournamentById(id);
  if (!t) return;
  if (isSeason(t)) return endSeason(t);
  if (!canFinishTournament(t)) return toast(`Only whoever started ${t.name}, or an admin, can finish it.`, 'error');
  const games = tournamentGames(id).length;
  const leaders = tournamentLeaders(id);
  const question = games
    ? `Finish ${t.name}? ${leaders} ${leaders.includes('&') ? 'share the win' : 'wins'} after ${plural(games, 'game')}. New games won’t count for it any more.`
    : `Finish ${t.name}? It has no games yet.`;
  if (!confirm(question)) return;
  const saved = await persist(`Finish ${kindName(t)} ${t.name}${games ? `: ${leaders} ${leaders.includes('&') ? 'win' : 'wins'}` : ''}`, (data) => {
    const x = data.tournaments.find((y) => y.id === id);
    if (x) x.open = false;
  });
  if (!saved) return;
  toast(games ? `${leaders} ${leaders.includes('&') ? 'share' : 'wins'} ${t.name}!` : `${t.name} finished.`);
  render();
}

/** End a league's running season: its champion is crowned, and the next season starts, for the next game. */
async function endSeason(season) {
  const league = leagueOf(season);
  if (!league) return;
  if (!canFinishTournament(season)) return toast(`Only whoever started ${league.name}, or an admin, can end its season.`, 'error');
  const games = tournamentGames(season.id).length;
  if (!games) return toast(`${season.name} has no games yet.`, 'error');
  const leaders = tournamentLeaders(season.id);
  const next = nextSeasonName(league);
  const crowned = leaders ? `${leaders} ${leaders.includes('&') ? 'share the title' : 'is the champion'} after ${plural(games, 'game')}.` : `${plural(games, 'game')}, none of them for places.`;
  if (!confirm(`End ${season.name} of ${league.name}? ${crowned} The league’s next game starts ${next}.`)) return;
  const id = store.newId('s');
  const saved = await persist(`End ${season.name} of league ${league.name}${leaders ? `: ${leaders} ${leaders.includes('&') ? 'win' : 'wins'}` : ''}; ${next} begins`, (data) => {
    const x = data.tournaments.find((y) => y.id === season.id);
    if (x) x.open = false;
    data.tournaments.push({ id, name: next, kind: 'season', league: league.id, players: [], open: true });
  });
  if (!saved) return;
  state.board = id;
  toast(leaders ? `${leaders} ${leaders.includes('&') ? 'share' : 'wins'} ${season.name}! ${next} has begun.` : `${season.name} ended. ${next} has begun.`);
  location.hash = `#tournament/${encodeURIComponent(season.id)}`; // its final standings
}

/** Reopen a season that ended too soon: the season after it (running, no games yet) goes. */
async function reopenSeason(season) {
  const league = leagueOf(season);
  const seasons = league ? seasonsOf(league) : [];
  const next = seasons[seasons.indexOf(season) + 1];
  if (!league || !canFinishTournament(season)) return toast(`Only whoever started ${league?.name ?? 'the league'}, or an admin, can reopen a season.`, 'error');
  if (!next?.open || seasons.at(-1) !== next || tournamentGames(next.id).length) return toast(`${season.name} can only be reopened while the season after it has no games.`, 'error');
  if (!confirm(`Reopen ${season.name}? ${next.name} has no games yet, so it goes, and new games count for ${season.name} again.`)) return;
  const saved = await persist(`Reopen ${season.name} of league ${league.name}`, (data) => {
    data.tournaments = data.tournaments.filter((y) => y.id !== next.id);
    const x = data.tournaments.find((y) => y.id === season.id);
    if (x) x.open = true;
  });
  if (!saved) return;
  state.board = season.id;
  toast(`${season.name} is running again.`);
  location.hash = `#tournament/${encodeURIComponent(league.id)}`;
}

async function reopenTournament(id) {
  const t = tournamentById(id);
  if (!t) return;
  if (isSeason(t)) return reopenSeason(t);
  if (!canFinishTournament(t)) return toast(`Only whoever started ${t.name}, or an admin, can reopen it.`, 'error');
  const saved = await persist(`Reopen ${kindName(t)} ${t.name}`, (data) => {
    const x = data.tournaments.find((y) => y.id === id);
    if (x) x.open = true;
  });
  if (!saved) return;
  toast(`${t.name} is running again.`);
  render();
}

/** Why a tournament or league can't have this name ('' if it can): seasons aside, every name is its own. */
const tournamentNameProblem = (id, name) =>
  !name ? 'A name can’t be empty.' : state.data.tournaments.some((x) => x.id !== id && !isSeason(x) && sameName(x.name, name)) ? `There’s already one called ${name}.` : '';

async function renameTournament(id, rawName, input) {
  const t = tournamentById(id);
  const name = rawName.trim();
  if (!t || name === t.name) return render();
  if (!canRenameTournament(t)) {
    toast(`Only whoever started ${t.name}, or an admin, can rename it.`, 'error');
    return render();
  }
  const problem = tournamentNameProblem(id, name);
  if (problem) {
    toast(problem, 'error');
    input.value = t.name;
    return;
  }
  const saved = await persist(`Rename ${kindName(t)} ${t.name} to ${name}`, (data) => {
    const x = data.tournaments.find((y) => y.id === id);
    if (x) x.name = name;
  });
  if (saved) toast(`${t.name} is now ${name}.`);
  render();
}

/** Delete a tournament (a league: with its seasons; a season: the league goes on). Its games that count for nothing
 * else go too; the rest just stop counting for it. */
async function deleteTournament(id) {
  const t = tournamentById(id);
  if (!t) return;
  const season = isSeason(t) && leagueOf(t) ? t : null;
  const league = season ? leagueOf(season) : null;
  if (!canDeleteTournament(t)) return toast(`Only whoever started ${(league ?? t).name}, or an admin, can delete ${season ? 'its seasons' : 'it'}.`, 'error');
  const gone = new Set([id, ...(isLeague(t) ? seasonsOf(t).map((x) => x.id) : [])]);
  const label = season ? season.name : t.name;
  const games = tournamentGames(id);
  const only = games.filter((g) => g.tournaments.every((x) => gone.has(x))).length;
  const kept = games.length - only;
  const later = season ? seasonsOf(league).slice(seasonsOf(league).indexOf(season) + 1) : [];
  const parts = [
    only ? `${plural(only, 'game')} that count${only === 1 ? 's' : ''} only for ${label} will be deleted.` : '',
    kept ? `${plural(kept, 'game')} that also count${kept === 1 ? 's' : ''} for something else will stay there.` : '',
    season?.open ? `${league.name} goes on with a new, empty ${season.name}.` : later.length ? 'The seasons after it move up a number.' : '',
  ].filter(Boolean);
  if (!confirm(`Delete ${season ? `${season.name} of ${league.name}` : t.name}?${parts.length ? `\n\n${parts.join(' ')}` : ''}`)) return;
  const fresh = season?.open ? store.newId('s') : null; // a league always has a running season
  const saved = await persist(`Delete ${kindName(t)} ${tournamentTitle(t)}${only ? ` and its ${plural(only, 'game')}` : ''}`, (data) => {
    data.tournaments = data.tournaments.filter((x) => !gone.has(x.id));
    data.games = data.games
      .filter((g) => !((g.tournaments ?? []).length && g.tournaments.every((x) => gone.has(x)))) // counted only for it
      .map((g) => ((g.tournaments ?? []).some((x) => gone.has(x)) ? { ...g, tournaments: g.tournaments.filter((x) => !gone.has(x)) } : g));
    if (league) {
      // The seasons left keep counting up from 1; a deleted running season gets a new, empty one in its place.
      const left = data.tournaments.filter((x) => x.kind === 'season' && x.league === league.id);
      left.forEach((x, i) => {
        if (/^Season \d+$/.test(x.name)) x.name = `Season ${i + 1}`;
      });
      if (fresh) data.tournaments.push({ id: fresh, name: `Season ${left.length + 1}`, kind: 'season', league: league.id, players: [], open: true });
    }
  });
  if (!saved) return;
  if (gone.has(state.board)) state.board = fresh;
  toast(`${season ? `${season.name} of ${league.name}` : t.name} deleted.`);
  if (state.view === 'tournament' && gone.has(state.viewParam)) location.hash = league ? `#tournament/${encodeURIComponent(league.id)}` : '#home';
  else render();
}

function nameTaken(name, exceptId) {
  return state.data.players.some((p) => p.id !== exceptId && !isRemoved(p.id) && sameName(p.name, name));
}
/** Two players may share a name (each has their own id), but it's usually a mistake: ask first. */
const sameNameQuestion = (name, verb) =>
  `There’s already a player called ${name}. ${verb} ${name} anyway, as someone else with the same name?\n\n(If it’s the same person, cancel and pick them instead.)`;

/** When two players you see share a name, a word that tells them apart: you, joined, or how many games they have. */
function twinTag(pid) {
  const name = playerName(pid);
  if (!state.data.players.some((p) => p.id !== pid && !isRemoved(p.id) && sameName(p.name, name))) return '';
  const games = state.data.games.filter((g) => gamePlayers(g).includes(pid)).length;
  const tag = pid === myPerson() ? 'you' : isClaimed(pid) ? 'joined' : games ? plural(games, 'game') : 'no games yet';
  return ` <em class="twin-tag">${tag}</em>`;
}

/** Add a player. `then(id)` runs after saving, before the page redraws. */
/** A new player. into: a tournament or league to put them in, in the same save. */
async function addPlayer(rawName, then = () => {}, { into = null } = {}) {
  const name = rawName.trim();
  if (!name) return toast('Type the new player’s name first.', 'error');
  if (nameTaken(name) && !confirm(sameNameQuestion(name, 'Add'))) return;
  const id = store.newId('p');
  const t = tournamentById(into);
  const saved = await persist(`Add player ${name}${t ? ` to ${t.name}` : ''}`, (data) => {
    stampColors(data);
    data.players.push({ id, name, color: unusedColor(data) });
    const x = t && data.tournaments.find((y) => y.id === t.id);
    if (x) x.players = [...x.players, id];
  });
  if (!saved) return;
  then(id);
  toast(`Welcome to the bonanza, ${name}!`);
  render();
}

/** Remove a player who hasn't joined (whoever added them, or an admin). Their recorded games stay as they are, with
 * their name in them; they leave every list, picker and tournament. One in no game is simply deleted. */
async function removePlayer(id) {
  const player = playerById(id);
  if (!player || !canRemovePerson(id)) return;
  const games = state.data.games.filter((g) => gamePlayers(g).includes(id)).length;
  const name = player.name;
  const question = games
    ? `Remove ${name}?\n\n${name} played in ${plural(games, 'recorded game')}. Those games stay as they are, with ${name}’s name in them, so nobody’s history or standings change. ${name} leaves your friends, the pickers and every tournament.`
    : `Remove ${name}? ${name} isn’t in any recorded game.`;
  if (!confirm(question)) return;
  if (state.mode === 'db') {
    try {
      await db.removePlayer(id);
      await refreshFromDatabase();
    } catch (err) {
      return toast(err.message, 'error');
    }
  } else {
    const saved = await persist(`Remove player ${name}${games ? ' (their games stay)' : ''}`, (data) => {
      stampColors(data);
      if (games) data.players.find((p) => p.id === id).removed = true;
      else data.players = data.players.filter((p) => p.id !== id);
      for (const t of data.tournaments) t.players = t.players.filter((x) => x !== id);
      for (const g of data.library) {
        if (!g.owners) continue;
        g.owners = g.owners.filter((o) => o !== id);
        if (!g.owners.length) delete g.owners;
        tidySharedCopies(g);
      }
    });
    if (!saved) return;
  }
  if (draft) delete draft.places[id];
  newTourney.players = newTourney.players.filter((x) => x !== id);
  toast(games ? `${name} has been removed. Their games stay.` : `${name} has been removed.`);
  if (state.view === 'player' && state.viewParam === id) location.hash = '#home';
  else render();
}

async function signIn(rawToken) {
  const token = rawToken.trim();
  if (!token) return toast('Paste your GitHub key first.', 'error');
  toast('Checking your key with GitHub…', 'pending', 30000);
  try {
    const { data, sha } = await store.loadFromGitHub(token);
    store.setToken(token);
    Object.assign(state, { mode: 'github', data, sha, connectError: '' });
    applyMode();
    updateBanner();
    toast('Signed in. Results now save straight to GitHub.');
    render();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function signOut() {
  if (state.mode === 'db') {
    if (!confirm('Sign out on this device?')) return;
    db.signOut().then(() => location.reload());
    return;
  }
  if (!confirm('Sign out on this device? You’ll need your GitHub key to sign in again.')) return;
  store.clearToken();
  location.reload();
}

async function sendSignInEmail(raw) {
  const email = raw.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast('Type your email address first.', 'error');
  toast('Sending…', 'pending', 30000);
  try {
    await db.sendSignInEmail(email);
    state.db.email = email;
    toast(`Sent! Check ${email}.`);
    render();
    $('#code-form input')?.focus();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function signInWithCode(raw) {
  const code = raw.replace(/\s/g, '');
  if (!code) return toast('Type the code from the email.', 'error');
  try {
    await db.verifyCode(state.db.email, code);
    await afterSignInChange();
    toast(canEdit() ? 'Signed in. You can record games now.' : 'Signed in.');
  } catch (err) {
    toast(err.message, 'error');
  }
}

/** Signed in or out (here, or with the link in the email): load what this login may see. */
async function afterSignInChange() {
  const account = await db.account();
  // The sign-in library also says "signed in" when a page loads with an existing login: nothing to do then.
  if ((account?.id ?? null) === (state.db.account?.id ?? null) && state.db.rows) return;
  state.db.account = account;
  state.db.email = '';
  await refreshFromDatabase();
  applyMode();
  // Signed in from an invite (here, or with the email's link in a new tab): carry on with it.
  if (state.db.account && localStorage.getItem(INVITE_KEY) && state.view !== 'claim') location.hash = '#claim';
  else route(); // the page in the address, now that there's more to see (or less)
}

/* =========================================================================
   Game night: who's coming, and what you can play (step 4)
   ========================================================================= */
const TONIGHT_KEY = 'bbbgbb:tonight';
const TONIGHT_SORTS = [
  ['fresh', 'Least played'],
  ['waiting', 'Longest since played'],
  ['short', 'Shortest first'],
  ['name', 'A–Z'],
];
const TONIGHT_TIMES = [[0, 'Any length'], [30, 'Up to 30 min'], [45, 'Up to 45 min'], [60, 'Up to an hour'], [90, 'Up to 1½ hours'], [120, 'Up to 2 hours']];

/** Who's coming and the filters, remembered in this browser for the evening (12 hours). Starts with the players of
 * the tournament on the home page. */
function tonight() {
  if (!state.tonight) {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(TONIGHT_KEY)) ?? {};
    } catch {
      /* start fresh */
    }
    if (!(Date.now() - (saved.at ?? 0) < 12 * 3600e3)) saved = {};
    const t = selectedTournament();
    state.tonight = { coming: saved.coming ?? (t ? rosterIds(t) : []), time: saved.time ?? 0, cards: saved.cards ?? true, sort: saved.sort ?? 'fresh', at: saved.at ?? Date.now() };
  }
  const known = new Set(state.data.players.map((p) => p.id));
  state.tonight.coming = state.tonight.coming.filter((id) => known.has(id));
  return state.tonight;
}
function saveTonight() {
  state.tonight.at = Date.now();
  localStorage.setItem(TONIGHT_KEY, JSON.stringify(state.tonight));
}

/** Every game, and whether it works tonight: someone coming owns it (or it's a card game), and it fits the group. */
function tonightGames(coming, { time, cards }) {
  const n = coming.length;
  return state.data.library.map((game) => {
    const g = asPlayedBy(game);
    const plays = state.data.games.filter((r) => r.gameId === g.id);
    const playedBy = new Set(plays.flatMap(gamePlayers));
    const copies = copiesOf(g).filter((copy) => copy.some((id) => coming.includes(id)));
    const why = isCardGame(g)
      ? !cards
        ? 'card games are off'
        : ''
      : !copies.length
        ? 'nobody coming owns it'
        : '';
    // Who's coming of those who share a copy of each expansion, by its name; the first copy's.
    const brought = dbRows() ? boxesOf(g).map((b) => [b.name, copiesOf(g, b.id).map((copy) => copy.filter((id) => coming.includes(id))).filter((c) => c.length)]).filter(([, c]) => c.length) : [];
    const boxes = dbRows() ? brought.map(([name]) => name) : expansionsOf(g);
    // Those of someone who doesn't have the game itself are for them to bring.
    const apart = new Map();
    for (const [name, theirs] of brought) {
      if (theirs.flat().some((id) => copies.flat().includes(id))) continue;
      const who = joinNames(theirs[0].map(playerName));
      apart.set(who, [...(apart.get(who) ?? []), name]);
    }
    const fits = playableBy(g, n, boxes);
    const tooLong = time && g.playTime > time;
    return {
      g,
      owned: !why,
      ok: !why && fits && !tooLong,
      boxes,
      reason: why || (!fits ? `for ${playerRange(g, boxes)}` : tooLong ? `~${g.playTime} min` : ''),
      // Who brings it: each copy, with the owners who are coming ("Ida & Ken-Jøran or Emil"), and what someone else brings for it ("Ben · Homeland by Ada").
      bring: [
        copies.map((copy) => joinNames(copy.filter((id) => coming.includes(id)).map(playerName))).join(' or '),
        ...[...apart].map(([who, names]) => `${names.length > 2 ? plural(names.length, 'expansion') : joinNames(names)} by ${who}`),
      ].join(' · '),
      count: plays.length,
      last: plays.reduce((a, r) => (r.date > a ? r.date : a), ''),
      known: coming.filter((id) => playedBy.has(id) || ownersOf(g).includes(id)), // a card game: who knows it
      newTo: coming.filter((id) => !playedBy.has(id)),
    };
  });
}

function tonightCardHTML(x) {
  const { g } = x;
  const card = isCardGame(g);
  const chips = [
    playerRange(g, x.boxes),
    g.playTime ? `~${g.playTime} min` : '',
    isCoopGame(g) ? 'Co-op' : '',
    canPlaySolo(g) && tonight().coming.length === 1 ? 'Solo' : '',
    ...ruleChips(g),
  ].filter(Boolean);
  const deck = `${plural(g.decks ?? 1, 'deck')} of cards${g.jokers ? ', with jokers' : ''}`;
  const everyone = x.newTo.length === tonight().coming.length;
  return `<article class="card tn-card" ${accentOf(g.id)}>
    <div class="lib-thumb tn-thumb">${gameThumbHTML(g)}</div>
    <div class="tn-body">
      <h2 class="tn-name">${esc(g.name)}</h2>
      ${chips.length ? `<div class="chips">${chips.map((c) => `<span class="chip">${c}</span>`).join('')}</div>` : ''}
      <p class="tn-line"><span class="exp-label">${card ? (x.known.length ? 'Known by' : 'Needs') : 'Brought by'}</span> ${esc(
        card ? [x.known.length ? joinNames(x.known.map(playerName)) : '', deck].filter(Boolean).join(' · ') : x.bring
      )}</p>
      <p class="tn-line">${x.count ? `Played ${x.count}× · last ${fmtDate(x.last, 'short')}` : 'Never played here'}${
        x.newTo.length && !everyone ? ` · <span class="tn-new">new to ${esc(joinNames(x.newTo.map(playerName)))}</span>` : ''
      }${x.count && everyone ? ' · <span class="tn-new">new to all of you</span>' : ''}</p>
    </div>
    <button class="btn small primary needs-edit tn-play" data-action="play-tonight" data-id="${esc(g.id)}">Play this</button>
  </article>`;
}

function renderTonight(root) {
  const settings = tonight();
  const { coming } = settings;
  const games = tonightGames(coming, settings);
  const sorters = {
    fresh: (a, b) => a.count - b.count || a.last.localeCompare(b.last) || byName(a.g, b.g),
    waiting: (a, b) => a.last.localeCompare(b.last) || a.count - b.count || byName(a.g, b.g),
    short: (a, b) => (a.g.playTime ?? Infinity) - (b.g.playTime ?? Infinity) || byName(a.g, b.g),
    name: (a, b) => byName(a.g, b.g),
  };
  const ok = games.filter((x) => x.ok).sort(sorters[settings.sort] ?? sorters.fresh);
  const off = games.filter((x) => x.owned && !x.ok).sort((a, b) => byName(a.g, b.g));
  // Visitors to the shared database can't see who owns what, so only card games would show up.
  const hidden = state.mode === 'db' && !myPerson();
  const running = competitionsInOrder().filter((t) => t.open && t.players.length && isMine(t));
  const n = coming.length;
  root.innerHTML = `
    <div class="view-head"><div><h1>Game night</h1></div></div>
    <section class="card pad tn-who">
      <div class="tn-who-head"><h2>Who’s coming? <span class="tn-n">${n}</span></h2>
        <div class="btn-row tight">${running
          .map((t) => `<button type="button" class="btn small ghost" data-action="tonight-roster" data-id="${esc(t.id)}">${esc(t.name)}</button>`)
          .join('')}${n ? '<button type="button" class="btn small ghost" data-action="tonight-none">Nobody</button>' : ''}</div>
      </div>
      <div class="owner-options">${listedPlayers(coming)
        .map(
          (p) => `<label class="owner-opt"><input type="checkbox" data-role="coming" value="${esc(p.id)}" ${coming.includes(p.id) ? 'checked' : ''}>${avatar(p.id, 'sm')}<span>${esc(p.name)}${twinTag(p.id)}</span></label>`
        )
        .join('')}</div>
    </section>
    <div class="toolbar tn-tools">
      <select data-role="tonight-time" aria-label="How long">${TONIGHT_TIMES.map(([v, l]) => `<option value="${v}" ${settings.time === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select data-role="tonight-sort" aria-label="Order">${TONIGHT_SORTS.map(([v, l]) => `<option value="${v}" ${settings.sort === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <label class="owner-opt tn-cards"><input type="checkbox" data-role="tonight-cards" ${settings.cards ? 'checked' : ''}><span>Card games</span></label>
    </div>
    ${hidden ? '<p class="muted small tn-note">Sign in to see who owns which games: only card games show until then.</p>' : ''}
    ${
      !n
        ? emptyState('Who’s coming?', 'Tick the players above to see what you can play.')
        : `<p class="tn-count"><strong>${plural(ok.length, 'game')}</strong> for ${plural(n, 'player')}${settings.time ? `, ${TONIGHT_TIMES.find(([v]) => v === settings.time)[1].toLowerCase()}` : ''}</p>
      <div class="tn-list">${ok.map(tonightCardHTML).join('') || '<p class="muted">Nothing fits. Try fewer limits, or another mix of players.</p>'}</div>
      ${
        off.length
          ? `<details class="tn-off"><summary>Doesn’t fit tonight (${off.length})</summary><ul>${off
              .map((x) => `<li><strong>${esc(x.g.name)}</strong> <span class="muted">${esc(x.reason)}</span></li>`)
              .join('')}</ul></details>`
          : ''
      }`
    }`;
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.role === 'coming') settings.coming = [...root.querySelectorAll('[data-role="coming"]:checked')].map((el) => el.value);
    else if (t.dataset.role === 'tonight-time') settings.time = Number(t.value);
    else if (t.dataset.role === 'tonight-sort') settings.sort = t.value;
    else if (t.dataset.role === 'tonight-cards') settings.cards = t.checked;
    else return;
    saveTonight();
    render();
  });
}

/** "Play this": Record a game with that game and tonight's players. */
function playTonight(gameId) {
  stopEditing();
  draft = newDraft(draft);
  draft.casual = [...tonight().coming];
  draft.whoDone = true;
  chooseGame(gameId);
  location.hash = '#record';
}

/* =========================================================================
   Invites: a link that lets someone take over their player (step 3)
   ========================================================================= */
const INVITE_KEY = 'bbbgbb:invite'; // the invite being claimed, kept while the person signs in (the email's link opens a new tab)
let lastInvite = null;              // the invite on screen: { name, link }

async function openInvite(personId) {
  const p = playerById(personId);
  if (!p) return;
  toast(`Making an invite for ${p.name}…`, 'pending', 30000);
  try {
    const { token, expires_at } = await db.createInvite(personId);
    const link = new URL(location.href);
    link.search = '';
    link.hash = '';
    link.searchParams.set('invite', token);
    lastInvite = { name: p.name, link: link.href };
    $('#invite-title').textContent = `Invite ${p.name}`;
    $('#invite-text').innerHTML = `Send ${esc(p.name)} this link. When they open it and sign in with their email, they become ${esc(p.name)} here, with their recorded games and their library.`;
    $('#invite-link').value = link.href;
    $('#invite-note').textContent = `It works once, until ${fmtDate(String(expires_at).slice(0, 10), 'long')}. Making a new one cancels this one.`;
    $('[data-action="share-invite"]').hidden = !navigator.share;
    $('#toast').className = 'toast';
    $('#invite-dialog').showModal();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function copyInvite() {
  try {
    await navigator.clipboard.writeText(lastInvite.link);
    toast('Link copied.');
  } catch {
    $('#invite-link').select(); // no clipboard access: select it for copying by hand
    toast('Select the link and copy it.', 'error');
  }
}

async function shareInvite() {
  try {
    await navigator.share({ title: 'BBBGBB', text: `${lastInvite.name}, here’s your invite to BBBGBB, our board game scores:`, url: lastInvite.link });
  } catch {
    /* closed the share sheet */
  }
}

async function unlinkPlayer(personId) {
  const p = playerById(personId);
  if (!p || !confirm(`Unlink ${p.name}’s login? ${p.name} stays a player with all their games, but can’t sign in as ${p.name} until they’re invited again.`)) return;
  try {
    await db.unlinkPlayer(personId);
    await refreshFromDatabase();
    toast(`${p.name}’s login is unlinked.`);
    render();
  } catch (err) {
    toast(err.message, 'error');
  }
}

/** The page an invite link opens: who it's for, signing in, and "Yes, I'm Ida". */
function renderClaim(root) {
  const token = localStorage.getItem(INVITE_KEY);
  if (state.mode !== 'db' || !token) {
    root.innerHTML = emptyState('No invite here', 'Open the invite link you were sent, on this device.', '#home', 'Go to the front page');
    return;
  }
  if (state.claim?.token !== token) {
    state.claim = { token, info: null };
    db.inviteInfo(token).then(
      (info) => (state.claim.info = info),
      (err) => (state.claim.info = { status: 'error', message: err.message })
    ).then(() => state.view === 'claim' && render());
  }
  const info = state.claim.info;
  if (!info) {
    root.innerHTML = `<section class="card pad claim"><p class="muted">Looking up your invite…</p></section>`;
    return;
  }
  const me = myPerson();
  const who = esc(info.invited_by || 'someone');
  const done = (title, text) =>
    `<section class="card pad claim"><h1>${title}</h1><p>${text}</p><div class="btn-row"><button class="btn primary" data-action="forget-invite">Continue</button></div></section>`;
  if (info.status === 'error') root.innerHTML = done('Couldn’t look up the invite', esc(info.message));
  else if (info.status === 'unknown') root.innerHTML = done('This link doesn’t work', 'Check that the whole link was copied, or ask for a new one.');
  else if (info.status === 'expired') root.innerHTML = done('This invite has expired', `Ask ${who} for a new one.`);
  else if (info.status === 'used') {
    root.innerHTML = me === info.person
      ? done(`You’re ${esc(info.name)}`, 'Your login is linked: you can record games now.')
      : done('This invite has been used', `${esc(info.name)} already has a login. If that wasn’t you, tell ${who}.`);
  } else {
    const facts = [info.plays ? plural(info.plays, 'recorded game') : '', info.owns ? `${plural(info.owns, 'game')} in your library` : ''].filter(Boolean);
    const step = !state.db.account
      ? `<p><strong>First, sign in.</strong> ${noPasswordText()}</p>${signInFormHTML()}`
      : me
        ? `<p>You already play as <strong>${esc(playerName(me))}</strong>. Is ${esc(info.name)} you as well, added twice? Then ${esc(info.name)}’s ${
            facts.length ? esc(joinNames(facts)).replace('your library', 'their library') : 'games'
          } ${facts.length === 1 && /^1 /.test(facts[0]) ? 'joins' : 'join'} yours.</p>
           <div class="btn-row"><button class="btn primary" data-action="merge-invite">Yes, ${esc(info.name)} is me too</button></div>
           <p class="muted small">Someone else? They should open this link on their own phone. <button type="button" class="link-btn" data-action="forget-invite">Leave it</button></p>`
        : `<div class="btn-row"><button class="btn primary" data-action="claim-invite">Yes, I’m ${esc(info.name)}</button></div>
           <p class="muted small">${state.db.account.email ? `Signed in as ${esc(state.db.account.email)}. ` : ''}Not ${esc(info.name)}? <button type="button" class="link-btn" data-action="forget-invite">Leave it</button></p>`;
    root.innerHTML = `<section class="card pad claim">
      <h1>Hi ${esc(info.name)}!</h1>
      <p>${who} invited you to ${esc(joinNames(info.groups ?? []) || 'BBBGBB')}. Take over your player to record games and keep your own library${facts.length ? ` (${esc(joinNames(facts))} so far)` : ''}.</p>
      ${step}
    </section>`;
  }
  bindSignInForms(root);
}

async function claimInvite() {
  const token = localStorage.getItem(INVITE_KEY);
  try {
    const { name } = await db.claimInvite(token);
    localStorage.removeItem(INVITE_KEY);
    state.claim = null;
    await refreshFromDatabase();
    applyMode();
    toast(`Welcome, ${name}! You can record games now.`);
    location.hash = '#home';
  } catch (err) {
    toast(err.message, 'error');
    state.claim = null; // look it up again: it may have expired or been used meanwhile
    render();
  }
}

/* =========================================================================
   Updates: everything that waits for an answer, and how votes ended. The bell in the top bar leads here, from every page.
   ========================================================================= */
const updatesForYou = () => [...friendRequests('in'), ...gameRequests('in'), ...voteCards('vote', 'settle')];
function renderUpdates(root) {
  if (!myPerson()) return renderHome(root);
  const parts = [
    ['For you to answer', updatesForYou()],
    ['News', voteCards('news')],
    ['Waiting for others', [...voteCards('mine'), ...gameRequests('out'), ...friendRequests('out')]],
  ].filter(([, list]) => list.length);
  root.innerHTML = `
    <div class="view-head">
      <div>
        <a class="back-link" href="#home">‹ Your page</a>
        <h1>Updates</h1>
      </div>
    </div>
    ${parts.map(([title, list]) => `<section class="pf-section"><h2>${title}</h2><div class="pf-requests">${list.join('')}</div></section>`).join('') ||
      emptyState('Nothing new', 'What your friends ask you, and changes to your games, show up here.', '#home', 'Go to your page')}`;
}
/** The bell: with how many there are for you to answer or read, without a number when there's nothing (or you're waiting for others). */
function showBell() {
  const bell = $('#updates-link');
  bell.hidden = state.mode !== 'db' || !myPerson();
  const count = bell.hidden ? 0 : updatesForYou().length + votesOf('news').length;
  bell.querySelector('b').textContent = count || '';
  bell.setAttribute('aria-label', count ? `Updates: ${count} for you` : 'Updates');
  if (state.view === 'updates') bell.setAttribute('aria-current', 'page');
  else bell.removeAttribute('aria-current');
}

/* =========================================================================
   Requests about someone else's games: share their copy, suggest a change
   ========================================================================= */
/** What others ask you (direction 'in'), or what you asked and wait for ('out'): a card or a line for each. */
function gameRequests(direction) {
  const note = (r) => (r.note ? `<span class="rq-note">“${esc(r.note)}”</span>` : '');
  const buttons = (...list) => `<span class="btn-row tight">${list.join('')}</span>`;
  const yes = (r, label) => `<button type="button" class="btn small primary" data-action="request-yes" data-id="${r.id}">${label}</button>`;
  const no = (r, label = 'No thanks') => `<button type="button" class="btn small ghost" data-action="request-no" data-id="${r.id}">${label}</button>`;
  const asking = {
    share: (r) => `<strong>${esc(r.name)}</strong> asks to share your copy of <strong>${esc(r.game_name)}</strong>.${note(r)}`,
    change: (r) => `<strong>${esc(r.name)}</strong> suggests a change to <strong>${esc(r.game_name)}</strong>:${note(r)}`, // in words, from before votes
    add: (r) => `<strong>${esc(r.name)}</strong> suggests <strong>${esc(r.game_name)}</strong> for your library.${note(r)}`,
    coown: (r) => `<strong>${esc(r.name)}</strong> says you co-own a copy of <strong>${esc(r.game_name)}</strong> with them.`,
    left: (r) => `<strong>${esc(r.name)}</strong> removed <strong>${esc(r.game_name)}</strong> from their games library. You share the box: keep it in yours?`,
  };
  const answers = {
    share: (r) => buttons(yes(r, 'Share it'), no(r)),
    change: (r) =>
      buttons(`<button type="button" class="btn small primary" data-action="edit-game" data-id="${esc(r.game)}">Edit ${esc(r.game_name)}</button>`, yes(r, 'Done').replace('btn small primary', 'btn small ghost')),
    add: (r) => buttons(yes(r, 'Add it'), no(r)),
    coown: (r) => buttons(yes(r, 'Yes, we do'), no(r, 'No')),
    left: (r) => buttons(no(r, 'Keep it').replace('btn small ghost', 'btn small primary'), yes(r, 'Remove it').replace('btn small primary', 'btn small ghost danger')),
  };
  const waiting = {
    share: (r) => `Asked ${esc(r.name)} to share ${esc(r.game_name)}`,
    change: (r) => `Suggested a change to ${esc(r.game_name)} to ${esc(r.name)}`,
    add: (r) => `Suggested ${esc(r.game_name)} for ${esc(r.name)}’s library`,
    coown: (r) => `Asked ${esc(r.name)} to confirm they co-own ${esc(r.game_name)}`,
  };
  const line = (r) => `<p class="pf-asked muted small">${waiting[r.kind](r)}.
        <button type="button" class="link-btn" data-action="request-cancel" data-id="${r.id}">Cancel</button></p>`;
  const card = (r) => `<div class="pf-request">${foundAvatar(r)}<span>${asking[r.kind](r)}</span>${answers[r.kind](r)}</div>`;
  const [known, html] = direction === 'in' ? [asking, card] : [waiting, line];
  return requestsOf(direction).filter((r) => known[r.kind]).map(html);
}

async function requestAction(kind, el) {
  const id = el.dataset.id;
  const r = (dbRows()?.requests ?? []).find((x) => String(x.id) === id);
  try {
    if (kind === 'ask-share') {
      const { owner, box = null } = el.dataset;
      const name = boxesOf(sharedGame(id)).find((b) => b.id === box)?.name ?? gameName(id);
      const note = prompt(`Ask ${playerName(owner)} to share their copy of ${name}. A note for them (optional):`, '');
      if (note === null) return;
      await db.askShare(id, owner, note.trim() || null, box);
      toast(`Asked ${playerName(owner)} to share ${name}.`);
    } else if (kind === 'yes') {
      const result = await db.answerRequest(Number(id), true);
      toast(
        result === 'shared' ? `You and ${r?.name} share ${r?.game_name} now.`
          : result === 'added' ? `${r?.game_name} is in your library now.`
          : result === 'coowned' ? `You and ${r?.name} co-own ${r?.game_name} now.`
          : result === 'removed' ? `${r?.game_name} is off your library too.`
          : 'Marked as done.'
      );
      if (result === 'added') {
        await refreshFromDatabase();
        render();
        state.libAdding = { page: r.game, game: r.game };
        return void (location.hash = libraryHash(myPerson(), r.game)); // its page in your library
      }
    } else if (kind === 'no') {
      const result = await db.answerRequest(Number(id), false);
      toast(result === 'kept' ? `You keep ${r?.game_name}.` : `Said no thanks${r?.name ? ` to ${r.name}` : ''}.`);
    } else {
      await db.cancelRequest(Number(id));
      toast('Took it back.');
    }
    await refreshFromDatabase();
    render();
  } catch (err) {
    toast(err.message, 'error');
  }
}

/* =========================================================================
   Votes: a change to a game several people have
   ========================================================================= */
/** A card for each vote that is one of these to you (see votesOf): what you're asked, what an admin can settle, how votes ended, or your own
 * that are still going. */
function voteCards(...roles) {
  const button = (action, label, c, look = 'ghost') => `<button type="button" class="btn small ${look}" data-action="vote-${action}" data-id="${c.id}">${label}</button>`;
  const who = (c) => (c.name ? `<strong>${esc(c.name)}</strong>` : 'Someone'); // who has a game is only told to people who play together
  const by = (c) => fmtDate(c.until.slice(0, 10), 'short');
  const how = (c) => (c.by_admin ? 'settled by the admin' : c.yes + c.no ? `${c.yes} yes, ${c.no} no` : 'nobody said no');
  const small = (text) => `<span class="rq-how">${text}</span>`;
  const settle = (c) => (c.can_decide ? button('live', c.objection ? 'Change it back' : 'Make it live', c) + button('down', 'Turn it down', c) : '');
  const card = (c) => {
    const game = `<strong>${esc(c.game_name)}</strong>`;
    const what = changeListHTML(c.changes, c.was, c.game);
    const why = c.note ? `<span class="rq-note">“${esc(c.note)}”</span>` : '';
    const ok = button('seen', 'OK', c, 'primary');
    if (c.role === 'vote') {
      const says = c.objection ? `${who(c)} objects to a change to ${game}, and wants it back:` : `${who(c)} suggests a change to ${game}, for everyone who has it:`;
      return [`${says}${what}${why}${small(`If nobody says no by ${by(c)}, it ${c.objection ? 'changes back' : 'goes live'}.`)}`, button('yes', c.objection ? 'Yes, change it back' : 'Yes, change it', c, 'primary') + button('no', c.objection ? 'No, keep it' : 'No', c)];
    }
    if (c.role === 'settle') {
      const says = c.objection ? `${who(c)} objects to a change to ${game}, and wants it back:` : `Not everyone agrees on a change to ${game}:`;
      return [`${says}${what}${why}${small(`${c.answered} of ${c.asked} answered (${how(c)}). It’s decided by ${by(c)}, or you settle it now, as the admin.`)}`, settle(c)];
    }
    if (c.role === 'mine') {
      return [`Your ${c.objection ? 'objection to a change' : 'change'} to ${game} is being voted on:${what}${why}${small(`${c.answered} of ${c.asked} answered. It’s decided by ${by(c)} at the latest.`)}`, button('back', 'Take it back', c) + settle(c)];
    }
    // How it ended.
    if (c.status === 'live') {
      const says = c.objection
        ? c.mine ? `Your objection went through, and ${game} is changed back` : `After an objection, ${game} is changed back`
        : c.mine ? `Your change to ${game} is live, for everyone who has it` : `${game} has changed, for everyone who has it`;
      return [`${says} (${how(c)}):${what}${why}${c.objected ? small('Someone objected: it’s being voted on again.') : ''}`, ok + (c.can_object ? button('object', 'Object', c) : '')];
    }
    if (c.status === 'rejected') {
      const says = c.objection ? `${c.mine ? 'Your' : 'An'} objection to a change to ${game} was turned down` : `${c.mine ? 'Your' : 'A'} change to ${game} was turned down`;
      return [`${says} (${how(c)}):${what}${why}`, ok + (c.can_decide ? button('live', c.objection ? 'Change it back anyway' : 'Make it live anyway', c) : '')];
    }
    return [`${game} has changed since you suggested this, so there’s no vote on it any more:${what}`, ok];
  };
  return roles.flatMap((role) => votesOf(role)).map((c) => {
    const [text, actions] = card(c);
    return `<div class="pf-request" data-vote="${c.role}">${c.name && c.role === 'vote' ? foundAvatar(c) : `<span aria-hidden="true">${c.role === 'news' ? '📣' : '🗳️'}</span>`}<span>${text}</span><span class="btn-row tight">${actions}</span></div>`;
  });
}

let votingNow = false; // one answer at a time
async function voteAction(kind, id) {
  const c = (dbRows()?.game_changes ?? []).find((x) => x.id === id);
  if (!c || votingNow) return;
  let note = null;
  if (kind === 'object') {
    note = prompt(`Object to this change to ${c.game_name}? Others who have it are asked about changing it back. You can do this once. Say why (optional):`, '');
    if (note === null) return;
  }
  const ended = {
    live: c.objection ? `${c.game_name} is changed back.` : `${c.game_name} is changed, for everyone who has it.`,
    rejected: `${c.game_name} stays as it is.`,
    outdated: `${c.game_name} has changed since, so there’s nothing to vote on any more.`,
    voting: 'Thanks. Others still have to answer.',
  };
  votingNow = true;
  try {
    if (kind === 'yes' || kind === 'no') toast(ended[await db.voteChange(id, kind === 'yes')]);
    else if (kind === 'live' || kind === 'down') toast(ended[await db.decideChange(id, kind === 'live')]);
    else if (kind === 'seen') await db.seenChange(id);
    else if (kind === 'back') {
      await db.takeBackChange(id);
      toast('Took it back.');
    } else {
      const asked = await db.objectChange(id, note.trim() || null);
      toast(`${asked === 1 ? '1 person is' : `${asked} people are`} asked about changing it back.`);
    }
  } catch (err) {
    toast(err.message, 'error'); // say, the vote ended just now: show where it stands
  } finally {
    votingNow = false;
  }
  await refreshFromDatabase().catch(() => {});
  render();
}

/* =========================================================================
   Finding friends: search players who have joined, ask to be friends
   ========================================================================= */
const found = new Map(); // the last search results, by id (for their names)

/** Who asks to be your friend (Accept / No thanks), or who you asked. */
function friendRequests(direction) {
  const card = (f) => `<div class="pf-request">${foundAvatar(f)}<span><strong>${esc(f.name)}</strong> wants to be friends.</span>
        <span class="btn-row tight"><button type="button" class="btn small primary" data-action="friend-accept" data-id="${esc(f.person)}">Accept</button>
        <button type="button" class="btn small ghost" data-action="friend-decline" data-id="${esc(f.person)}">No thanks</button></span></div>`;
  const line = (f) => `<p class="pf-asked muted small">Asked ${esc(f.name)} to be friends. <button type="button" class="link-btn" data-action="friend-cancel" data-id="${esc(f.person)}">Cancel</button></p>`;
  return friendships().filter((f) => f.direction === direction && !f.accepted).map(direction === 'in' ? card : line);
}

/** An avatar for someone from a search or a request (who may not be among the players you see yet). */
const foundAvatar = (p) =>
  `<span class="avatar sm" style="--c:${AVATAR_COLORS[(p.color ?? 0) % AVATAR_COLORS.length]}" aria-hidden="true">${esc(initials(p.name ?? '?'))}</span>`;

/** Search results: who has joined, and what you can do. `pick`: in Record a game, friends can be put straight in. */
function foundHTML(list, { pick = false } = {}) {
  if (!list.length) return '<li class="muted small">Nobody who has joined has that name.</li>';
  return list
    .map((p) => {
      const listed = p.id === myPerson() || ((p.status === 'friends' || state.data.players.some((x) => x.id === p.id)) && inMyLists(p.id, { everyone: false }));
      const action = listed
        ? pick
          ? draftPlaying().some((x) => x.id === p.id)
            ? '<span class="muted small">Playing</span>'
            : `<button type="button" class="btn small" data-action="find-pick" data-id="${esc(p.id)}">Add to the game</button>`
          : '<span class="muted small">In your friends</span>'
        : p.status === 'requested'
          ? `<span class="muted small">Asked</span> <button type="button" class="link-btn" data-action="friend-cancel" data-id="${esc(p.id)}">Cancel</button>`
          : p.status === 'asks-you'
            ? `<button type="button" class="btn small primary" data-action="friend-accept" data-id="${esc(p.id)}">Accept</button>`
            : `<button type="button" class="btn small" data-action="friend-ask" data-id="${esc(p.id)}">Ask to be friends</button>`;
      return `<li class="find-row">${foundAvatar(p)}<span class="find-name">${esc(p.name)}</span><span class="find-act">${action}</span></li>`;
    })
    .join('');
}

/** Search as they type (2 letters or more), into `results`. */
function bindFind(input, results, opts = {}) {
  if (!input || !results) return;
  let timer = null;
  const run = async () => {
    const q = input.value.trim();
    if (q.length < 2) {
      results.innerHTML = opts.hint ? `<li class="muted small">${opts.hint}</li>` : '';
      return;
    }
    try {
      const list = await db.searchPlayers(q);
      if (input.value.trim() !== q) return; // they typed on
      list.forEach((p) => found.set(p.id, p));
      results.innerHTML = foundHTML(list, opts);
    } catch (err) {
      results.innerHTML = `<li class="muted small">${esc(err.message)}</li>`;
    }
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(run, 250);
  });
  input.findAgain = run;
  if (input.value.trim().length >= 2) run();
}
/** Search again where a search is showing (after asking, accepting…), so the buttons are up to date. */
function findAgain() {
  for (const input of document.querySelectorAll('#find-q, #add-player-name')) input.findAgain?.();
}

function openFind() {
  const input = $('#find-q');
  input.value = '';
  $('#find-results').innerHTML = '<li class="muted small">Type at least 2 letters of their name.</li>';
  $('#find-dialog').showModal();
  input.focus();
}

async function friendAction(kind, id) {
  const name = friendships().find((f) => f.person === id)?.name ?? found.get(id)?.name ?? playerName(id);
  if (kind === 'remove' && !confirm(`Remove ${name} from your friends?\n\n${name} leaves your Friends and the pickers. Your games together stay, for both of you. Ask to be friends again any time.`)) return;
  try {
    // Asking (or saying yes) brings back someone you took off your lists.
    if ((kind === 'ask' || kind === 'accept') && hiddenIds().has(id)) await db.hidePerson(id, false);
    if (kind === 'remove') {
      await db.hidePerson(id, true);
      toast(`${name} is off your lists. Your games together stay.`);
    } else if (kind === 'ask') {
      const status = await db.requestFriend(id);
      toast(status === 'friends' ? `You and ${name} are friends now.` : `Asked ${name}. You’re friends once they accept.`);
    } else if (kind === 'accept') {
      await db.answerFriend(id, true);
      toast(`You and ${name} are friends now.`);
    } else if (kind === 'decline') {
      await db.answerFriend(id, false);
      toast(`Said no thanks to ${name}.`);
    } else {
      const wasFriend = friendIds().has(id);
      await db.unfriend(id);
      toast(wasFriend ? `${name} is no longer a friend.` : `Took back your request to ${name}.`);
    }
    await refreshFromDatabase();
    render();
    findAgain();
  } catch (err) {
    toast(err.message, 'error');
  }
}

bindFind($('#find-q'), $('#find-results'), { hint: 'Type at least 2 letters of their name.' });

/* =========================================================================
   Merging players: the same person added twice (say, by two people who each played with them before they joined)
   ========================================================================= */
let merging = null; // the dialog's player: { gone, keep }

/** Everyone each player has played a recorded game with (two players in one game are two people). */
function playedWith() {
  const map = new Map();
  for (const g of state.data.games) {
    const ids = gamePlayers(g);
    for (const id of ids) {
      if (!map.has(id)) map.set(id, new Set());
      ids.forEach((other) => other !== id && map.get(id).add(other));
    }
  }
  return map;
}
const gamesCount = (pid) => state.data.games.filter((g) => gamePlayers(g).includes(pid)).length;
const ownedCount = (pid) => boardGames().filter((g) => holdersOf(g).includes(pid)).length;
/** Who `pid` (a player without a login you look after) could be merged with. One of the two must be someone you
 * could remove (you added them, or you're an admin): yourself, if `pid` is; others without a login, if either is.
 * Never someone they played a game with. The same name first. */
function mergeCandidates(pid, together = playedWith()) {
  const name = playerName(pid);
  const removable = canRemovePerson(pid);
  return state.data.players
    .filter((p) => p.id !== pid && !isRemoved(p.id) && !together.get(pid)?.has(p.id))
    .filter((p) => (p.id === myPerson() ? removable : !isClaimed(p.id) && canManagePerson(p.id) && (removable || canRemovePerson(p.id))))
    .sort((a, b) => sameName(b.name, name) - sameName(a.name, name) || (b.id === myPerson()) - (a.id === myPerson()) || byName(a, b));
}
const canMerge = (pid) => state.mode === 'db' && !isClaimed(pid) && !isRemoved(pid) && canManagePerson(pid) && mergeCandidates(pid).length > 0;

/** Players who look like the same person added twice (same name, never in a game together), and what to do:
 * merge (you look after both, or one is you), or invite (one has joined: they add yours to theirs). */
function duplicateHints() {
  const together = playedWith();
  const people = state.data.players.filter((p) => !isRemoved(p.id));
  const hints = [];
  people.forEach((a, i) =>
    people.slice(i + 1).forEach((b) => {
      if (!sameName(a.name, b.name) || together.get(a.id)?.has(b.id)) return;
      const mine = [a, b].find((p) => p.id === myPerson());
      const loose = [a, b].filter((p) => !isClaimed(p.id) && canManagePerson(p.id));
      const joined = [a, b].find((p) => isClaimed(p.id) && p.id !== myPerson());
      const removable = loose.filter((p) => canRemovePerson(p.id));
      if (mine && loose.length) {
        hints.push(removable.length ? { how: 'merge', gone: removable[0].id, keep: mine.id } : { how: 'ask', gone: loose[0].id, keep: mine.id });
      } else if (loose.length === 2 && removable.length) {
        const gone = removable.includes(b) ? b : a; // the one you may remove goes; the other is kept
        hints.push({ how: 'merge', gone: gone.id, keep: (gone === a ? b : a).id });
      } else if (joined && loose.length && canInvite(loose[0].id)) hints.push({ how: 'invite', gone: loose[0].id, keep: joined.id });
    })
  );
  return hints;
}
function duplicateHintsHTML() {
  return duplicateHints()
    .map(({ how, gone, keep }) => {
      const name = esc(playerName(gone));
      if (how === 'merge') {
        return `<p class="pf-dupe">${keep === myPerson() ? `There’s another ${name} besides you.` : `${name} is here twice.`} The same person?
            <button type="button" class="link-btn" data-action="merge-player" data-id="${esc(gone)}" data-keep="${esc(keep)}">Merge</button></p>`;
      }
      if (how === 'ask') return `<p class="pf-dupe">There’s another ${name} besides you. If it’s you, ask whoever added it to send you an invite for it.</p>`;
      return `<p class="pf-dupe">${name} has joined, and there’s another ${name} without a login. The same person? Send them an invite for that one, to add it to theirs.
            <button type="button" class="link-btn" data-action="invite-player" data-id="${esc(gone)}">Invite</button></p>`;
    })
    .join('');
}

function openMerge(gone, keep = null) {
  const candidates = mergeCandidates(gone);
  if (!candidates.length) return toast(`There’s nobody to merge ${playerName(gone)} with.`, 'error');
  const name = playerName(gone);
  merging = { gone, keep: candidates.some((p) => p.id === keep) ? keep : candidates[0].id };
  $('#merge-title').textContent = `Merge ${name}`;
  $('#merge-text').textContent = `Is ${name} someone who’s already here, added twice? Pick who:`;
  $('#merge-options').innerHTML = candidates
    .map((p) => {
      const tags = [p.id === myPerson() ? 'You' : '', sameName(p.name, name) ? 'Same name' : ''].filter(Boolean);
      return `<label class="owner-opt merge-opt"><input type="radio" name="merge-keep" value="${esc(p.id)}" ${p.id === merging.keep ? 'checked' : ''}>
        ${avatar(p.id, 'sm')}<span class="merge-who"><strong>${esc(p.name)}</strong>${tags.map((t) => ` <em>${t}</em>`).join('')}
        <span class="muted">${plural(gamesCount(p.id), 'game')}</span></span></label>`;
    })
    .join('');
  $('#merge-joined').textContent = `Is it someone who has joined? Send them an invite for this ${name} instead: when they open it, they can add it to theirs.`;
  updateMerge();
  $('#merge-dialog').showModal();
}

/** The name choice and what will happen, for the player picked. */
function updateMerge() {
  const { gone, keep } = merging;
  const names = [...new Set([playerName(keep), playerName(gone)])];
  const pickName = keep !== myPerson() && names.length > 1;
  $('#merge-names').hidden = !pickName;
  $('#merge-name-options').innerHTML = pickName
    ? names.map((n, i) => `<label class="owner-opt"><input type="radio" name="merge-name" value="${esc(n)}" ${i === 0 ? 'checked' : ''}><span>${esc(n)}</span></label>`).join('')
    : '';
  const moving = [gamesCount(gone) ? plural(gamesCount(gone), 'recorded game') : '', ownedCount(gone) ? `${plural(ownedCount(gone), 'owned game')}` : '']
    .filter(Boolean);
  const into = keep === myPerson() ? 'you' : sameName(playerName(keep), playerName(gone)) ? `the other ${playerName(keep)}` : playerName(keep);
  const moves = moving.length === 1 && /^1 /.test(moving[0]) ? 'moves' : 'move';
  $('#merge-summary').textContent = `${moving.length ? `${joinNames(moving)} ${moves} to ${into}, and` : 'Then'} this ${playerName(gone)} is removed${
    keep === myPerson() ? '.' : `: ${plural(gamesCount(gone) + gamesCount(keep), 'game')} for one player.`
  }`;
}

async function submitMerge() {
  const { gone, keep } = merging;
  const name = $('#merge-form').elements['merge-name']?.value || null;
  const into = keep === myPerson() ? 'you' : name || playerName(keep);
  if (!confirm(`Merge ${playerName(gone)} into ${into}? This can’t be undone here.`)) return;
  toast('Merging…', 'pending', 30000);
  try {
    const result = await db.mergePlayers(keep, gone, name);
    $('#merge-dialog').close();
    await refreshFromDatabase();
    // On the removed player's page (either one: the database merges away the one you may remove): go to the one left.
    if ([gone, keep].includes(state.viewParam) && state.viewParam !== result.person) {
      location.hash = result.person === myPerson() ? '#home' : `#${state.view}/${encodeURIComponent(result.person)}`;
    } else render();
    toast(`Merged: ${result.person === myPerson() ? 'you now have' : `${result.name} now has`} ${plural(gamesCount(result.person), 'game')}.`);
  } catch (err) {
    toast(err.message, 'error');
  }
}

$('#merge-form')?.addEventListener('change', (e) => {
  if (e.target.name === 'merge-keep') {
    merging.keep = e.target.value;
    updateMerge();
  }
});
$('#merge-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  submitMerge();
});

/** The invite is for a player who is you too: add them to your player. */
async function mergeInvite() {
  const token = localStorage.getItem(INVITE_KEY);
  const name = state.claim?.info?.name ?? 'this player';
  if (!confirm(`Add ${name}’s games and library to yours? ${name} is then removed, as the same person as you.`)) return;
  try {
    const result = await db.mergeInvite(token);
    localStorage.removeItem(INVITE_KEY);
    state.claim = null;
    await refreshFromDatabase();
    location.hash = '#home';
    toast(`Done: ${result.merged}’s games are yours now. You have ${plural(gamesCount(result.person), 'game')}.`);
  } catch (err) {
    toast(err.message, 'error');
    state.claim = null;
    render();
  }
}

/* =========================================================================
   Router & global actions
   ========================================================================= */
const VIEWS = {
  home: { title: 'Home', render: renderHome },
  leaderboard: { title: 'Leaderboard', render: renderLeaderboard },
  record: { title: 'Record a game', render: renderRecord },
  history: { title: 'History', render: renderHistory },
  tournaments: { title: 'Tournaments', render: renderTournaments },
  library: { title: 'Game library', render: (root) => renderLibrary(root, { owner: state.viewParam }) },
  mylibrary: { title: 'My games library', render: (root) => renderLibrary(root, { owner: myPerson() }) },
  players: { title: 'Players & data', render: renderPlayers },
  claim: { title: 'Your invite', render: renderClaim },
  tonight: { title: 'Game night', render: renderTonight },
  mygames: { title: 'My games history', render: renderMyGames },
  stats: { title: 'My statistics', render: renderStats },
  notjoined: { title: 'Not joined yet', render: renderNotJoined },
  updates: { title: 'Updates', render: renderUpdates },
  tournament: { title: 'Tournament', render: renderTournament },
  player: { title: 'Player', render: renderFriend },
  game: { title: 'Game', render: () => {} }, // pages of their own in index.html: see FORMS
  copy: { title: 'My copy', render: () => {} },
};

function applyMode() {
  // Edit buttons show only for those who can edit (in the database: a login linked to a player).
  document.body.dataset.mode = canEdit() ? state.mode : 'readonly';
  document.body.dataset.source = state.mode === 'db' ? 'db' : 'files'; // the shared database has your page instead of tabs
  // Sign out at the bottom of every page, while signed in.
  const footer = $('#footer-account');
  if (footer) footer.hidden = !(state.mode === 'db' ? state.db?.account : state.mode === 'github');
}

function render() {
  const old = $('#view');
  const main = old.cloneNode(false); // fresh element drops listeners from the previous view
  old.replaceWith(main);
  main.hidden = state.view in FORMS;
  for (const view of Object.keys(FORMS)) $(`#${view}-page`).hidden = state.view !== view;
  VIEWS[state.view].render(main);
  showBell();
  learnBoxColors(); // new pictures: their box colours fill in as they're worked out
}

function route() {
  if (!state.data) return; // still loading: init draws the page in the address once it's there
  const inForm = state.view in FORMS && !$(`#${state.view}-page`).hidden;
  if (inForm && location.hash !== state.hash && !mayLeaveForm()) return;
  const from = { view: state.view, param: state.viewParam, hash: state.hash, title: document.title.replace(' · BBBGBB', ''), y: scrollY }; // the page you were on, for back links
  const inLibrary = ['library', 'mylibrary'].includes(from.view) && { game: state.libGame, y: scrollY };
  const [hash, param = null, sub = null] = location.hash.slice(1).split('/'); // "#player/p-ada": a view and what it's about
  const renamed = { crew: 'players' }; // old addresses from bookmarks
  const name = renamed[hash] ?? hash;
  state.view = VIEWS[name] ? name : 'home';
  // On the shared database only players see anything: visitors (and logins not linked to a player yet) get the front
  // page, which is the sign-in page. The address stays, so signing in carries on to it.
  if (state.mode === 'db' && !myPerson() && state.view !== 'claim') state.view = 'home';
  if (state.mode === 'db' && state.view === 'players') state.view = 'home'; // what it had is on your page and friends' pages
  if (state.mode === 'db' && (state.view === 'leaderboard' || state.view === 'history')) {
    // No menu to switch tournaments any more: the tournament's own page (or your page, to pick one).
    const t = selectedTournament();
    if (t) location.replace(`#tournament/${encodeURIComponent(pageOf(t.id))}`);
    else location.replace('#home');
    return;
  }
  state.viewParam = param && decodeURIComponent(param);
  state.viewSub = sub && decodeURIComponent(sub);
  if (!(state.view in FORMS)) {
    // A library, or a game's page in it: #mylibrary/g-root, #library/p-ben/g-root.
    const game = state.view === 'mylibrary' ? param : state.view === 'library' ? sub : null;
    state.libGame = game && decodeURIComponent(game);
    if (state.libGame !== state.libBox?.page) state.libBox = null;
    if (state.libGame !== state.libAdding?.page) state.libAdding = null;
    if (inLibrary && !inLibrary.game && state.libGame) state.libFrom = { hash: from.hash, y: from.y };
  }
  if (state.view in FORMS) {
    const game = state.viewParam && sharedGame(state.viewParam);
    if (!canEdit() || (!game && (state.viewParam || state.view === 'copy'))) return location.replace(state.mode === 'db' ? '#mylibrary' : '#library'); // a game that's gone
    if (state.view === 'copy' && !hasCopyPage(game, state.viewSub)) return location.replace(`#game/${encodeURIComponent(game.id)}`); // nobody's you look after
    if (inForm && location.hash === state.hash) return; // there already, with what's been typed
    if (!(from.view in FORMS)) formFrom = { hash: from.hash || '#home', label: from.view === 'home' && state.mode === 'db' ? 'Your page' : from.title, y: from.y };
  } else if (!['library', 'mylibrary'].includes(state.view)) state.libOwner = null; // (the form is about the library you opened it from)
  state.hash = location.hash;
  // Back links go where you came from: a tournament opened from a friend's page goes back there (also after moving
  // between a league and its seasons); a friend opened from Not joined yet goes back to it. Otherwise, your page.
  const leaving = state.backFrom;
  if (state.view === 'tournament' && from.view !== 'tournament') {
    state.backFrom = from.view === 'player' && playerById(from.param) ? { hash: from.hash, label: `${playerName(from.param)}’s page` } : null;
  } else if (state.view === 'player' && from.view !== 'player') {
    state.backFrom = from.view === 'notjoined' ? { hash: '#notjoined', label: 'Not joined yet' } : null;
  } else if (state.view === 'stats' && state.viewParam) {
    // A game's statistics, opened from its card in your library or from a game you played (in your history, on a friend's or a
    // tournament's page): back there. Else My statistics.
    const there = from.hash !== null && from.hash !== state.hash && ['mylibrary', 'mygames', 'home', 'player', 'tournament'].includes(from.view);
    const label = from.view === 'home' ? 'Your page' : from.view === 'player' ? `${playerName(from.param)}’s page` : from.title;
    if (from.view !== 'stats' || from.param !== state.viewParam) state.backFrom = there ? { hash: from.hash || '#home', label, y: from.y } : null;
  } else if (state.view !== 'tournament' && state.view !== 'player') {
    state.backFrom = null;
  }
  state.statsAll.clear();
  state.friendAll = false; // a friend's page starts with the latest games
  state.addingTo = null;
  state.renaming = null;
  if (state.view !== 'record') {
    stopEditing(); // walking away from an edit drops it
    state.whenOpen = false;
    if (draft && !draft.gameId) draft = newDraft(draft); // nothing started: next time as usual
  }
  if (state.view !== 'tournaments') state.startFromHome = false;
  const about = state.viewParam && playerById(state.viewParam) ? playerName(state.viewParam) : null;
  const tourney = state.view === 'tournament' ? tournamentById(state.viewParam && pageOf(state.viewParam)) : null;
  const title = tourney ? tournamentTitle(tourney) : state.view === 'player' && about ? about : state.view === 'library' && about ? `${about}’s games library` : state.view === 'stats' && gameById(state.viewParam) ? gameName(state.viewParam) : VIEWS[state.view].title;
  document.title = `${title} · BBBGBB`;
  document.querySelectorAll('.tab').forEach((tab) => {
    if (tab.dataset.view === state.view) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  });
  if (state.view === 'home') $('.brand').setAttribute('aria-current', 'page'); // home has no tab: the banner leads there
  else $('.brand').removeAttribute('aria-current');
  render();
  if (state.view in FORMS) showForm(state.view, state.viewParam);
  // Back from the form, from a game's statistics, or from its page to the list: where you were.
  const was = from.view in FORMS ? formFrom : from.view === 'stats' ? leaving : inLibrary?.game && !state.libGame ? state.libFrom : null;
  const back = was && (state.hash || '#home') === was.hash;
  window.scrollTo(0, back ? (was.y ?? 0) : 0);
  // One of a family, further down its page: to it.
  const card = !back && state.libGame && $(`.lib-page .lib-card[data-accent="${CSS.escape(state.libGame)}"]`);
  if (card && card.getBoundingClientRect().bottom > innerHeight) card.scrollIntoView({ block: 'start', behavior: 'instant' });
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const id = el.dataset.id;

  switch (el.dataset.action) {
    case 'export':
      store.downloadJSON(state.data);
      toast('Downloaded bbbgbb.json.');
      break;
    case 'discard':
      if (!confirm('Throw away your local test changes and go back to the data file?')) return;
      store.clearLocal();
      state.data = structuredClone(state.siteData);
      draft = null;
      updateBanner();
      render();
      toast('Test data reset.');
      break;
    case 'reload':
      location.reload();
      break;
    case 'sign-out':
      signOut();
      break;
    case 'sign-in-again':
      state.db.email = '';
      render();
      break;
    case 'sign-in-google':
      toast('Off to Google…', 'pending', 30000);
      db.signInWithGoogle().catch((err) => toast(err.message, 'error'));
      break;
    case 'invite-player':
      openInvite(id);
      break;
    case 'play-tonight':
      playTonight(id);
      break;
    case 'favorite':
      toggleFavorite(id);
      break;
    case 'my-library':
      Object.assign(state, { libQuery: '', libFilter: {} });
      location.hash = '#mylibrary';
      break;
    case 'library-clear':
      state.libFilter = {};
      for (const select of document.querySelectorAll('.lib-filters select')) select.value = '';
      renderLibraryGrid();
      break;
    case 'show-player':
      location.hash = id === myPerson() ? '#home' : `#player/${encodeURIComponent(id)}`;
      break;
    case 'stats-all':
      state.statsAll.add(id);
      render();
      break;
    case 'friend-all':
      state.friendAll = true;
      render();
      break;

    case 'tonight-roster':
      tonight().coming = rosterIds(tournamentById(id));
      saveTonight();
      render();
      break;
    case 'tonight-none':
      tonight().coming = [];
      saveTonight();
      render();
      break;
    case 'copy-invite':
      copyInvite();
      break;
    case 'share-invite':
      shareInvite();
      break;
    case 'unlink-player':
      unlinkPlayer(id);
      break;
    case 'merge-player':
      openMerge(id, el.dataset.keep);
      break;
    case 'find-friends':
      openFind();
      break;
    case 'own-game':
      ownGame(id, el.dataset.box);
      break;
    case 'ask-share':
      requestAction(el.dataset.action, el);
      break;
    case 'request-yes':
    case 'request-no':
    case 'request-cancel':
      requestAction(el.dataset.action.replace('request-', ''), el);
      break;
    case 'vote-yes':
    case 'vote-no':
    case 'vote-object':
    case 'vote-back':
    case 'vote-seen':
    case 'vote-live':
    case 'vote-down':
      voteAction(el.dataset.action.replace('vote-', ''), Number(id));
      break;
    case 'suggest-game':
      state.returnToRecord = false;
      openGame(null, { owner: state.libOwner, suggest: true });
      break;
    case 'suggest-found':
      sendSuggestion(id, gameById(id)?.name ?? 'It');
      break;
    case 'remove-from-library':
      removeFromLibrary(copyFor.id, copyFor.owner, { box: copyFor.box, alone: !$('#copy-remove-boxes input').checked });
      break;
    case 'find-add-new': {
      const name = $('#find-q').value.trim();
      $('#find-dialog').close();
      openPlayerDialog();
      $('#player-form').elements.name.value = name;
      break;
    }
    case 'friend-ask':
    case 'friend-accept':
    case 'friend-decline':
    case 'friend-cancel':
    case 'friend-remove':
      friendAction(el.dataset.action.replace('friend-', ''), id);
      break;
    case 'find-pick':
    case 'player-in':
    case 'player-out':
      (el.dataset.action === 'player-out' ? takeOut : putIn)(id);
      playersChanged();
      $(`.who-opt[data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }); // drawn again: the keyboard stays on them
      break;
    case 'scenario-add':
      draft.scenarios.push([scenarioAfter() ?? '', '']);
      renderScenarioPicker();
      [...document.querySelectorAll('.sc-run')].at(-1).querySelector('.sc-number').focus({ preventScroll: true });
      updatePlaces();
      break;
    case 'scenario-group':
      draft.groupOpen = !draft.groupOpen;
      renderScenarioPicker();
      $(draft.groupOpen ? '[data-role="campaign"]' : '[data-action="scenario-group"]').focus({ preventScroll: true });
      break;
    case 'score-open':
      draft.scoreOpen = true;
      renderCoopResult();
      $('[name="coop-score"]').focus();
      break;
    case 'who-open':
    case 'who-done':
      draft.whoDone = el.dataset.action === 'who-done';
      goToStep();
      break;
    case 'aim':
      toggleAim(id);
      break;
    case 'aim-won': {
      draft.aims[id] = { way: el.dataset.label };
      aimsChanged();
      const slot = placeRows().find((row) => rowFor(row) === id && row.querySelector('.aim-slot > *'))?.querySelector('.aim-slot');
      slot?.scrollIntoView({ block: 'center', behavior: 'instant' });
      slot?.querySelector('input:not([data-role="aim-way"])')?.focus({ preventScroll: true });
      break;
    }
    case 'setup-skip':
      draft.setupDone.push(...setupToAsk().map((c) => c.label));
      goToStep();
      break;
    case 'setup-pick':
      draft.setup[el.dataset.label] = id;
      setupGoOn(el.dataset.label);
      break;
    case 'setup-next': {
      const { label } = el.dataset;
      if (!setupOf(sharedGame(draft.gameId)).find((c) => c.label === label)?.several) delete draft.setup[label]; // skipped
      setupGoOn(label);
      break;
    }
    case 'setup-open':
      setupGoOn(id, true);
      break;
    case 'box-on-table': {
      const box = boxesOf(sharedGame(draft.gameId)).find((b) => b.name === id);
      if (!box) break;
      draft[addsChoices(box) ? 'boxes' : 'expansions'].push(id);
      const adds = Object.entries(box.setup ?? {});
      const [label, options] = adds.length === 1 && !box.roles?.length ? adds[0] : [];
      const choice = options?.length === 1 && setupOf(sharedGame(draft.gameId)).find((c) => c.label === label);
      if (choice) draft.setup[label] = choice.several ? [...pickedIn(draft.setup[label]), options[0]] : options[0]; // a deck: it's there to play with
      if (choice && !choice.several) draft.setupDone.push(label); // so that's answered
      if (!addsChoices(box) && draftBoxes().plain.length === 1) draft.setupDone.push(EXPANSIONS); // and so is that
      renderPlaceGrid();
      break;
    }
    case 'toggle-view-panel': {
      const panel = $('#pf-view');
      if (!panel) break;
      panel.hidden = !panel.hidden;
      $('.pf-name-btn')?.setAttribute('aria-expanded', String(!panel.hidden));
      break;
    }
    case 'merge-invite':
      mergeInvite();
      break;
    case 'claim-invite':
      claimInvite();
      break;
    case 'forget-invite':
      localStorage.removeItem(INVITE_KEY);
      state.claim = null;
      location.hash = '#home';
      break;
    case 'add-game-from-record':
      e.preventDefault();
      state.returnToRecord = true;
      openGame(null, { owner: myPerson() }); // into your own games library
      break;
    case 'add-game':
      state.returnToRecord = false;
      openGame(null, { owner: state.libOwner });
      break;
    case 'edit-game':
      state.returnToRecord = false;
      openGame(id);
      break;
    case 'new-game':
      addNewGame();
      break;
    case 'edit-copy':
      openCopy(id, { box: el.dataset.box });
      break;
    case 'have-game':
      haveGame(id);
      break;
    case 'add-relative':
      state.returnToRecord = false;
      openGame(null, { kind: el.dataset.kind, owner: state.libOwner, family: el.dataset.family });
      break;
    case 'box-tile': {
      const { box } = el.dataset;
      const was = state.libBox;
      state.libBox = was?.game === id && was.box === box ? null : { page: state.libGame, game: id, box };
      renderInPlace(() => boxRow(id, box));
      focusBox(id, box);
      $('#box-panel')?.scrollIntoView({ block: 'nearest' });
      break;
    }
    case 'box-adding': {
      const button = () => $(`.lib-page :is(.add-tile, .box-ask .btn)[data-id="${CSS.escape(id)}"]`); // (the one makes way for the other)
      state.libAdding = state.libAdding?.game === id ? null : { page: state.libGame, game: id };
      if ($('.exp-row.none > [aria-expanded="true"]')) state.libBox = null; // one on the list that closes
      renderInPlace(button);
      button()?.focus({ preventScroll: true });
      break;
    }
    case 'box-have':
    case 'box-gone':
      haveBox(id, boxesOf(sharedGame(id)).find((b) => b.id === el.dataset.box), el.dataset.action === 'box-have');
      break;
    case 'box-new-have':
      haveNewBox(el.closest('.inline-add').querySelector('.list-new'));
      break;
    case 'box-adds': // how it's played, at this expansion
      state.returnToRecord = false;
      openGame(id);
      $('#exp-section').open = true;
      openBox = el.dataset.box;
      renderBoxes();
      $(`.box-item[data-box="${CSS.escape(openBox)}"] > summary`)?.focus({ preventScroll: true });
      $(`.box-item[data-box="${CSS.escape(openBox)}"]`)?.scrollIntoView({ block: 'start' });
      break;
    case 'remove-game':
      if (state.mode === 'db' && state.libOwner) {
        removeFromLibrary(id, state.libOwner); // from this library: others' copies, and the game itself, stay
        break;
      }
      removeGame(id);
      break;
    case 'toggle-scenario':
      if (canEdit()) toggleScenario(id, Number(el.dataset.n), el.dataset.campaign || null);
      break;
    case 'remove-group':
      removeScenarioGroup(id, el.dataset.campaign);
      break;
    case 'delete-result':
      deleteResult(id);
      break;
    case 'edit-result':
      editResult(id);
      break;
    case 'cancel-edit': {
      const back = state.editingRecord?.from ?? '#history';
      stopEditing();
      location.hash = back;
      break;
    }
    case 'show-board':
      state.board = el.dataset.board;
      state.tournamentAll = false;
      // A league and its seasons have pages of their own, also without the database.
      if (state.mode === 'db' || isLeague(tournamentById(el.dataset.board)) || isSeason(tournamentById(el.dataset.board)))
        location.hash = `#tournament/${encodeURIComponent(pageOf(el.dataset.board))}`;
      else if (state.view === 'leaderboard') render();
      else location.hash = '#leaderboard';
      break;
    case 'record-for-tournament':
      e.preventDefault();
      stopEditing();
      state.board = id;
      draft ??= newDraft();
      draft.tournaments = [id]; // counts for this one
      draft.whoDone = false; // with everyone in it, to tap out who didn't play
      location.hash = '#record';
      break;
    case 'tournament-all':
      state.tournamentAll = !state.tournamentAll;
      render();
      break;
    case 'rename-tournament': // the pencil by a tournament's or league's name
      state.renaming = id;
      render();
      break;
    case 'rename-cancel':
      state.renaming = null;
      render();
      break;
    case 'share-summary':
      openShare(id);
      break;
    case 'share-send':
      shareSend();
      break;
    case 'share-copy-picture':
      shareCopyPicture();
      break;
    case 'share-copy-text':
      shareCopyText();
      break;
    case 'player-new':
      addNewPlayer();
      break;
    case 'players-add-open':
      state.addingTo = state.addingTo === id ? null : id;
      render();
      if (state.addingTo) $('#tp-new-player')?.scrollIntoView({ block: 'nearest' });
      break;
    case 'players-add':
      setMembership(el.dataset.tournament, id, true);
      break;
    case 'players-remove':
      setMembership(el.dataset.tournament, id, false);
      break;
    case 'players-add-new':
      addPlayer($('#tp-new-player').value, () => {}, { into: id });
      break;
    case 'add-player-inline':
      addPlayerToNewTournament();
      break;
    case 'new-tournament':
      state.startFromHome = true;
      location.hash = '#tournaments';
      break;
    case 'finish-tournament':
      finishTournament(id);
      break;
    case 'reopen-tournament':
      reopenTournament(id);
      break;
    case 'delete-tournament':
      deleteTournament(id);
      break;
    case 'remove-player':
      removePlayer(id);
      break;
    case 'add-player':
      openPlayerDialog();
      break;
    case 'edit-player':
      openPlayerDialog(id);
      break;
    case 'add-open':
      openAdd(el.parentElement.querySelector('.list-new'));
      break;
    case 'add-to-list':
      if (el.dataset.list === 'expansion') addBox();
      else addFromInput(editorOf(el));
      break;
    case 'box-new':
      typeNew(el.closest('.box-item').querySelector(`.box-new${'kind' in el.dataset ? `[data-kind="${CSS.escape(el.dataset.kind)}"]` : 'newChoice' in el.dataset ? `[data-new-choice]${el.dataset.for ? '[data-for="each"]' : ':not([data-for])'}` : '[data-new-type]'}`));
      break;
    case 'box-add':
      addToBox(el.closest('.inline-add').querySelector('.box-new'));
      break;
    case 'box-row-remove':
      takeOff(rowOf(el.closest('li').querySelector('[data-box-row]').dataset.boxRow), el.closest('.box-item').dataset.box);
      renderBoxes();
      break;
    case 'box-choice-remove': {
      const { box } = el.closest('.box-item').dataset;
      const list = boxLists().find((l) => l.div?.dataset.choice === el.dataset.choice);
      for (const { li } of rowsFrom(list, box)) takeOff(li, box); // other expansions may have more of them
      if (list.forRole || !rowsIn(list.list).length) list.div.remove();
      renderBoxes();
      break;
    }
    case 'picture-options':
      showPictureOptions(pictureFor === el.dataset.what ? null : el.dataset.what);
      break;
    case 'box-remove': {
      const { box } = el.closest('.box-item').dataset;
      formBoxes = formBoxes.filter((b) => b.id !== box);
      for (const l of boxLists()) if (l.forRole && l.from === box) l.div.remove(); // what it added goes with it: what its roles pick,
      for (const li of document.querySelectorAll(`#game-form li[data-row][data-box~="${CSS.escape(box)}"]`)) takeOff(li, box); // and what's on the lists
      renderBoxes();
      break;
    }
    case 'add-setup-choice':
      addSetupChoice().querySelector('.setup-label').focus();
      break;
    case 'way-points':
      tappedPoints('low' in el.dataset);
      break;
    case 'remove-points':
      setPointsWay(null);
      break;
    case 'remove-team-goal':
      teamGoal(el.closest('.team-card')).value = '';
      break;
    case 'goals-by-count':
      switchGoals();
      break;
    case 'way-nobody':
      tappedWay(() => setNobodyWay(true));
      break;
    case 'remove-nobody':
      setNobodyWay(false);
      break;
    case 'way-joins':
      setJoins(el.closest('.way-choice'));
      closeAdd(el.closest('.inline-add').querySelector('.list-new'));
      break;
    case 'remove-joins':
      el.closest('.joins-row').remove();
      break;
    case 'add-each-choice':
      addSetupChoice({ each: true }).querySelector('.setup-label').focus();
      break;
    case 'row-open': {
      const li = el.closest('.has-panel');
      goToRow(isOpen(li) ? rowAround(li) : rowIdOf(li), el);
      break;
    }
    case 'row-close': {
      const li = el.closest('.has-panel');
      const line = li.querySelector('.row-line');
      goToRow(rowAround(li), line);
      line.querySelector('.row-has')?.focus({ preventScroll: true });
      break;
    }
    case 'role-pick': {
      const li = el.closest('.has-panel');
      if (!nameInRow(li)) li.querySelector('input').focus(); // that first
      else if (li.closest('#box-list')) typeNew(li.querySelector('.box-new[data-for]'));
      else addSetupChoice({ for: nameInRow(li) }).querySelector('.setup-label').focus();
      break;
    }
    case 'row-restriction': {
      const onBox = Boolean(el.closest('#box-list'));
      const rows = entityRows();
      const one = rows.find((x) => x.row === el.dataset.of);
      if (!one) break; // (it has no name yet)
      const others = rows.filter((x) => x.name && applies(x) && canMeet(one, x));
      const kind = !others.length || one.of === OF_TEAMS ? 'from' : one.whole && !onCard(rowOf(one.row)) && others.some((x) => x.of === OF_TEAMS) ? 'needs' : 'apart'; // (nothing else there: only how many players is left to say; a way to win with teams: whose it is)
      const { choice } = addRestriction(kind, [one.row]).dataset;
      renderBoxes();
      [...document.querySelectorAll(`#game-form .panel-lines [data-choice="${choice}"]:is([data-choice-field="that"], [data-choice-field="players"])`)].find((x) => Boolean(x.closest('#box-list')) === onBox).focus();
      break;
    }
    case 'remove-restriction':
      document.querySelector(`#restriction-list .restriction[data-choice="${el.dataset.choice}"]`).remove();
      renderBoxes();
      break;
    case 'team-new':
      if (teamCards().length < TEAMS.length) addTeam().querySelector('.team-name').focus();
      break;
    case 'team-add':
      openAdd(el.closest('.team-card').querySelector(`[data-part="${el.dataset.part}"] .list-new`));
      break;
    case 'sizes-by-count':
      switchSizes(el.closest('.team-card'));
      break;
    case 'team-goal':
      askTeamGoal(el.closest('.team-card'));
      break;
    case 'remove-setup-choice':
      el.closest('.setup-choice').remove();
      break;
    case 'remove-list-item':
      removeRow(el.closest('li'));
      break;
    case 'clear-image':
      setPicture(pictureFor, '');
      break;
    case 'find-pictures':
      openPictureSearch();
      break;
    case 'search-pictures':
      runPictureSearch($('#picture-query').value);
      break;
    case 'choose-picture':
      choosePicture(el);
      break;
    case 'paste-picture':
      pastePicture();
      break;
    case 'close-form':
      leaveForm();
      break;
    case 'close-dialog':
      el.closest('dialog').close();
      break;
  }
});

$('#game-form').addEventListener('submit', (e) => {
  e.preventDefault();
  saveGameForm();
});
$('#game-form').addEventListener('change', (e) => {
  if (e.target.name !== 'kind') return;
  setFormKind(e.target.value);
  searchGamesAsTyped(); // among games of that kind
});
$('#copy-form').addEventListener('submit', (e) => {
  e.preventDefault();
  saveCopy();
});
$('#copy-form').addEventListener('change', (e) => {
  if (e.target.name === 'owners') renderCopyOptions();
  const owner = e.target.dataset.copyOwner;
  if (owner) {
    formCopy.set(owner, e.target.value === 'own' ? `n${++copyKeys}` : e.target.value);
    renderCopyOptions();
  }
});
$('#player-form').addEventListener('submit', (e) => {
  e.preventDefault();
  savePlayerFromDialog();
});
$('#image-url').addEventListener('change', (e) => setPicture(pictureFor, e.target.value.trim()));
for (const input of [$('#image-file'), $('#image-camera')]) {
  input.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (file) await useImageFile(file);
    e.target.value = '';
  });
}
$('#image-url').addEventListener('paste', (e) => {
  const data = e.clipboardData;
  const file =
    [...(data?.files ?? [])].find((f) => f.type.startsWith('image/')) ??
    [...(data?.items ?? [])].find((i) => i.kind === 'file' && i.type.startsWith('image/'))?.getAsFile();
  if (!file) return; // a pasted link is handled as usual
  e.preventDefault();
  useImageFile(file);
});
// Enter in an "add" box adds to its list; Enter in a setup choice's name moves on to its options.
$('#game-form').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  if (e.target.matches('.box-new')) {
    e.preventDefault();
    addToBox(e.target);
  } else if (e.target.matches('[data-box-field="name"], [data-box-row], [data-choice-field="label"]')) {
    e.preventDefault();
    e.target.blur();
  } else if (e.target.matches('.list-new')) {
    e.preventDefault(); // don't submit the game form
    if (e.target.dataset.list === 'expansion') addBox();
    else addFromInput(editorOf(e.target));
  } else if (e.target.matches('.team-name, .team-size input, .team-goal input, .role-called')) {
    e.preventDefault();
    const names = e.target.matches('.team-name') && teamCards().map((li) => li.querySelector('.team-name'));
    const next = (names || [...e.target.closest('.team-card').querySelectorAll('.team-size input')].filter((x) => e.target.dataset.size && Number(x.dataset.size) > Number(e.target.dataset.size))).find((x) => !x.value.trim());
    if (next) next.focus(); // the next one without a name, or the next number of players
    else e.target.blur();
  } else if (e.target.matches('.setup-label')) {
    e.preventDefault();
    openAdd(e.target.closest('.setup-choice').querySelector('.setup-new'));
  }
});
$('#copy-form').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !e.target.matches('#image-url')) return;
  e.preventDefault(); // don't submit the form
  e.target.blur();
});
// An expansion typed on a game's page in the library.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !e.target.matches('.lib-boxes .list-new')) return;
  e.preventDefault(); // once it's there it has the focus, and this same Enter would tap it
  haveNewBox(e.target);
});
// Going on to something else with nothing typed: the field is a button again. (Not when you only go to another window.)
document.addEventListener('focusout', (e) => {
  const row = e.target.closest?.('#game-form .add-row, .lib-boxes .add-row');
  const input = row?.querySelector('.list-new, .box-new');
  if (!input || e.target.matches('.add-tile')) return; // (tapped: it makes way for the field)
  if (!input.value.trim() && !row.contains(e.relatedTarget) && document.activeElement !== e.target) closeAdd(input);
});
$('#role-label').addEventListener('input', updateRolePlaceholder);
// What roles are called is on the teams' cards as well, above theirs.
$('#team-list').addEventListener('input', (e) => {
  if (!e.target.matches('.role-called')) return;
  $('#role-label').value = e.target.value;
  updateRolePlaceholder();
});
$('#picture-query').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault(); // don't submit the form
  runPictureSearch(e.target.value);
});
window.addEventListener('hashchange', route);

/**
 * Local testing only: open the site as http://localhost:8123/?test=some-file.json and that file (a backup
 * in the site folder) becomes this browser's test data. "Reset test data" goes back to the real file.
 * Returns { data, note } or null. Never used when signed in, so it can't touch GitHub.
 */
async function loadTestFile() {
  const params = new URLSearchParams(location.search);
  const name = params.get('test');
  if (!name) return null;
  params.delete('test');
  history.replaceState(null, '', `${location.pathname}${params.size ? `?${params}` : ''}${location.hash}`);
  const url = new URL(name, location.href);
  if (url.origin !== location.origin || !url.pathname.endsWith('.json')) return { note: [`${name} isn’t a .json file on this site.`, 'error'] };
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = store.normalize(await res.json());
    if (!store.saveLocal(data)) throw new Error('browser storage is full');
    return { data, note: [`Test data loaded from ${name}. Players → Backups → Reset test data goes back.`, ''] };
  } catch (err) {
    return { note: [`Couldn’t load ${name} (${err.message}).`, 'error'] };
  }
}

/** The shared database: connect, finish a sign-in link if this is one, and load what this login may see. */
async function initDatabase(which) {
  const here = new URL(location.href);
  const invite = here.searchParams.get('invite');
  if (invite) {
    localStorage.setItem(INVITE_KEY, invite);
    here.searchParams.delete('invite');
    here.hash = '#claim';
    history.replaceState(null, '', here);
  }
  try {
    await db.connect(which);
    state.mode = 'db';
    state.db = { which, rows: null, account: await db.account(), email: '', google: false };
    const methods = db.signInMethods(); // alongside the scores
    await refreshFromDatabase();
    state.db.google = (await methods).google;
    const problem = db.takeSignInProblem();
    if (problem) setTimeout(() => toast(`Not signed in: ${problem}`, 'error'), 0);
  } catch (err) {
    $('#view').innerHTML = `<section class="card empty">${DIE}<h2>Couldn’t load the scores</h2><p>${esc(err.message)}</p>
      <p><button class="btn primary" data-action="reload">Try again</button></p></section>`;
    return false;
  }
  // A sign-in or sign-out elsewhere (the link in the email, another tab): reload what this login may see.
  // (Deferred: the sign-in library mustn't be called back from inside its own event.)
  db.onSignInChange(() => setTimeout(() => afterSignInChange().catch((err) => toast(err.message, 'error')), 0));
  // Back to the tab (say, the phone was in a pocket): show what others have saved since.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshWhenFree();
  });
  // Live: when someone else saves, load the latest (a moment later, so a burst of saves loads once).
  let soon = null;
  db.onRemoteChange((change) => {
    if (change.account_id && change.account_id === state.db.account?.id) return; // our own save: already loaded
    clearTimeout(soon);
    soon = setTimeout(() => refreshWhenFree({ live: true }), 400);
  });
  // Something was waiting until a dialog closed or typing stopped: load it now.
  document.addEventListener('close', () => state.db.stale && setTimeout(refreshWhenFree, 0), true);
  document.addEventListener('focusout', () => state.db.stale && setTimeout(refreshWhenFree, 0));
  return true;
}

/**
 * Load the latest from the database and show it, unless the person is in the middle of something: a dialog, a game's form, a
 * recorded game being edited, or typing. Then it waits (stale) until they're done, so what they're changing never silently
 * moves under them (and the version check still catches anyone else's change to the same thing).
 */
async function refreshWhenFree({ live = false } = {}) {
  if (state.mode !== 'db') return;
  const typing = document.activeElement?.matches?.('#view input:not([type=checkbox]):not([type=radio]), #view textarea');
  if (state.saving || state.editingRecord || state.view in FORMS || document.querySelector('dialog[open]') || typing) {
    state.db.stale = true;
    state.db.staleLive ||= live;
    return;
  }
  const tell = live || state.db.staleLive;
  state.db.stale = false;
  state.db.staleLive = false;
  try {
    const seen = () => JSON.stringify([state.data, state.db.rows?.friendships, state.db.rows?.requests]); // requests count too
    const before = seen();
    await refreshFromDatabase();
    render();
    // Someone else saved something this player can see. (The signal says only that something changed in the group.)
    if (tell && seen() !== before) toast('Someone just saved a change: this is the latest.');
  } catch {
    /* offline for a moment: the next change or visit tries again */
  }
}

async function init() {
  const source = store.dataSource();
  if (source === 'live' || source === 'test') {
    if (!(await initDatabase(source))) return;
    // Back from the sign-in email's link with an invite waiting: carry on with the invite.
    if (state.db.account && localStorage.getItem(INVITE_KEY) && location.hash !== '#claim') history.replaceState(null, '', '#claim');
    applyMode();
    updateBanner();
    route();
    return;
  }
  const token = store.getToken();
  let test = null; // a test file loaded with ?test= (local testing only)
  if (token) {
    try {
      const { data, sha } = await store.loadFromGitHub(token);
      Object.assign(state, { mode: 'github', data, sha });
    } catch (err) {
      state.connectError = err.message; // fall back to the site's copy below
    }
  }

  if (!state.data) {
    try {
      state.siteData = await store.fetchSiteFile();
    } catch (err) {
      $('#view').innerHTML = `<section class="card empty">${DIE}<h2>Couldn’t load the scores</h2>
        <p>${esc(err.message)}</p>
        <p>If you opened <code>index.html</code> straight from disk, run a local server instead:<br><code>python3 -m http.server 8123</code></p></section>`;
      return;
    }
    if (store.isLocalhost) {
      state.mode = 'local';
      // Start from the local test file when there is one; "Reset test data" then goes back to it.
      const testBase = await store.fetchLocalTestFile();
      if (testBase) Object.assign(state, { siteData: testBase, testBase: true });
      test = await loadTestFile();
      state.data = test?.data ?? store.loadLocal() ?? structuredClone(state.siteData);
    } else {
      state.mode = 'readonly';
      state.data = state.siteData;
    }
  }

  applyMode();
  updateBanner();
  route();
  if (test?.note) toast(...test.note);
}

init();
