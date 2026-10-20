# Changelog

User-facing changes are listed newest first. Every completed entry should cite the real local Git commit hash; daily GitHub Release notes should cite the same hashes. Do not add guessed or placeholder hashes. Until this directory is a valid Git checkout, entries cannot receive trustworthy commit references.

## Unreleased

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
