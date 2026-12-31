# Architecture and data flow

## Components

- **Browser UI (`chat-ui/`)** — React 19 app. `src/App.jsx` owns the logged-in session, active conversation, message history, polling, and Socket.IO listeners. `/admin` renders a separate administrator console with in-memory admin-token state. `src/components/` contains the login, sidebar, message, input, chat-window, and admin UI. `src/services/` wraps authentication, chat, and upload requests.
- **Vite (`chat-ui/vite.config.js`)** — development only: serves the UI and proxies `/api` and `/socket.io` to `http://127.0.0.1:3000`.
- **Production** — the backend serves the built `chat-ui/dist` itself ([`web.js`](../chat-server/web.js)): static files and the `/admin` page route are answered before CORS, rate limits and storage. Every request must carry an allowed `Host`, and `/internal` refuses proxied requests.
- **Backend (`chat-server/server.js`)** — CommonJS Express 5 HTTP API, Socket.IO server, bearer-token auth, a serialized durable cache backed by dual SQLite, and disk-backed upload/temp files.
- **Dependencies** — frontend dependencies and scripts are in `chat-ui/package.json`; backend dependencies and the `node --test` suite are in `chat-server/package.json`.

## Main data flows

### Login and authenticated requests

The UI posts username/password and, for new accounts, an invitation code to `POST /api/login`. Passwords use salted Node.js `scrypt`; successful login returns a random bearer token and expiry. The user UI stores the response in browser `localStorage` under `chat_session_v1` (the planned HttpOnly-cookie migration remains out of scope), sends the token in `Authorization` headers, and supplies it to Socket.IO as handshake auth. Sessions remain process-memory only. The independent `/admin` console signs in against `/api/admin/login`; its separate bearer token stays in React memory. The administrator hash is initially provisioned from the ignored external credential source, then retained in identity SQLite. See [API](API.md) and [Security](SECURITY.md).

### Conversations and messages

`App.jsx` loads chat lists, history, and incoming DM requests through `chatService.js`, refreshing every two seconds and processing `message:new` / `chat:update`. Private account-room `user:login` events refresh lists for existing tabs; `user:expired` is emitted before account-deactivation disconnect and clears the matching client session/chat state. `src/services/accountEvents.js` owns identity-filtered subscriptions and listener cleanup. These events are live-only, not global presence or session-token expiry notifications. First-contact private messages create a pending relation: the first message is delivered, up to five subsequent messages remain hidden from the recipient, and the requester may accept or reject. Server acknowledgements report send failure; rejected/over-limit messages show the generic failure marker. After acceptance, the pair can chat normally. Detailed contracts are in [API](API.md).

### Group membership and private lookup

Group creation adds the authenticated creator as the initial member. A current member may add another existing user by exact username or `#userId`; connected sockets for that user join the group room. Private conversation lookup resolves one exact username or `#userId`. Private history is filtered by the authenticated user, peer, and pending/accepted request state.

### File upload and download

`uploadService.js` computes a SHA-256 digest, calls `/api/upload/init`, tries an [instant upload](API.md#instant-upload) with `/api/upload/proof`, and otherwise sends sequential raw binary chunks and calls `/api/upload/complete`. The server verifies assembled size/hash before publishing/fsyncing bytes to the upload store. Completed files expire seven days after upload completion; download then returns `410` and message metadata marks the file `已過期`. Expiry copies file bytes to protected archive staging, which is compressed into weekly bundles and monthly bundles. Temporary upload cleanup skips active chunks/completions. Restart loses interrupted-upload state only; committed file metadata and bytes persist. Backend-confirmed missing bytes persist as unavailable status. Limits and cleanup settings are in [Operations](OPERATIONS.md).

### Shared file content

Every send has its own `files` record; records with the same SHA-256 and size may point to one `path` in `uploads/`, named after the first upload. A record's name, extension, owner and expiry come from the record, never from the path.

- After an expiry is committed, the next lifecycle pass deletes a path only when no record using it is live and every expired one has an archive copy whose checksum matches ([`releaseExpiredBytes`](../chat-server/server.js)). This also removes originals of files that expired before this behavior existed.
- A record expiring with content that is already archived points at that copy (`archiveSource` or `archivePath`), so it has no staging file or sidecar of its own, and later weekly bundles do not repeat the bytes. Its name and dates stay in its database record.
- Deleting or restoring an account does not touch file records. Backups copy each path once; snapshot verification accepts shared paths.
- Duplicates stored before this change are not merged. The database schema is unchanged.

**Rolling back** to an older server is safe for this data: it reads shared paths, never deletes `uploads/` files, answers `410` for expired records without reading them, and its snapshot verification uses the archive copy. It has no `/api/upload/proof`; a browser page loaded from the newer UI still uploads through `init`. Already removed originals are not recreated.

Uploaded audio/video plays through `POST /api/files/:fileId/ticket` followed by ranged `GET /api/media/:fileId`. The media route sits ahead of the `/api` rate limit and storage-transaction middleware: it takes the writer lock only for its access check, so a long stream does not block writes.

## Current data model and persistence

A user record may also hold `nickname`, `avatar` (`{file, version, type}`), `sftpName`, `authVersion`, `sftpAccess` (`requested`, `approved` or `declined`; absent means no SFTP) and `sftpRequestedAt`; records remain keyed by username and are re-keyed on rename. Avatar files are in `data/archive/avatars/`, so website backups include them; unreferenced files are removed at startup. `sftpName` keeps the SFTPGo account (and its quota use and home) stable across a rename, and `authVersion` makes the SFTP gateway drop connections opened before a password change or before SFTP was turned off. The database schema version is unchanged.

`chat-server/server.js` caches these structures; durable collections are committed by `storage.js` through `durability-gate.js`:

- `users`: keyed by username, with `userId`, `username`, salted password hash, registration date, and last-login time.
- `sessions`: bearer token to user ID and expiry timestamp.
- `messages`: message records with ID, sender, target type/ID, content, optional file ID, and timestamp.
- `groups`: group ID/name and member user IDs.
- `files`: metadata including checksum, original filename, size, MIME value, disk path, creator and creation time.
- `uploads`: in-progress upload metadata and chunk state.
- `invites`, `inviteHistory`, `dmRelations`, `adminSessions`: durable invitation redemption/history and private-request state, plus memory-only administrator sessions. History snapshots generator names and records redemption/revocation; expiry is derived at read time. History survives browser and backend restarts. Full historical token keys are retrievable only through the admin on-demand copy endpoint; inventory responses remain masked.
- `archivedUsers`: durable account snapshots used for explicit admin restoration; retryable mirror snapshots are also written under `data/archive/accounts/` with mode `0600`.

The filesystem archive layout is `data/archive/{accounts,files,staging,weekly,monthly}`. Weekly and monthly archives include manifests with input names, source timestamps, sizes, and SHA-256 checksums; a sidecar manifest records the resulting bundle checksum. Archive creation verifies the tarball before consuming weekly sources. Admin APIs list and download bundles and restore archived accounts.

Version-1 identity/chat SQLite use ATTACH with DELETE rollback journals and FULL synchronous commits, matching installation/generation metadata and entity-level diffs. A single writer/maintenance gate commits before HTTP success or socket delivery. Complete verified snapshots are published as no-overwrite `.zip.bak` ZIP files; bounded verified extraction and legacy-directory snapshots restore only into a new root. Backup locations are versioned project-relative settings; legacy saved locations retain their original resolution until explicitly saved. Settings and their audit rows are atomic. See [storage contracts and limits](STORAGE_DESIGN.md); the old running preview has not been cut over.

## Administrator workspace

The `/admin` console separates overview, archived-account management, registration invitations and archive browsing into navigation sections. Website conversation inspection has an unavailable-state page with no data source; the Agent page is described under [Agents](#agents). The UI uses admin APIs, including on-demand invitation copying, and keeps the existing memory-only admin session. Invitation filtering defaults to active-only; column sorting is client-side through `src/utils/invitations.js`. See [Administrator interface](ADMIN_UI.md) for data boundaries and review steps.

## Trust boundaries and limitations

The browser is untrusted; the server uses distinct user/admin bearer tokens for protected HTTP requests and authenticated sockets. The admin console is part of the same loopback-bound app, which the Tailscale Serve mapping exposes only to the Tailnet; admin APIs also require the admin credential. The prototype is still not production-ready: user tokens remain JavaScript-accessible, limits/session storage are process-local, and deployment hardening remains. See [Security](SECURITY.md) before exposing it publicly.

## Browser session validation and invalidation

`chat-ui/src/services/auth.js` validates cached session shape and centralizes matching-token invalidation for core user requests. `App.jsx` checks saved tokens with the server before rendering chat, offers Retry for unavailable initial verification, enforces local expiry, observes cross-tab storage clearing, and subscribes to authentication loss. It clears session/chat state and disconnects the socket on confirmed loss; stale async chat results cannot populate a newer session. Socket authentication errors invalidate login, while server disconnects trigger an authenticated HTTP check and transport failures alone retain login. Sessions remain memory-only. The local durable source preserves accounts across restart; activation on the old memory-only preview is separate. No cookie migration is included.

## Optional per-user SFTP boundary

The website remains the durable account/password/quota/never-expire and [SFTP approval](SFTP.md#access-on-request) authority. Only approved accounts are given a space; a turned-off account's space stays in the inventory, disabled, so its files are not purged. Its loopback secret-authenticated `gateway-auth`, `auth`, `begin`, `finish` and `tick` routes run without the HTTP/socket writer gate: activity goes to its own `sftp-activity.sqlite`, and `DurabilityGate` is taken only to change an account. `scripts/sftp-gateway.js` terminates SSH using pinned `ssh2`, authenticates to loopback-only SFTPGo with its host key pinned and one-use upstream tickets (website passwords cannot bypass the gateway), and serializes bounded SFTP packets. Before forwarding a request it obtains a bounded backend admission; successful activity is durably committed before the result is returned to the client. Lifecycle expiry respects admitted work, while failed/late/replayed work cannot refresh activity. REST polling is health/usage only, and cached deadlines never authorize personal-file purge. `scripts/sftp-supervisor.js` reconciles authoritative generations/quotas and closes/purges revoked homes. Two separately scheduled Python guardians enforce monotonic leases for SFTPGo and the gateway; Linux parent-death containment links both trees. Independent re-review of the new gateway and original activity-loss boundary remains pending; no activation. A private external root contains ID+generation homes, SFTPGo state, host key and durable tombstones outside website snapshot paths. Account/snapshot restore yields an empty new generation. [Protocol, arbitration, containment and operator details](SFTP.md).

## Agents

`chat-server/agent/` runs two separate [Pi](https://github.com/earendil-works/pi)
agents (`pi-agent-core`, `pi-ai`) with custom tools only; Pi's shell and file
tools, settings and context files are not loaded. `runner.js` is the single path
to the model and `budget.js` counts every request.

```
browser -> chat server -> Pi agent -> NVIDIA NIM
                             |
                             +-> sites.js (approved sites only) -> search, public pages
```

- `admin.js` and `admin-tools.js` serve `POST /api/admin/agent/ask`, mounted ahead
  of the storage gate so a model call never holds it. The private-chat tools exist
  only in a request with the switch on.
- `bot.js` starts after a message is committed and posts its reply through the
  same durable path as other messages.
- `bot.js` answers only beta users (`../beta.js`, a flag on the account record).
- `sites.js` is the site list, checked by `web.js` before every request and
  redirect, before the name is looked up. `web.js` also checks and pins every
  address. The list is `agent/sites.json`; changes are appended to
  `archive/agent/site-changes.jsonl`.
- Data under `CHAT_DATA_DIR`: `logs/events.log*` (rotated), `agent/memory/`, `agent/memory_admin_spi.md`,
  `archive/agent/private-reads.jsonl*` (backed up with the archive).
