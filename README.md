# BBBGBB: Big Boy BoardGame Battle Bonanza

Scores, standings and the game library for our board game crew.

## Scoring

- A game is only recorded when the whole crew played.
- Each game, players score points equal to their finishing place: 1st = 1 pt, 2nd = 2, 3rd = 3, and so on.
- Tied players share a place and the next place is skipped (1st, 2nd, 2nd, 4th).
- **Fewest points at the end of the season wins.**
- Level on points? Most wins goes ahead, then most 2nd places, and so on.

## The crew

The scorekeeper adds, renames and removes players on the **Crew** page. Every recorded game needs a place for every player. Removing a player who has recorded games also deletes those games (each change is a commit, so it can be undone from the git history).

## Run it locally

The site is plain HTML, CSS and JavaScript with no build step. It needs a local web server (opening `index.html` straight from disk won't load the data):

```sh
python3 -m http.server 8123
```

Then open <http://localhost:8123>.

## Where the data lives

All data is in [`data/bbbgbb.json`](data/bbbgbb.json): players, seasons, the game library and every recorded game. When adding a game, **Find a picture** searches Wikipedia (box art) and Openverse (openly licensed photos) by the game's name; you can also take a photo, upload one, or paste a copied picture. Pictures are shrunk to about 20 KB and stored inside the data file.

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
2. On the site, open **Crew → Scorekeeper sign-in** and paste the token.

The token is stored only in that browser. If a device is lost, delete the token on GitHub and it stops working.

On a phone, add the site to your home screen first (Safari: Share → *Add to Home Screen*; Chrome: ⋮ → *Add to Home screen*), then sign in from the home-screen app. On iPhone this also keeps the sign-in from being wiped after a week of not visiting.

## Project layout

```
index.html          page shell, header, nav, add-game dialog
css/style.css       all styling; theme colours and fonts are variables at the top
js/app.js           views: leaderboard, record game, history, library, crew
js/scoring.js       scoring rules and leaderboard calculations
js/store.js         loading and saving: GitHub API, local test mode, backups
js/pictures.js      picture search for library games (Wikipedia, Openverse)
data/bbbgbb.json    all the data
manifest.webmanifest, icons/   home-screen app icon
```

## Publishing to GitHub Pages (later)

Settings → Pages → *Deploy from a branch* → `main` / `(root)`.
