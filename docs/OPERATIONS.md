# Operations and troubleshooting

## Local development

Run backend and frontend in separate terminals:

```sh
cd chat-server && npm ci && npm start
```

```sh
cd chat-ui && npm ci && npm run dev
```

Expected defaults: backend `127.0.0.1:3000`, Vite `localhost:5173`. Vite proxies `/api` and `/socket.io` to the backend. The backend reads `HOST` and `PORT` (default `127.0.0.1` and `3000`); `CORS_ORIGINS` is a comma-separated list of exact HTTP(S) origins (default local Vite origins). Set it explicitly if the browser origin changes. `SESSION_TTL_MS` defaults to seven days. `UPLOAD_IDLE_TIMEOUT_MS` (one hour), `UPLOAD_MAX_LIFETIME_MS` (24 hours), and `UPLOAD_CLEANUP_INTERVAL_MS` (15 minutes) configure temporary upload cleanup. To stop either service, stop its terminal process. A backend restart clears users, groups, messages, sessions, file metadata, and active upload sessions; uploaded bytes on disk can remain orphaned.

Login rejections and login-handler errors are written to the backend terminal with an `[AUTH]` prefix. Logs record the failure category, not usernames, passwords, or session tokens. The login rate-limit rejection is logged the same way.

Useful UI commands from `chat-ui/`:

```sh
npm run lint
npm run build
```

Backend security integration tests are available through `npm test` from `chat-server/`. This guide records the command only; consult the current [security verification status](SECURITY.md#verification-status) for the last recorded result. UI checks are `npm run lint` and `npm run build` from `chat-ui/`. Record only checks actually run.

## Existing Tailscale setup

The handoff records a tailnet-only Tailscale Serve URL at `https://spi.tail380dbe.ts.net:8443/`, proxying to the local Vite server. Vite explicitly allows this hostname in `chat-ui/vite.config.js`. This requires both local development processes to remain running. The backend remains on loopback and is reached through Vite's proxy. The exact restart commands and Serve disable command are in [HANDOFF.md](../HANDOFF.md).

This is a development arrangement, not public hosting. Do not use Tailscale Funnel or expose the app publicly before addressing [security blockers](SECURITY.md).

## Common checks

- UI cannot reach API: make sure the server is running on port 3000 and use the Vite URL, not a direct API URL.
- API returns `401`: log in again; bearer-token sessions expire after seven days by default and are lost on backend restart.
- Socket updates missing: check that Vite's `/socket.io` WebSocket proxy reaches the server.
- User/messages disappear or login token stops working: expected after a backend restart with the current in-memory store; log in again. Uploaded file bytes may remain without their metadata.
- Tailscale URL unavailable: verify Vite and backend are running and inspect the current Tailscale Serve mapping; do not change existing mappings for other apps.

## Server error watch

The Gateway automation **Chat server error monitor and repair** checks every 30 minutes for new backend entries in `chat-server/server_error.log`. It follows [`scripts/server-error-watch.md`](../scripts/server-error-watch.md), which documents the scan checkpoint and repair boundaries. The current server records unhandled request errors in this file; browser-console and Vite-only errors are not covered. The watcher leaves unresolved errors pending and reports blockers rather than discarding them.
