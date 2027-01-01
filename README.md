# apex-grand-prix
Apex Grand Prix browser racing game

Races use a first-person open-wheel cockpit with a halo and F1-style steering
wheel. Use arrow keys or WASD to steer, accelerate, and brake; on touchscreens,
press and hold the on-screen controls.

## Run locally

```bash
npm install
npm start
```

The default server is loopback-only at `http://127.0.0.1:4173/`.

## Multiplayer

- Choose **Create private room** or enter a six-character room code.
- Human-only rooms support up to 8 players.
- The room host starts after every player is ready.
- Solo races continue to use 7 AI opponents.

## Offline play

After the game has loaded once over HTTPS (or localhost), the browser caches the
game files so solo races can be played without Wi-Fi. Multiplayer still requires
an internet connection.

## Render deployment

Use `render.yaml` or configure a Node web service with:

- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/health`
