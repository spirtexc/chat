# Architecture and data flow

## Components

- **Browser UI (`chat-ui/`)** — React 19 app. `src/App.jsx` owns the logged-in session, active conversation, message history, polling, and Socket.IO listeners. `/admin` renders a separate administrator console with in-memory admin-token state. `src/components/` contains the login, sidebar, message, input, chat-window, and admin UI. `src/services/` wraps authentication, chat, and upload requests.
- **Vite (`chat-ui/vite.config.js`)** — serves the UI and proxies `/api` and `/socket.io` to `http://127.0.0.1:3000` during development.
- **Backend (`chat-server/server.js`)** — CommonJS Express 5 HTTP API, Socket.IO server, bearer-token auth, in-memory records, and disk-backed upload/temp files.
- **Dependencies** — frontend dependencies and scripts are in `chat-ui/package.json`; backend dependencies and the `node --test` suite are in `chat-server/package.json`.

## Main data flows

### Login and authenticated requests

The UI posts username/password and, for new accounts, an invitation code to `POST /api/login`. Passwords use salted Node.js `scrypt`; successful login returns a random bearer token and expiry. The user UI stores the response in browser `localStorage` under `chat_session_v1` (the planned HttpOnly-cookie migration remains out of scope), sends the token in `Authorization` headers, and supplies it to Socket.IO as handshake auth. Sessions remain process-memory only. The independent `/admin` console signs in against `/api/admin/login`; its separate bearer token stays in React memory. The administrator password hash is held in ignored local `chat-server/admin-auth.json` unless process environment credentials override it. See [API](API.md) and [Security](SECURITY.md).

### Conversations and messages

`App.jsx` loads chat lists, history, and incoming DM requests through `chatService.js`, refreshing every two seconds and processing `message:new` / `chat:update`. Private account-room `user:login` events refresh lists for existing tabs; `user:expired` is emitted before account-deactivation disconnect and clears the matching client session/chat state. `src/services/accountEvents.js` owns identity-filtered subscriptions and listener cleanup. These events are live-only, not global presence or session-token expiry notifications. First-contact private messages create a pending relation: the first message is delivered, up to five subsequent messages remain hidden from the recipient, and the requester may accept or reject. Server acknowledgements report send failure; rejected/over-limit messages show the generic failure marker. After acceptance, the pair can chat normally. Detailed contracts are in [API](API.md).

### Group membership and private lookup

Group creation adds the authenticated creator as the initial member. A current member may add another existing user by exact username or `#userId`; connected sockets for that user join the group room. Private conversation lookup resolves one exact username or `#userId`. Private history is filtered by the authenticated user, peer, and pending/accepted request state.

### File upload and download

`uploadService.js` computes a SHA-256 digest, calls `/api/upload/init`, sends sequential raw binary chunks, and calls `/api/upload/complete`. The server verifies assembled size/hash before moving bytes to the upload store. Completed files expire seven days after upload completion; download then returns `410` and message metadata marks the file `已過期`. Expiry moves file bytes to protected archive staging, which is compressed into weekly bundles and monthly bundles. Temporary upload cleanup skips active chunks/completions. Restart loses active upload/file metadata; disk archives and file bytes remain on disk. Limits and cleanup settings are in [Operations](OPERATIONS.md).

## Current data model and persistence

`chat-server/server.js` keeps these process-local structures:

- `users`: keyed by username, with `userId`, `username`, salted password hash, registration date, and last-login time.
- `sessions`: bearer token to user ID and expiry timestamp.
- `messages`: message records with ID, sender, target type/ID, content, optional file ID, and timestamp.
- `groups`: group ID/name and member user IDs.
- `files`: metadata including checksum, original filename, size, MIME value, disk path, creator and creation time.
- `uploads`: in-progress upload metadata and chunk state.
- `invites`, `inviteHistory`, `dmRelations`, `adminSessions`: process-local invitation redemption, masked administrative invitation history, private-request state, and administrator sessions. History snapshots generator names and records redemption/revocation; expiry is derived at read time. History survives browser reloads, not backend restarts. Full historical token keys are retrievable only through the admin on-demand copy endpoint; inventory responses remain masked.
- `archivedUsers`: account snapshots used for explicit admin restoration during the current process; account snapshots are also written under `chat-server/archive/accounts/` with mode `0600`.

The filesystem archive layout is `chat-server/archive/{accounts,files,staging,weekly,monthly}`. Weekly and monthly archives include manifests with input names, source timestamps, sizes, and SHA-256 checksums; a sidecar manifest records the resulting bundle checksum. Archive creation verifies the tarball before consuming weekly sources. Admin APIs list and download bundles and restore archived accounts.

There is no database or migration layer. Users, groups, messages, sessions, and active uploads disappear when the server restarts. File/account archive artifacts are on disk, but lost message/file metadata and DM state are not reconstructed on restart. This is not a durable backup/restore system.

## Administrator workspace

The `/admin` console separates overview, archived-account management, registration invitations and archive browsing into navigation sections. Website conversation inspection and OpenClaw Agent chat have independent unavailable-state pages; neither is connected to a data source or Gateway. The UI uses admin APIs, including on-demand invitation copying, and keeps the existing memory-only admin session. Invitation filtering defaults to active-only; column sorting is client-side through `src/utils/invitations.js`. See [Administrator interface](ADMIN_UI.md) for data boundaries and review steps.

## Trust boundaries and limitations

The browser is untrusted; the server uses distinct user/admin bearer tokens for protected HTTP requests and authenticated sockets. The admin console is under the same loopback-bound Vite app, which the existing Tailscale Serve mapping exposes only to the Tailnet; admin APIs also require the admin credential. The prototype is still not production-ready: user tokens remain JavaScript-accessible, limits/session storage are process-local, application data is volatile, and deployment hardening remains. See [Security](SECURITY.md) before exposing it publicly.

## Browser session validation and invalidation

`chat-ui/src/services/auth.js` validates cached session shape and centralizes matching-token invalidation for core user requests. `App.jsx` checks saved tokens with the server before rendering chat, offers Retry for unavailable initial verification, enforces local expiry, observes cross-tab storage clearing, and subscribes to authentication loss. It clears session/chat state and disconnects the socket on confirmed loss; stale async chat results cannot populate a newer session. Socket authentication errors invalidate login, while server disconnects trigger an authenticated HTTP check and transport failures alone retain login. Server data and sessions are still memory-only; this change does not preserve users across a backend restart or migrate to cookies.
