// Where the data lives.
//
// The scores are one file in the repo: data/bbbgbb.json. How the site uses it depends on who's looking:
//
//   Scorekeeper  Signed in on this device with a GitHub key. Reads the file from GitHub and saves every
//                change as a commit, so GitHub Pages shows it to everyone a minute later.
//   Visitor      Reads the file the site serves. Read-only.
//   Local test   Running on localhost without a key. Changes stay in this browser (for trying things out).

import { SITE_DATA } from './config.js';

export const GITHUB = { owner: 'EmilPoiesz', repo: 'BBBGBB', branch: 'main', path: 'data/bbbgbb.json' };

/**
 * Where this page gets its data: 'live' or 'test' (the shared database, see db.js) or 'files' (the GitHub file,
 * local test mode). The published site follows SITE_DATA; on localhost, ?db=test|live|off picks, per tab.
 */
export function dataSource() {
  if (!isLocalhost) return SITE_DATA === 'live' ? 'live' : 'files';
  const asked = new URLSearchParams(location.search).get('db');
  if (asked) sessionStorage.setItem('bbbgbb:db', asked);
  const pick = asked ?? sessionStorage.getItem('bbbgbb:db');
  return pick === 'test' || pick === 'live' ? pick : 'files';
}

const SITE_FILE = 'data/bbbgbb.json';
const LOCAL_KEY = 'bbbgbb:data:v2';
const TOKEN_KEY = 'bbbgbb:github-token';

// (No `location` outside a browser, e.g. in tools/import-sql.mjs: then it's not localhost.)
export const isLocalhost = ['localhost', '127.0.0.1', ''].includes(globalThis.location?.hostname);
// Only for testing on localhost: lets a fake GitHub API stand in for the real one.
const API = (isLocalhost && localStorage.getItem('bbbgbb:github-api')) || 'https://api.github.com';

/**
 * The data, in its current shape (version 2):
 *   players      everyone who has played: [{ id, name, color }]
 *   tournaments  every competition: [{ id, name, kind: 'tournament' | 'league' | 'season', league, ranking, players: [ids], open }]
 *                A tournament is a night, a weekend or a trip, with its own players. A league keeps going, in
 *                seasons: it has the players, and each season (kind 'season', `league` its league's id, no players of
 *                its own) holds the games played while it ran.
 *   library      the games, with who owns them
 *   games        recorded results; each counts for the tournaments in its `tournaments`
 *
 * Version 1 files (one fixed crew, `seasons` and a season on every game) are converted when they load:
 * every season becomes a season-kind tournament with the whole crew as its players. A season outside a league (from
 * before leagues) becomes a league with the same id, name and players, its games its Season 1 (as the database's
 * leagues migration does).
 */
export function normalize(raw = {}) {
  const players = raw.players ?? [];
  let tournaments = raw.tournaments ?? [];
  let games = raw.games ?? [];

  if (!(raw.version >= 2)) {
    const everyone = players.map((p) => p.id);
    const current = raw.currentSeason || 'Season 1';
    const names = Array.isArray(raw.seasons) && raw.seasons.length ? [...raw.seasons] : [current];
    if (!names.includes(current)) names.push(current);
    const seasonId = new Map(names.map((name) => [name, seasonIdFor(name)]));
    const seasons = names.map((name) => ({ id: seasonId.get(name), name, kind: 'season', players: everyone, open: name === current }));
    tournaments = [...seasons, ...tournaments.map((t) => ({ players: everyone, ...t }))];
    games = games.map(({ season, ...game }) => ({
      ...game,
      tournaments: [...new Set([seasonId.get(season || current), ...(game.tournaments ?? [])])].filter(Boolean),
    }));
  }

  ({ tournaments, games } = seasonsIntoLeagues(tournaments, games));

  return {
    version: 2,
    players,
    tournaments: tournaments.map((t) => ({
      id: t.id,
      name: t.name,
      kind: ['league', 'season'].includes(t.kind) ? t.kind : 'tournament',
      ...(t.kind === 'season' && { league: t.league }),
      ...(['avg', 'wins', 'winrate', 'beaten', 'points'].includes(t.ranking) && { ranking: t.ranking }), // how its leaderboard ranks (average place if not said)
      players: t.kind === 'season' ? [] : [...(t.players ?? [])],
      open: t.open !== false,
    })),
    library: raw.library ?? [],
    games: games.map((g) => ({ ...g, tournaments: g.tournaments ?? [] })),
  };
}

/** Seasons outside a league become leagues: same id, name and players; their games go to the league's Season 1. */
function seasonsIntoLeagues(tournaments, games) {
  const leagues = new Set(tournaments.filter((t) => t.kind === 'league').map((t) => t.id));
  const loose = new Set(tournaments.filter((t) => t.kind === 'season' && !leagues.has(t.league)).map((t) => t.id));
  if (!loose.size) return { tournaments, games };
  return {
    tournaments: tournaments.flatMap((t) => {
      if (!loose.has(t.id)) return [t];
      const open = t.open !== false;
      return [
        { id: t.id, name: t.name, kind: 'league', players: t.players ?? [], open: true },
        { id: `${t.id}-s1`, name: 'Season 1', kind: 'season', league: t.id, players: [], open },
        ...(open ? [] : [{ id: `${t.id}-s2`, name: 'Season 2', kind: 'season', league: t.id, players: [], open: true }]),
      ];
    }),
    games: games.map((g) => (g.tournaments?.some((id) => loose.has(id)) ? { ...g, tournaments: g.tournaments.map((id) => (loose.has(id) ? `${id}-s1` : id)) } : g)),
  };
}

/** Fixed ids for converted seasons, so loading the same old file twice gives the same data. */
function seasonIdFor(name) {
  return `s-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'season'}`;
}

export function serialize(data) {
  return JSON.stringify(data, null, 2) + '\n';
}

export function sameData(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/* ---------- The file this site serves (visitors, local test mode) ---------- */
export async function fetchSiteFile() {
  const res = await fetch(SITE_FILE, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Could not load ${SITE_FILE} (HTTP ${res.status}).`);
  return normalize(await res.json());
}

/* ---------- Local test mode ---------- */
export const LOCAL_TEST_FILE = 'data/local-test.json';

/**
 * Local testing starts from data/local-test.json when that file exists (it's ignored by git, so it only
 * ever lives on this computer), otherwise from the real data file. Returns null when there's no test file.
 */
export async function fetchLocalTestFile() {
  try {
    const res = await fetch(LOCAL_TEST_FILE, { cache: 'no-store' });
    return res.ok ? normalize(await res.json()) : null;
  } catch {
    return null;
  }
}

export function loadLocal() {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    return raw ? normalize(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** Returns false when the browser refuses (storage full, e.g. too many large pictures). */
export function saveLocal(data) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

export function clearLocal() {
  localStorage.removeItem(LOCAL_KEY);
}

/* ---------- Scorekeeper: GitHub ---------- */
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (token) => localStorage.setItem(TOKEN_KEY, token);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

export class GitHubError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function explain(res, reading) {
  const repo = `${GITHUB.owner}/${GITHUB.repo}`;
  switch (res.status) {
    case 401:
      return 'GitHub didn’t accept your key. It may have expired: make a new one and sign in again.';
    case 403:
      return res.headers.get('x-ratelimit-remaining') === '0'
        ? 'GitHub is limiting requests right now. Try again in a few minutes.'
        : `Your key isn’t allowed to ${reading ? 'read' : 'change'} ${repo}. It needs “Contents: Read and write”.`;
    case 404:
      return reading
        ? `Couldn’t find ${GITHUB.path} in ${repo}. Is the site pushed to GitHub, and does your key include that repository?`
        : `Your key can’t write to ${repo}. Check that it includes that repository with “Contents: Read and write”.`;
    case 409:
      return 'The scores changed on GitHub while you were saving. Reload the page and try again.';
    default:
      return `GitHub said no (HTTP ${res.status}).`;
  }
}

async function github(path, token, { method = 'GET', body, accept = 'application/vnd.github+json' } = {}) {
  try {
    return await fetch(`${API}/repos/${GITHUB.owner}/${GITHUB.repo}${path}`, {
      method,
      cache: 'no-store',
      headers: { Accept: accept, Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new GitHubError('Couldn’t reach GitHub. Check your connection and try again.', 0);
  }
}

// GitHub sends file contents as base64; these keep non-English characters intact.
function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
function fromBase64(b64) {
  const binary = atob(b64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}

/** Latest data from the repo, plus its sha (GitHub's version id, needed to save). */
export async function loadFromGitHub(token) {
  const path = `/contents/${GITHUB.path}?ref=${encodeURIComponent(GITHUB.branch)}`;
  const res = await github(path, token);
  if (!res.ok) throw new GitHubError(explain(res, true), res.status);
  const meta = await res.json();
  let text;
  if (meta.encoding === 'base64' && meta.content) {
    text = fromBase64(meta.content);
  } else {
    // Files over 1 MB come without content; ask for the raw file instead.
    const raw = await github(path, token, { accept: 'application/vnd.github.raw+json' });
    if (!raw.ok) throw new GitHubError(explain(raw, true), raw.status);
    text = await raw.text();
  }
  return { data: normalize(JSON.parse(text)), sha: meta.sha };
}

/** Commit the data file. Returns the new sha. Throws GitHubError (status 409 if the file moved on). */
export async function saveToGitHub(token, data, sha, message) {
  const res = await github(`/contents/${GITHUB.path}`, token, {
    method: 'PUT',
    body: { message, content: toBase64(serialize(data)), sha, branch: GITHUB.branch },
  });
  if (!res.ok) throw new GitHubError(explain(res, false), res.status);
  return (await res.json()).content.sha;
}

/* ---------- Backups ---------- */
export function downloadJSON(data, filename = 'bbbgbb.json') {
  const blob = new Blob([serialize(data)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function readJSONFile(file) {
  return normalize(JSON.parse(await file.text()));
}

export function newId(prefix) {
  const rand = globalThis.crypto?.randomUUID?.().slice(0, 8) ?? Math.random().toString(36).slice(2, 10);
  return `${prefix}-${rand}`;
}
