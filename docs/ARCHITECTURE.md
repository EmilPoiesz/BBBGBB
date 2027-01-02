# BBBGBB architecture: moving to a shared database

BBBGBB started as one scorekeeper's site: every change was a commit to `data/bbbgbb.json` made with a GitHub token. This document describes where it's going: several people recording games, players who need no login but can claim their history later, and personal game libraries the group can see when choosing what to play.

## Goals

- **Several recorders.** Anyone in a group can record a game on their phone, at the same time as others, without overwriting each other.
- **Players without logins.** Anyone who records can add a player (Grandma) and record games with them. Nobody needs an account to play.
- **Claiming.** Later, a person can claim their player: the name, every recorded game and the games they own all come with it.
- **Shared libraries.** Each person edits their own library, and everyone they play with can see it, so a group can decide what to play and who brings it.
- **Same workflow for the code.** The site still lives in this repo and deploys from GitHub Pages on every push. Database changes are SQL files in the repo, pushed together with the code that needs them.

## Overview

```
 GitHub repo ──push──▶ GitHub Pages ──serves──▶  the site (index.html, js/, css/)
   │                                               │
   │ supabase/migrations/*.sql                     │ reads and writes over HTTPS,
   │ (applied to the database)                     │ with a public key + the user's login
   ▼                                               ▼
 Supabase project ─────────────────────────────────┘
   Postgres tables + row-level security (who may read or change what)
   Auth (email link or Google sign-in)
```

- **The site** stays static: no server code of our own. It talks to Supabase straight from the browser.
- **Supabase** is hosted Postgres with sign-in and an HTTP API. Every table has row-level security, so the database itself enforces who may read or change each row. The browser only ever holds the public (publishable) key from [`js/config.js`](../js/config.js), which is safe to publish.
- **Two projects:** `bbbgbb` holds the real data; `bbbgbb-test` holds test data. Testing never touches the real project.

## Data model

The tables are in [`supabase/migrations/20261225000001_step1_schema.sql`](../supabase/migrations/20261225000001_step1_schema.sql). The ids are the same text ids the site already uses (`p-…`, `g-…`, `t-…`, `r-…`), so links and app logic don't change.

| Table | Holds |
|---|---|
| `people` | Everyone who plays. `account_id` is empty until the person claims their player. |
| `groups` | A crew that plays together (friends, family). Groups decide who may record and see what. |
| `memberships` | Who is in which group, as `admin` or `member`. |
| `tournaments`, `roster` | Tournaments and leagues inside a group, each with its own players. A league's seasons are tournaments too (`kind` 'season', `league_id` their league), with the league's players and no roster of their own; games count for a season, never for the league itself. |
| `games` | What a game is and how it's scored: player counts, family, co-op, teams (`sides`: their names where they're always the same, two to ten of them, [migration](../supabase/migrations/20261231000030_team_names.sql); `team_size`: any number says it's played in teams, and how many teams is said when it's recorded), winner-only, whether everyone can lose, whether it has no turn order (`no_turns`: from before that showed when a game was recorded; it stays as it was), whether it scores points (`scores_points`: true, or null when nobody said so, so saying so only fills in what's missing) and the lowest win, scenarios, roles, setup choices, and its expansions with what each adds (`boxes`). The same for everyone who has it. (`expansions`, and `notes` and colour for a board game, are left from before copies had their own; `image`, `image_credit` and `pictures` from before pictures did, and stay empty.) |
| `copies`, `copy_owners` | Physical copies, of a game or of one of its expansions (`box`), each with its own owners, notes and colour. One copy with two owners is co-owned (a couple); two copies are two boxes. |
| `copy_pictures` | Your own pictures, on your copy: seen only by who owns that copy ("Pictures", below). |
| `scenario_groups` | Scenario progress groups, e.g. "Orreveien crew" in Bomb Busters. |
| `plays`, `play_tournaments`, `results` | Recorded games (called "games" in the site's data file), which tournaments they count for, and who played and how. In `results`, `rank` is the place and `score` the points someone scored (`points` is the place again, kept from before); `team` is a letter, or the team's name in a game where they're always the same. `aim` is what someone played for instead of points ("Ways to win", below); `plays.won_by` says in someone's own words how a game was won when it wasn't on points, for a game that doesn't list its ways; `nobody_won` games have no places ([migration](../supabase/migrations/20261231000018_points_and_sides.sql)). |
| `favorites` | Games a player has hearted, shown on their games library. The people they play with can see them; only they change them ([favorites](../supabase/migrations/20261228000001_favorites.sql), [shared](../supabase/migrations/20261228000002_favorites_shared.sql)). |
| `game_changes`, `game_change_people` | Suggested changes to a game several people have, and who was asked, what they said and who still has to read how it ended ("Changing a game several people have", below). |

Three ideas carry the design:

1. **A person is not an account.** Results and copies point at the person, never at a login. Claiming a player just links a login to it; nothing is copied or moved.
2. **Groups are the permission boundary.** Tournaments, recorded games and memberships belong to a group. "Friends" are simply the people you share a group with.
3. **A game is not a copy.** The game holds the shared facts; copies say who owns it, and hold what's personal about it. A person's library is the copies they own.

### How the site uses the tables

The site's views and scoring work on one in-memory document, the same shape as `data/bbbgbb.json` (version 2). [`js/dbshape.js`](../js/dbshape.js) converts between that document and the table rows, both ways:

- `rowsFromDocument(doc)` splits a document into rows (used by the import).
- `documentFromRows(rows)` builds the document from rows (used by the site from step 2).

So moving to the database mostly changes [`js/store.js`](../js/store.js) (where data is loaded and saved), not the views. Fields the mapping doesn't know are kept in an `extra` column rather than lost. A round trip (document → rows → document) gives back the same document; this was checked on the real data and the test data.

## Who may do what

These rules are row-level security policies in the schema, so they hold whatever the site does.

| | Visitor (not signed in) | Member | Group admin |
|---|---|---|---|
| See players, tournaments, results | No, nothing at all | Only who they play with (below) | Everyone in the group |
| See who owns which games | No | Yes, for the people they see | Yes |
| Record a game | No | Yes, in their groups | Yes |
| Change or delete a recorded game | No | The ones they recorded, and the ones that count only for tournaments and seasons they started | Any in the group |
| Add a player, add them to the group | No | Yes | Yes |
| Remove a player who hasn't joined (in recorded games: they stay there by name) | No | The ones they added | Any in the group |
| Take someone off their own lists (Remove friend) | No | Yes, for themselves | Same |
| Rename a player, edit their library | No | Themselves, and unclaimed players in their groups | Same |
| Put someone on a copy (a shared box) | No | Into a copy of theirs (or of a player they look after): players they look after straight away; someone who has joined says yes to a request first, and then only they take themselves off ([migration](../supabase/migrations/20261231000015_suggest_and_coown.sql)) | Same |
| Suggest a game for someone's library | No | Anyone they play with who has joined; they add it (or change it first), or say no | Same |
| Edit a copy's notes and colour, and say which expansions someone has | No | Their own copies, and those of players they look after | Same |
| Fill in a missing detail of a game | No | If they have a copy, or look after an unclaimed owner | Any game |
| Change a detail that's already there | No | When nobody else has the game (or knows the card game); otherwise by a vote of those who have it, or for a card game as their own version (below) | Same. The admin of the first group, the one everybody joins, can settle a vote someone said no to, and while testing changes any board game they can see without one (below) |
| Delete a game | No | When nobody else has it | Same |
| Finish a tournament (crown its winner) or reopen it | No | The ones they started | Any in the group |
| End a league's season and start the next, reopen one ended too soon | No | In the leagues they started | Any in the group |
| Change a tournament's or league's players, its name or how it's ranked | No | The ones they started | Any in the group |
| Delete a tournament, a league, or one of a league's seasons | No | The ones they started | Any in the group |
| Change roles, remove members | No | No | Yes |

Finishing is guarded in the database itself ([migration](../supabase/migrations/20261231000004_tournament_finish.sql)): a trigger refuses changing a tournament between running and finished unless you started it or run its group; the tournaments from before count as started by the group's admin. A league's seasons ([migration](../supabase/migrations/20261231000009_leagues.sql)) count as started by whoever started the league: only they (or an admin) can add one, end one or delete one; what kind a tournament is and which league a season is in never change. A league's players and name are theirs too ([migration](../supabase/migrations/20261231000010_league_players.sql)), and so are a tournament's ([migration](../supabase/migrations/20261231000011_tournament_players.sql)); merging players still moves a merged player into their tournaments and leagues. Whoever started a tournament or league may delete it, and change or delete a recorded game that counts only for what they started ([migration](../supabase/migrations/20261231000012_delete_what_you_started.sql)); a game that also counts for someone else's tournament stays with whoever recorded it, and deleting your tournament just stops it counting there. A player's `account_id` can never be set by an ordinary edit; claiming goes through an invite (step 3). Removing a player goes through `remove_player` ([migration](../supabase/migrations/20261231000013_remove_and_hide_players.sql)): someone in no recorded game is deleted; someone in games is marked `removed` (a result can't point to a player who no longer exists, and nobody's history should change), and leaves every tournament, copy and invite. Remove friend (`hide_person`) ends a friendship and adds a row to `hidden_people`, which only that player reads. Games recorded before the move count as recorded by the group's admin ([migration](../supabase/migrations/20261231000008_imported_plays.sql)), so they're the admin's to change, in Player view too.

### Who sees what

A signed-in player sees only the people they share games with ([migration](../supabase/migrations/20261229000001_who_you_play_with.sql)). Emil's family doesn't see his other friends, even though they're all in one group.

- **People:** themselves; everyone they've played a recorded game with or share a tournament with; the players they added; and who they own a copy of a game with.
- **Tournaments:** the ones they play in or started, and the seasons of those leagues. **Recorded games:** the ones they played in or recorded, and every game that counts for a tournament they see.
- **Games:** card games, the ones nobody owns, the ones they added, the ones someone they see owns, and the ones in recorded games they see. A copy shows only the owners they see.
- **Favorites and scenario progress:** for people and games they see.
- **A group's admin** sees everything in the group, to run it. Tapping their name on their page gives **Player view**: the site loads with `load_all_as_player()` ([migration](../supabase/migrations/20261231000001_player_view.sql)), which applies the same rules as if they weren't an admin, for that one request only, and the site hides admin buttons. Their rights don't change.
- **Visitors** see nothing: every page is the sign-in page. An invite link still greets the person it's for.
- **Lists** (your friends, and the pickers: Who played, a tournament's players, game night, a game's owners) are narrower than what you see: yourself, the players you added, and joined players you play with (a recorded game together, or a tournament you're both in). Someone else's player without a login still shows in the games and standings you share, but isn't in your lists; anyone already ticked in a picker stays. An admin in admin view lists everyone in the pickers; Friends on their page is their own, by the same rules as everyone's. Removed players are on no list, and nor is anyone you took off yours with Remove friend (until you're friends again). The players imported from the old data file count as added by the group's admin ([migration](../supabase/migrations/20261231000002_imported_players.sql)).

Each rule is worked out once per load (`app_private.visible_people()` and friends return the ids), so it stays quick as the scores grow. Looking after an unclaimed player (renaming them, their library) also needs being able to see them. Saving is unaffected: the site only sends changes to rows it loaded, so rows someone can't see are never touched.

## Several people at once

- **Separate rows.** Each recorded game is its own row, so two phones saving two games at the same moment simply add two rows. Today both would rewrite the one data file.
- **One save, one request.** The site keeps the rows it loaded. When something changes, `changesFor` in [`js/dbshape.js`](../js/dbshape.js) compares them with the rows of the changed document and sends only the difference to the database function `apply_changes` ([step 2 migration](../supabase/migrations/20261226000001_step2_saving.sql)). It applies all of the changes or none, as the signed-in user, so every rule holds. Then the site loads again (`load_all`), which also brings in what others saved.
- **Versions.** `games` and `plays` have a `version` that goes up on every change; a change to a recorded game's results or tournaments counts as a change to the game. A save says "only if it's still version 7"; if someone else saved first, nothing is saved, the site loads the latest and says so, and the change can be made again on top.
- **The same game again.** A short game is played several times in a row with the same people, so recording one just like the last is simply another game: nothing is asked. Only a save whose answer got lost (the phone dropped its connection just then) could count one game twice. So the form keeps the game's id from the first try: saving it again first loads the latest, and if the game got there after all it's updated rather than added.
- **Change log.** Every save adds a row to `changes`: who, when, the same summary the GitHub commits had ("Record Azul on 2026-12-26 …"), and each row before and after. Since it names people, only whoever made the change and the group's admins can read it. A recorded game's own edits are shown to everyone who can see that game, through `play_history` ([migration](../supabase/migrations/20261231000019_play_history.sql)): who (if you know them), when, and what changed, but not what notes said. The site asks for it when someone opens **Played** on a game; without the function it says when the game last changed. Later: undo.
- **Live updates.** Every save also adds a bare signal to `change_signals` (the group and who saved, no names), which is in Supabase Realtime's publication ([live updates](../supabase/migrations/20261227000002_live_updates.sql), [signals](../supabase/migrations/20261229000001_who_you_play_with.sql)). The site listens: when someone else saves, it loads the latest, and if anything it shows changed it says so ("Someone just saved a change"). Realtime applies the table's rules, so only members of the group hear about it. It waits while you're in the middle of something (a dialog, editing a recorded game, typing) and catches up as soon as you're done, so nothing moves under what you're changing. Anyone whose connection dropped gets the latest whenever the site comes back into view.

## Claiming a player (step 3)

1. On a player's card (Players), **Invite** makes a link: `…/BBBGBB/?invite=<code>`. Anyone who plays in a group with the player can make one, as long as the player has no login yet. It works once, for 14 days; a new invite cancels the old one. Send it however you like (**Send…** on phones opens the share sheet).
2. The link opens a page that greets the person ("Hi Ida! Emil invited you to BBBGBB…", with their games so far). They sign in with their email (code or link), and the page remembers the invite while they do.
3. **Yes, I'm Ida** links their login to the player. From then on they can rename themselves, edit their own library, and record games in their groups; others can see their library but no longer change it (the site greys out their name in a game's owners).
4. An admin can **Unlink login** on a player's card (the wrong person claimed, or a new email); the player keeps everything and can be invited again.

The database side is [the step 3 migration](../supabase/migrations/20261227000001_step3_invites.sql): `create_invite`, `invite_info` (what the page shows before sign-in), `claim_invite` and `unlink_player`. Invites keep only a fingerprint (sha256) of the code, so not even a copy of the database holds a usable link. A login can be one player only. Claims and unlinks go into the change log.

The site also hides buttons that the rules would refuse: Edit and Delete in History only for whoever recorded a game and admins, Edit on a player for themselves and players without a login, Remove and Unlink for admins, and a game's Edit for whoever looks after one of its owners (in someone else's library: Edit details when you have it too, else Suggest a change).

## Finding friends

Someone who signs in without an invite starts their own player (`start_player`: their name, a member of the group). To connect with people who have joined, they search them by name and ask to be friends ([migration](../supabase/migrations/20261231000003_friends.sql)).

- **Search** (`search_players`): joined players only (never anyone without a login), whose name contains what was typed, from 2 letters, at most 10; just name and colour, with how you stand (friends, asked, asks you). Nobody can list everyone.
- **Requests** (`request_friend`, `answer_friend`, `unfriend`): a request waits until the other accepts; asking someone who already asked you is a yes. `friendships` has no rules of its own: your own come through `load_all` (with the other's name, even before they accept), and only these functions change it.
- **Friends** see each other like people they play with (`visible_people` includes them): their library and favorites, and each other in the pickers, so they can record games together.
- A player without a login is still added the usual way (and invited later); a duplicate of someone who has joined is merged through an invite (below).

## Finding games

A game someone has already added doesn't need typing in again ([migration](../supabase/migrations/20261231000006_find_games.sql)). As a new game's name is typed (2 letters or more), `search_games` looks through every board game on the site, including ones added by people you don't play with, or has an expansion called that (`boxes`), and returns what each is (name, players, time, family, co-op, how many own it), at most 8, never who owns it or its notes. **I have it** (`own_game`) adds a copy of that same game, or of that expansion, for you, or for someone you look after, and opens its page in that library (you don't see a game's details, like its expansions, before it's in your library): one Azul for everyone, so results and Game night find it under one name. Card games aren't in it: everyone signed in has those already, so the site looks through them itself, and **I know it** is the same `own_game`.

## Requests about someone else's games

Your library is yours to change; for someone else's, you ask ([migration](../supabase/migrations/20261231000007_requests.sql)):

- **Ask to share** (`ask_share`): on a copy owned by someone who has joined (and you play with), not one you're on. On their page: "Ben asks to share your copy of Wingspan" with **Share it** / **No thanks**. Yes (`answer_request`) puts you on their copy and removes a copy of the same game that's only yours (the same box).
- **Suggest a change** is a vote now (see below). `suggest_change`, free text to each owner who has joined, is from before that: the site no longer sends it, but still shows what's waiting, with **Edit …** and **Done**.
- `requests` has no rules of its own: yours (both ways, with names) come through `load_all`; only these functions and `cancel_request` change it. Each request goes into the change log, so it reaches the other person's page live. It's in the nightly backup.

## Changing a game several people have

Everyone who has Azul has a copy of the same `games` row, so what's changed there changes for everyone. Since [the votes migration](../supabase/migrations/20261231000017_game_votes.sql) what's personal is on the copy, and what's shared is nobody's in particular: those who have the game decide together.

- **Personal things are on the copy:** `copies.notes` and `color`. In the site's document they're `copyDetails: [{ owners, notes, color }]` on a library game (`copyDetailOf` finds a copy's by its owners); `personalOf` in `js/app.js` picks whose to show: the library on screen's, else yours. When two copies turn out to be one box (sharing, co-owning, merging players), `fold_copy` keeps what was noted on both. A card game's copy holds something else: see Card games, below.
- **Who has a say** (`voters`): everyone who has joined and has the game, and whoever added an owner who hasn't joined. When there's nobody like that: whoever has played it, or added it. For a card game all of them count: everyone who knows it. It's worked out each time, so there's nothing to hand over when someone leaves. `load_all` says for each game whether you `may_change` it just like that: when nobody else has a say.
- **What a save may change** is enforced by a trigger on `games` (`keep_facts`): when others have a say, filling in an empty detail is fine, changing or clearing one is refused, for an admin too. It holds for whatever is saved as a signed-in user, so an old copy of the site can't get around it. (Ticked scenarios are exempt.) The site splits a save the same way (`splitFacts` in `js/dbshape.js`): what was missing is saved, the rest goes to `propose_change`. Details that belong together (min and max players) go together.
- **A vote** is a row in `game_changes`: the new values (`changes`), what they were (`was`), and why (`note`). `start_vote` draws up to five people with a say, never the one suggesting it: those in a recorded game (or who recorded one) in the last 90 days first, then by chance. They're in `game_change_people`, with their answers. One open vote per detail at a time.
- **What's shown** of one is the difference (`gameDiff` in `js/app.js`): `changes` has a whole column, like every setup choice there is, so the two rows are read as the game and compared list by list: names that come and go, by the expansion they're with (or now with another), the restrictions, the ways to win, and single values as *4 → 5*. A choice with another name and at least half the same options is that choice, renamed. How something used to be kept is no difference (`choicesOf` reads both).
- **The outcome** (`settle_change`), with *y* yes, *n* no and *r* still to answer: live as soon as *y* ≥ 2(*n* + *r*), so two in three is certain; turned down as soon as *y* + *r* < 2*n*, so it can't be reached any more; after a week, live if *y* ≥ 2*n*, which includes nobody having answered. If the detail isn't what it was when the change was suggested, the vote is off (`outdated`).
- **No scheduled job:** `load_all` returns `votes_due` when a week is up, and the site then calls `settle_changes` and loads again (`loadAll` in `js/db.js`). So a vote ends when the next player opens the site.
- **Objecting** (`object_change`): once live, everyone with a say gets a note, and each may object, once, within 30 days. That's a new vote with the old values (`objection_to`), which asks people who weren't asked the first time first, and the original suggester last. If it goes through, the original is `undone`. There's no objecting to that; someone else can suggest the change again.
- **No trying until it works:** whoever suggested something that was turned down, undone, or taken back after someone had answered can't suggest the same again for 30 days.
- **The admin** of the first group sees votes that someone said no to, and objections, and can settle them (`decide_change`); also one that was turned down, afterwards. Not in Player view.
- **While testing, the admin needs no vote** ([migration](../supabase/migrations/20261231000022_admin_decides.sql)): `may_change_game` says yes to the admin of the first group for any board game they can see (`admin_decides`). Not in Player view, not for card games, and deleting a game is as before (`only_mine`). An open vote about a detail they change is `outdated`. To end it, make `admin_decides` return false; the migration says how.
- **Who sees what:** the two tables have no rules of their own; what concerns you comes through `load_all` (`my_changes`). Names are only given to people who see each other: who has a game isn't told to strangers. Nobody is told who voted what, and the count only once it's over (the admin: when it's theirs to settle). In the change log an outcome has nobody's name.
- **Deleting** a game: only when nobody else has it, or a say in it. A game leaves your library through `leave_copy` and stays on BBBGBB; only a card game you added yourself, that nobody else has in their games and nobody has played, goes with it.
- **Renamed roles and setup choices** are renamed in past recorded games too, in the ones the person renaming may change, when the game is only theirs. After a vote, past games keep the old name.

The migration moved the notes, expansions and colours of every board game to each of its copies and left them in the change log ("moved to each copy"). A backup from before it has them on the games: after restoring one, run the last part of the migration ("What's there already") again.

**Apply this migration before publishing the site that goes with it** (the nightly backup reads the new tables too). The site before it works on the new database (it shows no notes or expansions until it's updated); the new site on the old one shows none either, and can't save them.

## A game and a copy of it

What a game is and how it's played (`games`) and what someone has of it (`copies`, `copy_owners`, `copy_pictures`) are two things in the database, and on the site each has a page: `#game/<id>` (or `#game` to add one) and `#copy/<id>`. Neither says or saves anything about the other. An expansion someone has is a copy of its own, with a page of its own, `#copy/<game>/<expansion>` (see Expansions, below); that they have it is said on the game's page in the library (see The library, below). Card games have no copy page: what a copy holds of one is how you play it, so that's on the game's page (see Card games, below).

- **They're forms in `index.html`**, `#game-page` and `#copy-page` beside `#view`. Every other page is drawn into `#view` again and again; these are filled in once, when you come to them (`fillGameForm`, `fillCopy`), so what you've typed stays. `FORMS` has both, and `render` shows one of the three.
- **Opening one** is `openGame(id, { kind, owner, suggest, family })` or `openCopy(id, { owner, box })`. What it's for goes along in `formAsked`; opened by its address alone (a reload, Back) it works that out. For the game: to change it, or when it isn't yours to suggest a change to it (`formMode`). For the copy (`copyOwner`): that of the library you're in, yours, or else another player's you look after; when there's none, `#copy/<id>` goes to `#game/<id>`. Without the database it's about everyone's copies.
- **Leaving it:** saving and Cancel go back to the page you came from, as far down as you were (`leaveForm`; in its place in the browser's history, so Back doesn't open it again). Any other way out asks first when something was changed (`mayLeaveForm` compares it with how it opened).
- **Adding a game** has two steps in the same form (`data-step`): `which` only asks its name and shows what's here already (`searchGamesAsTyped`), and `new` is the rest of it. Either way it ends on the game's page in the library you're adding to (`gameAdded`), or back where you were recording a game.
- **Meanwhile** live updates wait, as they do for a dialog (`refreshWhenFree`), and are loaded when you leave.
- **A card for each part**, one below the other. With room for it (900px) the headings with something under them are open. On a phone they're folded and say what's there.

## The library

`#mylibrary` is yours, `#library/<person>` someone else's and `#library` everyone's. Each is a list of cards; with a game after it (`#mylibrary/<game>`, `#library/<person>/<game>`, `#library/everyone/<game>`) it's the page of that game's card.

- **A card is a family** (`libraryEntries`): the games in that library with the same `games.family`, whatever the capitals. A game without one is a family by itself, under its own name (`familyKey`), so a game called Bohnanza is in the Bohnanza family without saying so. There's no table of families, and nothing says how its games go together (an edition, a series, a spin-off). A card is called after its family, or after its game when there's just one.
- **Its page** (`renderLibraryPage`) has a card for each of those games: first the one the family is called after, then A–Z. Any of them will do in the address. When that game isn't in the library any more the rest of its family is shown, or else the list. Going back to the list puts you where you were in it (`state.libFrom`).
- **Expansions** (`expansionsHTML`) are there under their game: a row for each one whoever's library it is has, with what it adds in two lines (`boxSays`: the first kind by name, the others counted; a deck that only adds itself needs no more than its name), all rows equally high. Tapped (`state.libBox`), all of it by name is under the row (`boxBringsHTML`). When it's for you to say (`boxHere`: yours, or those of someone you look after), **+ Add an expansion** opens the list of the others the game has (`state.libAdding`; open already when you've only just added the game), and a field for one it doesn't have. The **+** on a row there saves straight away (`haveBox`), nothing about the game changes, and the list stays where it is on the screen (`renderInPlace`) for the next one. **My copy** opens an expansion's page. Who has one is only said when that's not the same as for the game (`sameCopies`). One you type that the game doesn't have yet goes on the game's list too (adding takes no vote).
- **In grey** (`.not-had`): a game you only have an expansion for (`hadHere`), and in your own library the rest of the family (`restOfFamily`: of the games the site has loaded, so those of people you play with). **I have it** there is `haveGame`.
- **+ Add a game that goes with…** opens `#game` with the family filled in. Picking one that's here already gives it that family, if it has none yet.

## Expansions

A game knows its expansions, the same for everyone who has it ([migration](../supabase/migrations/20261231000021_expansion_boxes.sql)): `games.boxes`, `[{ id, name, type, roles, setup, players }]`. Only the id and name are always there (`boxes_ok` checks the rest).

- **What one adds** is by name: `roles: ["Lizard Cult"]`, `setup: { "Map": ["Lake"] }`. Those are also on the game's own lists (`games.roles`, `games.setup`), so everything that reads the lists still works; what's in no expansion comes with the game. `players`: for up to how many it is with it.
- **In the game's form** every role and option is a row on its list, and knows its expansion (`data-box`). It's on the expansion too (`addsHTML`), and can be added, renamed and removed in both places.
- **More than one can bring the same thing:** it's then in the lists of each of those `boxes`, by the same name, and any of them will do (`optionBoxes`, `roleBoxes`). In the form that's one row, with all their ids in `data-box`, a space between them (`inBox`): under a heading with their names (`boxHeading`), and on each expansion under "Also with …". Adding it on another one adds that id (`comesWith`; what a role picks comes along), ✕ on an expansion takes that one off (`takeOff`). A recorded game counts it for one of them (`usedBoxes`): one that's there for something else too, else one that's ticked, else one at the table.
- **Everything is shown with what it comes with**, for any game: a list has the game's own first, then what expansions add, under a heading for each (`groupRows`; `rowsIn` gives a list's rows in the order they're saved). Those are the rows themselves; the ones on the expansion stand for them (`data-box-row`). The place to add one (`.add-row`) comes right after the game's own, and after what's under each expansion's name (with `data-box`, `addRowFor`): a button that turns into a field while you're adding (`openAdd`), and back once you leave it empty. The expansion has the same one behind each of its lists, and a link below for what it has none of yet (`addsHTML`). What's typed in any of them counts when you save, also without tapping Add (`typedFor`). A choice goes with its role when it has one (`for`), else with its options: when all of those come from expansions, so does the choice (`choicesFollow` marks its card with `data-for-boxes`). The place for one of the game's own then has the game's name above it (`.own-label`). Its settings are on the expansion as well, in fields that each stand for the one on the card (`data-choice`, `data-choice-field`), so there's one place everything is read from (`readSetup`). It isn't saved anywhere: it follows from `boxes`.
- **Restrictions** are lines: a thing, a relation, and another thing or a number of players (`restrictionHTML`). The things (`entityRows`) are all a game has: points, its roles, the options of the setup, the ways to win and their options, and what goes with a role; nothing depends on what a game or an expansion is called. The relations are in `RELATIONS`: `apart` (excludes: `both`, it goes both ways), `needs` (requires, which doesn't) and `from` (from how many players, about one thing); another one is an entry there, and what doesn't add up in `againstRestrictions`. A line knows its things by their row, so it follows a new name and goes when one of the two goes (`restrictionsFollow`). `loadRestrictions` makes the lines of a game that's opened, `readSetup` puts them back. The lists offer everything, under the expansion it comes with (`fillList`); on an expansion one of the two has to be its own. They're shown in the panel of what they're about (`panelLinesFollow`; `linesOf`: both of two when it goes both ways, else just the first), and read from there: this one, how, the other. Another relation picked in a panel is meant as it reads there (`passOn`). A deck is an expansion itself, so its restrictions are right on that. Points and the other ways to win are lines on a list as well, with a row of their own (`POINTS_ROW`, `wayRow`). The lines in `#restriction-list` are the ones that count; they're never shown.
- **Which ones you have:** each is a copy of its own ([migration](../supabase/migrations/20261231000031_own_expansions.sql)), a row in `copies` whose `box` is the id it has in `games.boxes`, with its own `copy_owners`, notes and pictures. You can have one without the game. Having one is having something of the game: you see it and have a say in it (`holdersOf`), but the game itself isn't yours (`ownersOf`). In the site's document they're `boxCopies: [{ box, owners, notes }]` on the game; `copiesOf(game, box)` has those of one expansion, and `expansionsOf` the names of the ones someone has. `copies.expansions`, the names there were before, is empty and stays that way.
  - `load_all` gives them apart from the game's own, in `box_copies`, as a page from before this takes every row in `copies` for a copy of the game. `withBoxCopies` puts them together again.
  - **Along with the game, or not:** leaving a game (`leave_copy`) takes your expansions for it along, unless `alone`. Asking to share one, or asking someone to co-own yours, can bring them along (`requests.with_copies`). A new expansion is for whoever shares your copy of the game: the players you look after straight away, and someone who has joined is asked.
  - **Renamed**, it's still the one you have. Taken off the game's list, the copies stay in the database, out of sight, and are back when it is (a change that's undone).
- **Voting:** adding only fills in what's missing: another expansion, what else is in the box, with the new roles and options that brings (`only_adds` in the database, `onlyAdds` in `js/dbshape.js`). Anything else takes a vote, together with the roles and setup it touches.
- **Types** ([migration](../supabase/migrations/20261231000023_expansion_types.sql)): `type` is free text (`Decks`, `Hirelings`), none for the main ones. `boxGroups` in `js/app.js` puts them under their headings, in the order of the list; a saved list keeps each type together. Apply the migration before publishing the site that goes with it: until then the database refuses a type.
- **Decks:** an expansion under `Decks` is itself an option of the setup choice "Deck". The game's form keeps the two together (`decksFollow`: added, renamed and taken off as one; saved as before, in both `boxes` and `setup`). Recording without one of them at the table notes the game's own deck (`onlyDeck`).
- **Several per game:** a setup choice with `several: true` (hirelings, landmarks) takes more than one. A recorded game then has a list there: `plays.setup = { "Map": "Winter", "Hirelings": ["Popular Band", "Flame Bearers"] }`; read it with `pickedIn`. None picked isn't noted, so an expansion ticked on an older game still counts there. Turning it on is only adding; turning it off takes a vote.
- **What goes with something on a list** (a role, a map, a hireling, a character) is in a panel under its line while you're at it, tapped last or a role just added (`rowAtHand`, `goToRow`): its restrictions, what a role picks, and what can be added. Every line keeps the same height, whatever goes with it: its `li.has-panel` isn't a box itself (`display: contents`), so the line (`.row-line`) is one cell of the list's grid and the panel (`.row-panel`) a row all across it, with the next ones still beside the line (`grid-auto-flow: dense`). A › at the end of the name says there's something in the panel (`.row-has`, `marksFollow`). What a role picks has panels as well, inside the role's: that one stays open around it (`isOpen`). It's the same on the expansion it comes with. Fields that stand for the ones on a card or a line work the same in both places (`passOn`).
- **A choice for each player** ([migration](../supabase/migrations/20261231000024_role_picks.sql)): a setup choice with `pick`, and who picks it: everyone with `each`, `{ "label": "Player mat", "options": […], "each": true, "pick": 1 }`, or whoever plays one role with `for`, `{ "label": "Captains", "options": […], "for": "Knaves of the Deepwood", "pick": 3 }`. Expansions add to it like to the others (`boxes[].setup.Captains`), but it's picked by the player and kept with their result, everything they picked together: `results.picks = {Thief,Ronin,Cheat}`. Which choice a name is from isn't saved: the name says it (`picksOf`), so two that one player picks from can't have the same one (`readSetup` asks for another name). In `js/app.js`, `setupOf` gives the choices for the whole game, `playerChoices` what someone with a role picks (its own first, then everyone's), `choicesOf` all of them. In the form where the card is says who picks it. One for a role knows it by the row on the list, so it follows a new name; its card is in that role's panel (`picksFollow`), and below the list with everyone's while it's for nobody, when its role is taken off (`removeRow`); there a list on the card says who. Everyone's stays there also when only expansions have options for it, unlike one for the whole game (`choicesFollow`). With a role from an expansion, what's added to it is that expansion's too (`homeOf`), and it's in that role's panel there as well (`addsHTML`). The site doesn't insist on all three. Apply the migration before publishing the site that goes with it: it saves the new column.
- **Restrictions** are saved among the setup choices as well, one for each two, so votes and the change log work as for the rest: `{ "label": "Not together", "options": ["Vagabond", "Knaves of the Deepwood"], "apart": true }`, or `{ "label": "Requires", "options": ["Frog", "Lilypad Diaspora"], "needs": true, "of": ["Dominance", ""] }`, or `{ "label": "From", "options": ["Dominance"], "from": 3, "of": ["Dominance"] }` (`restrictionEntry`): the key says which relation it is. `of` says which choice each is from, `""` for a role; without it they're roles. A way to win itself is from its own: `Coalition`, of `Coalition`; and so are points: `Most points`, of `Most points` (or `Fewest points`; either name is read as the one that counts now). (No migration: the database only looks at the label and the options.) There's nothing to pick: `setupOf` leaves them out, `restrictionsOf` gives them, and saving a recorded game asks when it doesn't add up (`againstRestrictions`). `thingIn` says what each of the two is in a recorded game. An `apart` between two that one player could have (`oneCanHaveBoth`: a role and a player mat, a role and a way to win) is about each player, any other about the whole game. More than one `needs` for the same thing: any of them will do when they're on the same list (two roles, two ways to win), and it takes one from each list. Two maps never meet (`canMeet`).
- **Ways to win** besides points are setup choices too, marked with `win`: see below.
- **Picking by picture:** when recording, `pickOneHTML` and `manyHTML` show tiles (`tilesHTML`) as soon as you have a picture of one of the names on offer, a plain list otherwise. The square in front of a name in the form sets it.
- **Root** has more expansions than most: [root_expansions.sql](../supabase/extras/root_expansions.sql) fills in what's missing on it, with its two other ways to win, who can go for those, and what can't be together (two factions, and each hireling with its own faction), puts each hireling on the expansion it comes with, and takes the bots off when nobody has or used them (run it by hand; again after it changes).
- **Their order** is the order of the list, the same everywhere. Drag one by its grip in the game's form, or use the arrow keys (`bindReorder`, also used for the players' rows in Record game: their order is the turn order, noted only once someone set it). Nothing is lost by it, so it's saved without a vote.
- **Recording** offers what the game itself has and what the expansions *at the table* add: on a copy of someone playing (or yours), or put there by hand. The others can be put there with a tap (`draftBoxes`). It doesn't say which expansion something is from, and offers each thing once, also when it's spelled two ways (`onOffer`, `alike`). The form goes in steps (`recordStep`: game, who, setup, result), and `renderSteps` shows as far as it is; `draft.whoDone` says who played is answered. The people come before the setup because they bring the expansions. The setup choices are asked one by one, in the order they're on the game: `setupToAsk` has the ones with something to pick (last the expansions that add nothing, under the label `EXPANSIONS`), `setupStep` the one that's asked now, and `draft.setupDone` the ones answered or skipped. Whoever joins the table can bring a choice nobody had before; it's then the one that's asked. A recorded game opened to edit has everything answered.
- **Which ones a game was played with** (`playedBoxes`) follows from the roles and setup picked. An expansion that adds nothing to pick counts when it was ticked (`plays.expansions`); so does one whose roles or map weren't noted. It's worked out when shown, so older games follow once someone says what an expansion adds; their rows stay as they were.

What people had noted on their copies became each game's list, and later each name there a copy of its own, with the same owners (`expansions_to_copies`; restoring an old backup runs it too). **Apply that last migration before publishing the site that goes with it**, which can't save who has an expansion without it. The site before it works on the new database, but shows nobody's expansions, and asks to reload when you change yours.

## Ways to win

In the form they're one list, under **How it's played and won**. Points are one of them (`scores_points`, `low_wins`): a line with the points it takes and its restrictions (`setPointsWay`). That the game can beat you all (`can_lose`) is the last line (`setNobodyWay`). The others are for dominance and the Vagabond's coalition in Root, or four mermaids in Sea Salt & Paper ([migration](../supabase/migrations/20261231000029_ways_to_win.sql)): a line each, with what goes with it in its panel, like a role (`addSetupChoice`). That section only shows what applies (`howFollow`, and `.teams-only`, `.not-coop` and `.coop-only` in the styles); what doesn't is kept and saved as it was. In a game played in teams the ways are the teams'; joining another player is nothing for a team, so that isn't asked there.

- **On the game** a way to win is one of its setup choices with `win`, so votes, filling in and house rules work as for the others: `{ "label": "Dominance", "options": ["Mouse", "Rabbit", "Fox", "Bird", "Frog"], "win": {} }`:
  - `win` has one thing to say, if anything, `shares`: what you pick for it is another player, whose place you share (**Joins another player** in the form, `setJoins`). They have no points of their own then.
  - From how many players it is, and who can go for it, are restrictions (see Expansions) on the way itself: Dominance is from 3, and excludes the Vagabond; Coalition requires them. That's about whoever goes for it (`canGoFor`): more than one it excludes, none of those; more than one role it requires, any of them. Who can't isn't offered it (`draftWays`). While someone's role isn't noted, it is, and saving asks when it's not noted by then for a way that requires one.
  - That it takes your points is one too: Dominance excludes Most points. Whatever excludes points does that (`noPointsBy`): a way to win, a role or a player's pick for that player, who has no box for them and is last unless their place is tapped; something in the setup for everyone, and then it's a game without points.
  - What an option needs (the frogs' dominance: the Lilypad Diaspora) is a restriction too, about the whole game. It's always offered, since the roles may be filled in later; saving asks.
  - Before, these were in `win`: `players`, `noPoints`, `for`, `not` and `only`. `choicesOf` reads them as the restrictions they are now, and saving the game makes them that; for a vote that's no change (`forVote`). (`keeps`, a deck that lets you keep your points, isn't read any more.)
- **For one of the teams:** teams with a name are things a restriction can be about (`teamRows` in the form; in `of` they're from `"Teams"`, `OF_TEAMS`): *Ring victory* requires *Free Peoples*. They're only offered and saved in a game that's played in teams (`applies`).
- **The teams' cards:** in the form each team has a card (`addTeam`; there are always two, `cardsFollow`) with what only that one has: its roles, its ways to win, the points it needs and its own restrictions. That's only how it's shown. A role or a way to win that requires a team moves to its card instead of having a line that says so (`teamLines`), and typing one there makes that restriction (`setTeam`); `rowsIn` gives a list's rows wherever they are. What requires either of two out of three teams has those lines, on the list for every team, and so does what comes with an expansion, since that's under the expansion's name. Cards without a name are Team A and Team B, and aren't saved: a name is asked for once there's something on one (`teamsProblem`). Take a team away and what it had goes back to the lists (`removeRow`).
- **Roles for one team:** when it's recorded someone is only offered the roles that fit their team (`teamsFor`, which reads *excludes* too); picking one that fits just one team puts them in it, and changing teams drops what doesn't fit (`joinTeam`). A game from before keeps what was noted, and then saving asks. A team with **from** is only offered with that many at the table (`teamThere`).
- **From a number of players:** whatever is picked (a role, an option of the setup, what goes with a role or a way to win) is only offered when there are that many (`enoughFor`, `optionsNow`); a choice with nothing left to offer isn't asked. So a side that's split between players from three or four on needs nothing of its own: those roles are from that many. Someone's role goes when there are too few for it (`notedRole`), except the one an edited game was recorded with; then saving asks, as it does for an option that was picked already.
- **Points needed to win** are saved among the setup choices too, so votes and house rules work as for the rest (and the database needs nothing new): `{ "label": "Points to win", "options": ["Most points"], "goal": 30, "of": ["Most points"] }`, or one for each team, `{ …, "options": ["Most points", "Free Peoples"], "goal": 4, "of": ["Most points", "Teams"] }` (`goalEntry`). There's nothing to pick, so `setupOf` leaves them out. When it depends on how many play, `goal` says from how many players it's what: `{ "2": 40, "3": 35, "4": 30 }` (`numberWith`); what's the same as with fewer players isn't in it, and when that leaves one for all it's just the number (`countsToSave`). `goalsOf` gives a game's, none when the fewest points win, and `goalsFor` what each player or team at the table needs. In the form the number for everyone is in the panel of Most points (`goalsFollow`): one box, or one per number of players (`switchGoals`), for as many as the game and its expansions take (`askedCounts`). A team's own is on its card (`teamGoals`).
- **How many are in a team** is saved the same way: `{ "label": "Players in a team", "options": [], "size": 2 }` when the teams are alike, or one for a team with a name, `{ …, "options": ["Shadow"], "size": { "2": 1, "3": 2 }, "of": ["Teams"] }` (`sizesOf`; `team_size` can't say it: any number there only means that it's played in teams). `splitOf` makes of it how many go in each team with so many players: how many teams there are when they're alike, and the others for the one team that says nothing. When it doesn't come out (five players, in pairs) it's null, and everything goes as if the game didn't say. In the form what's typed is kept with each card (`li.sizes`, `sizesFollow`); the teams that come by themselves with more players are one line under the cards (`.team-come`), and numbers that can't be are said when you save (`sizesProblem`). In the record form `draftSplit` has it: `fillTeams` takes out who's too many and fills the last team, `joinTeam` swaps with whoever was in a full team first, and **Not this time?** (`anySplit`) leaves it all to you. An edited game stays as it was recorded.
- **From an expansion:** one can add to a way like to any setup choice (`boxes[].setup.Dominance = ["Frog"]`, with Homeland). `wayOptions` offers it when that expansion is at the table. Without a restriction on it, saving asks when nobody has a role from that expansion. Someone who went for it had the expansion, so it counts as played with (`usedBoxes`).
- **In a recorded game** it's with the result of whoever went for it, whether or not it worked: `results.aim = { "way": "Dominance", "picks": ["Fox"] }`, or `{ "way": "Coalition", "with": "p-ben" }`. Asked in their row and not in the setup, since it's something one player does halfway through. When the partner is merged into another player, a trigger (`partner_follows`) changes who it's with.
- **A team's** is asked in the row with its points and place, and kept in the draft by the team, like those (`draftIds`); in the recorded game each of its players has it. It can go for what any of its players can. With two teams, going for one ticks that team as the winner (`toggleAim`).
- **In `js/app.js`:** `waysOf` gives a game's ways, `setupOf` leaves them out. `draftWays` says which a player can go for, `draftAim` what's noted, `draftAside` whose place doesn't come from points of their own.
- **The places:** `placesFromPoints` puts who gave their points up (`last`) behind everyone else, and gives a partner (`along`) the same place. A place picked by hand goes before both; 1st for one of the two is 1st for both (`pickPlace`). With `goals`, whoever has theirs comes before who hasn't; while nobody has, the points give no places at all, and recording asks who won (`nobodyMadeIt`). `pickedPlaces` finds the hand-picked ones again when a game is edited.

**Apply the migration before publishing the site that goes with it:** it saves the new column. After that, run Root's script.

## Pictures

Box art and faction art belong to their publishers, so a picture you add stays with you ([migration](../supabase/migrations/20261231000028_own_pictures.sql)). What everyone has of a game is its initials and a colour.

- **On your copy:** `copy_pictures` (`copy_id`, `what`, `image`, `credit`). `what` is `game` (the box), `box:<id>` (an expansion) or `name:<name>` (a faction, character or captain; one that's both has one). The row-level security policy lets only the owners of that copy read or write them: not the people you play with (who do see the copy's other details), and not the group's admin. Whoever runs the database can open any table, as always.
- **The colour** (`gameColor` in `js/app.js`): the one picked for the copy, else worked out from your picture of the box (`learnBoxColors`, in the browser), else the game's set colour, which comes from its id and so is the same for everyone.
- **What you see** (`pictureHTML`, `gameThumbHTML`): your picture, else the initials on that colour. Without a copy of your own there's nowhere to put a picture: the page of a copy you look after has none (`data-pictures`).
- **Which copy:** a picture is on your copy of what it comes with: the game, for what the game itself has; else the first of its expansions you have that brings it; and if you have none of those, any copy you have of it. `picture_copies` in the database and `picturesByGame` in `js/dbshape.js` go by the same order.
- **Changing them** is on your copy's page, of the game or of an expansion: the box on top, the rest under Pictures (`picturable`: what players pick that comes with that one). There's one panel with what you can do with a picture (`#picture-options`), which goes under the one you tapped (`showPictureOptions`). The game's page shows them in front of the names, and can't change them (`rowPicHTML`).
- **In the site's document** your pictures are on the game, where the views look for them (`image`, `pictures`, `boxes[].image`): `documentFromRows` puts them there, `rowsFromDocument` and `splitFacts` leave them out, and `pictureChanges` says what to save.
- **Saving** goes through `save_with_pictures`: the changes and the pictures together, or neither. Pictures aren't in the change log or in votes. A trigger on `games` (`games_no_pictures`) refuses one there, so a page from before this can't share one either.
- **When a copy changes hands:** two copies that become one keep the pictures of both (`fold_copy`; for the same thing, those of the copy that stays). They go when the copy does.
- **A new name:** saving one yourself takes your picture along (`picturesFollow`). If it goes to a vote, yours is kept under both names. Someone else's picture stays under the old name, and they add it again.
- **Finding one** (`js/pictures.js`): photos from Wikimedia Commons and Openverse, only those free to use for anything, with who made them. `creditsHTML` names them at the bottom of the game's page.
- **The pictures there were** went to the copy of whoever added them, as far as the change log said, else the admin's; the others are gone. They were taken out of the votes and the change log too (`pictures_to_copies`). Restoring a backup from before runs it again. The encrypted backups from before are still in the repository's history, pictures and all.

**Apply this migration before publishing the site that goes with it** (the nightly backup reads the new table too). The site before it works on the new database, without pictures; the new site on the old one can't save them.

## Card games

Everyone has a deck of cards, so what counts is whether you know the game; and there's no one right way to play it. So since [the card games migration](../supabase/migrations/20261231000020_card_games_known.sql) card games work differently from board games:

- **Knowing one:** you've played it in a recorded game, or it's in your games (a row in `copies` with you in `copy_owners`, made by adding it or by **I know it**). `knowersOf` in `js/app.js` works out who knows it, as far as you can tell: those whose copy you see, and those who played it with you (not a friend's games without you).
- **Your own version:** while nobody else knows it (`may_change`), a change is made on the game itself. Once others do, `keep_facts` refuses any change to it, and what you do differently is on your copy: `copies.house_rules`, by column, only what differs (`{ "decks": 1, "notes": null }`; null or false: left empty). `clean_house_rules` drops what a card game doesn't have and refuses what doesn't make sense. In the site's document it's `copyDetails: [{ owners, houseRules }]`; `houseRulesOf` and `withHouseRules` in `js/dbshape.js` take a game apart and put it together.
- **Whose version you see:** `gameById` gives a card game the way you play it, or on someone's library the way they do (`asPlayedBy`). `sharedGame` is the game as it was added. Recording uses your version; what was recorded stays as it was.
- **No votes:** a trigger on `game_changes` refuses them. Votes that were going when the migration ran became the suggester's own version.

**Apply this migration before publishing the site that goes with it.** The site before it works on the new database, except for editing a card game others know (it says to reload the page).

## Merging players

The same person often gets added twice: Ben and Cleo each play with Xavier before he joins, and each adds a "Xavier". Merging keeps one player and moves the other's recorded games, tournaments, groups, library, favorites and scenario progress to it; the other is removed ([migration](../supabase/migrations/20261230000001_merge_players.sql), [safety](../supabase/migrations/20261230000002_merge_safety.sql)). Who sees which recorded game doesn't change: that's decided game by game, so after merging Ben's and Cleo's Xaviers each still sees only the games they were in, and Xavier, once he joins, sees all of them.

- **Merge** (`merge_players`): merging a player away removes them, so one of the two must be a player you could remove: one you added, or anyone in a group you run. Once Ben and Cleo play a game with Xavier together, Ben sees both Xaviers; his page says "Xavier is here twice", and the Merge button does it. Ben's own Xavier is the one merged away, into Cleo's; he picks which name to keep. Merging into yourself works the same way, for a player you added.
- **Through an invite** (`merge_invite`): someone who has joined only gets games added with their say-so, and a player someone else added only goes with the say-so of whoever looks after them. Cleo sends the joined Xavier an invite for her Xavier; opening it while signed in as Xavier offers "Is Xavier you as well? … Yes, Xavier is me too". An invite you made yourself can't merge into you.
- **Refused** when the two played in the same game (then they're two people), or both have a login (unlink one first).
- **Each once:** in a tournament or group both were in, they're in it once; the same box recorded for both (same game, same owners) becomes one copy. Merging never makes anyone an admin.
- Every recorded game that changes hands gets a new version, so a page still showing the old players can't save over it.
- **Undo:** the change log keeps everything about the removed player, and the copies a merge folded into one. [`supabase/recovery/unmerge_player.sql`](../supabase/recovery/unmerge_player.sql), run in the SQL Editor with the player's name, puts them back as they were (tested: merge then undo gives back the same rows).

## Game night (step 4)

The **Game night** page: tick who's coming (it starts with the players of the tournament last shown on a leaderboard, and this browser remembers the choice for 12 hours), and it lists the games you can play: board games someone coming owns, and card games (they only need a deck). Each shows who brings it ("Ida & Ken-Jøran or Emil" for a co-owned copy and another), the player count and play time, co-op or solo, how often and when it was last played, and who hasn't played it yet. Filters: how long, card games on or off; order: least played, longest since played, shortest, A–Z. Games owned by someone coming that don't fit (too many players, too long) are listed underneath. **Play this** opens Record a game with that game and just them in it, counting for no tournament until one is ticked.

It uses only what the site already loads, so it needs nothing new in the database. It's for signed-in players (visitors see only the sign-in page).

## Signing in

No password. Two ways:

- **Continue with Google.** The button shows only once Google is switched on for the project (the site asks the project's public sign-in settings, `/auth/v1/settings`). Google sends the person back to the site signed in. Supabase links logins by email address, so signing in with Google as the same address as an email login is the same login, still linked to the same player.
- **By email.** The site emails a 6-digit code, which works everywhere, including the site added to a phone's home screen; the same email also has a link that signs in when opened in the same browser.

New addresses get a login made for them. A login only gets to record once it's linked to a player, through an invite (see claiming above). A device stays signed in until **Sign out** (at the bottom of every page).

Switching Google on takes a Google Cloud OAuth client (type *Web application*, with each project's `https://<project>.supabase.co/auth/v1/callback` as an authorized redirect URI, and the app published so anyone can use it), and then, in each Supabase project, Authentication → Sign In / Providers → Google with that client's ID and secret. The secret goes only into Supabase, never into this repo.

## Which data the site uses

[`js/config.js`](../js/config.js) holds both projects' public keys and `SITE_DATA`, which decides what the published site uses: `'github'` (the data file, as before) until the switch, then `'live'`. On localhost, `?db=test` or `?db=live` in the address picks a database for that tab, and `?db=off` goes back to local test mode. The test project also has [`supabase/test-only/test_claim.sql`](../supabase/test-only/test_claim.sql), which lets automated tests sign in as any test player; it refuses to install or run anywhere else.

## Applying database changes

- Each change is a new file in `supabase/migrations/`, named with a timestamp, never edited after it's been applied.
- For now a file is applied by pasting it into each project's **SQL Editor** and running it: test project first, then the real one. (Later this can be the Supabase CLI.)

## Moving the data

[`tools/import-sql.mjs`](../tools/import-sql.mjs) turns a data file into SQL that loads it:

```sh
node tools/import-sql.mjs data/bbbgbb.json supabase/import-real.generated.sql --group "BBBGBB" --admin "Emil"
```

- Everything goes into one group; `--admin` players become its admins.
- The SQL replaces what an earlier import left, so it can be re-run with fresher data.
- It refuses to run once the new site is in use (a game recorded there or a player claimed), so it can never overwrite data entered on the new site.
- The generated files hold a copy of the data and are not committed (`supabase/*.generated.sql`).

The site switched to the database on 26 December 2026 (`SITE_DATA = 'live'`), with the data exactly as in `data/bbbgbb.json` at that moment. Since then the file is the nightly readable copy (below).

## Backups

Every night [`.github/workflows/backup.yml`](../.github/workflows/backup.yml) runs [`tools/backup.mjs`](../tools/backup.mjs), which commits two things when they've changed:

- **`data/bbbgbb.json`:** what visitors see, made with the public key. Since visitors see nothing (from the "who sees what" migration), this stays an empty document; the nightly visit still keeps the free project from pausing. Older days in git history still hold what visitors could see before. Only after the switch: before it, this file was the real data and the job left it alone.
- **`data/backup/bbbgbb-full.json.enc`:** every row of every table, including libraries, logins' links and the change log, encrypted (AES-256-GCM, key from the passphrase), because the repo is public. Needs two GitHub secrets (Settings → Secrets and variables → Actions): `SUPABASE_SECRET_KEY`, the real project's secret key, which can read everything, and `BACKUP_PASSPHRASE`. Keep the passphrase in a password manager: without it the backup can't be opened. The secret key can only read: [`20261226000002_backup_read.sql`](../supabase/migrations/20261226000002_backup_read.sql) lets it read the tables and nothing more.

To restore: `BACKUP_PASSPHRASE=… node tools/backup.mjs --decrypt data/backup/bbbgbb-full.json.enc backup.json`, then `node tools/restore-sql.mjs backup.json restore.sql` and run `restore.sql` in the SQL Editor. It replaces everything. `--no-logins` restores into another project, e.g. a copy of the real data in the test project.

The nightly visit also keeps the free Supabase project from pausing. GitHub pauses scheduled jobs in a repo with no activity for 60 days; switch it back on under Actions if that happens.

## Plan

1. **Database and import** (done, 2026-12-25): tables, rules, import tool, mapping module. Applied to both projects and checked: each reads back the same as its data file.
2. **The site on the database** (done, switched on 2026-12-26): sign-in by email (and Google, once switched on); saving changes in one request, with versions and a change log; visitors read as before; the duplicate check; the nightly backup.
3. **Claiming** (done, 2026-12-27): invite links, the invite page, unlinking; buttons follow who may do what. Merging duplicates (done, 2026-12-26).
4. **Game night and live updates** (2026-12-27): what you can play with who's coming; everyone's screen follows along when someone saves.

## Notes and open points

- **Adding a co-owner** who has already claimed their player isn't allowed for others: they add themselves. Revisit if that's annoying.
- **Login emails** from Supabase's built-in sender are limited to a few per hour. Fine for a handful of claims; Google sign-in avoids it, or a free email sender can be plugged in.
- **Free plan:** two projects; a free project can pause after about a week without use. The nightly backup visits the real project, which should keep it awake; otherwise unpause it from the dashboard. The test project may pause; that's fine.
- **Tests:** [`tests/`](../tests/README.md): the database (the real SQL in PGlite, Postgres inside Node), the site in a browser (on that database or in local test mode), and live tests against the test project. Run them before pushing a change to the database or to saving.
