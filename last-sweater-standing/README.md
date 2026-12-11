# Last Sweater Standing

A party game for up to 60 players. Someone starts a game and shares its link; everyone adds their sweater GIF from Sweater Builder and drags it to a spot on the shared board. The host releases a ball of yarn that bounces around like a screensaver logo and unravels every sweater it touches. The last sweater standing wins.

## How it works

- `server.py` is the whole server: plain Python 3, no packages to install. It serves the page, keeps the shared board, and works out each round so every browser shows the same one.
- `index.html`, `styles.css` and `game.js` are the page.
- Sweater Builder is served alongside at `/studio/`.
- The board lives in memory. Restarting the server clears it.

## Run it on your computer

```bash
python3 last-sweater-standing/server.py
```

Then open `http://localhost:8643/` and start a game. The host link, with its key, is printed when the server starts. Set `HOST_KEY` to choose the key yourself.

## Put it online with Render

1. Commit and push this repository to GitHub.
2. In Render choose **New > Blueprint** and pick the repository. `render.yaml` in the repository root sets everything up.
3. When it is live, open the service's **Environment** tab and copy the value of `HOST_KEY`.
4. Anyone starts a game at `https://<your-service>.onrender.com/`. You see every game at `https://<your-service>.onrender.com/?host=<HOST_KEY>`.

On Render's free plan the server sleeps when nobody is using it, so open the link a minute before the party. Sleeping also clears the board.

## Who can do what

- **Players** add one sweater each (uploading again swaps the picture), name it, drag it and remove it, until the round starts.
- **The host** starts rounds, can clear the whole board, sees a list of recent winners, can add extra sweaters (including plain sample ones), and can move, rename or remove anyone's.

## Several games at once

There is no single shared board any more: the plain link is a start page.

- **Anyone** can type a game name there and press "Start a game". They land in their new game as its host; the address of that page is their host link, and the page shows the player link to share.
- Each game is its own board with its own round, players and winners list (up to 30 games, 60 sweaters each). A game's host link only works in that game.
- **Games close by themselves** after 120 minutes with nothing happening (no sweaters added or moved, no rounds). Set `IDLE_MINUTES` to change that.
- **The main host's link** (`/?host=<HOST_KEY>`) shows the same start page plus a list of every open game, with buttons to open it as host, copy its links, or close it.
