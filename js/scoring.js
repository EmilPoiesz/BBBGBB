// Scoring rules for BBBGBB.
//
//   The crew is a fixed group of four, and a game is only recorded when all four played.
//   Finishing place = points: 1st → 1 pt, 2nd → 2, 3rd → 3, 4th → 4.
//   Fewest total points at the end of a season wins.
//   Tied players share a place and the next place is skipped (1st, 2nd, 2nd, 4th).
//   Level on points? Most wins goes ahead, then most 2nd places, and so on.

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

// Fewer points first; then countback: more 1st places, then more 2nd places, ...
function compareRows(a, b) {
  if (a.points !== b.points) return a.points - b.points;
  const n = Math.max(a.placeCounts.length, b.placeCounts.length);
  for (let rank = 1; rank < n; rank++) {
    const diff = (b.placeCounts[rank] ?? 0) - (a.placeCounts[rank] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

/** Leader table for a set of games. Only players who appear in the games are listed. */
export function computeStandings(games, players) {
  const byId = new Map(players.map((p) => [p.id, p]));
  const rows = new Map();

  for (const game of sortGames(games)) {
    for (const r of game.results) {
      if (!rows.has(r.playerId)) {
        rows.set(r.playerId, {
          playerId: r.playerId,
          name: byId.get(r.playerId)?.name ?? 'Unknown player',
          points: 0,
          played: 0,
          placeCounts: [],
          finishes: [],
        });
      }
      const row = rows.get(r.playerId);
      row.points += r.points;
      row.played += 1;
      row.placeCounts[r.rank] = (row.placeCounts[r.rank] ?? 0) + 1;
      row.finishes.push(r.rank);
    }
  }

  const list = [...rows.values()].map((row) => ({
    ...row,
    wins: row.placeCounts[1] ?? 0,
    avg: row.points / row.played,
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
export function standingsWithMovement(games, players) {
  const sorted = sortGames(games);
  const now = computeStandings(sorted, players);
  if (sorted.length < 2) return now.map((row) => ({ ...row, movement: null }));

  const before = computeStandings(sorted.slice(0, -1), players);
  const previous = new Map(before.map((row) => [row.playerId, row.position]));
  return now.map((row) => ({
    ...row,
    movement: previous.has(row.playerId) ? previous.get(row.playerId) - row.position : 'new',
  }));
}
