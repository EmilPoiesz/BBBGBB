// Scoring rules for BBBGBB.
//
//   Each tournament has its own players, and not everyone has to play every game: players can sit out.
//   Every game is scored on a 1–4 scale, whatever its size: the winner scores 1, last place scores 4, and
//   the places in between are spread evenly (2nd of 8 ≈ 1.43, 7th of 8 ≈ 3.57, 2nd of 3 = 2.5).
//   Tied players share a place and the next place is skipped (1st, 2nd, 2nd, 4th).
//   Team games (pairs against pairs…): teammates share their team's place, and the 1–4 scale is spread over the
//   number of teams, so with 3 pairs the winning pair scores 1, the second 2.5 and the last 4.
//   Winner-only games (`winnerOnly`): the winner scores 1 and everyone else shares the remaining places evenly,
//   so they score the average of 2nd to last (4 players: 3, 6 players: 2.8, 2 players: 4).
//   Games everyone lost (`nobodyWon`) have no places and don't count here, like co-op games.
//   Points scored in a game (a result's `score`) can decide the places; what counts here is the place. Someone who gave their
//   points up for another way to win (dominance in Root) and didn't make it comes last; a partner shares the place.
//   Lowest average wins. Level? Most wins goes ahead, then most 2nd places, and so on, then more games played.

export const SCALE = 4; // every game counts as if it had this many places

/** A finishing place on the 1–4 scale: 1 for a win, 4 for last, evenly in between. */
export function scaledPlace(rank, players) {
  return players < 2 ? 1 : 1 + ((SCALE - 1) * (rank - 1)) / (players - 1);
}

/** How many places a game had: one per team in a team game, otherwise one per player. */
export function fieldSize(game) {
  const teams = new Set(game.results.map((r) => r.team).filter(Boolean));
  return teams.size || game.results.length;
}

/** How many players (or teams) won: they share 1st place. */
function winners(game) {
  const top = game.results.filter((r) => r.rank === 1);
  return new Set(top.map((r) => r.team).filter(Boolean)).size || top.length;
}

/** What one result scores on the 1–4 scale. In winner-only games the others share the places after the winners. */
export function resultScore(game, r) {
  const size = fieldSize(game);
  if (game.winnerOnly && r.rank > 1) return scaledPlace((winners(game) + 1 + size) / 2, size);
  return scaledPlace(r.rank, size);
}

/**
 * Places worked out from points: the most first (`low`: the fewest), and the same points share a place. `picked`: places
 * picked by hand ({ id: place }), for someone who won another way, or a tie that was broken. Those stay, and the others
 * take the places left, in order of their points. Someone without points or a picked place has no place yet.
 * `last`: who can't have points (they went for another way to win), and come after everyone else (sharing that place) unless one
 * was picked; with nobody else, that says nothing. `along`: who's in it with someone else ({ id: the other }), and shares their place, whatever it is.
 * `goals`: how many points it takes to win ({ id: points }). Whoever has those comes before who hasn't; and while nobody has, and nobody is
 * picked as 1st either, the points don't say who won, so there are no places but the picked ones.
 * `apart`: everyone's goal is their own (4 points for one team, 10 for the other, a third has none), so points aren't compared: the one that has
 * theirs is 1st, and only the last one without a place follows from that. Are there more that have theirs, then it's picked who was first.
 */
export function placesFromPoints(ids, points, picked = {}, low = false, { last = [], along = {}, goals = {}, apart = false } = {}) {
  const places = {};
  const free = ids.map((_, i) => i + 1);
  const by = (id) => picked[id] ?? picked[along[id]];
  const has = (id) => points[along[id] ?? id];
  const made = (id) => has(id) != null && has(id) >= (goals[along[id] ?? id] ?? Infinity);
  if (Object.keys(goals).length && !ids.some((id) => made(id) || by(id) === 1)) return Object.fromEntries(ids.filter(by).map((id) => [id, by(id)]));
  for (const id of ids.filter(by).sort((a, b) => by(a) - by(b))) {
    places[id] = by(id);
    const taken = free.findIndex((n) => n >= by(id));
    if (taken >= 0) free.splice(taken, 1);
  }
  if (apart) {
    const won = ids.filter((id) => !by(id) && made(id));
    if (won.length === 1 && free[0] === 1) places[won[0]] = free.shift();
    const left = ids.filter((id) => !places[id]);
    if (left.length === 1 && free[0] !== 1) places[left[0]] = free[0];
    return places;
  }
  const behind = ids.filter((id) => !by(id) && last.includes(along[id] ?? id));
  const rest = ids.filter((id) => !by(id) && !behind.includes(id) && has(id) != null).sort((a, b) => made(b) - made(a) || (low ? has(a) - has(b) : has(b) - has(a)));
  rest.forEach((id, i) => {
    places[id] = i && has(id) === has(rest[i - 1]) && made(id) === made(rest[i - 1]) ? places[rest[i - 1]] : free[i];
  });
  if (behind.length < ids.length) for (const id of behind) places[id] = free[free.length - behind.length];
  return places;
}

/** The other way round, to edit a recorded game: which of its places the points don't explain, so were picked by hand. */
export function pickedPlaces(ids, points, places, low = false, aside = {}) {
  const { last = [], along = {} } = aside;
  const inOrder = ids.filter((id) => places[id]).sort((a, b) => places[a] - places[b] || Number(a in along) - Number(b in along));
  const picked = Object.fromEntries(inOrder.filter((id) => points[id] == null && !last.includes(id) && !(id in along)).map((id) => [id, places[id]]));
  for (;;) {
    const now = placesFromPoints(ids, points, picked, low, aside);
    const off = inOrder.find((id) => now[id] !== places[id]);
    if (!off) return picked;
    picked[off] = places[off];
  }
}

/** The place itself, kept on each result as `points` (older data used it as the score). */
export function pointsForRank(rank) {
  return rank;
}

export function ordinal(n) {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  return n + ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
}

/**
 * Check a set of finishing places. Returns '' when they add up, otherwise a reason.
 * A player's place must be 1 + the number of players who finished ahead of them.
 * @param {{playerId: string, rank: number}[]} entries
 */
export function placesProblem(entries, nameOf = (id) => id) {
  for (const { playerId, rank } of entries) {
    const ahead = entries.filter((e) => e.rank < rank).length;
    if (rank !== ahead + 1) {
      const who = `${nameOf(playerId)} is marked ${ordinal(rank)}`;
      return ahead === 0
        ? `${who}, but nobody finished ahead of them, so that’s 1st.`
        : `${who}, but ${ahead} ${ahead === 1 ? 'player' : 'players'} finished ahead, so that’s ${ordinal(ahead + 1)}.`;
    }
  }
  return '';
}

/** [{playerId, rank}] → results with points, best first. */
export function resultsFromPlaces(entries) {
  return entries
    .map(({ playerId, rank }) => ({ playerId, rank, points: pointsForRank(rank) }))
    .sort((a, b) => a.rank - b.rank);
}

/** Oldest first. Games on the same date keep the order they were recorded in. */
export function sortGames(games) {
  return [...games].sort((a, b) => a.date.localeCompare(b.date));
}

// Lower average first; then countback: more 1st places, then more 2nd places, ...; then more games played.
/**
 * The ways a leaderboard can rank its players. Each puts its own number first; level on that, the better average place
 * goes ahead (then most wins, most 2nd places…, as `compareRows` does).
 *   avg      lowest average place on the 1–4 scale (as always)
 *   wins     most games won
 *   winrate  highest share of their games won (level: more wins)
 *   beaten   a point for every player finished ahead of, in every game
 *   points   3 for a win, 2 for 2nd, 1 for 3rd (winner-only games: 3 for each winner)
 */
export const RANKINGS = ['avg', 'wins', 'winrate', 'beaten', 'points'];
const PLACE_POINTS = [0, 3, 2, 1];
const FIRST = {
  avg: () => 0,
  wins: (a, b) => b.wins - a.wins,
  winrate: (a, b) => b.wins * a.played - a.wins * b.played || b.wins - a.wins,
  beaten: (a, b) => b.beaten - a.beaten,
  points: (a, b) => b.points - a.points,
};
const compareBy = (ranking) => (a, b) => (FIRST[ranking] ?? FIRST.avg)(a, b) || compareRows(a, b);

function compareRows(a, b) {
  if (Math.abs(a.avg - b.avg) > 1e-9) return a.avg - b.avg;
  const n = Math.max(a.placeCounts.length, b.placeCounts.length);
  for (let rank = 1; rank < n; rank++) {
    const diff = (b.placeCounts[rank] ?? 0) - (a.placeCounts[rank] ?? 0);
    if (diff) return diff;
  }
  return b.played - a.played;
}

/**
 * Leader table for a set of games. Only players who appear in the games are listed; with `only` (a Set of ids), only
 * those are ranked. Everyone's results still count as they were: someone left off doesn't change anyone else's score.
 * `ranking`: one of RANKINGS (average place unless said).
 */
export function computeStandings(games, players, only = null, ranking = 'avg') {
  const byId = new Map(players.map((p) => [p.id, p]));
  const rows = new Map();

  for (const game of sortGames(games)) {
    for (const r of game.results) {
      if (!rows.has(r.playerId)) {
        rows.set(r.playerId, {
          playerId: r.playerId,
          name: byId.get(r.playerId)?.name ?? 'Unknown player',
          total: 0, // sum of the 1–4 scaled places
          played: 0,
          beaten: 0, // players finished ahead of
          points: 0, // 3 for a win, 2 for 2nd, 1 for 3rd
          placeCounts: [],
          finishes: [],
          marks: [], // how each game went: 'win', 'last' (or didn't win, in a winner-only game), or 'mid'
        });
      }
      const row = rows.get(r.playerId);
      row.total += resultScore(game, r);
      row.played += 1;
      row.beaten += game.results.filter((x) => x.rank > r.rank).length;
      row.points += game.winnerOnly ? (r.rank === 1 ? PLACE_POINTS[1] : 0) : (PLACE_POINTS[r.rank] ?? 0);
      const unranked = game.winnerOnly && r.rank > 1; // "didn't win": no place to count back on
      if (!unranked) row.placeCounts[r.rank] = (row.placeCounts[r.rank] ?? 0) + 1;
      row.finishes.push(unranked ? 0 : r.rank); // 0 shows as "–" in the last-5 badges
      const worst = Math.max(...game.results.map((x) => x.rank));
      row.marks.push(r.rank === 1 ? 'win' : unranked || r.rank === worst ? 'last' : 'mid');
    }
  }

  const list = [...rows.values()].filter((row) => !only || only.has(row.playerId)).map((row) => ({
    ...row,
    wins: row.placeCounts[1] ?? 0,
    avg: row.total / row.played,
    form: row.finishes.slice(-5),
    trend: row.marks.slice(-5),
  }));
  const compare = compareBy(ranking);
  list.sort((a, b) => compare(a, b) || a.name.localeCompare(b.name));
  list.forEach((row, i) => {
    row.position = i > 0 && compare(list[i - 1], row) === 0 ? list[i - 1].position : i + 1;
  });
  return list;
}

/**
 * Standings plus how each player moved since the previous game.
 * movement: positive = climbed, negative = dropped, 0 = same, 'new' = first game, null = n/a.
 */
export function standingsWithMovement(games, players, only = null, ranking = 'avg') {
  const sorted = sortGames(games);
  const now = computeStandings(sorted, players, only, ranking);
  if (sorted.length < 2) return now.map((row) => ({ ...row, movement: null }));

  const before = computeStandings(sorted.slice(0, -1), players, only, ranking);
  const previous = new Map(before.map((row) => [row.playerId, row.position]));
  return now.map((row) => ({
    ...row,
    movement: previous.has(row.playerId) ? previous.get(row.playerId) - row.position : 'new',
  }));
}
