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
- Git was reconnected after metadata repair. The working branch is `ChatFile`; the last observed remote refs were `origin/ChatFile` and `origin/ChatFile+Host` at `cb14eb3`, and `main` / `origin/main` at `a7c618f`. Local guide and documentation commits have not been pushed; inspect current refs before publishing.
- The working tree has uncommitted changes to `FEATURE_REQUESTS.md`, package manifests/lockfiles, and UI files. The project-guide commits are already in local history. Inspect and preserve the existing changes before staging or pushing; this handoff update does not include them.
- The previously recorded `/tmp/chat-git-metadata-backup-20261016` path is not present now. Earlier `git fsck` output reportedly included dangling commits with missing trees outside fetched branch history; that finding has not been rechecked. Do not garbage-collect unreachable objects until local history is reviewed.

## Runtime

Observed on 2026-10-16:

- No backend or Vite development process was found running.
- Tailscale Serve remains configured: `https://spi.tail380dbe.ts.net:8443/` → `http://127.0.0.1:5173` (tailnet-only). The URL will not serve the app unless the Vite and backend processes are running. Port 443 has a separate Serve mapping; preserve it.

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

## Invitation copying/filter/sort activation pending

The invitation row-copy API and unusable filtering are implemented and tested in isolated environments. The live backend has not been restarted for these changes, so `/api/admin/invites/:id/code` remains unavailable there and the complete unusable filter needs the new backend. Frontend sort/default active filtering can load through Vite. Activation requires a backend restart that loses current memory-only accounts, sessions and invitations; obtain owner approval for this new reset. Preserve existing runtime environment and network boundary. No push/public deployment.
