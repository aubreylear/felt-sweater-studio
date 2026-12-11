# Last Sweater Standing

A party game for up to 60 players. Everyone opens the same link, adds their sweater GIF from Sweater Builder and drags it to a spot on the shared board. The host releases a ball of yarn that bounces around like a screensaver logo and unravels every sweater it touches. The last sweater standing wins.

## How it works

- `server.py` is the whole server: plain Python 3, no packages to install. It serves the page, keeps the shared board, and works out each round so every browser shows the same one.
- `index.html`, `styles.css` and `game.js` are the page.
- Sweater Builder is served alongside at `/studio/`.
- The board lives in memory. Restarting the server clears it.

## Run it on your computer

```bash
python3 last-sweater-standing/server.py
```

Then open `http://localhost:8643/` as a player. The host link, with its key, is printed when the server starts. Set `HOST_KEY` to choose the key yourself.

## Put it online with Render

1. Commit and push this repository to GitHub.
2. In Render choose **New > Blueprint** and pick the repository. `render.yaml` in the repository root sets everything up.
3. When it is live, open the service's **Environment** tab and copy the value of `HOST_KEY`.
4. Players join at `https://<your-service>.onrender.com/`. You host at `https://<your-service>.onrender.com/?host=<HOST_KEY>`.

On Render's free plan the server sleeps when nobody is using it, so open the link a minute before the party. Sleeping also clears the board.

## Who can do what

- **Players** add one sweater each (uploading again swaps the picture), name it, drag it and remove it, until the round starts.
- **The host** starts rounds, can clear the whole board, sees a list of recent winners, can add extra sweaters (including plain sample ones), and can move, rename or remove anyone's.
