# Operations and troubleshooting

## Local development

After installing dependencies, use [Windows run.bat](run.bat) or executable [Linux run.sh](run.sh) for local startup. These check the default ports without terminating existing services. For a Traditional Chinese step-by-step guide to installation, startup, health checks and stopping, see [伺服器啟動指南](RUN.md).

Run backend and frontend in separate terminals:

```sh
cd chat-server && npm ci && npm start
```

```sh
cd chat-ui && npm ci && npm run dev
```

This is the development arrangement. Expected defaults: backend `127.0.0.1:3000`, Vite `127.0.0.1:5173`. Both services bind to loopback; Vite proxies `/api` and `/socket.io` to the backend. The separate administrator console is at `/admin`; it uses the locally provisioned administrator credential and a separate bearer token. The Tailscale Serve mapping exposes the UI to the Tailnet, so Tailnet members can reach the login page but must still authenticate as an administrator.

The backend validates `HOST` (only `127.0.0.1` or `::1`) and `PORT` (integer 1–65535; default `3000`); `CORS_ORIGINS` is a comma-separated list of exact HTTP(S) origins, with only local Vite origins by default; Tailnet origins must be supplied explicitly. Set it explicitly if the browser origin changes. `CHAT_DATA_DIR` defaults to project-relative `data/` and holds both SQLite databases, uploads, temporary chunks, archives and (by default) backups; Admin can select another safe project-contained backup folder. `SESSION_TTL_MS` defaults to seven days. `ACCOUNT_INACTIVITY_MS` defaults to seven days since the last authenticated activity; `LIFECYCLE_INTERVAL_MS` controls account/invite/file/archive maintenance (one minute by default). `INVITE_TTL_MS` defaults to three days and `FILE_RETENTION_MS` to seven days. `UPLOAD_IDLE_TIMEOUT_MS` (one hour), `UPLOAD_MAX_LIFETIME_MS` (24 hours), and `UPLOAD_CLEANUP_INTERVAL_MS` (15 minutes) configure temporary upload cleanup. Keep lifecycle defaults in production.

For a fresh durable root, administrator provisioning reads ignored `chat-server/admin-auth.json` with mode `0600`; do not add it to Git or copy it into docs. `ADMIN_AUTH_PATH` selects an external hash file instead of the default path. `ADMIN_USERNAME` and `ADMIN_PASSWORD` process environment variables override the provisioning file and must be supplied together. Existing durable identity administrator records remain authoritative; environment changes do not rotate them. Admin sessions are in memory and expire after 12 hours. If neither credential source is present, admin sign-in is disabled.

Completed uploads are copied to archive staging after seven days, once per distinct content, and the copy in `uploads/` is deleted when no live file [shares it](ARCHITECTURE.md#shared-file-content). The first start after upgrading also removes originals of already expired files whose archive copy verifies; back up the data root first if you want those originals. Closed UTC calendar weeks are compressed into weekly tarballs; after a calendar month closes, its weekly bundles are merged into a monthly tarball. Manifests and sidecars include source times and SHA-256 checksums. Archive files are under data-root `archive/`; only admin APIs expose bundle listing/download. Archive jobs verify bundles before consuming weekly inputs and retain sources if compression fails. Account snapshots remain available for admin restoration. These lifecycle bundles are not full database snapshots. Full snapshots are configured separately in Admin Storage & maintenance.

To stop either service, stop its terminal process. For the new durable source a restart clears sessions and interrupted-upload state, not committed records.

Login rejections and generic login-handler errors are written to the backend terminal with an `[AUTH]` prefix. Logs record the failure category, not usernames, passwords, or session tokens. The login rate-limit rejection is logged the same way.

Rate limits are per client address or account ([details](API.md)); restarting the backend clears them. Behind Tailscale Serve the client address comes from `X-Forwarded-For`. Production has no Vite hop. In development, leave `xfwd` off in the Vite proxy: with it on, the last entry is loopback and all users share one budget again.

Useful UI commands from `chat-ui/`:

```sh
npm run lint
npm run build
```

Backend security integration tests are available through `npm test` from `chat-server/`. This guide records the command only; consult the current [security verification status](SECURITY.md#verification-status) for the last recorded result. UI checks are `npm run lint` and `npm run build` from `chat-ui/`. Record only checks actually run.

## Production start and autostart

In production only the backend runs. It serves the built UI from `chat-ui/dist` (override: `CHAT_UI_DIR`) on `127.0.0.1:3000`, including `/admin`; Vite is not used ([`web.js`](../chat-server/web.js)). Hashed files under `/assets/` are cached for a year, `index.html` and other files are revalidated.

```sh
cd /home/spi/chat
(cd chat-ui && npm ci && npm run build)        # after every UI change
./scripts/start-production.sh --env-file /home/spi/.config/chat/preview.env   # stays in the foreground
./scripts/start-production.sh --stop           # from another shell
./scripts/install-autostart.sh --env-file /home/spi/.config/chat/preview.env  # crontab @reboot; --remove undoes it
```

The launcher allows one instance, restarts the backend when it exits (delay doubling up to 60 s) and logs to `~/.local/state/chat/server.log` (rotated to `server.log.1` at 10 MiB, checked when the server restarts). It does not build or install anything. Run in the background with `setsid nohup ./scripts/start-production.sh ... </dev/null >/dev/null 2>&1 &`. A backend restart signs everyone out.

Autostart uses `crontab @reboot` because this Pi's `systemd-logind` was not working on 2026-12-28, so a lingering systemd user service was not available. A writer lock left by an earlier boot is discarded automatically.

A rebuilt UI is picked up without a restart if the backend was started with a UI already built; server code changes need `--stop` and start.

## Tailscale Serve

`https://spi.tail380dbe.ts.net:8443/` is tailnet-only and must point at the backend:

```sh
tailscale serve --bg --https=8443 http://127.0.0.1:3000
```

Until that command is run on the Pi, the mapping still points at the Vite port (5173). The origin `https://spi.tail380dbe.ts.net:8443` must be in `CORS_ORIGINS` (the private `/home/spi/.config/chat/preview.env` has it). The backend accepts only loopback names and the host names of those origins in `Host`; its own `http://localhost:PORT` and `http://127.0.0.1:PORT` origins are allowed automatically when it serves the UI. Do not use Tailscale Funnel or expose the app publicly before addressing [security blockers](SECURITY.md).

## Common checks

- UI cannot reach API: check that the backend runs on port 3000. In development use the Vite URL; in production use the backend URL or the Tailscale URL.
- Production page is `Cannot GET /`: `chat-ui/dist` was missing when the backend started; build and restart.
- API returns `401`: log in again; bearer-token sessions expire after seven days by default and are lost on backend restart.
- Socket updates missing: check that `/socket.io` reaches the server (in development, through Vite's WebSocket proxy).
- User/messages disappear or login token stops working: old sessions are expected to expire after restart; missing committed records in the durable source are not expected. Preserve the root and investigate; never recreate databases silently.
- Tailscale URL unavailable: check the launcher log and `tailscale serve status`; do not change mappings for other apps.

## Server error watch

The Gateway automation **Chat server error monitor → Workboard** checks every 30 minutes for new backend entries in `chat-server/server_error.log`. A deterministic condition gate skips model calls on clean scans. OpenRouter Nemotron classifies sanitized evidence and creates normal backlog tasks on `chat-website-readiness`; it never repairs code, claims tasks, dispatches workers, or restarts services. Confirmed idempotent card receipts gate checkpoint advancement; failures leave errors pending. Follow [`scripts/server-error-watch.md`](../scripts/server-error-watch.md) for the exact procedure, persistent visible monitor session and verification evidence. Delivery remains silent (`none`); inspect automation/session history for failures. Browser-console, Vite-only errors and general stderr are not covered.

## Local-only hardening and recovery runbook

See [deployment hardening and operational readiness](DEPLOYMENT_READINESS.md) for the configuration contract, HTTPS/WSS ingress verification, health/alert signals, incident procedure, filesystem salvage, and remaining recovery blockers. Nothing in that runbook deploys the app or enables public access.

The backend exposes unauthenticated `GET /healthz` with `Cache-Control: no-store` and `{ "status": "ok" }`. It is liveness only, not a database/archive/readiness assertion. From the repository root, `node scripts/check-health.cjs` performs a three-second, bounded loopback-only probe and exits 0/1. Set `CHAT_HEALTH_URL=http://127.0.0.1:<port>/healthz` for a nondefault port. No scheduler or new notification destination is installed by this work.

## User browser after backend restart

The frontend verifies saved sessions before opening chat and returns to Login after a protected core-user API `401` or socket authentication rejection. A running tab detects a restarted backend through the regular two-second chat refresh or Socket.IO reconnect. Refreshing an old tab validates before rendering chat. Network outages alone retain the saved token; unavailable initial verification shows Retry. After a backend restart, the old token remains invalid because sessions are memory-only; this fix clears the misleading browser login state and the durable local source retains committed user accounts. The old memory-only preview still requires separate cutover. Frontend hot reload/page refresh loads the fix; no backend restart is required.

## Durable maintenance and recovery (not activated on current preview)

Use `/admin` → Storage & maintenance to review the populated project-relative backup location (`./data/backups/` by default), its resolved absolute path and UTC filename format; select a count of verified recovery points. Until retention is set, backups show setup required, not success. `./backups/` selects `<project>/backups/`, not `<project>/data/backups/`. Old destinations stay unchanged until explicitly saved; changing destination does not move or delete old backups. Names use a limited numeric token subset and fixed `.zip.bak` extension; collisions fail safely. See [naming, location migration and archive limits](STORAGE_DESIGN.md#backup-filename-and-previews). Default backup and cleanup intervals are seven days, retention one UTC calendar month. Saving policy does not run deletion. Jobs share the writer gate, poll every 60 seconds, and do not restart the service. Reload the Admin policy/status to inspect actual attempts/success/failure. Keep sufficient free space: expiry retains source copies and quarantine is not auto-purged.

Restore only into a new empty root, never over live/corrupt originals:

```sh
node chat-server/maintenance.js restore /path/to/verified-snapshot.zip.bak /path/to/new-empty-root
```

Both new ZIP archives and legacy directory snapshots are accepted. ZIP backups are limited to 512 MiB compressed/expanded, 10,000 files and 1000:1 per-entry expansion; they are not encrypted. This validates first, reports the recovery point, filters old messages, and restores no bearer sessions. It does not start the backend. A corrupt/missing/incompatible database pair must remain preserved; without a good backup do not start an empty replacement. A stale writer lock is reclaimed only for a definitely dead PID; ambiguous ownership requires operator inspection. A save/COMMIT failure closes admission for HTTP, sockets, background writers and maintenance until operator recovery; normal validation errors do not. Investigate storage before a separately authorized restart. Backup/restore sync staged directory trees bottom-up and destination ancestors before acknowledging publication; directory-fsync failures are failures, not verified success. After a post-publication fsync failure, a visible ZIP/restore target may remain: preserve the previous recovery point/source snapshot and investigate rather than assuming that visible target is durable.

See [storage consistency, file reconciliation, and controlled live cutover](STORAGE_DESIGN.md). **Do not execute the preview restart command above for this storage change**: the old process has no supported in-memory exporter and stopping it loses unexported state.

## Upgrading to profiles

Rebuild the UI and restart the backend. If SFTP is running, restart the supervisor too: the gateway changed, and with the old one a renamed or password-changed account cannot use SFTP.

Rolling back to the previous server keeps the data readable: usernames and passwords stay changed, and nicknames, avatars and the other new fields are ignored but preserved. One exception for SFTP: a renamed account would get a new SFTPGo account under its new name with the same files, so its used-quota figure starts again until SFTPGo rescans.

## ClamAV

Installed on the Pi on 2026-12-29 (Debian packages `clamav`, `clamav-daemon`, `clamav-freshclam` 1.4.6). The chat server does **not** scan uploads yet.

- `clamav-freshclam` keeps the signature database current. `clamav-daemon` is enabled at boot but was stopped by hand on 2026-12-29: it holds about 1 GB, and the Pi (8 GB, no swap) stopped responding while it ran next to the test suite.
- Limits are set in `/etc/clamav/clamd.conf` (original: `clamd.conf.orig`). The drop-in `/etc/systemd/system/clamav-daemon.service.d/oom.conf` makes it the preferred process to kill when memory runs out.

```sh
sudo systemctl start clamav-daemon
sudo systemctl stop clamav-daemon.socket clamav-daemon
```

## Per-user SFTP

Upgrading to SFTP on request: rebuild the UI and restart the website and the supervisor together. Every account starts without access; approve accounts in Admin → Users & SFTP. Before rolling back, stop the supervisor: an older server opens SFTP to every account ([details](SFTP.md#access-on-request)).

Upgrading a setup from before the hardening: restart the website and the supervisor together (the supervisor refuses a website that reports no installation ID). This adds `CHAT_DATA_DIR/sftp-activity.sqlite`, an `installationId` row in `identity.sqlite`, `SFTP_ROOT/installation.json` and a `held` mark in `spaces.json`; the database schema version is unchanged. Before rolling back, stop the supervisor and resolve any held homes: the previous supervisor ignores the mark and deletes them. The previous website ignores `sftp-activity.sqlite`, so SFTP activity from about the last minute before the rollback is lost.

**Do not activate before independent re-review of the activity gateway/expiry repair and owner verification.** The optional service is not installed/activated by website startup. Follow [SFTP operator setup and activation gate](SFTP.md) before enabling its environment, and review [actual verification/limits](SFTP_VERIFICATION.md). Never start its SFTPGo binary outside the owning supervisor. Do not change live process managers, ports, identity, root or secrets without inspecting current state and separately coordinating activation. Stop/contain supervisor, both Python guardians, gateway and SFTPGo before personal-space recovery; preserve the external tombstone ledger so a website restore cannot revive old personal data.

## Public server

Setup files and backup procedure for an internet-facing host: [deploy/vm](../deploy/vm/README.md).

## Agents

Off unless configured. Server setup, log access and web access:
[deploy/vm](../deploy/vm/README.md#agents).

The chat account `agent` answers only the users listed in Admin > Beta. The list
is empty after an upgrade, so add users there; no restart is needed.

| Variable | Default | Meaning |
| --- | --- | --- |
| `NVIDIA_API_KEY` | none | Turns the agents on |
| `AGENT_BASE_URL` | `https://integrate.api.nvidia.com/v1` | https, or http on loopback |
| `AGENT_MODEL` | `nvidia/nemotron-3-super-120b-a12b` | Main model |
| `AGENT_VISION_MODEL` | `nvidia/nemotron-3.5-super-vl-120b-a12b` | Empty turns images off |
| `AGENT_REQUESTS_PER_MINUTE` | 40 (maximum) | All model requests |
| `AGENT_USER_REQUESTS_PER_MINUTE` | 5 | Bot requests per user |
| `AGENT_BOT_TIMEOUT_MS`, `AGENT_ADMIN_TIMEOUT_MS` | 60000, 120000 | Per answer |
| `AGENT_IMAGE_MAX_BYTES` | 4 MiB | Largest image sent |
| `AGENT_NGINX_LOG_DIR`, `AGENT_PORT_LOG_DIR` | `/var/log/nginx`, `/var/log/incoming` | Read only |
| `TAVILY_API_KEY` | none | Web search; without it search is unavailable |
| `AGENT_SEARCH_PROVIDER`, `AGENT_SEARCH_URL` | `tavily`, its API | Search service |

| Symptom | Check |
| --- | --- |
| "The agent is off" | The reason shown: key missing or Node too old |
| Bot off | An account already named `agent` |
| Bot says it is not open to the user | Add them in Admin > Beta |
| Web search unavailable | `TAVILY_API_KEY` |
| "needs administrator approval" | Approve the host in Admin > Agent, then ask again |
| Logs unavailable | Read permission for the server account |
| Short "cannot answer" replies | Model errors or limits; the server log shows the status code only |
