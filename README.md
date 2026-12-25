# BBBGBB: Big Boy BoardGame Battle Bonanza

Scores, standings and the game library for our board game nights, with friends or family.

## Tournaments and seasons

- Every game counts for one or more **tournaments**. Each has its own players and its own leaderboard.
- A tournament is short: a game night, a weekend, a Christmas. A **season** is a tournament that runs for months.
- Start them, pick who's in and finish them on the **Tournaments** tab. **+ New tournament** on the home page takes you straight to the start form. You can add or remove players at any time.
- A game counts for the tournaments it's ticked for, and you can only place players who are in all of them. So a family game never touches the friends' season, while a friends' game night can count for both the game night and the season.
- Tap the **BBBGBB banner** at the top for the home page: the leaderboard of one tournament at a time. Pick the tournament or season to show from the **Showing** menu: running ones first, then finished ones. History has the same menu.
- Made a mistake? On **History**, the scorekeeper can **Edit** a game (date, game, places, who sat out, what it counts for, roles, setup, notes) or **Delete** it, even after its tournament has finished.
- **Finish** a tournament to crown the winner. After that, new games stop counting for it.

## Scoring

- Not everyone has to play every game. In **Record game**, mark anyone who didn't play as **Sat out**. The place buttons only go up to the number of players who played, and never past the game's maximum (Azul: 4).
- Every game is scored from **1 (won) to 4 (last)**, however many played, with the places in between spread evenly. So 2nd of 8 scores 1.43 and 7th of 8 scores 3.57, and a bad night in a big game doesn't count more than in a small one.
- Tied players share a place and the next place is skipped (1st, 2nd, 2nd, 4th).
- **Team games** (tick **Played in teams** on the game, 2 players per team for pairs): put everyone in a team (A, B, C…) and place the teams. Teammates share their team's place, and the 1–4 scale is spread over the number of teams: with 3 pairs, the winners score 1, the second pair 2.5 and the last pair 4.
- **Winner-only games** (tick **Winner only** on the game): tap who won. Everyone else who played "didn't win" and shares the remaining places evenly, so they score the average of 2nd to last: 3.00 with 4 players, 2.80 with 6, 4.00 with 2. It works with teams too, where one team wins.
- **Scenario-driven games** (open **Scenarios** on the game, for example *Mission*, 66): in Record game, tap the scenarios played this session in the number grid, in any combination (2, 5, 6, 7, 9). The next one not done yet is pre-picked. In a co-op game like Bomb Busters they're simply **completed**, with no won/lost to pick, and History says "Completed missions 2, 5–7 & 9". The library card shows progress and every number: done, ticked off by hand, tried, or not played. Tap a number there to tick off ones finished before recording here.
- **Groups:** scenario progress is kept per group of players. The people ticked as playing a session are its group, so the same people carry on where they left off, and a new combination starts fresh. In Record game you can give the group a name (e.g. *Family*). If someone is missing or joins, use the **Group** menu to count the session for an existing group. The library card shows each group's progress, by name or by its players.
- **Cooperative games** (tick **Cooperative** on the game in the Library) are recorded as a team result: **Won together** or **Lost**, plus an optional team score. They never count for the leaderboard averages. The home page shows the tournament's co-op record under the table, and the library card shows the group's win rate.
- **Solo games:** a game with **Min players** 1 can be recorded with one player: mark everyone else as **Sat out**, then pick **Won** or **Lost** against the game, plus an optional score. Like co-op games, solo games never count for the leaderboard. History says "Won solo · score 42", and the library card has a **Solo record** per player with their best score.
- Optional: switch on **Turn order** in Record game and drag the players' cards into the order they played (arrow keys work too). History shows it as a small number on each place badge, and each library game gets a **By turn order** table, so you can see whether going first helps.
- **Lowest average wins.** There's no minimum number of games.
- Level on average? Most wins goes ahead, then most 2nd places, and so on, then whoever played more games.

## Library

The **Library** has two halves: **Board games**, with who owns them, and **Card games**, played with ordinary decks of cards, so nobody owns them. A card game records the number of decks it needs, whether it uses jokers, the player count, play time and notes. To turn an existing game into a card game, open **Edit** and switch it to **Card game**. In **Record game**, the game menu lists board games and card games separately.

**Copies:** two owners normally means two copies. When people share one copy, a couple say, tick them both as owners, then under **Copies** set one to **Shares with** the other. The card then says "Co-owned by Ida & Ken-Jøran" rather than "2 copies: Inger · Ernesto", and their avatars sit together. A game can have both, e.g. "2 copies: Ida & Ken-Jøran · Emil".

**Game families and standalone expansions:** some standalone expansions are really their own game, with their own rules and player counts, like **Al Cabohne** and **Ladybohn** from the Bohnanza series. Add each as its own game and give them the same **Game family** (*Bohnanza*). Each keeps its own standings, the card shows a "Bohnanza family" chip, and tapping it, or searching "Bohnanza", shows the whole family. If you get the base game later, give it the family too.

Others are the same game on a new map, like the Ticket to Ride standalones (Europe, Nordic Countries…). You'd still say "we played Ticket to Ride", and results compare. Keep those as one game and add the map under **Game setup** (*Map: USA, Europe…*), chosen each time you record. Add-ons that need the base game go under **Expansions owned**. Rule of thumb: if the rules or player count change, it's its own game in a family. If only the board or map changes, it's a setup choice.

## Players

The scorekeeper adds, renames and removes players on the **Players** page. Each player's card shows the tournaments they play in and the games they own, and both can be changed there. Removing a player who has recorded games also deletes those games. Each change is a commit, so it can be undone from the git history.

## Run it locally

The site is plain HTML, CSS and JavaScript with no build step. It needs a local web server (opening `index.html` straight from disk won't load the data):

```sh
python3 serve.py
```

Then open <http://localhost:8123>. `serve.py` is a plain Python web server that tells the browser to check for newer files on every load, so you never see an old stylesheet mixed with new code after a change. `python3 -m http.server 8123` works too, but then do a hard reload (Cmd+Shift+R) after each change.

If `data/local-test.json` exists, local test mode starts from that file instead of the real scores, and **Reset test data** goes back to it. Git ignores it, so it never reaches GitHub. Delete it to test with the real data again.

To try things out on another test copy of the data, put a backup file in the site folder and open `http://localhost:8123/?test=that-file.json`. It becomes this browser's test data. **Players → Backups → Reset test data** goes back to the real file. This only works on localhost when you're not signed in, so it can never change the scores on GitHub.

To run the site on the shared database instead, add `?db=test` (the test copy) or `?db=live` to the address, e.g. <http://localhost:8123/?db=test>. The tab remembers it; `?db=off` goes back. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Where the data lives

> **Moving to a shared database.** The data is moving from this file to a hosted database (Supabase), so several people can record and players can claim their history. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Until that switch, everything below still applies.

All data is in [`data/bbbgbb.json`](data/bbbgbb.json): players, tournaments (seasons included), the game library and every recorded game. Older files with a fixed crew and seasons are converted automatically when they load. When adding a game, **Find a picture** searches Wikipedia (box art) and Openverse (openly licensed photos) by the game's name; you can also take a photo, upload one, or paste a copied picture. Pictures are shrunk to about 20 KB and stored inside the data file.

Who can change it:

| Who | How the site behaves |
|---|---|
| **Scorekeeper** (signed in with a GitHub key) | Reads the file from GitHub and saves every change as a commit. GitHub Pages shows it to everyone about a minute later. |
| **Visitors** | Read-only. No record, edit or delete buttons. |
| **Local testing** (`localhost`, not signed in) | Changes are saved in that browser only, so you can try things out safely. |

### Scorekeeper setup (once per device)

1. Create a fine-grained personal access token at <https://github.com/settings/personal-access-tokens/new>:
   - **Repository access:** only this repository.
   - **Permissions:** Repository permissions → **Contents: Read and write**.
2. On the site, open **Players → Scorekeeper sign-in** and paste the token.

The token is stored only in that browser. If a device is lost, delete the token on GitHub and it stops working.

On a phone, add the site to your home screen first (Safari: Share → *Add to Home Screen*; Chrome: ⋮ → *Add to Home screen*), then sign in from the home-screen app. On iPhone this also keeps the sign-in from being wiped after a week of not visiting.

## Project layout

```
index.html          page shell, header, nav, add-game dialog
css/style.css       all styling; theme colours and fonts are variables at the top
js/app.js           views: leaderboard, record game, history, tournaments, library, players
js/scoring.js       scoring rules and leaderboard calculations
js/store.js         loading and saving: GitHub API, local test mode, backups
js/pictures.js      picture search for library games (Wikipedia, Openverse)
data/bbbgbb.json    all the data
manifest.webmanifest, icons/   home-screen app icon
serve.py            local test server that never serves stale files
```

## Publishing to GitHub Pages (later)

Settings → Pages → *Deploy from a branch* → `main` / `(root)`.
