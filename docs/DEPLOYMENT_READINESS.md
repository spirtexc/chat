# Local/Tailnet deployment hardening and operational readiness

## Scope and current result (2026-10-19)

This work changes local source only. No running service, Tailscale mapping, firewall, public DNS, scheduler, or alert destination was changed. Do not use Funnel, wildcard listeners, router forwarding, or public ingress. The existing Serve setup is documented in [Operations](OPERATIONS.md); its live TLS/WebSocket behavior was not verified by this card.

| Area | Current implementation / remaining work |
| --- | --- |
| Listener | `runtime-config.js` permits only literal `127.0.0.1`/`::1`; invalid ports fail startup. No trust-proxy setting is enabled. |
| Origins | Exact HTTP(S) origins from `CORS_ORIGINS`; defaults are local Vite origins only. Empty lists, wildcards, credentials, paths and malformed values fail. This is browser policy, not a network ACL or TLS enforcement. Non-browser clients may omit Origin. |
| TLS / WSS | TLS terminates at existing tailnet-only Serve, not Node/Vite. Remote browser origins must explicitly use HTTPS. UI API paths and Socket.IO are same-origin; HTTPS pages use secure transport through ingress. Actual certificate/upgrade checks remain unverified. |
| Credentials | External `ADMIN_AUTH_PATH` hash file or paired `ADMIN_USERNAME`/`ADMIN_PASSWORD`; no baked-in credential. Existing default hash file remains supported. Missing credentials disable admin login. Partial environment overrides fail startup. |
| Errors / logs | Generic HTTP errors, login errors without exception messages; routine logs omit conversation/user/socket/upload IDs. File-stream errors return generic failure or close an already-started response. New error logs are created mode 0600; existing file permissions are not changed. No exception stack/body/token logging added. |
| Monitoring | Liveness endpoint and one-shot probe provided; existing 30-minute error watch covers only unhandled request errors. No new scheduling/delivery configured. |
| Backup / restore | Local dual-SQLite snapshot/restore is isolated-tested; live cutover/export and independent review remain pending. Lifecycle archive bundles are not full backups. |

## Configuration and secrets

[`chat-server/.env.example`](../chat-server/.env.example) contains placeholders only. Node does not automatically load `.env`; on a Node version supporting `--env-file`, use an absolute private file:

```sh
cd chat-server
node --env-file=/absolute/private/chat-server.env server.js
```

Do not run this command against the existing service as part of review: restarting destroys current in-memory data. Keep private config/hash files outside the checkout, owner-readable only (0600), in a 0700 parent. Keep a separate protected copy of the hash/config and required recovery instructions. Prefer the hash file over plaintext environment credentials; never put passwords into shell history, Vite variables, source, screenshots, or incident reports. The app has no signing-secret variable: tokens are random and server-memory backed.

Before any separately authorized restart using the existing Tailnet URL, explicitly include its exact HTTPS origin, including `:8443`, in `CORS_ORIGINS` along with any required loopback development origins. Removing the previous machine-specific default does not affect the running process until restart. Never use `*`. Vite's existing allowed hostname remains as configured; it is not an authorization boundary. `CHAT_DATA_DIR` selects the durable root in local source; it cannot import memory from the existing old process. It does not relocate the default admin hash or error log; use `ADMIN_AUTH_PATH` for the hash. Error-watch paths remain as documented in its own guide.

## HTTPS/WSS verification before a later authorized service change

1. Inspect `tailscale serve status` read-only and confirm only intended tailnet ingress targets loopback. Do not alter mappings for other apps. Confirm no Funnel/public forwarding is enabled through the host owner's configuration review.
2. Inspect listeners (`ss -ltnp` on Linux); backend and Vite must remain loopback. Keep Express proxy trust disabled unless a separate reviewed ingress design replaces direct-peer rate limits. Today proxied users share the ingress peer's rate bucket.
3. From an authorized Tailnet browser, confirm the HTTPS certificate is valid for the configured hostname and `/api` traffic is HTTPS. Verify `/socket.io` upgrades use WSS (or encrypted HTTPS polling) without mixed-content failures and authenticated messaging works. Do not record bearer tokens in evidence.
4. From outside the Tailnet, the app must not be reachable. Node itself serves HTTP only on loopback; there is no plaintext external listener or redirect configured by this work. A successful local CORS/test probe does not prove this external boundary.
5. Recheck allowed and denied origins, both polling and direct WebSocket, after any ingress/session change. Browser cookie/CSRF migration remains a [pending decision](SESSION_SECURITY_DESIGN.md), not part of this implementation.

## Monitoring and incident response

`node scripts/check-health.cjs` probes the backend only, times out after three seconds, rejects non-loopback/credentialed/redirect URLs, and bounds the response to 1 KiB. `CHAT_HEALTH_URL` may override its loopback HTTP URL and port. Output contains no target URL or diagnostic body. `/healthz` is unauthenticated and reports no account, path, version, or capacity information. Vite does not proxy this endpoint; probe Node directly.

Proposed operator checks (not installed): probe every minute; alert after three consecutive failures and on recovery; inspect disk free bytes/inodes at least every five minutes and warn below 15% free or one day's observed growth, whichever is more conservative. Alert on repeated `[ARCHIVE]`, `[ACCOUNT]`, `[FILES]`, `[UPLOAD]` and `[SERVER]` failures in supervised stderr, unexpected restarts, or growth in error logs. A live process can still have failing archive jobs or full disk. Track expected closed-week/month bundles and checksums when eligible source data exists; no bundle can also mean no eligible data, not necessarily a failure.

The existing [error watch](../scripts/server-error-watch.md) is narrower: it scans only the generic unhandled-request file, not all stderr, UI failures, liveness, disk, or backup freshness. Its presence is not comprehensive monitoring. The owner must choose a supervisor, alert destination and storage/backup objectives before enabling these proposed checks. No outbound messages or new cron jobs were sent/created.

On an incident:

1. Preserve the current process and note time, health status, stderr categories, disk state and recent change; do not paste credentials, messages, or raw archive data into tickets.
2. If exposure is suspected, have the operator disable only this app's ingress and preserve evidence. Revoke affected app sessions through logout where possible; a restart revokes all sessions but loses all live records, so it is not a routine first response.
3. For disk/archive failures, avoid deleting uploads/staging/account archives or forcing lifecycle jobs. Collect a protected disk copy and diagnose space/permissions. Fix capacity without silently changing retention.
4. Roll back code/config only after considering restart data loss and preserving disk artifacts. Git rollback cannot restore in-memory application state. Record checks and unresolved limits before resuming access.

No log rotation is installed. Keep existing logs owner-readable, monitor growth, and coordinate rotation with the offset-based watcher; the watcher detects identity/anchor changes after migration, but rotation during a pending snapshot deliberately blocks acknowledgement until operator reconciliation. Bytes removed before scanning cannot be recovered. Do not silently truncate unresolved entries. A deployment supervisor's bounded stderr retention and rotation policy require separate operator setup.

## Filesystem salvage and recovery limits

For the existing old preview only: users, messages, groups, invitations, sessions, DM relations, file metadata and active uploads exist only in process memory. Local source now has complete SQLite snapshot/restore, but it does not export the old running process. Stopping the app to take a copy destroys those records. Copying live filesystem artifacts is not an application-consistent backup; neither heap dumps nor lifecycle archives are substitutes. Zero-data-loss restart/recovery cannot be claimed.

For best-effort disk salvage only, after accepting restart loss in a separate authorized maintenance window:

1. Record code revision, Node version, configured data root and ingress settings without secrets. Stop writes/services only with the owner's maintenance authorization; no stop is performed by this card.
2. Copy the entire `CHAT_DATA_DIR` (uploads, temp_uploads, archive including staging/sidecars), administrator hash and private configuration to a new owner-only directory outside the source/data roots. Use a metadata-preserving tool available on the host. Keep credentials separate from routine artifact sharing. Never overwrite an existing recovery set.
3. Record a SHA-256 inventory of copied regular files, total bytes, timestamps and the fact that live records were not captured. Verify copies before retention/cleanup. Keep an access-restricted off-host encrypted copy when an owner-approved destination is available. Retention, RPO and RTO are not yet selected.
4. Rehearse only into a **new empty isolated root**, with no active ingress or production paths. Verify checksums and archive manifests first; validate tar member paths before extraction and never extract untrusted archives into the application root. Test account/archive admin access with disposable credentials/data. Existing admin account-restore APIs restore account snapshots only, not the whole chat database.
5. Do not point a running app at copied uploads expecting metadata reconstruction: it does not exist. Sessions must be treated as lost; reauthentication cannot recreate lost users/messages/groups. Record partial salvage as partial, never as a successful complete restore.

A complete local backup/restore implementation and disposable drill are recorded in [durable storage](STORAGE_DESIGN.md); live cutover, independent review and off-host operations remain separate. Browser/session hardening also remains pending. This card cannot sign off operational readiness until those dependencies and live ingress/monitoring validation are resolved.

## Verification performed

On 2026-10-19:

- `node --check chat-server/server.js` and `node --check scripts/check-health.cjs`: passed.
- `node --test chat-server/operations.test.js`: 2 passed. Tests exercise config rejection, liveness/headers, denied origin, malformed JSON without payload leakage, healthy probe, invalid remote target and stopped-backend failure using a disposable data root/process.
- Full backend copied into an isolated temporary workspace (no credentials, live uploads or archives copied), existing dependencies linked, `npm test -- --test-concurrency=1 --test-reporter=tap`: 18 tests, 16 passed, 2 executing failing TODO reproductions, no non-TODO failures, exit 0 (13.86s). The TODOs remain the known hidden-DM-attachment access and inactive-socket revival defects from the authorization review; exit 0 is not security sign-off. No UI changes or UI checks in this card.
- `ss -ltnp '( sport = :3000 or sport = :5173 )'`: no listeners at the time of inspection. Nothing was started/restarted except disposable test processes.
- `tailscale serve status`: reported the existing `https://spi.tail380dbe.ts.net:8443` tailnet-only mapping to `http://127.0.0.1:5173`. This verifies configuration output, not end-to-end HTTPS/WSS or external isolation. No mapping changed.

Unverified: actual TLS/WSS browser flow and outside-Tailnet denial, supervisor/alert delivery and recovery notifications, full disk behavior, complete backup/restore (not implemented), and retention/RPO/RTO policy. These are explicit remaining readiness gates.
