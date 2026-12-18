# Cartoon GP 3D — NestJS WebSocket Multiplayer Backend

Separate NestJS (`@nestjs/platform-ws`) multiplayer backend designed for easy hosting on **Render**, **Railway**, **Fly.io**, or a VPS.

## Endpoints
- `GET /health` — Health check returning active WebSocket clients and rooms.
- `WS /ws` — Real-time JSON WebSocket endpoint for room creation, lobby sync, synchronized race countdown, 25Hz vehicle/character state relay, weapon pickups, projectiles, hits, and car-to-car bumps.

## Local Run
```bash
npm install
npm run build
npm run start:prod
# Or dev watch mode:
npm run start:dev
```
Default local port: `3001` (`ws://localhost:3001/ws`).

## Deploy on Render
1. Push this `3d-car-racing-backend` folder as its own GitHub repository.
2. On Render, create a new **Web Service** (or Blueprint using `render.yaml`) connected to that repo:
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm run start:prod`
   - **Health Check Path**: `/health`
3. Once deployed (e.g. `https://cartoon-gp-backend.onrender.com`), connect your game frontend in any of 3 ways:
   - Set env var `VITE_WS_URL=wss://cartoon-gp-backend.onrender.com/ws` on Vercel/frontend build, OR
   - Open your game with `?ws=wss://cartoon-gp-backend.onrender.com/ws`, OR
   - Paste `wss://cartoon-gp-backend.onrender.com/ws` directly into the **Server URL** box inside the game's Multiplayer tab!
