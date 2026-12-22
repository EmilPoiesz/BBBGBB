import * as store from './store.js';
import { findPictures, downloadPicture, webSearchUrl } from './pictures.js';
import { computeStandings, standingsWithMovement, sortGames, ordinal, placesProblem, resultsFromPlaces } from './scoring.js';

const AVATAR_COLORS = ['#ff8a73', '#5cc8b5', '#86aee6', '#f6c453', '#bb93dd', '#f29bbd', '#9fd07a', '#f3a865'];
const GAME_COLORS = ['#e04f39', '#1f9e89', '#3a6ea5', '#f2b632', '#7b4fa0', '#e07a9a', '#5a8f3c', '#d9822b'];
const IMAGE_MAX_PX = 320; // pictures are shrunk so their longest side is at most this (plenty for the thumbnails)

const state = {
  mode: 'readonly',  // 'github' (scorekeeper), 'local' (testing on localhost) or 'readonly' (visitors)
  data: null,        // what the site shows
  siteData: null,    // data/bbbgbb.json as this site serves it
  sha: null,         // GitHub's version id of the data file (scorekeeper)
  connectError: '',  // why GitHub couldn't be reached on load
  saving: false,
  view: 'leaderboard',
  season: null,      // season shown on Leaderboard / History
  libQuery: '',
  libSort: 'name',
  editingGameId: null,
  returnToRecord: false,
};

let draft = null;       // the "Record game" form, kept between tab switches
let dialogImage = '';   // picture currently shown in the add/edit game dialog
let dialogCredit = '';  // who made that picture, when it came from the picture search
let pictureResults = [];
let pictureSearch = null; // AbortController of the search in progress

const canEdit = () => state.mode !== 'readonly';

/* =========================================================================
   Helpers
   ========================================================================= */
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const byName = (a, b) => a.name.localeCompare(b.name);
const joinNames = (names) => (names.length <= 2 ? names.join(' & ') : `${names.slice(0, -1).join(', ')} & ${names.at(-1)}`);

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fmtDate(iso, style = 'medium') {
  const opts = {
    short: { day: 'numeric', month: 'short' },
    medium: { day: 'numeric', month: 'short', year: 'numeric' },
    long: { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' },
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
const gameById = (id) => state.data.library.find((g) => g.id === id);
const gameName = (id) => gameById(id)?.name ?? 'Unknown game';
const gameColor = (id) => hashColor(id, GAME_COLORS);
const ownersOf = (game) => (game.owners ?? []).filter(playerById);
const expansionsOf = (game) => game?.expansions ?? [];
const rolesOf = (game) => game?.roles ?? [];
const roleLabelOf = (game) => game?.roleLabel || 'Faction';
const setupOf = (game) => game?.setup ?? []; // [{ label: 'Map', options: ['Autumn', …] }]
function setupChips(setup) {
  return Object.entries(setup ?? {})
    .map(([label, value]) => `<span class="chip setup"><b>${esc(label)}:</b> ${esc(value)}</span>`)
    .join('');
}
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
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
function placeBadge(rank) {
  const cls = rank <= 3 ? `p${rank}` : '';
  return `<span class="place ${cls}" title="${ordinal(rank)} place">${rank}</span>`;
}
function winnersOf(game) {
  return joinNames(game.results.filter((r) => r.rank === 1).map((r) => playerName(r.playerId)));
}
function seasonGames(season) {
  return state.data.games.filter((g) => g.season === season);
}
function filterSeason() {
  return state.data.seasons.includes(state.season) ? state.season : state.data.currentSeason;
}

const crown = (cls = 'crown') =>
  `<svg class="${cls}" viewBox="0 0 48 32" aria-hidden="true"><path d="M4 28 L2 8 L14 17 L24 3 L34 17 L46 8 L44 28 Z" fill="var(--gold)" stroke="var(--ink)" stroke-width="3" stroke-linejoin="round"/><circle cx="24" cy="20" r="3" fill="var(--red)" stroke="var(--ink)" stroke-width="2"/></svg>`;
const DIE = `<svg class="die" viewBox="0 0 64 64" aria-hidden="true"><rect x="4" y="4" width="56" height="56" rx="13" fill="var(--paper)" stroke="var(--ink)" stroke-width="4"/><g fill="var(--ink)"><circle cx="20" cy="20" r="5"/><circle cx="44" cy="20" r="5"/><circle cx="32" cy="32" r="5"/><circle cx="20" cy="44" r="5"/><circle cx="44" cy="44" r="5"/></g></svg>`;

function emptyState(title, text, href, cta) {
  return `<section class="card empty">${DIE}<h2>${esc(title)}</h2><p>${esc(text)}</p>${
    href ? `<a class="btn primary" href="${href}">${esc(cta)}</a>` : ''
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
}

/**
 * Make a change and save it: a commit on GitHub (scorekeeper) or this browser (local test mode).
 * `change(data)` edits the data it is given (or returns replacement data). If GitHub's copy moved on
 * since it was loaded (e.g. a save from another device), the change is re-applied to the latest copy.
 * On failure nothing changes and an error is shown. Returns true when saved.
 */
async function persist(message, change) {
  if (!canEdit()) {
    toast('Only the scorekeeper can make changes.', 'error');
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
    else if (!store.saveLocal(state.data)) throw new Error('This browser’s storage is full. Try smaller pictures.');
    return true;
  } catch (err) {
    state.data = before;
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
  } else if (state.mode === 'local') {
    html = `<span><strong>Local test mode.</strong> Changes are saved in this browser only, not on GitHub.</span>${
      localIsChanged() ? '<span class="banner-actions"><button class="btn small ghost" data-action="discard">Reset test data</button></span>' : ''
    }`;
  }
  el.hidden = !html;
  el.innerHTML = html ? `<div class="wrap banner-inner">${html}</div>` : '';
}

function seasonPicker(current) {
  const options = state.data.seasons
    .map((s) => `<option value="${esc(s)}" ${s === current ? 'selected' : ''}>${esc(s)}${s === state.data.currentSeason ? ' (current)' : ''}</option>`)
    .join('');
  return `<label class="field"><span>Season</span><select data-role="season-filter">${options}</select></label>`;
}
function bindSeasonPicker(root) {
  $('[data-role="season-filter"]', root)?.addEventListener('change', (e) => {
    state.season = e.target.value;
    render();
  });
}

/* =========================================================================
   Leaderboard (one season at a time)
   ========================================================================= */
function renderLeaderboard(root) {
  const season = filterSeason();
  const games = seasonGames(season);
  const rows = standingsWithMovement(games, state.data.players);
  const head = `
    <div class="view-head">
      <div>
        <h1>Leaderboard</h1>
        <p class="sub">Lowest score wins the season. 1st place scores 1 point, 2nd scores 2, and so on.</p>
      </div>
      ${seasonPicker(season)}
    </div>`;

  if (!rows.length) {
    root.innerHTML = head + emptyState('No battles yet', `Nothing recorded in ${season} so far.`, canEdit() ? '#record' : '', 'Record a game');
  } else {
    root.innerHTML = head + standingsHTML(rows) +
      `<p class="rule-note">Level on points? Most wins goes ahead, then most 2nd places, and so on.</p>` +
      statsHTML(games, rows);
  }
  bindSeasonPicker(root);
}

function statsHTML(games, rows) {
  const last = sortGames(games).at(-1);
  const maxWins = Math.max(...rows.map((r) => r.wins));
  const winLeaders = rows.filter((r) => r.wins === maxWins).map((r) => r.name);

  const plays = new Map();
  for (const g of games) plays.set(g.gameId, (plays.get(g.gameId) ?? 0) + 1);
  const favCount = Math.max(...plays.values());
  const favorites = [...plays].filter(([, n]) => n === favCount).map(([id]) => gameName(id));

  const tile = (label, value, foot, small = true) =>
    `<div class="card stat"><span class="stat-label">${label}</span><span class="stat-value ${small ? 'sm' : ''}">${value}</span>${
      foot ? `<span class="stat-foot">${foot}</span>` : ''
    }</div>`;

  return `<section class="stats">
    ${tile('Games played', games.length, plural(new Set(games.map((g) => g.date)).size, 'game night'), false)}
    ${tile('Latest battle', esc(gameName(last.gameId)), `${fmtDate(last.date, 'short')} · won by ${esc(winnersOf(last))}`)}
    ${tile('Most wins', esc(joinNames(winLeaders)), plural(maxWins, 'win'))}
    ${tile('Most played', esc(joinNames(favorites)), plural(favCount, 'time'))}
  </section>`;
}

function movementHTML(m) {
  if (m === null || m === undefined) return '';
  if (m === 'new') return '<span class="move new" title="First game on this board">new</span>';
  if (m > 0) return `<span class="move up" title="Up ${m} since the last game">▲${m}</span>`;
  if (m < 0) return `<span class="move down" title="Down ${-m} since the last game">▼${-m}</span>`;
  return '<span class="move same" title="No change since the last game">–</span>';
}

function standingsHTML(rows) {
  const leaderPoints = rows[0].points;
  return `<section class="card table-card">
    <table class="standings">
      <thead><tr>
        <th class="c-pos" scope="col">#</th>
        <th scope="col">Player</th>
        <th class="c-num" scope="col">Points</th>
        <th class="c-num hide-sm" scope="col">Behind</th>
        <th class="c-num hide-sm" scope="col">Wins</th>
        <th class="c-num hide-sm" scope="col">Avg place</th>
        <th class="hide-sm" scope="col">Last 5</th>
      </tr></thead>
      <tbody>${rows
        .map((r) => {
          const behind = r.points - leaderPoints;
          return `<tr class="${r.position === 1 ? 'is-leader' : ''}">
            <td class="c-pos"><span class="pos">${r.position}</span>${movementHTML(r.movement)}</td>
            <td><span class="player-cell">${avatar(r.playerId)}<span>${esc(r.name)}</span></span></td>
            <td class="c-num"><span class="pts-big">${r.points}</span></td>
            <td class="c-num muted hide-sm">${behind ? behind : '—'}</td>
            <td class="c-num hide-sm">${r.wins}</td>
            <td class="c-num hide-sm">${r.avg.toFixed(2)}</td>
            <td class="hide-sm"><span class="form-badges" aria-label="Last finishes: ${r.form.map(ordinal).join(', ')}">${r.form.map(placeBadge).join('')}</span></td>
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
    date: previous?.date ?? todayISO(),
    season: previous?.season ?? state.data.currentSeason,
    gameId: '',
    places: {}, // playerId → place (1..4)
    expansions: null, // expansions used; null = all the expansions owned for the chosen game
    roles: {}, // playerId → role (faction, character…) for games that have them
    setup: {}, // setup choice → option, e.g. { Map: 'Lake' }
    notes: '',
  };
}

/** Where the place picker stands: missing players, a problem, or valid results. */
function checkPlaces() {
  const players = state.data.players;
  const missing = players.filter((p) => !draft.places[p.id]);
  if (missing.length) {
    return { missing, problem: `Pick a place for ${joinNames(missing.map((p) => p.name))}.` };
  }
  const entries = players.map((p) => ({ playerId: p.id, rank: draft.places[p.id] }));
  const problem = placesProblem(entries, playerName);
  return { missing, problem, results: problem ? null : resultsFromPlaces(entries) };
}

function renderRecord(root) {
  if (!canEdit()) {
    root.innerHTML = emptyState('Scorekeepers only', 'Recording games needs the scorekeeper’s sign-in. If that’s you, sign in on the Crew page.', '#crew', 'Go to sign-in');
    return;
  }
  if (state.data.players.length < 2) {
    root.innerHTML = emptyState('Not enough players', 'A battle needs at least two players. Add the crew on the Crew page.', '#crew', 'Go to the crew');
    return;
  }
  if (!draft) draft = newDraft();
  if (!state.data.seasons.includes(draft.season)) draft.season = state.data.currentSeason;
  const library = [...state.data.library].sort(byName);
  const players = state.data.players;
  const places = players.map((_, i) => i + 1);

  root.innerHTML = `
    <div class="view-head">
      <div>
        <h1>Record a game</h1>
        <p class="sub">For games all ${players.length} of you played. Tap each player’s finishing place and the points are filled in. A tie? Give both players the same place.</p>
      </div>
    </div>
    <form class="card form" id="record-form" novalidate>
      <div class="form-grid">
        <label class="field"><span>Date</span><input type="date" name="date" value="${esc(draft.date)}" required></label>
        <div class="field">
          <label for="record-game">Game</label>
          <select id="record-game" name="gameId" required>
            <option value="">Choose a game…</option>
            ${library.map((g) => `<option value="${esc(g.id)}" ${g.id === draft.gameId ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}
          </select>
          <a class="field-hint" href="#library" data-action="add-game-from-record">Not in the library? Add it</a>
        </div>
        <label class="field"><span>Season</span>
          <select name="season">${state.data.seasons
            .map((s) => `<option value="${esc(s)}" ${s === draft.season ? 'selected' : ''}>${esc(s)}</option>`)
            .join('')}</select>
        </label>
      </div>

      <div id="setup-picker"></div>
      <div id="expansion-picker"></div>

      <fieldset>
        <legend>Finishing places</legend>
        <div class="place-grid">${players
          .map(
            (p) => `<div class="place-row" data-player="${esc(p.id)}">
              <span class="player-cell">${avatar(p.id)}<span>${esc(p.name)}</span></span>
              <div class="place-options" style="--places:${places.length}" role="radiogroup" aria-label="${esc(p.name)}’s place">${places
                .map(
                  (r) => `<label class="place-opt p${r}"><input type="radio" name="place-${esc(p.id)}" value="${r}" data-player="${esc(p.id)}" ${
                    draft.places[p.id] === r ? 'checked' : ''
                  }><span>${ordinal(r)}</span></label>`
                )
                .join('')}</div>
              <span class="row-pts"></span>
              <div class="role-slot"></div>
            </div>`
          )
          .join('')}</div>
        <p class="place-status" id="place-status" aria-live="polite"></p>
      </fieldset>

      <label class="field"><span>Notes <em>(optional)</em></span>
        <textarea name="notes" rows="2" maxlength="300" placeholder="Epic comebacks, table flips, disputed rules…">${esc(draft.notes)}</textarea>
      </label>

      <div class="form-foot">
        <p class="form-error" id="record-error" role="alert"></p>
        <button class="btn primary big" type="submit">Save result</button>
      </div>
    </form>`;

  updatePlaces();
  renderSetupPicker();
  renderExpansionPicker();
  renderRolePickers();
  const form = $('#record-form', root);
  form.addEventListener('input', (e) => {
    const { name, value } = e.target;
    if (['date', 'gameId', 'season', 'notes'].includes(name)) draft[name] = value;
    if (name === 'gameId') {
      draft.expansions = null; // a different game: tick all of its expansions again
      draft.roles = {};
      draft.setup = {};
      renderSetupPicker();
      renderExpansionPicker();
      renderRolePickers();
    }
  });
  form.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.role === 'expansion') {
      draft.expansions = [...form.querySelectorAll('[data-role="expansion"]:checked')].map((el) => el.value);
      return;
    }
    if (t.dataset.role === 'setup') {
      if (t.value) draft.setup[t.dataset.label] = t.value;
      else delete draft.setup[t.dataset.label];
      return;
    }
    if (t.dataset.role === 'player-role') {
      if (t.value) draft.roles[t.dataset.player] = t.value;
      else delete draft.roles[t.dataset.player];
      return;
    }
    if (t.type !== 'radio') return;
    draft.places[t.dataset.player] = Number(t.value);
    $('#record-error').textContent = '';
    updatePlaces();
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    saveRecord();
  });
}

/** Expansions owned for the chosen game, all ticked unless unticked for this session. */
function renderExpansionPicker() {
  const box = $('#expansion-picker');
  if (!box) return;
  const owned = expansionsOf(gameById(draft.gameId));
  if (!owned.length) {
    box.innerHTML = '';
    return;
  }
  const used = draft.expansions ?? owned;
  box.innerHTML = `<fieldset class="plain exp-pick">
    <legend>Expansions used</legend>
    <div class="owner-options">${owned
      .map(
        (e) => `<label class="owner-opt"><input type="checkbox" data-role="expansion" value="${esc(e)}" ${used.includes(e) ? 'checked' : ''}><span>${esc(e)}</span></label>`
      )
      .join('')}</div>
    <p class="muted small">Everything you own is ticked. Untick what you didn’t play with.</p>
  </fieldset>`;
}

/** Choices made once for the whole game, e.g. Root's map. */
function renderSetupPicker() {
  const box = $('#setup-picker');
  if (!box) return;
  const choices = setupOf(gameById(draft.gameId));
  box.innerHTML = choices.length
    ? `<fieldset class="plain setup-pick">
        <legend>Game setup</legend>
        <div class="setup-grid">${choices
          .map(
            (c) => `<label class="field"><span>${esc(c.label)}</span>
              <select data-role="setup" data-label="${esc(c.label)}">
                <option value="">Choose…</option>
                ${c.options.map((o) => `<option value="${esc(o)}" ${draft.setup[c.label] === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}
              </select></label>`
          )
          .join('')}</div>
      </fieldset>`
    : '';
}

/** For games with roles (e.g. Root's factions): a picker in each player's row. */
function renderRolePickers() {
  const game = gameById(draft.gameId);
  const roles = rolesOf(game);
  const label = roleLabelOf(game);
  document.querySelectorAll('#record-form .place-row').forEach((row) => {
    const pid = row.dataset.player;
    const slot = row.querySelector('.role-slot');
    if (!roles.length) {
      slot.innerHTML = '';
      return;
    }
    const current = draft.roles[pid] ?? '';
    slot.innerHTML = `<select data-role="player-role" data-player="${esc(pid)}" aria-label="${esc(playerName(pid))}’s ${esc(label.toLowerCase())}">
      <option value="">${esc(label)}…</option>
      ${roles.map((r) => `<option value="${esc(r)}" ${r === current ? 'selected' : ''}>${esc(r)}</option>`).join('')}
    </select>`;
  });
}

/** Refresh points, tie hints and the status line without re-rendering (keeps focus). */
function updatePlaces() {
  const form = $('#record-form');
  if (!form) return;
  const holders = new Map(); // place → playerIds
  for (const [pid, r] of Object.entries(draft.places)) holders.set(r, [...(holders.get(r) ?? []), pid]);

  form.querySelectorAll('.place-row').forEach((row) => {
    const pid = row.dataset.player;
    const rank = draft.places[pid];
    row.querySelector('.row-pts').textContent = rank ? plural(rank, 'pt') : '–';
    row.querySelectorAll('.place-opt').forEach((opt) => {
      const others = (holders.get(Number(opt.querySelector('input').value)) ?? []).filter((id) => id !== pid);
      opt.classList.toggle('taken', others.length > 0);
      opt.title = others.length ? `${joinNames(others.map(playerName))} already has this place. Pick it too for a tie.` : '';
    });
  });

  const status = $('#place-status');
  const { missing, problem, results } = checkPlaces();
  if (results) {
    const winners = results.filter((r) => r.rank === 1).map((r) => playerName(r.playerId));
    status.className = 'place-status good';
    status.textContent = winners.length > 1 ? `${joinNames(winners)} share the win!` : `${winners[0]} takes the win!`;
  } else {
    status.className = `place-status ${missing.length ? 'wait' : 'bad'}`;
    status.textContent = problem;
  }
}

async function saveRecord() {
  const errorEl = $('#record-error');
  const check = checkPlaces();
  const problem = !draft.date ? 'Pick a date.' : !draft.gameId ? 'Choose which game you played.' : check.problem;
  errorEl.textContent = problem;
  if (problem) return;

  const roles = rolesOf(gameById(draft.gameId));
  const record = {
    id: store.newId('r'),
    date: draft.date,
    season: draft.season,
    gameId: draft.gameId,
    results: check.results.map((r) => {
      const role = draft.roles[r.playerId];
      return role && roles.includes(role) ? { ...r, role } : r;
    }),
  };
  const owned = expansionsOf(gameById(draft.gameId));
  const used = owned.filter((e) => (draft.expansions ?? owned).includes(e));
  if (used.length) record.expansions = used;
  const setup = {};
  for (const c of setupOf(gameById(draft.gameId))) if (c.options.includes(draft.setup[c.label])) setup[c.label] = draft.setup[c.label];
  if (Object.keys(setup).length) record.setup = setup;
  if (draft.notes.trim()) record.notes = draft.notes.trim();

  const name = gameName(record.gameId);
  const extras = [...Object.entries(setup).map(([l, v]) => `${l}: ${v}`), ...(used.length ? [`with ${used.join(', ')}`] : [])];
  const withExp = extras.length ? ` (${extras.join('; ')})` : '';
  const saved = await persist(`Record ${name}${withExp} on ${record.date}: ${winnersOf(record)} wins`, (data) => {
    data.games.push(record);
  });
  if (!saved) return;
  toast(`Saved! ${winnersOf(record)} wins ${name}.`);
  draft = newDraft(draft);
  state.season = record.season;
  location.hash = '#leaderboard';
}

/* =========================================================================
   History
   ========================================================================= */
function renderHistory(root) {
  const season = filterSeason();
  const games = sortGames(seasonGames(season)).reverse();
  const head = `
    <div class="view-head">
      <div>
        <h1>History</h1>
        <p class="sub">Every battle, newest first. Open a game to see the leader table as it stood after that game.</p>
      </div>
      ${seasonPicker(season)}
    </div>`;

  root.innerHTML = games.length
    ? `${head}<div class="history-list">${games.map(historyCardHTML).join('')}</div>`
    : head + emptyState('Nothing here yet', `No games recorded in ${season}.`, canEdit() ? '#record' : '', 'Record a game');
  bindSeasonPicker(root);
}

function historyCardHTML(game) {
  const seasonOrder = sortGames(state.data.games.filter((g) => g.season === game.season));
  const index = seasonOrder.findIndex((g) => g.id === game.id);
  const snapshot = computeStandings(seasonOrder.slice(0, index + 1), state.data.players);
  const results = [...game.results].sort((a, b) => a.rank - b.rank);
  // Choices for the whole game (map, deck…) and expansions used, shown at the top.
  const choices = setupChips(game.setup) + expansionChips(game.expansions ?? []);

  return `<article class="card game-card" style="--accent:${gameColor(game.gameId)}">
    <header class="game-card-head">
      <div>
        <h2 class="game-title">${esc(gameName(game.gameId))}</h2>
        <p class="meta">${fmtDate(game.date, 'long')} · ${esc(game.season)}, game ${index + 1}</p>
        ${choices ? `<div class="game-choices">${choices}</div>` : ''}
      </div>
      <button class="btn small ghost danger needs-edit" data-action="delete-result" data-id="${esc(game.id)}">Delete</button>
    </header>
    <ol class="result-list">${results
      .map(
        (r) => `<li>${placeBadge(r.rank)}${avatar(r.playerId, 'sm')}<span>${esc(playerName(r.playerId))}</span>${r.role ? `<span class="rl-role">${esc(r.role)}</span>` : ''}</li>`
      )
      .join('')}</ol>
    ${game.notes ? `<p class="notes">“${esc(game.notes)}”</p>` : ''}
    <details class="snapshot">
      <summary>Leader table after this game</summary>
      <table class="mini">
        <thead><tr><th>#</th><th>Player</th><th class="c-num">Points</th><th class="c-num">Wins</th></tr></thead>
        <tbody>${snapshot
          .map((s) => `<tr><td>${s.position}</td><td>${esc(s.name)}</td><td class="c-num">${s.points}</td><td class="c-num">${s.wins}</td></tr>`)
          .join('')}</tbody>
      </table>
    </details>
  </article>`;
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
/** Per library game, across all seasons: how often it was played, when last, and its all-time leaderboard. */
function libraryStats() {
  const plays = new Map(state.data.library.map((g) => [g.id, []]));
  for (const game of state.data.games) plays.get(game.gameId)?.push(game);
  return new Map(
    [...plays].map(([id, games]) => [
      id,
      {
        plays: games.length,
        last: games.reduce((latest, g) => (!latest || g.date > latest ? g.date : latest), null),
        board: computeStandings(games, state.data.players),
        games,
      },
    ])
  );
}

function renderLibrary(root) {
  const n = state.data.library.length;
  root.innerHTML = `
    <div class="view-head">
      <div>
        <h1>Game library</h1>
        <p class="sub">${plural(n, 'game')} on the crew’s shelves. Each card has its own all-time leaderboard.</p>
      </div>
      <button class="btn primary needs-edit" data-action="add-game">+ Add game</button>
    </div>
    <div class="toolbar">
      <input type="search" id="lib-search" placeholder="Search games or owners…" value="${esc(state.libQuery)}" aria-label="Search the library">
      <select id="lib-sort" aria-label="Sort library">
        ${[
          ['name', 'A–Z'],
          ['plays', 'Most played'],
          ['recent', 'Recently played'],
          ['time', 'Shortest first'],
        ]
          .map(([v, label]) => `<option value="${v}" ${state.libSort === v ? 'selected' : ''}>${label}</option>`)
          .join('')}
      </select>
    </div>
    <div class="lib-grid" id="lib-grid"></div>`;

  renderLibraryGrid();
  $('#lib-search', root).addEventListener('input', (e) => {
    state.libQuery = e.target.value;
    renderLibraryGrid();
  });
  $('#lib-sort', root).addEventListener('change', (e) => {
    state.libSort = e.target.value;
    renderLibraryGrid();
  });
}

function playerRange(g) {
  if (g.minPlayers && g.maxPlayers) return g.minPlayers === g.maxPlayers ? `${g.minPlayers} players` : `${g.minPlayers}–${g.maxPlayers} players`;
  if (g.minPlayers) return `${g.minPlayers}+ players`;
  if (g.maxPlayers) return `up to ${g.maxPlayers} players`;
  return '';
}

function gameBoardHTML(s) {
  if (!s.plays) return '<div class="game-board unplayed">Not played yet. Who will be the first champion?</div>';
  return `<div class="game-board">
    <div class="gb-row gb-head"><span class="gb-title">All-time leaderboard</span><span class="gb-num">Wins</span><span class="gb-num">Avg</span></div>
    <ol>${s.board
      .map(
        (r) => `<li class="gb-row ${r.position === 1 ? 'top' : ''}">
          <span class="gb-pos">${r.position === 1 ? crown('crown-sm') : r.position}</span>
          ${avatar(r.playerId, 'sm')}
          <span class="gb-name">${esc(r.name)}</span>
          <span class="gb-num">${r.wins}</span>
          <span class="gb-num">${r.avg.toFixed(1)}</span>
        </li>`
      )
      .join('')}</ol>
    <p class="gb-foot">Played ${s.plays}× · last on ${fmtDate(s.last)}</p>
  </div>`;
}

/** How each faction/character has done in this game, if roles were recorded. */
function roleStatsHTML(game, games) {
  const stats = new Map();
  for (const record of games) {
    for (const r of record.results) {
      if (!r.role) continue;
      const s = stats.get(r.role) ?? { role: r.role, played: 0, wins: 0, points: 0 };
      s.played += 1;
      s.points += r.points;
      if (r.rank === 1) s.wins += 1;
      stats.set(r.role, s);
    }
  }
  if (!stats.size) return '';
  const rows = [...stats.values()].sort((a, b) => a.points / a.played - b.points / b.played || b.played - a.played);
  const label = roleLabelOf(game);
  return `<details class="role-stats">
    <summary>By ${esc(label.toLowerCase())}</summary>
    <table class="mini">
      <thead><tr><th>${esc(label)}</th><th class="c-num">Played</th><th class="c-num">Wins</th><th class="c-num">Avg</th></tr></thead>
      <tbody>${rows
        .map((s) => `<tr><td>${esc(s.role)}</td><td class="c-num">${s.played}</td><td class="c-num">${s.wins}</td><td class="c-num">${(s.points / s.played).toFixed(1)}</td></tr>`)
        .join('')}</tbody>
    </table>
  </details>`;
}

/** Per setup choice (e.g. map): how often each option was played and who wins most on it. */
function setupStatsHTML(games) {
  const byLabel = new Map(); // label → Map(option → { option, played, wins: Map(playerId → n) })
  for (const record of games) {
    for (const [label, option] of Object.entries(record.setup ?? {})) {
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

function renderLibraryGrid() {
  const grid = $('#lib-grid');
  const stats = libraryStats();
  const q = state.libQuery.trim().toLowerCase();
  const sorters = {
    name: byName,
    plays: (a, b) => stats.get(b.id).plays - stats.get(a.id).plays || byName(a, b),
    recent: (a, b) => (stats.get(b.id).last ?? '').localeCompare(stats.get(a.id).last ?? '') || byName(a, b),
    time: (a, b) => (a.playTime ?? Infinity) - (b.playTime ?? Infinity) || byName(a, b),
  };
  const matches = (g) =>
    !q ||
    g.name.toLowerCase().includes(q) ||
    ownersOf(g).some((id) => playerName(id).toLowerCase().includes(q)) ||
    expansionsOf(g).some((e) => e.toLowerCase().includes(q));
  const games = state.data.library.filter(matches).sort(sorters[state.libSort]);

  if (!state.data.library.length) {
    grid.className = '';
    grid.innerHTML = emptyState('The shelf is empty', 'Add the games in your collection to start tracking them.');
    return;
  }
  grid.className = 'lib-grid';
  if (!games.length) {
    grid.innerHTML = `<p class="muted">No games match “${esc(state.libQuery)}”.</p>`;
    return;
  }

  grid.innerHTML = games
    .map((g) => {
      const s = stats.get(g.id);
      const owners = ownersOf(g);
      const players = playerRange(g);
      return `<article class="card lib-card" style="--accent:${gameColor(g.id)}">
        <div class="lib-band"></div>
        <div class="lib-body">
          <header class="lib-head">
            <div class="lib-thumb">${
              g.image
                ? `<img class="lib-img" src="${esc(g.image)}" alt="" data-name="${esc(g.name)}" loading="lazy"${g.imageCredit ? ` title="${esc(g.imageCredit)}"` : ''}>`
                : thumbFallback(g.name)
            }</div>
            <div class="lib-info">
              <h2 class="lib-name">${esc(g.name)}</h2>
              ${players || g.playTime ? `<div class="chips">
                ${players ? `<span class="chip">${players}</span>` : ''}
                ${g.playTime ? `<span class="chip">~${g.playTime} min</span>` : ''}
              </div>` : ''}
              ${owners.length ? `<div class="owners"><span class="avatar-stack">${owners.map((id) => avatar(id, 'sm')).join('')}</span><span>Owned by ${esc(joinNames(owners.map(playerName)))}</span></div>` : ''}
            </div>
          </header>
          ${expansionsOf(g).length ? `<div class="exp-line"><span class="exp-label">Expansions</span>${expansionChips(expansionsOf(g))}</div>` : ''}
          ${g.notes ? `<p class="lib-notes">${esc(g.notes)}</p>` : ''}
          ${gameBoardHTML(s)}
          ${roleStatsHTML(g, s.games)}
          ${setupStatsHTML(s.games)}
          <div class="lib-actions needs-edit">
            <button class="btn small ghost" data-action="edit-game" data-id="${esc(g.id)}">Edit</button>
            <button class="btn small ghost danger" data-action="remove-game" data-id="${esc(g.id)}">Remove</button>
          </div>
        </div>
      </article>`;
    })
    .join('');
}

const SMALL_WORDS = new Set(['a', 'an', 'and', 'of', 'the', 'to', 'in', 'on', 'for']);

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
    if (img instanceof HTMLImageElement && img.classList.contains('lib-img')) img.outerHTML = thumbFallback(img.dataset.name);
  },
  true
);

/** Shrink a photo or downloaded picture to a small JPEG data URL so it fits in the data file. */
async function shrinkImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, IMAGE_MAX_PX / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return canvas.toDataURL('image/jpeg', 0.82);
}

function setDialogImage(src, credit = '') {
  dialogImage = src;
  dialogCredit = src ? credit : '';
  $('#image-credit').textContent = dialogCredit;
  const box = $('#image-preview');
  box.innerHTML = src ? `<img src="${esc(src)}" alt="Picture preview">` : '<span>No picture yet</span>';
  const img = box.querySelector('img');
  if (img) img.onerror = () => (box.innerHTML = '<span>Couldn’t load that picture</span>');
  $('[data-action="clear-image"]').disabled = !src;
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
  const name = $('#game-form').elements.name.value.trim();
  if (!name) {
    toast('Type the game’s name first.', 'error');
    $('#game-form').elements.name.focus();
    return;
  }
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
  $('#web-search-link').href = webSearchUrl(query);
  status.textContent = `Looking for pictures of “${query}”…`;
  grid.innerHTML = '';
  try {
    pictureResults = await findPictures(query, controller.signal);
  } catch (err) {
    if (!controller.signal.aborted) status.textContent = err.message;
    return;
  }
  if (controller.signal.aborted) return;
  status.textContent = pictureResults.length
    ? 'Tap a picture to use it.'
    : `No pictures found for “${query}”. Try another spelling, or search the web below.`;
  const groups = [
    ['Box art from Wikipedia', (p) => p.source !== 'Photo'],
    ['Photos (may be less relevant)', (p) => p.source === 'Photo'],
  ];
  grid.innerHTML = groups
    .map(([label, belongs]) => {
      const items = pictureResults.map((p, i) => [p, i]).filter(([p]) => belongs(p));
      if (!items.length) return '';
      return `<p class="ps-group">${label}</p><div class="ps-grid">${items
        .map(
          ([p, i]) => `<button type="button" class="ps-item" data-action="choose-picture" data-index="${i}" title="${esc(p.credit)}" aria-label="Use ${esc(p.title)} (${esc(p.source)})">
            <img src="${esc(p.url)}" alt=""><span>${esc(p.title)}</span>
          </button>`
        )
        .join('')}</div>`;
    })
    .join('');
}

async function choosePicture(button) {
  const picture = pictureResults[Number(button.dataset.index)];
  if (!picture) return;
  document.querySelectorAll('.ps-item').forEach((b) => b.classList.toggle('chosen', b === button));
  button.classList.add('loading');
  try {
    // Keep our own small copy, so the picture can't disappear from the site later.
    setDialogImage(await shrinkImage(await downloadPicture(picture.url)), picture.credit);
    $('#image-url').value = '';
  } catch {
    // Couldn't copy it: fall back to linking to it.
    $('#image-url').value = picture.url;
    setDialogImage(picture.url, picture.credit);
  } finally {
    button.classList.remove('loading');
  }
}

async function useImageFile(file) {
  try {
    setDialogImage(await shrinkImage(file));
    $('#image-url').value = '';
    return true;
  } catch {
    toast('Couldn’t read that picture. Try a JPG or PNG.', 'error');
    return false;
  }
}

/** Paste a picture copied from anywhere (e.g. long-press → Copy in a web image search). */
async function pastePicture() {
  if (!navigator.clipboard?.read) {
    toast('This browser can’t paste pictures from a button. Long-press the link box and choose Paste.', 'error');
    return;
  }
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (type) return void (await useImageFile(await item.getType(type)));
    }
    for (const item of items) {
      if (!item.types.includes('text/plain')) continue;
      const text = (await (await item.getType('text/plain')).text()).trim();
      if (/^https?:\/\//.test(text)) {
        $('#image-url').value = text;
        return setDialogImage(text);
      }
    }
    toast('There’s no picture on the clipboard. Long-press a picture and choose Copy first.', 'error');
  } catch {
    toast('Pasting was blocked. Long-press the link box and choose Paste instead.', 'error');
  }
}

/* ---------- Name lists in the dialog: expansions, player roles, setup options ---------- */
const NAME_LISTS = {
  expansion: { list: '#exp-list', input: '#exp-new', what: 'expansion' },
  role: { list: '#role-list', input: '#role-new', what: 'role' },
};
const editorFor = (kind) => ({ list: $(NAME_LISTS[kind].list), input: $(NAME_LISTS[kind].input), what: NAME_LISTS[kind].what });

/** The list and its "add" box, for any button or box inside an editor. */
function editorOf(el) {
  if (el.dataset.list) return editorFor(el.dataset.list);
  const choice = el.closest('.setup-choice');
  return { list: choice.querySelector('.setup-options'), input: choice.querySelector('.setup-new'), what: 'option' };
}

function addListRow(editor, name, original = '') {
  const li = document.createElement('li');
  li.innerHTML = `<input value="${esc(name)}" data-original="${esc(original)}" maxlength="60" autocomplete="off" aria-label="${editor.what} name">
    <button type="button" class="icon-btn" data-action="remove-list-item" aria-label="Remove ${esc(name)}">✕</button>`;
  editor.list.append(li);
}

function loadList(editor, names) {
  editor.list.innerHTML = '';
  editor.input.value = '';
  for (const n of names) addListRow(editor, n, n);
}

function addFromInput(editor) {
  const { input, list } = editor;
  const name = input.value.trim();
  if (!name) return input.focus();
  const exists = [...list.querySelectorAll('input')].some((el) => sameName(el.value, name));
  if (exists) {
    input.value = ''; // it's already there, so nothing is lost
    return toast(`${name} is already on the list.`, 'error');
  }
  addListRow(editor, name);
  input.value = '';
  input.focus();
}

/** A list's names, the first duplicate (if any), and which existing names were renamed. */
function readList(editor) {
  const rows = [...editor.list.querySelectorAll('input')].map((el) => ({ name: el.value.trim(), original: el.dataset.original }));
  const pending = editor.input.value.trim(); // typed but "Add" not tapped yet
  if (pending) rows.push({ name: pending, original: '' });
  const kept = rows.filter((r) => r.name);
  const names = kept.map((r) => r.name);
  const duplicate = names.find((n, i) => names.findIndex((m) => sameName(m, n)) !== i);
  const renamed = new Map(kept.filter((r) => r.original && r.original !== r.name).map((r) => [r.original, r.name]));
  return { names, duplicate, renamed };
}

/* ---------- Game setup choices in the dialog (e.g. Root's map) ---------- */
function addSetupChoice(label = '', options = []) {
  const div = document.createElement('div');
  div.className = 'setup-choice';
  div.dataset.originalLabel = label;
  div.innerHTML = `
    <div class="setup-head">
      <input class="setup-label" value="${esc(label)}" placeholder="Name it, e.g. Map" maxlength="30" autocomplete="off" aria-label="Setup choice name">
      <button type="button" class="btn small ghost danger" data-action="remove-setup-choice">Remove</button>
    </div>
    <ul class="exp-list setup-options"></ul>
    <div class="inline-add">
      <input class="setup-new list-new" placeholder="Add an option, e.g. Autumn" maxlength="60" autocomplete="off" aria-label="New option">
      <button type="button" class="btn small" data-action="add-to-list">Add</button>
    </div>`;
  $('#setup-list').append(div);
  const editor = editorOf(div);
  for (const o of options) addListRow(editor, o, o);
  return div;
}

/** All setup choices in the dialog, checked, plus what was renamed (to update past results). */
function readSetup() {
  const choices = [];
  const renamedLabels = new Map();
  const renamedOptions = new Map(); // new label → Map(old option → new option)
  let problem = '';
  for (const div of document.querySelectorAll('#setup-list .setup-choice')) {
    const label = div.querySelector('.setup-label').value.trim();
    const { names, duplicate, renamed } = readList(editorOf(div));
    if (!label && !names.length) continue; // an empty choice is simply dropped
    if (!label) problem ||= 'Give each game setup choice a name, like “Map”.';
    else if (!names.length) problem ||= `Add at least one option for “${label}”.`;
    else if (duplicate) problem ||= `“${duplicate}” is listed twice under ${label}.`;
    else if (choices.some((c) => sameName(c.label, label))) problem ||= `There are two setup choices called “${label}”.`;
    else {
      choices.push({ label, options: names });
      const original = div.dataset.originalLabel;
      if (original && original !== label) renamedLabels.set(original, label);
      if (renamed.size) renamedOptions.set(label, renamed);
    }
  }
  return { choices, renamedLabels, renamedOptions, problem };
}

function updateRolePlaceholder() {
  const label = $('#role-label').value.trim() || 'Faction';
  $('#role-new').placeholder = `Add a ${label.toLowerCase()}${label === 'Faction' ? ', e.g. Marquise de Cat' : ''}`;
}

function openGameDialog(id = null) {
  const form = $('#game-form');
  const game = id ? gameById(id) : null;
  const owners = new Set(game ? ownersOf(game) : []);
  state.editingGameId = id;
  form.reset();
  $('#game-error').textContent = '';
  $('#game-dialog-title').textContent = game ? `Edit ${game.name}` : 'Add a game';
  for (const key of ['name', 'minPlayers', 'maxPlayers', 'playTime', 'notes']) form.elements[key].value = game?.[key] ?? '';
  const image = game?.image ?? '';
  form.elements.imageUrl.value = image.startsWith('data:') ? '' : image;
  setDialogImage(image, game?.imageCredit ?? '');
  closePictureSearch();
  loadList(editorFor('expansion'), expansionsOf(game));
  loadList(editorFor('role'), rolesOf(game));
  $('#setup-list').innerHTML = '';
  for (const c of setupOf(game)) addSetupChoice(c.label, c.options);
  $('#setup-section').open = setupOf(game).length > 0;
  $('#role-label').value = game?.roleLabel ?? '';
  updateRolePlaceholder();
  $('#roles-section').open = rolesOf(game).length > 0;
  $('#owner-options').innerHTML = state.data.players
    .map(
      (p) => `<label class="owner-opt"><input type="checkbox" name="owners" value="${esc(p.id)}" ${owners.has(p.id) ? 'checked' : ''}>${avatar(p.id, 'sm')}<span>${esc(p.name)}</span></label>`
    )
    .join('');
  $('#game-dialog').showModal();
  form.elements.name.focus();
}

async function saveGameFromDialog() {
  const f = $('#game-form').elements;
  const num = (el) => (el.value === '' ? undefined : Math.max(1, Math.round(Number(el.value))));
  const name = f.name.value.trim();
  const minPlayers = num(f.minPlayers);
  const maxPlayers = num(f.maxPlayers);
  const duplicate = state.data.library.some((g) => g.name.toLowerCase() === name.toLowerCase() && g.id !== state.editingGameId);

  const expansions = readList(editorFor('expansion'));
  const roles = readList(editorFor('role'));
  const setup = readSetup();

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
            : setup.problem;
  $('#game-error').textContent = problem;
  if (problem) return;

  const typedLink = f.imageUrl.value.trim();
  const fields = {
    name,
    image: typedLink || (dialogImage.startsWith('data:') ? dialogImage : ''),
    imageCredit: dialogCredit, // reset whenever the picture changes
    owners: [...document.querySelectorAll('#owner-options input:checked')].map((el) => el.value),
    expansions: expansions.names,
    roleLabel: roles.names.length ? $('#role-label').value.trim() || 'Faction' : '',
    roles: roles.names,
    setup: setup.choices,
    minPlayers,
    maxPlayers,
    playTime: num(f.playTime),
    notes: f.notes.value.trim(),
  };
  const isNew = !state.editingGameId;
  const id = state.editingGameId ?? store.newId('g');

  const saved = await persist(isNew ? `Add ${name} to the library` : `Update ${name} in the library`, (data) => {
    let game = data.library.find((g) => g.id === id);
    if (!game) {
      game = { id };
      data.library.push(game);
    }
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined || value === '' || (Array.isArray(value) && !value.length)) delete game[key];
      else game[key] = value;
    }
    // Renamed expansions and roles are renamed in past results too. Removed ones stay in history.
    for (const record of data.games) {
      if (record.gameId !== id) continue;
      if (record.expansions && expansions.renamed.size) record.expansions = record.expansions.map((e) => expansions.renamed.get(e) ?? e);
      if (roles.renamed.size) for (const r of record.results) if (r.role && roles.renamed.has(r.role)) r.role = roles.renamed.get(r.role);
      if (record.setup && (setup.renamedLabels.size || setup.renamedOptions.size)) {
        const next = {};
        for (const [label, value] of Object.entries(record.setup)) {
          const newLabel = setup.renamedLabels.get(label) ?? label;
          next[newLabel] = setup.renamedOptions.get(newLabel)?.get(value) ?? value;
        }
        record.setup = next;
      }
    }
  });
  if (!saved) return; // the dialog stays open, so nothing typed is lost

  const backToRecord = state.returnToRecord && draft;
  $('#game-dialog').close();
  toast(isNew ? `${name} added to the library.` : `${name} updated.`);
  if (backToRecord) {
    draft.gameId = id;
    draft.expansions = null;
    draft.roles = {};
    draft.setup = {};
    location.hash = '#record';
  } else {
    render();
  }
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
   Crew: players (read-only), seasons, scorekeeper sign-in, backups
   ========================================================================= */
function scorekeeperHTML() {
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
  const where = {
    github: 'The scores live in <code>data/bbbgbb.json</code> in the repo. Each change you make is a commit, so the full history is on GitHub.',
    local: 'You’re running the site locally. Changes are saved in this browser only, so you can try things out safely.',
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

function renderCrew(root) {
  const current = state.data.currentSeason;
  const seasonRows = new Map(computeStandings(seasonGames(current), state.data.players).map((r) => [r.playerId, r]));

  root.innerHTML = `
    <div class="view-head">
      <div>
        <h1>Crew &amp; data</h1>
        <p class="sub">The players, the seasons, the scorekeeper, and backups.</p>
      </div>
    </div>
    <div class="crew-grid">
      <section class="card pad">
        <h2>The crew</h2>
        <ul class="crew-list">${state.data.players
          .map((p) => {
            const r = seasonRows.get(p.id);
            const stats = r ? `${esc(current)}: ${r.points} pts · ${plural(r.wins, 'win')} in ${plural(r.played, 'game')}` : `No games in ${esc(current)} yet`;
            return `<li>
              ${avatar(p.id)}
              <div class="crew-who">
                <strong class="readonly-only">${esc(p.name)}</strong>
                <input class="needs-edit" value="${esc(p.name)}" data-role="rename" data-id="${esc(p.id)}" maxlength="40" aria-label="Name of ${esc(p.name)}" autocomplete="off">
                <span class="muted">${stats}</span>
              </div>
              <button class="btn small ghost danger needs-edit" data-action="remove-player" data-id="${esc(p.id)}">Remove</button>
            </li>`;
          })
          .join('')}</ul>
        <form class="inline-add needs-edit" id="add-player-form">
          <input name="name" placeholder="New player’s name" maxlength="40" aria-label="New player’s name" autocomplete="off">
          <button class="btn small">Add player</button>
        </form>
        <p class="muted small needs-edit">Every recorded game needs a place for every player in the crew. Edit a name and tap away to rename.</p>
      </section>

      <section class="card pad">
        <h2>Seasons</h2>
        <p class="muted">The current season is <strong>${esc(current)}</strong>. Old seasons stay viewable on the Leaderboard and History tabs.</p>
        <label class="field needs-edit"><span>Current season</span>
          <select id="current-season">${state.data.seasons
            .map((s) => `<option value="${esc(s)}" ${s === current ? 'selected' : ''}>${esc(s)}</option>`)
            .join('')}</select>
        </label>
        <form class="inline-add needs-edit" id="new-season-form">
          <input name="name" placeholder="e.g. Season ${state.data.seasons.length + 1}" maxlength="40" aria-label="New season name" autocomplete="off">
          <button class="btn small">Start new season</button>
        </form>
      </section>

      ${scorekeeperHTML()}
      ${dataHTML()}
    </div>`;

  root.addEventListener('change', onCrewChange);
  $('#add-player-form', root).addEventListener('submit', (e) => {
    e.preventDefault();
    addPlayer(e.target.elements.name.value);
  });
  $('#sign-in-form', root)?.addEventListener('submit', (e) => {
    e.preventDefault();
    signIn(e.target.elements.token.value);
  });
  $('#new-season-form', root).addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = e.target.elements.name.value.trim();
    if (!name) return;
    if (state.data.seasons.includes(name)) return toast(`${name} already exists.`, 'error');
    if (!confirm(`Start ${name}? New results will count towards it. ${current} stays viewable.`)) return;
    const saved = await persist(`Start ${name}`, (data) => {
      data.seasons.push(name);
      data.currentSeason = name;
    });
    if (!saved) return;
    state.season = name;
    if (draft) draft.season = name;
    toast(`${name} has begun. Good luck, everyone!`);
    render();
  });
}

async function onCrewChange(e) {
  const t = e.target;
  if (t.dataset.role === 'rename') {
    renamePlayer(t.dataset.id, t.value, t);
  } else if (t.id === 'current-season') {
    const season = t.value;
    const saved = await persist(`Make ${season} the current season`, (data) => {
      data.currentSeason = season;
    });
    if (saved) {
      state.season = season;
      if (draft) draft.season = season;
      toast(`${season} is now the current season.`);
    }
    render();
  } else if (t.id === 'import-file' && t.files[0]) {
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
      toast('Backup restored.');
      render();
    }
  }
}

function nameTaken(name, exceptId) {
  return state.data.players.some((p) => p.id !== exceptId && p.name.toLowerCase() === name.toLowerCase());
}

async function addPlayer(rawName) {
  const name = rawName.trim();
  if (!name) return toast('Type the new player’s name first.', 'error');
  if (nameTaken(name)) return toast(`There’s already a player called ${name}.`, 'error');
  const saved = await persist(`Add player ${name}`, (data) => {
    stampColors(data);
    data.players.push({ id: store.newId('p'), name, color: unusedColor(data) });
  });
  if (!saved) return;
  toast(`Welcome to the bonanza, ${name}!`);
  render();
}

async function renamePlayer(id, rawName, input) {
  const player = playerById(id);
  const name = rawName.trim();
  if (!player || name === player.name) return;
  if (!name || nameTaken(name, id)) {
    toast(name ? `There’s already a player called ${name}.` : 'A name can’t be empty.', 'error');
    input.value = player.name;
    return;
  }
  const oldName = player.name;
  const saved = await persist(`Rename ${oldName} to ${name}`, (data) => {
    stampColors(data);
    const p = data.players.find((x) => x.id === id);
    if (p) p.name = name;
  });
  if (saved) toast(`${oldName} is now ${name}.`);
  render();
}

async function removePlayer(id) {
  const player = playerById(id);
  if (!player) return;
  const games = state.data.games.filter((g) => g.results.some((r) => r.playerId === id)).length;
  const question = games
    ? `${player.name} played in ${plural(games, 'recorded game')}. Removing ${player.name} also deletes ${games === 1 ? 'that game' : 'those games'} from the history and leaderboards, for everyone.\n\nRemove ${player.name} and ${games === 1 ? 'the game' : `all ${games} games`}?`
    : `Remove ${player.name} from the crew?`;
  if (!confirm(question)) return;
  const saved = await persist(`Remove player ${player.name}${games ? ` and their ${plural(games, 'game')}` : ''}`, (data) => {
    stampColors(data);
    data.players = data.players.filter((p) => p.id !== id);
    data.games = data.games.filter((g) => !g.results.some((r) => r.playerId === id));
    for (const g of data.library) {
      if (!g.owners) continue;
      g.owners = g.owners.filter((o) => o !== id);
      if (!g.owners.length) delete g.owners;
    }
  });
  if (!saved) return;
  if (draft) delete draft.places[id];
  toast(`${player.name} has left the crew.`);
  render();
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
  if (!confirm('Sign out on this device? You’ll need your GitHub key to sign in again.')) return;
  store.clearToken();
  location.reload();
}

/* =========================================================================
   Router & global actions
   ========================================================================= */
const VIEWS = {
  leaderboard: { title: 'Leaderboard', render: renderLeaderboard },
  record: { title: 'Record a game', render: renderRecord },
  history: { title: 'History', render: renderHistory },
  library: { title: 'Game library', render: renderLibrary },
  crew: { title: 'Crew & data', render: renderCrew },
};

function applyMode() {
  document.body.dataset.mode = state.mode;
}

function render() {
  const old = $('#view');
  const main = old.cloneNode(false); // fresh element drops listeners from the previous view
  old.replaceWith(main);
  VIEWS[state.view].render(main);
}

function route() {
  const name = location.hash.slice(1);
  state.view = VIEWS[name] ? name : 'leaderboard';
  document.title = `${VIEWS[state.view].title} · BBBGBB`;
  document.querySelectorAll('.tab').forEach((tab) => {
    if (tab.dataset.view === state.view) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  });
  render();
  window.scrollTo(0, 0);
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
    case 'add-game-from-record':
      e.preventDefault();
      state.returnToRecord = true;
      location.hash = '#library';
      openGameDialog();
      break;
    case 'add-game':
      state.returnToRecord = false;
      openGameDialog();
      break;
    case 'edit-game':
      state.returnToRecord = false;
      openGameDialog(id);
      break;
    case 'remove-game':
      removeGame(id);
      break;
    case 'delete-result':
      deleteResult(id);
      break;
    case 'remove-player':
      removePlayer(id);
      break;
    case 'add-to-list':
      addFromInput(editorOf(el));
      break;
    case 'add-setup-choice':
      addSetupChoice().querySelector('.setup-label').focus();
      break;
    case 'remove-setup-choice':
      el.closest('.setup-choice').remove();
      break;
    case 'remove-list-item':
      el.closest('li').remove();
      break;
    case 'clear-image':
      $('#image-url').value = '';
      setDialogImage('');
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
    case 'close-dialog':
      el.closest('dialog').close();
      break;
  }
});

$('#game-form').addEventListener('submit', (e) => {
  e.preventDefault();
  saveGameFromDialog();
});
$('#game-dialog').addEventListener('close', () => {
  state.returnToRecord = false;
});
$('#image-url').addEventListener('change', (e) => {
  const link = e.target.value.trim();
  setDialogImage(link || (dialogImage.startsWith('data:') ? dialogImage : ''));
});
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
  if (e.target.matches('.list-new')) {
    e.preventDefault(); // don't submit the game form
    addFromInput(editorOf(e.target));
  } else if (e.target.matches('.setup-label')) {
    e.preventDefault();
    e.target.closest('.setup-choice').querySelector('.setup-new').focus();
  }
});
$('#role-label').addEventListener('input', updateRolePlaceholder);
$('#picture-query').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault(); // don't submit the game form
  runPictureSearch(e.target.value);
});
$('#game-dialog').addEventListener('close', closePictureSearch);
window.addEventListener('hashchange', route);

async function init() {
  const token = store.getToken();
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
      state.data = store.loadLocal() ?? structuredClone(state.siteData);
    } else {
      state.mode = 'readonly';
      state.data = state.siteData;
    }
  }

  applyMode();
  updateBanner();
  route();
}

init();
