# Tests

Three groups, from fast to slow. Each test says in its name what it checks.

| Folder | What | Needs |
|---|---|---|
| `db/` | The database: the import and the round trip back, who may read and change what, saving (versions, conflicts, all-or-nothing, the change log), invites, whose pictures are whose, backups and restores, the test-only guard. The real SQL from `supabase/migrations` runs in a real Postgres inside Node ([PGlite](https://pglite.dev)), with a stand-in for what Supabase adds (its roles, logins and `auth.uid()`). | Nothing else |
| `site/` | The site in a real browser at phone size, served from this folder: every page in local test mode (`local.test.mjs`), and in database mode (`?db=test`, answered by the same local database), split by topic so the files run side by side (below). Nothing reaches the internet, except for the site's fonts, once a day. | Chromium for Playwright |
| `live/` | Against the real test project (bbbgbb-test): live updates between two players, and an invite claimed by a new login. Run by hand. | The internet; the test project set up as below |

What each `site/db-…` file is about. Add a test to the one it fits, next to what it's closest to:

| File | What |
|---|---|
| `db-access` | Visitors, signing in and out, invites, starting as a player, finding friends, Player view |
| `db-profile` | Your page and friends' pages: tournaments, friends, players you added, My games history, + New, back links |
| `db-my-library` | Your library and your friends': favorites, adding a game and taking one off, sharing a box, suggesting a game |
| `db-library` | The library's cards, a family's page, a game's expansions on its page |
| `db-own-expansions` | An expansion you have by itself: its own page, sharing it, Game night |
| `db-stats` | My statistics, and a game's own page |
| `db-game-page` | The page to add or edit a game: its address, going back, leaving with something typed |
| `db-expansions` | A game's expansions in that form: what each adds, their order and types |
| `db-restrictions` | The lists in that form, with what expansions bring to them; excludes and requires |
| `db-pictures` | Finding, uploading and removing pictures, how they're shown, a game's colour |
| `db-votes` | Editing a game several people have: each copy's own notes, votes, objecting, the admin settling |
| `db-games` | Recording a game: saving, editing, conflicts, who may change what, co-op games and missions |
| `db-setup` | Recording: factions, maps, decks, what each player picks, the turn order |
| `db-points` | Points and the places that follow, points needed to win, a game's edit history |
| `db-teams` | Teams, and roles that go with one; winners and losers; games nobody won |
| `db-ways`, `db-ways-rules` | Other ways to win (dominance, a coalition); who can go for one, and a team's own |
| `db-tournaments`, `db-leagues` | Tournament pages, ranking, finishing, the summary, Game night; leagues and seasons |
| `db-merging` | Merging two players |

The test data is [`fixtures/sample.json`](fixtures/sample.json): six made-up players (Ada is the admin, Ben a plain member) and games that cover co-owned copies, factions and setup choices, a co-op mission campaign, winner-only, pairs, a card game, a solo game and a finished tournament.

## Running

Once, to install the tools (PGlite, Playwright and its Chromium):

```sh
cd tests
npm run setup
```

Then:

```sh
npm test            # db/ and site/, eight files at a time (about 35 seconds)
npm run test:db     # just the database (about 8 seconds)
npm run test:site   # just the browser tests
npm run test:live   # the real test project
node --test --test-force-exit site/db-games.test.mjs        # one file (2 to 15 seconds)
npm test -- --test-name-pattern="merging"                  # tests whose name matches
```

Run them before pushing a change to the SQL, `js/dbshape.js`, `js/db.js` or how the site saves.

## The live tests

They sign in with throwaway (anonymous) logins and take over the test players named at the top of [`live/live.test.mjs`](live/live.test.mjs) with `test_claim`, record and delete a game, make and use an invite, and afterwards unlink every test login, so the project is left as it was. They never touch the player whose login is the real person's (`NEVER`). The test project needs:

- the migrations and its test data (see docs/ARCHITECTURE.md),
- [`supabase/test-only/test_claim.sql`](../supabase/test-only/test_claim.sql),
- **Authentication → Sign In / Providers → Allow anonymous sign-ins** on.

If the test project's data changes, update the player, tournament and game names at the top of the file.

## Why it's quick

- **Eight files run side by side** (one process each, `--test-concurrency=8`; more at once only makes each of them slower), and **`--test-force-exit`** ends a file as soon as its tests are done: a process with a database otherwise lingers about 10 seconds before it exits.
- **A database per test is a copy.** The first `createDatabase()` of each kind runs every migration and the import, and the result is kept: later ones are copies of it (about 0.07 s instead of 1 s), in every file and the next runs.
- **What's kept** is in the computer's temporary folder (`bbbgbb-tests`, see [`helpers/cache.mjs`](helpers/cache.mjs)): that database, made again as soon as the SQL, the test data or the import changes, and the site's fonts. Both are made again once a day, and throwing the folder away does no harm.
- **No fixed waits.** `go()` waits for the page to be drawn, `recordGame()` for the save, `page.reload()` for everything that's loaded. After a click that saves something, `await settled(page)` waits until nothing is being asked of the database any more; for something that appears later than that (a picture, a search), wait for it (`waitForSelector`, `waitForFunction`). A fixed wait is either too long, every time, or too short on a busy computer.
- **The slowest file sets the pace:** a test belongs in the file about its topic, and a file that takes much longer than the others is split.
- **One test, one thing nobody else checks.** Before adding one, look for a test that is already at that page with that data: a few lines there cost much less than a new page and a new database.

## Adding a test

- Database: `createDatabase()` from [`helpers/database.mjs`](helpers/database.mjs) gives a fresh database with the test data. `db.login()` makes a login, `db.link(login, 'Ada')` links it to a player, `db.as(login, sql)` runs SQL as them (`null` = a visitor), `db.loadAll` and `db.applyChanges` do what the site does.
- Site: `startServer()`, `launch()` and `openPage(browser, url, { db, login })` from [`helpers/site.mjs`](helpers/site.mjs). With `db`, the page runs on that database; with `login: { id, email }`, it's signed in as them. `page.errors` collects anything the page logs as an error; tests check it's empty. The `site/db-*.test.mjs` files share their setup through [`helpers/site-db.mjs`](helpers/site-db.mjs): a fresh database with Ada (admin) and Ben (member) signed up for each test, and `as(login, path)` for a page. For what several files do there are [`helpers/expansions.mjs`](helpers/expansions.mjs) (a game with expansions, its form), [`helpers/recording.mjs`](helpers/recording.mjs) (how a game ended) and [`helpers/ways.mjs`](helpers/ways.mjs) (ways to win).
- A new migration in `supabase/migrations` is picked up automatically.
