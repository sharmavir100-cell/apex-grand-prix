# apex-grand-prix
Apex Grand Prix browser racing game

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

## Render deployment

Use `render.yaml` or configure a Node web service with:

- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/health`
