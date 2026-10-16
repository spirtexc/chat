# Project handoff: Chat app

Updated: 2026-10-16

## What this is

A prototype React/Vite chat UI and Node/Express + Socket.IO server. The UI supports public, group, and private chats, username/password login with auto-registration, bearer-token sessions, and chunked file uploads. Start with the [project guide](README.md); detailed behavior and interfaces are in `docs/`.

## Current location and files

- Project root: `/home/spi/chat`
- `chat-server/server.js`: API, Socket.IO, in-memory data store, file upload/download handling.
- `chat-ui/src/`: React chat UI and API/upload clients.
- `chat.zip` remains at `/home/spi/chat.zip`.
- The earlier `/home/spi/chat` contents were moved to XDG Trash before this archive was extracted: `/home/spi/.local/share/Trash/files/chat`.
- GitHub remote: `https://github.com/spirtexc/chat.git`.
- Git was reconnected by restoring missing `.git/HEAD` and `.git/config` and adding the remote object pack. Current branch: `ChatFile` at `cb14eb3`, tracking `origin/ChatFile`; `origin/ChatFile+Host` points to the same commit, and `main` is `a7c618f`.
- Working tree has many uncommitted local app/config changes and new documentation. It differs from both GitHub branches; inspect and preserve those changes before staging/pushing. No commit or release was created as part of reconnection.
- A pre-repair Git metadata backup is at `/tmp/chat-git-metadata-backup-20261016`. `git fsck` reports dangling commits with missing trees outside the fetched branch history; do not garbage-collect them until local history is reviewed.

## Runtime

Currently running locally:

- API: `127.0.0.1:3000`
- Vite UI: `127.0.0.1:5173`
- Tailscale Serve: `https://spi.tail380dbe.ts.net:8443/` → `http://127.0.0.1:5173` (tailnet-only). Port 443 already had another Serve mapping, which was preserved.

The server's bind address in `chat-server/server.js` was changed from `0.0.0.0` to `127.0.0.1` so the backend is not directly exposed on LAN interfaces. Vite was launched with an exact allowed-host environment entry for the Tailscale hostname.

To restart after the current processes stop:

```sh
cd /home/spi/chat/chat-server && npm start
```

In another terminal:

```sh
cd /home/spi/chat/chat-ui
__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=spi.tail380dbe.ts.net npm run dev -- --host 127.0.0.1
```

Tailscale Serve is configured in the background and persists independently of these two dev processes. To disable only this app's Serve mapping:

```sh
tailscale serve --https=8443 off
```

Dependencies were installed in both subprojects using `npm ci --ignore-scripts --no-audit --no-fund`. The previous smoke check observed HTTP 200 for `/` and HTTP 400 for `/api/chats` without authentication; that latter response predates the bearer-token requirement and is not a valid current contract. Current interfaces are documented in `docs/API.md`. For current security verification results see `docs/SECURITY.md`.

## Security status — do not use for sensitive chats

Several foundational controls were added locally: salted password hashing, bearer-token authentication for protected HTTP routes and Socket.IO, sender/room authorization, exact-origin CORS, initial rate/input limits, and upload size/integrity/ownership controls. The current status and verification are maintained in [Security](docs/SECURITY.md); do not rely on this handoff as the detailed security inventory.

Important launch blockers remain: open auto-registration, incomplete full authorization/concurrency review, JavaScript-readable `localStorage` token, process-memory sessions and application data, no durable storage/backup-restore process, and deployment hardening/monitoring. Do not use sensitive data or expose through Tailscale Funnel/public hosting until the relevant blockers in `docs/SECURITY.md` are resolved.
