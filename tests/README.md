# Tests

Three groups, from fast to slow. Each test says in its name what it checks.

| Folder | What | Needs |
|---|---|---|
| `db/` | The database: the import and the round trip back, who may read and change what, saving (versions, conflicts, all-or-nothing, the change log), invites, whose pictures are whose, backups and restores, the test-only guard. The real SQL from `supabase/migrations` runs in a real Postgres inside Node ([PGlite](https://pglite.dev)), with a stand-in for what Supabase adds (its roles, logins and `auth.uid()`). | Nothing else |
| `site/` | The site in a real browser at phone size, served from this folder: every page in local test mode (`local.test.mjs`), and in database mode (`?db=test`, answered by the same local database), split by topic so the files run side by side: `db-access` (visitors, signing in and out, invites, starting as a player, finding friends, Player view), `db-profile` (your page, friends' pages, libraries, favorites, your lists), `db-stats` (My statistics, a game's own page, My stats from your library), `db-library` (the library's cards, a family's page, its expansions), `db-own-expansions` (an expansion you have by itself: its own page, sharing it, game night), `db-votes` (editing a game several people have: each copy's own notes, votes on what's shared, objecting, the admin settling), `db-points` (points and the places that follow, teams, games nobody won), `db-ways` (other ways to win: dominance, a coalition), `db-game-page` (the page to add or edit a game: its address, going back, leaving with something typed), `db-games` (recording, editing, conflicts, tournament pages, finishing, Game night, scenario groups) and `db-merging`. Nothing reaches the internet. | Chromium for Playwright |
| `live/` | Against the real test project (bbbgbb-test): live updates between two players, and an invite claimed by a new login. Run by hand. | The internet; the test project set up as below |

The test data is [`fixtures/sample.json`](fixtures/sample.json): six made-up players (Ada is the admin, Ben a plain member) and games that cover co-owned copies, factions and setup choices, a co-op mission campaign, winner-only, pairs, a card game, a solo game and a finished tournament.

## Running

Once, to install the tools (PGlite, Playwright and its Chromium):

```sh
cd tests
npm run setup
```

Then:

```sh
npm test            # db/ and site/, every file side by side (about 20 seconds)
npm run test:db     # just the database (about 5 seconds)
npm run test:site   # just the browser tests
npm run test:live   # the real test project
node --test --test-force-exit site/db-games.test.mjs        # one file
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

- **Every file runs side by side** (one process each), and **`--test-force-exit`** ends a file as soon as its tests are done: a process with a database otherwise lingers about 10 seconds before it exits.
- **A database per test is a copy.** The first `createDatabase()` of each kind in a file runs every migration and the import, then keeps a snapshot; later ones are copies of it (about 0.07 s instead of 0.45 s).
- **No fixed waits in the helpers:** `go()` waits for the page to be drawn, `recordGame()` for the save. Prefer waiting for something to appear (`waitForSelector`, `waitForFunction`) over `waitForTimeout` in new tests.
- Keep the site files about the same size (and add a new one for a new topic), since the slowest file sets the pace.

## Adding a test

- Database: `createDatabase()` from [`helpers/database.mjs`](helpers/database.mjs) gives a fresh database with the test data. `db.login()` makes a login, `db.link(login, 'Ada')` links it to a player, `db.as(login, sql)` runs SQL as them (`null` = a visitor), `db.loadAll` and `db.applyChanges` do what the site does.
- Site: `startServer()`, `launch()` and `openPage(browser, url, { db, login })` from [`helpers/site.mjs`](helpers/site.mjs). With `db`, the page runs on that database; with `login: { id, email }`, it's signed in as them. `page.errors` collects anything the page logs as an error; tests check it's empty. The `site/db-*.test.mjs` files share their setup through [`helpers/site-db.mjs`](helpers/site-db.mjs): a fresh database with Ada (admin) and Ben (member) signed up for each test, and `as(login, path)` for a page.
- A new migration in `supabase/migrations` is picked up automatically.
