# Changelog

User-facing changes are listed newest first. Every completed entry should cite the real local Git commit hash; daily GitHub Release notes should cite the same hashes. Do not add guessed or placeholder hashes. Until this directory is a valid Git checkout, entries cannot receive trustworthy commit references.

## Unreleased

- Staged rollout, not yet on any server: the administrator picks beta users in a new Beta tab, and only they can use `agent` (mentions, private messages, `/memory`); others are told it is not open to them yet. The list starts empty. Commit: `acd03ba`.

- Agents, not yet on any server and not tried with a real model. The administrator gets an Agent page: reminders, and questions about logs and accounts, reading private chats only with a per-question switch. Users can message `agent` or `@agent` it. The agents contact only web sites the administrator approved. The assistant's messages embed nothing. Users can list (`/memory`) and delete (`/memory delete 3`) what it remembers; the admin agent has its own memory with the same commands, and full memories are summarised. Both need an NVIDIA API key and Node 22.19+. Commits: `8b817fc`, `41797db`, `289c144`.

- The admin page is called spichat admin, in the browser tab and on the page. On the public server since 2026-12-31. Commit: `9f629eb`.

- The browser tab is now called spichat and has an S-shaped chat bubble icon. On the public server since 2026-12-31. Commits: `02f2424`, `f995ebe`.

- Phones: the message box is no longer cut off when the page opens, and the top bar with your name and Logout no longer disappears after typing. On the public server since 2026-12-30. Commit: `d413cf8`.

Since 2026-12-30 the site runs on a public HTTPS server (administration stays private) with daily pulled backups. Setup: [deploy/vm](deploy/vm/README.md).

- SFTP is on for approved accounts, over the private network only, with its own account and a 10 GB space. Admin backups now work on the public server, and the second copy follows the count set in Storage & maintenance. Commit: `15a5847`.

- Security fix (high): after a failed request had been rolled back, a made-up token could pass the administrator check; only the token a sign-in returned works now. Files with Chinese and other non-Latin-1 names can be downloaded, and malformed inputs are refused instead of causing a server error. Needs a restart, which signs everyone out. Running on the Pi since 2026-12-30. Commit: `587d1eb`. See [security status](docs/SECURITY.md#fixed-sign-in-bypass-after-a-rolled-back-transaction).

Everything under Unreleased up to `5483aab` is running on the Pi (updated 2026-12-30; not a release). "Needs ... rebuild/restart" notes on them are already done. SFTP itself is not activated.

- You can now send text and files to yourself: the chat is called **Saved messages / 收藏**, needs no message request and only you can read it (start it with **+** under Private and your own username). A refused send now shows why under the bubble, and a refused file shows its name. Commit: `5483aab`.

- Sending a file the server already has now finishes without uploading it again, after your browser proves it holds the whole file. Each send keeps its own name, sender and seven days, and identical content is stored once; the upload copy is removed when every send of it has expired (the admin archive keeps one), including originals of files that expired earlier. Someone who has a file can tell that the server already has it. Files are still not virus scanned. Commit: `434e208`.

- SFTP writes one file at a time per user, so parallel uploads can no longer exceed the approved quota; further uploads wait their turn. Resizing files, renaming or deleting a file while it uploads and similar ways around the quota are refused. FileZilla and WinSCP may time out on waiting uploads (untested): use one transfer at a time. SFTP is still not activated. Commit: `448af91`.

- SFTP is now opened only for accounts the administrator approves. Users request it from their profile panel and see the status and their total, used and remaining space; the administrator approves with a size, declines, resizes or turns it off (files are kept). Every existing account starts without access. Needs a UI rebuild and a backend (and, if SFTP runs, supervisor) restart; stop the supervisor before rolling back. Commits: `d84c997`, `8091c25`.

- SFTP hardening from the independent review: slow uploads and restarts no longer stop it, it no longer copies the whole chat database per request, sign-in floods and idle connections are limited, and a wrong data directory can no longer delete personal files. SFTP is still not activated. Needs a backend restart. Commits: `ce3b2b1`, `950a81e`, `528ce32`, `3009a7d`.

- Large avatar pictures are now shrunk automatically instead of being refused. Animated GIFs stay animated (smaller, sometimes with fewer frames); if a browser cannot do that, the first frame is saved and you are told. Needs a UI rebuild. Commit: `9e0c353`.

- Click your name at the top left to edit your profile: nickname, avatar picture, username, password, interface language (English, 繁體中文, 简体中文), invitations and account deletion (now asks you to type your username). Needs a UI rebuild, a backend restart and, if SFTP runs, a supervisor restart. Commits: `dca7d08`, `d0a6d73`, `0e294f3`, `ed2f4fb`.

- The invitation card no longer shows "You have no invitation slots available" above your existing codes. Needs a UI rebuild. Commit: `c9dbadd`.

- SFTP: large or many pipelined uploads and downloads no longer drop the connection, and the OpenSSH `sftp` client now connects and exits normally. SFTP is still not activated. Commits: `9f95b3f`, `fac114a`.

- **Invite** now opens a card with the full code, a Copy button, whether it is unused, used or expired, and its expiry time, instead of a browser pop-up. Your outstanding codes are listed there too, and administrators can open a code from the invitation list with **Show**. Needs a UI rebuild. Commit: `1d03fa3`.

- Uploaded videos and audio now stream: playback starts before the download finishes and you can seek. A message that is only a YouTube, image or video link shows just the player or image with an "Open original" link. Needs a UI rebuild and backend restart. Commit: `a71c298`.

- Run the chat from built files without the Vite development server: the backend serves the UI (including `/admin`) with caching headers, a Host check and no proxied access to internal routes; new scripts start it, restart it on failure and start it at boot through `crontab`; a data lock left by an earlier boot no longer blocks startup. Commit: `70e9912`.

- Security: a DM recipient can no longer download or re-share attachments from queued or rejected messages with a known file ID, including after the sender deletes their account (which previously also revealed the hidden messages). Sending from an expired account's open connection is rejected with a reply and does not revive it. Needs a backend restart. Commit: `91fcd4f`.

- Stop all users sharing one rate limit behind the proxy, so one person's failed sign-ins or many open tabs no longer block everyone. Sign-in attempts are limited per client, signed-in requests per account (900/minute), and failed passwords per account (30 per 15 minutes). Needs a backend restart, which signs everyone out. Commit: `6bceb7e`.

- Fix links pasted back to back showing as one link with one image; a repeated link now displays as often as posted (up to 20 embeds per message); line breaks in messages are kept. The message box is now multi-line: Enter sends, Shift+Enter adds a line, and a link pasted right after a link gets a space. Commit: `fcd3b28`.

- Fix chat history jumping back to the latest message while reading older ones. Opening a chat starts at the latest message; new messages follow only when already near the bottom or when you send. Commit: `ae55cf1`.

- Show and play media inside chat messages: linked images/GIF/WebP, mp4/webm and audio files, YouTube videos (privacy-enhanced embed, no autoplay) and uploaded image/video/audio files, keeping the link or Download. Other web links are now clickable. Uploaded files are still fetched with the signed-in user's authorization header; no server change. Linked media makes the viewer's browser contact the linked host. Commit: `9ab64e1`.

- Repair lost SFTP activity/false expiry using a pinned-ssh2 gateway, single-use upstream credentials and per-request durable begin/finish arbitration; preserve successful stat activity across immediate disconnect and 900-ms supervisor pause, and never purge from cached deadlines. Both gateway and SFTPGo retain independent monotonic guardians. Focused real-protocol/storage/persistence/lifecycle/backup checks 44/44 pass; adapted original activity/guardian repros pass in the owning lane. Independent security re-review of the new boundary and owner verification remain pending; no live activation, public exposure, push or release. Commit: `100c1df`.

- Fix suspended-supervisor access leakage with an independently scheduled Python guardian and absolute monotonic lease; preserve kernel parent-death containment across both descendants. Real SFTPGo protocol/registry/backup checks 5/5 plus adapted independent SIGSTOP/backend-outage repro pass; exact `9f4926f` SFTP/storage/persistence/lifecycle checks 35/35. Independent HIGH lost closed-session activity/erroneous-expiry finding remains unresolved; activation blocked. Commit: `9e0313b`.

- Add optional per-chat-user SFTPGo integration with isolated personal spaces, default 5 GB, individual Admin quota/used-capacity/creation/expiry and Never expires controls. Share website/SFTP inactivity activity, revoke and purge expired homes, exclude personal bytes from website backups and rotate restored accounts to fresh spaces. Linux supervisor/control lease and kernel parent-death containment fail access closed; purge/authority failures remain visible and retry. Exact committed extraction 29/29 focused tests including real SFTPGo protocol, frontend build/scoped lint; synthetic Chromium desktop/mobile checks pass. Independent review/owner verification and live setup remain; no installation, restart, public listener, push or release. Commit: `ac0b689`.

- Keep long backup filename/location previews and saved paths inside mobile layouts using component-local wrapping. Same-reviewer Chromium acceptance passes default/custom/blank/omitted names, disposable save/reload, validation/conflict handling and accepted 96-character names/128-character locations at 320px and 390px; component lint/build pass. Independent exact-source backend checks: 29/29. No live settings/service changes, restart or deployment. Fix: `2f9efeb`.

- Add populated project-relative backup locations with actual-path previews, configurable limited numeric UTC filename formats and genuine verified `.zip.bak` archives; preserve legacy destinations/directory restores, reject collisions without overwrite, bound safe extraction and retain durable publication/recovery-point checks. Show revision-conflict guidance only for HTTP 409. Exact committed extraction: 29/29 focused tests, frontend build and component lint pass with installed dependency reuse. Full working suite: 50 passes plus two existing failing authorization TODOs. Browser/live activation, physical/off-host and Windows filesystem behavior unverified; no live restart/settings change, push or deployment. Commit: `48a2f3d`.

- Fix Windows/Linux launchers rejecting Tailnet browser requests when private exact-origin configuration was omitted: support explicit `--env-file` paths via Node native parsing, validate backend config before launching, and print allowed origins without credentials. Local-only defaults and occupied-port refusal remain. Seven isolated checks and syntax checks pass; Windows runtime unverified. Implementation does not restart live services. Commit: `b357ae4`.

- Add executable `docs/run.bat` (Windows, two service consoles) and `docs/run.sh` (Linux, supervised owned process groups), using existing npm scripts with shared dependency/runtime/port checks and no automatic installs or replacement of existing services. Syntax checks and nine isolated stub/preflight scenarios pass; Windows runtime remains unverified. Update RUN.md and entry links. No live start/restart, push or deployment. Commit: `f720e65`.

- Add a Traditional Chinese server startup guide at `docs/RUN.md`, linked from README and Operations, covering prerequisites, dependency installation, separate backend/frontend commands, health checks, environment settings, stopping and troubleshooting. Preserve the old memory-only preview cutover warning. Source/link checks only; no live service action, push or deployment. Commit: `75afc89`.

- Close HTTP/socket/background admission consistently after save/COMMIT failure, and durably publish backups/restores by syncing nested directory trees and destination ancestors before success or old-backup pruning. Targeted durability checks 24/24; full backend 45 actual passes with two existing failing authorization TODOs. Astra round 2 passes both findings (independent 24/24 plus probes); scoped Luna native Chromium acceptance includes actual maintenance success, cleanup failure/last-success/error and recovery. Backup-failure UI and physical/live cutover remain untested; owner verification remains, not release approval. No live service action. Commit: `48421b0`.

- Drain active async storage writers before shutdown releases database ownership; stage deferred file expiry during manual archive runs and allow safe Admin restoration from durable pending snapshots. Affected lifecycle/storage checks: 23/23 pass; no live service action. Commit: `bf92974`.

- Persist accounts/invitations separately from chat/file metadata in project-contained dual SQLite; commit before responses/events; retain logout-on-restart. Add Admin Storage & maintenance policy/audit, honest setup/outcomes, quiescent verified complete backups/new-root restore, calendar-month cleanup and backend-confirmed missing attachments. Isolated crash/rollback/restore/permission checks pass; two existing authorization TODOs remain, full lint remains failing in unrelated files, and independent review/scoped UI results are recorded in the storage verification guide. Owner verification, backup-failure UI and live cutover remain open. No live restart, migration, push or deployment. Commit: `f786412`.

- Replace backend auto-repair with Nemotron-only sanitized log classification and idempotent Workboard backlog creation. Confirmed card receipts gate checkpoints; clean scans have a deterministic condition gate, and monitoring history stays visible. Real provider/tool lifecycle and five isolated checks passed; natural timer/restart recovery not observed. No application repair, restart, push or deployment. Commit: `0f75a40`.

- Click masked administrator invitation tokens to copy full original codes on demand; default to usable codes only with a “Show unusable codes” toggle including expired/redeemed/revoked history; toggle ascending/descending from all five headers. Build/lint, frontend/lifecycle and Chromium clipboard/error/filter/sort checks pass. New backend API activation awaits an approved restart/reset; no live restart or public release. Commit: `76726c9`.

- Verify saved user sessions with the backend before opening chat, clear matching cached login/chat state on protected API 401, socket authentication rejection or local expiry, and propagate logout across tabs. Preserve tokens during network/non-auth errors with initial-verification Retry; ignore stale old-token responses. Frontend unit/build/lint, isolated real-restart browser checks and read-only Tailnet stale-token checks passed. No live backend restart or data reset. Commit: `c28fb80`.

- Auto-dismiss administrator success notices after five seconds and clear them across navigation; add admin-only masked invitation history with generator/timestamps/status, opt-in expired codes and periodic/manual refresh. Preserve code copying, single-use redemption and quotas. Build/lint, lifecycle and isolated browser checks passed; private preview backend restarted after owner approval of its memory-only data reset; real admin UI verification remains pending. Commit: `2534274`.

- Add private same-account `user:login` and `user:expired` realtime notifications, refresh existing tabs on login, and clear local chat/session state before account-deactivation disconnect. Document live-only contracts and add protocol/client subscription tests. Local-only; no deployment. Commit: `43cc0c4`.

- Restore the Tailnet administrator preview using explicit exact-origin runtime configuration; document restart commands. HTTPS admin page and authentication/origin boundaries checked; owner login verification pending. No public deployment. Commit: `601df14`.

- Reorganize `/admin` into a responsive sidebar/workspace with archived-account search and restore, invitation generation/copy, searchable archive bundles and separate clearly unconnected website-record/Agent pages. Add honest data counts, operation feedback, duplicate-submit guards and expired-session logout recovery. Build/component lint and isolated Chromium UI checks passed; owner verification pending. Local-only; no push/deployment. Commit: `e3fda7b`.

- Harden loopback runtime configuration and external administrator credential paths, remove identifying/debug backend logs, add a bounded health probe, and document private HTTPS/WSS, monitoring and recovery gates. Complete operational readiness remains blocked on durable storage/session decisions and live operator validation. Local-only; not deployed. Commit: `0a70b8e`.

- Add invite-only registration, DM requests, account archival/restore, seven-day file expiry, protected weekly/monthly archives, and a Tailnet/local-only administrator console. Commit: `2640eda`.

- Add an incremental checkpointed watcher for new backend error-log entries and document its scheduled repair workflow. Commit: `314ae4f`.
- Log login rejection categories, login-handler errors, and login rate limiting to the backend terminal without recording credentials. Commit: `77db5be`.
- Allow the existing tailnet-only Tailscale Serve hostname in Vite so the app can be opened through its configured URL. Commit: `94efcc7`.
- Refreshed the handoff's observed runtime and Git state, noted the missing historical metadata-backup path, clarified remote tracking without a volatile ahead count, and documented exact per-user/global outstanding-upload quotas in the API guide. Commits: `d5ee9ab`, `e34b9ee`.
- Replaced the default project entry point with a complete guide covering setup, product status, architecture, APIs/events, security blockers, operations, handoff, and the documentation-maintenance standard. Commit: `8545810`.
- Hardened chat-server authorization, session handling, and upload integrity/resource controls; stale cleanup now preserves active chunk writes, rejects late chunks, and expires uploads at a hard maximum lifetime. Added security integration coverage. Commit: `5f79b71`.
