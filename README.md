# Greyline

Multiplayer 3D FPS. `server.js` serves the game from `public/` and relays lobby and match state over WebSockets (`/ws`), standing in for the claude.ai room API the game was first built on (`public/room-shim.js`).

Run locally: `npm install && npm start`, then open http://localhost:3000.
