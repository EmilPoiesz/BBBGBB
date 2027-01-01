// The shared database (Supabase): loading, saving and signing in. See docs/ARCHITECTURE.md.
//
// Everyone loads the same way (load_all returns what the database's rules let them see). Saving sends the
// changes to apply_changes, which applies all of them or none. Signing in is with Google (once switched on for the
// project) or by email: the email has a 6-digit code (works everywhere, also in the home-screen app) and a link
// (works in the same browser).
import { SUPABASE } from './config.js';
import { withBoxCopies } from './dbshape.js';

let client = null;
let project = null;
let signInProblem = ''; // why the last sign-in with Google didn't work

/** Messages from the database that mean something to the person saving. */
export class DbError extends Error {
  constructor(message, kind = 'error') {
    super(message);
    this.kind = kind; // 'conflict' (someone else changed it first), 'denied' (not allowed), 'invite', 'merge', or 'error'
  }
}

/** Connect to the live or the test project. Finishes a sign-in link (?code=… in the address) if there is one. */
export async function connect(which) {
  const { createClient } = await import('./vendor/supabase-2.121.0.js');
  project = which;
  const { url, key } = SUPABASE[which];
  client = createClient(url, key, {
    auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true, storageKey: `bbbgbb-${which}-auth` },
  });
  await client.auth.getSession();
  // Tidy the address after a sign-in link or back from Google, keeping the page (#…) the person was on. Back from
  // Google without signing in (say, they pressed Cancel): remember why, to show it.
  const here = new URL(location.href);
  const fromHash = new URLSearchParams(here.hash.slice(1));
  const why = here.searchParams.get('error_description') ?? fromHash.get('error_description');
  if (why) {
    signInProblem = why;
    if (fromHash.has('error_description')) here.hash = '';
  }
  const leftovers = ['code', 'error', 'error_code', 'error_description'].filter((k) => here.searchParams.has(k));
  if (leftovers.length || why) {
    leftovers.forEach((k) => here.searchParams.delete(k));
    history.replaceState(null, '', here);
  }
  return which;
}

/** Why the last sign-in with Google didn't work, once (then ''). */
export function takeSignInProblem() {
  const why = signInProblem;
  signInProblem = '';
  return why;
}

/** Which ways to sign in the project has switched on besides email: { google }. */
export async function signInMethods() {
  const { url, key } = SUPABASE[project];
  try {
    const res = await fetch(`${url}/auth/v1/settings`, { headers: { apikey: key } });
    const { external = {} } = res.ok ? await res.json() : {};
    return { google: external.google === true };
  } catch {
    return { google: false };
  }
}

/** Where sign-ins come back to: this site (on localhost with ?db=…, so it finds the same database). */
function backHere() {
  const back = new URL(location.href);
  back.search = '';
  back.hash = '';
  if (['localhost', '127.0.0.1'].includes(location.hostname)) back.searchParams.set('db', project);
  return back.href;
}

/** Off to Google, and back here signed in. Google with the same address as an email login is the same login. */
export async function signInWithGoogle() {
  const { error } = await client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: backHere() } });
  if (error) throw new DbError(`Couldn’t sign in with Google: ${error.message}`);
}

export const projectName = () => project;

/** The signed-in login: { email } or null. */
export async function account() {
  const { data } = await client.auth.getSession();
  const user = data.session?.user;
  return user ? { id: user.id, email: user.email ?? '', anonymous: Boolean(user.is_anonymous) } : null;
}

export function onSignInChange(callback) {
  client.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') callback(event);
  });
}

function failure(error, doing) {
  const text = `${error?.message ?? ''} ${error?.details ?? ''}`;
  // Invites explain themselves (expired, already used, …); so do refusals that come with a sentence.
  if (text.includes('BBBGBB_INVITE')) return new DbError(error.details || 'That invite doesn’t work.', 'invite');
  if (text.includes('BBBGBB_MERGE')) return new DbError(error.details || 'Those two can’t be merged.', 'merge');
  if (text.includes('BBBGBB_DENIED') && /[.!]$/.test((error?.details ?? '').trim())) return new DbError(error.details, 'denied');
  if (text.includes('BBBGBB_CONFLICT')) {
    return new DbError('Someone else changed this just now, so your change wasn’t saved. Check the latest (in History), then try again.', 'conflict');
  }
  if (text.includes('BBBGBB_DENIED') || error?.code === '42501') {
    const play = /plays|results|play_tournaments/.test(text);
    return new DbError(
      play
        ? 'Only whoever recorded that game, or a group admin, can change it.'
        : 'You’re not allowed to change that. (A player who has claimed their name looks after it themselves.)',
      'denied'
    );
  }
  if (/Failed to fetch|Load failed|network/i.test(error?.message ?? '')) {
    return new DbError(`Couldn’t reach the database to ${doing}. Check your connection and try again.`);
  }
  return new DbError(`Couldn’t ${doing}: ${error?.message ?? 'unknown error'}`);
}

/** Every row the caller may see, plus { me: { signed_in, person } }. Votes whose week is up are settled on the way. */
export async function loadAll(options) {
  const data = await loadOnce(options);
  if (!data.votes_due) return data;
  const { error } = await client.rpc('settle_changes');
  if (!error) return loadOnce(options);
  console.warn('Votes not settled:', error.message); // the next load tries again
  return data;
}
async function loadOnce({ asPlayer = false } = {}) {
  // An admin's player view: what they'd see without being an admin (falls back if the database hasn't got it yet).
  if (asPlayer) {
    const { data, error } = await client.rpc('load_all_as_player');
    if (!error) return withBoxCopies(data);
    console.warn('Player view unavailable:', error.message);
  }
  const { data, error } = await client.rpc('load_all');
  if (error) throw failure(error, 'load the scores');
  return withBoxCopies(data);
}

/** Save a list of changes (see dbshape.changesFor) in one go, with a summary for the change log; and with them your own
 * pictures (see dbshape.pictureChanges), if any changed. Those aren't in the log. */
export async function applyChanges(ops, summary, groupId, pictures = null) {
  const changes = { p_ops: ops, p_summary: summary, p_group: groupId };
  const { error } = pictures ? await client.rpc('save_with_pictures', { ...changes, p_pictures: pictures }) : await client.rpc('apply_changes', changes);
  if (error) throw failure(error, 'save');
}

/** Email a sign-in code (and link). New addresses get a login made for them. */
export async function sendSignInEmail(email) {
  const { error } = await client.auth.signInWithOtp({ email, options: { emailRedirectTo: backHere(), shouldCreateUser: true } });
  if (error) {
    throw new DbError(
      /rate|security purposes/i.test(error.message)
        ? 'Too many sign-in emails just now. Wait a minute (or use the code from the last email) and try again.'
        : `Couldn’t send the email: ${error.message}`
    );
  }
}

/** Sign in with the 6-digit code from the email. */
export async function verifyCode(email, code) {
  const { error } = await client.auth.verifyOtp({ email, token: code, type: 'email' });
  if (error) throw new DbError(/expired|invalid/i.test(error.message) ? 'That code is wrong or has expired. Ask for a new email.' : error.message);
}

export async function signOut() {
  await client.auth.signOut();
}

/** A recorded game's edits, oldest first: [{ at, person, ops: [{ table, op, person, tournament, was, now }] }]. */
export const playHistory = (play) => call('play_history', { play }, 'look up its history');

/* ---------- Invites (step 3) ---------- */

async function call(fn, args, doing) {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw failure(error, doing);
  return data;
}

/** A one-time invite link's token for a player without a login: { token, expires_at }. */
export const createInvite = (person) => call('create_invite', { person }, 'make the invite');

/** Who an invite is for, before signing in: { status: open | used | expired | unknown, name, invited_by, groups, plays, owns }. */
export const inviteInfo = (token) => call('invite_info', { token }, 'look up the invite');

/** Link the signed-in login to the invite's player: { person, name }. */
export const claimInvite = (token) => call('claim_invite', { token }, 'claim your player');

/** An admin (or the player) unlinks a player's login. */
export const unlinkPlayer = (person) => call('unlink_player', { person }, 'unlink the login');

/* ---------- Finding friends ---------- */

/** A login with no player becomes a new player, with this name. Returns { person, name }. */
export const startPlayer = (name) => call('start_player', { name }, 'start as a player');
/** Joined players whose name contains `q` (2 letters or more), at most 10: [{ id, name, color, status }]. */
export const searchPlayers = (q) => call('search_players', { q }, 'search');
/** Ask to be friends ('requested'), or say yes to their request ('friends'). */
export const requestFriend = (person) => call('request_friend', { person }, 'ask them');
export const answerFriend = (person, accept) => call('answer_friend', { person, accept }, 'answer them');
/** Take back a request, or stop being friends. */
export const unfriend = (person) => call('unfriend', { person }, 'take that back');
/** Remove friend: stop being friends and take them off your lists (hide), or put them back on (hide = false). */
export const hidePerson = (person, hide = true) => call('hide_person', { person, hide }, hide ? 'remove them' : 'bring them back');

/** Remove a player you added who hasn't joined: 'removed' (in games: they stay there, by name) or 'deleted' (none). */
export const removePlayer = (person) => call('remove_player', { person }, 'remove the player');

/* ---------- Finding games someone has already added ---------- */

/** Board games whose name contains `q` (2 letters or more), or an expansion's does, at most 8: what each is, never who owns it, and which
 * of its expansions match (`boxes`: [{ id, name }]). */
export const searchGames = (q) => call('search_games', { q }, 'search');
/** A copy of that game in your library (or in that of `person`, whom you look after), or of one of its expansions (`box`).
 * { copy, name, asked } or { already, name }; asked: who shares the game and is asked whether they share this too (names). */
export const ownGame = (game, person = null, box = null) => call('own_game', { game, person, ...(box && { box }) }, 'add it to the library');

/* ---------- Requests about someone else's games ---------- */

/** Ask `owner` to share their copy of `game` with its expansions, or of one of those (`box`), with a note or none. */
export const askShare = (game, owner, note = null, box = null) => call('ask_share', { game, owner, note, ...(box && { box }) }, 'ask them');
/** Answer a request to you: a share joins them to your copy; a change (words only, from before votes) is done. */
export const answerRequest = (request, accept) => call('answer_request', { request, accept }, 'answer it');
export const cancelRequest = (request) => call('cancel_request', { request }, 'take it back');
/** Suggest `game` for the library of `person` (who has joined): they add it, change it first, or say no. */
export const suggestGame = (game, person, note = null) => call('suggest_game', { game, person, note }, 'suggest it');
/** Take yourself (or `person`, whom you look after) off their copy of `game` and of its expansions (`alone`: only of the game; `box`: only of
 * that expansion); whoever shares one and has joined is told (and chooses whether to keep it). Returns { left, told }. */
export const leaveCopy = (game, person = null, { box = null, alone = false } = {}) =>
  call('leave_copy', { game, person, ...(box && { box }), ...(alone && { alone }) }, 'remove it from the library');
/** Ask `person` (who has joined) to confirm they co-own `copy` (yours, or of a player you look after), and these copies of its expansions. */
export const inviteCoowner = (copy, person, withCopies = []) => call('invite_coowner', { copy, person, ...(withCopies.length && { with_copies: withCopies }) }, 'ask them');

/* ---------- Changing a game others have too: a vote ---------- */

/** Suggest a change to `game`: which details become what ({ max_players: 5 }), and why. Returns how many are asked. */
export const proposeChange = (game, changes, note = null) => call('propose_change', { game, changes, note }, 'send it');
/** Yes or no to a change you're asked about. Returns where it stands: 'voting', 'live', 'rejected' or 'outdated'. */
export const voteChange = (change, yes) => call('vote_change', { change, yes }, 'answer it');
/** A change that's live isn't right: vote on changing it back. Returns how many are asked. */
export const objectChange = (change, note = null) => call('object_change', { change, note }, 'object');
export const takeBackChange = (change) => call('take_back_change', { change }, 'take it back');
/** Read how a vote ended: off your page. */
export const seenChange = (change) => call('seen_change', { change }, 'put it away');
/** An admin settles a vote someone said no to: live, or turned down. */
export const decideChange = (change, live) => call('decide_change', { change, live }, 'settle it');

/* ---------- Merging players: the same person added twice ---------- */

/** Merge `gone` into `keep` (both looked after by you, or `keep` is you), keeping `name`. Returns { person, name }. */
export const mergePlayers = (keep, gone, name = null) => call('merge_players', { keep, gone, name }, 'merge the players');
/** The invite's player is you too: add them to your player. Returns { person, name, merged }. */
export const mergeInvite = (token) => call('merge_invite', { token }, 'add the player to yours');

/* ---------- Live updates (step 4) ---------- */

/**
 * Call back with each new change-log row someone saves (only rows this login may read: its groups). Returns a
 * function that stops listening. Needs the change log in the supabase_realtime publication (live updates migration).
 */
export function onRemoteChange(callback) {
  // A bare signal ({ group_id, account_id }): the change log itself names people, so only its author and admins read it.
  const channel = client
    .channel('bbbgbb-changes')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'change_signals' }, (payload) => callback(payload.new))
    .subscribe((status, err) => {
      // Without live updates the site still loads the latest whenever it comes back into view.
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') console.warn('Live updates unavailable:', err?.message ?? status);
    });
  return () => client.removeChannel(channel);
}

/* ---------- Favorites ---------- */

/** Heart (or un-heart) a game for the signed-in player. */
export const setFavorite = (game, favorite) => call('set_favorite', { game, favorite }, favorite ? 'save the favorite' : 'remove the favorite');
