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
 */
export function computeStandings(games, players, only = null) {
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
          placeCounts: [],
          finishes: [],
        });
      }
      const row = rows.get(r.playerId);
      row.total += resultScore(game, r);
      row.played += 1;
      const unranked = game.winnerOnly && r.rank > 1; // "didn't win": no place to count back on
      if (!unranked) row.placeCounts[r.rank] = (row.placeCounts[r.rank] ?? 0) + 1;
      row.finishes.push(unranked ? 0 : r.rank); // 0 shows as "–" in the last-5 badges
    }
  }

  const list = [...rows.values()].filter((row) => !only || only.has(row.playerId)).map((row) => ({
    ...row,
    wins: row.placeCounts[1] ?? 0,
    avg: row.total / row.played,
    form: row.finishes.slice(-5),
  }));
  list.sort((a, b) => compareRows(a, b) || a.name.localeCompare(b.name));
  list.forEach((row, i) => {
    row.position = i > 0 && compareRows(list[i - 1], row) === 0 ? list[i - 1].position : i + 1;
  });
  return list;
}

/**
 * Standings plus how each player moved since the previous game.
 * movement: positive = climbed, negative = dropped, 0 = same, 'new' = first game, null = n/a.
 */
export function standingsWithMovement(games, players, only = null) {
  const sorted = sortGames(games);
  const now = computeStandings(sorted, players, only);
  if (sorted.length < 2) return now.map((row) => ({ ...row, movement: null }));

  const before = computeStandings(sorted.slice(0, -1), players, only);
  const previous = new Map(before.map((row) => [row.playerId, row.position]));
  return now.map((row) => ({
    ...row,
    movement: previous.has(row.playerId) ? previous.get(row.playerId) - row.position : 'new',
  }));
}
