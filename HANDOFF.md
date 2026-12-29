# Project handoff: Chat app

Updated: 2026-12-29. Sections after "Current state" are **historical** (October) and partly superseded.

## Current state — 2026-12-29

- The Pi (`ssh spi@spi`) runs commit `7a5988a` from `/home/spi/chat` (branch `ChatFile`): the backend alone on `127.0.0.1:3000` serves the built UI, started at boot by crontab. See [production start](docs/OPERATIONS.md#production-start-and-autostart).
- Tailnet-only: `https://spi.tail380dbe.ts.net:8443/` (admin at `/admin`).
- Development happens on branch `chat-admin`; GitHub pull request #4 into `ChatFile` is open.
- SFTP is **not activated**. SFTPGo 2.7.6 is unpacked in `/home/spi/sftpgo-2.7.6`. The independent re-review says [do not activate yet](docs/SFTP.md#re-review-before-activation-2026-12-29).
- ClamAV is installed but stopped, and uploads are not scanned yet. See [ClamAV](docs/OPERATIONS.md#clamav).
- Data backups made before deployments are `/home/spi/chat-data-backup-2026122*`. There is no scheduled backup.

## What this is

A prototype React/Vite chat UI and Node/Express + Socket.IO server. The UI supports public, group, and private chats, username/password login with invitation-required registration, bearer-token sessions, and chunked file uploads. Start with the [project guide](README.md); detailed behavior and interfaces are in `docs/`.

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

## Working-tree reconciliation — 2026-10-19

[Review inventory and check results](docs/WORKING_TREE_REVIEW.md) classify the existing manifest/lockfile, upload-client, line-ending, and authorization-review changes. Existing code and lockfiles were preserved; only documentation was reconciled. No commit, push, deployment, service restart, or Tailscale change was performed. Lifecycle work remains awaiting user verification; the authorization review is complete but its two findings remain unresolved. Historical Git/runtime observations below were not refreshed by this review.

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

Important launch blockers remain: two unresolved authorization findings (the route/event review is complete), broader concurrency/security review, JavaScript-readable `localStorage` token, process-memory sessions and application data, no durable storage/backup-restore process, and deployment hardening/monitoring. Do not use sensitive data or expose through Tailscale Funnel/public hosting until the relevant blockers in `docs/SECURITY.md` are resolved.

## Invitation copying/filter/sort activation pending

The invitation row-copy API and unusable filtering are implemented and tested in isolated environments. The live backend has not been restarted for these changes, so `/api/admin/invites/:id/code` remains unavailable there and the complete unusable filter needs the new backend. Frontend sort/default active filtering can load through Vite. Activation requires a backend restart that loses current memory-only accounts, sessions and invitations; obtain owner approval for this new reset. Preserve existing runtime environment and network boundary. No push/public deployment.

## Durable SQLite / Admin maintenance local handoff — 2026-10-20

- Implementation commits: `f786412` and `bf92974`. Read [storage contract/cutover](docs/STORAGE_DESIGN.md) and [executed evidence / untested gates](docs/STORAGE_VERIFICATION.md). Local source only; preview PID 259936 was not restarted/reconfigured. No production database migration, live deletion, push or deployment.
- Full current working-tree serial backend run: 38 real passes, 2 executing failing pre-existing authorization TODOs, no other failures. Seventeen new storage/integration scenarios pass; frontend unit tests 8/8 and changed-component lint/build pass. Whole-tree lint still fails with 274 errors in existing files. Independent stronger security/data review and Luna UI/browser acceptance remain parent-owned gates.
- Backup destination/retention are deliberately unset; configure in Admin only after separate activation. The old process has no supported coherent memory exporter; preserve it until separately reviewed export or explicit state-loss acceptance. Do not run the new source against a live root or treat disk archives as full old-memory recovery.
- Baseline dirty files/review artifacts were selectively preserved, not swept into the storage commit. Legacy security tests now use disposable roots. Initial synthetic default-root test artifacts were provenance-checked and preserved at `/tmp/chat-storage-initial-synthetic-preserved/`; they are not an activation database.
