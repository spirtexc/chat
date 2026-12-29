# Per-user SFTP (local implementation; not activated)

Status 2026-12-29: the website side (requests and approval) is deployed; the SFTP service is not running. SFTPGo 2.7.6 is unpacked on the Pi in `/home/spi/sftpgo-2.7.6`, and the real-protocol test passed there ([verification](SFTP_VERIFICATION.md#access-on-request-2026-12-29)).

The optional integration uses [SFTPGo Community 2.7.6](https://github.com/drakkan/sftpgo/releases/tag/v2.7.6) as its filesystem/quota engine and MIT-licensed [ssh2 1.17.0](https://github.com/mscdex/ssh2/tree/v1.17.0) for an SSH/SFTP activity gateway. SFTPGo's AGPL-3.0-only license and notices apply to that separately operated service. No SFTPGo binary is added to the repository; the backend now pins the `ssh2` dependency. The custom gateway mediates bounded raw SFTP packets; it does not implement filesystem operations.

> **Activation blocked pending independent re-review:** the previous closed-session activity-loss HIGH finding has an owning-lane repair and real protocol regressions. Do not activate until the independent reviewer rechecks that boundary and the new gateway, and the owner verifies behavior. Website authorization/session blockers remain separate.

## Access on request

No account has SFTP until the administrator approves it, including accounts that existed before this feature.

| State (`sftpAccess` on the account record) | How it changes |
| --- | --- |
| `none` (no field) | The user requests access from the profile panel, or the administrator approves without a request. |
| `requested` | The administrator approves or declines. |
| `approved` | The administrator can change the size or turn access off (back to `none`). |
| `declined` | The user may request again; the administrator may still approve. |

- Only an approved account is given a personal space, can sign in, and can have a request admitted (`gateway-auth`, `auth`, `begin`, `finish`). A space and its home directory are created for the first time only after approval.
- **Turning access off keeps the files.** The account's space stays in the supervisor inventory with `enabled:false`; the supervisor disables the SFTPGo user and disconnects its sessions, and the website refuses further requests at once. Approving again restores the same home. It must stay listed: a space missing from the inventory is purged and counts toward the [mass-revocation hold](#protection-against-wrong-website-data). Account deletion and expiry remove it from the inventory and purge as before.
- Turning off also raises the account's `authVersion`, so a connection opened earlier stays refused even if access is given back before the next sweep.
- The profile panel shows an approved account its total, used and remaining space (remaining is never below zero). Used is SFTPGo's tracked logical bytes, or 0 when the supervisor sees that the space has no home directory yet. While the service is unconfigured, unhealthy or has not reported, used and remaining are shown as unavailable. Requests and approvals are recorded even when the service is not configured, and the panel says it is not enabled yet.
- An administrator-restored account keeps its decision; an approved one gets an empty new space, because deletion purged the old files. A website snapshot restore brings back the decisions saved in that snapshot, so access turned off after the snapshot is on again: review Users & SFTP after a restore.

**Rollback:** an older website ignores `sftpAccess` (it keeps the field) and opens SFTP to **every** account, including declined and turned-off ones, and gives each a space. Stop the SFTP supervisor before rolling back. Upgrade or roll back the website and supervisor together: an older supervisor re-enables the SFTPGo user of a turned-off account (the website still refuses it) and does not close its idle connections.

## Re-review before activation (2026-12-29)

Independent review of `7a5988a`. Verdict: **do not activate while it would run as `spi`**, which has passwordless `sudo`. No way to sign in or get a home without approval was found.

| Severity | Open finding |
| --- | --- |
| HIGH | Running as `spi`, a compromise of the gateway or SFTPGo becomes root. Needs a dedicated account without `sudo`, and a change so the website does not create or `chmod` an `SFTP_ROOT` it does not own. |
| HIGH | There is no global limit: approved quotas may add up to more than the disk. Needs `SFTP_ROOT` on a fixed-size filesystem. The per-user overshoot by parallel open files (10.8 MB accepted on a 1 MB quota) was [fixed in `448af91`](#one-upload-at-a-time); that fix has not been independently re-reviewed. |
| MEDIUM | Restoring a website backup gives spaces new IDs; with fewer homes than the hold thresholds the old files are purged at once. Copy `SFTP_ROOT/homes` before any restore. |
| LOW | A service start slower than 2.5 s never succeeds. Website logout does not end SFTP sessions. An empty space shows usage as unavailable. |
| Operations | Nothing starts the supervisor at boot; a stale `.supervisor-lock` needs manual removal. |

Conditions to activate: the first two rows fixed, `SFTP_BIND` set to the Tailscale IPv4 address, and Tailscale access for friends limited to ports 8443 and 2022.

## One upload at a time

SFTPGo gives every open write handle the user's whole remaining quota, so the gateway allows each user, across all their connections, **one write-capable open file** (opened with write, append, create or truncate). Clients may queue as many uploads as they like; the server writes them one after another (`scripts/sftp-gateway.js`).

- A further write open gets no reply until the active file is closed. It does not hold up anything else: the same connection's writes and close, reads, listings and other connections carry on. Waiting opens are served in order of arrival, hold no admission, and are not closed by the 15-minute idle limit. At most 128 wait per user (a request over 8 KiB never waits); more are answered with a failure.
- The turn passes on when the file is closed, the open fails, or the connection ends. If the connection ends mid-upload, the gateway first closes the file upstream so SFTPGo counts the partial file (if SFTPGo itself dropped the session, it waits one second).
- **Stalled uploads:** while others wait, a connection whose active file receives no write for 60 seconds is disconnected (`writeIdleMs`). This also ends a client that waits for two write handles before writing to either, and affects a tool that keeps a file open for writing without writing to it.
- A killed SFTPGo never counts the file it was writing, so before the gateway starts, the supervisor has SFTPGo recount every user's space.

Other ways of growing usage past what SFTPGo counts are refused by the gateway:

| Request | Result |
| --- | --- |
| Rename or remove of the file being uploaded, or of a folder above it | Failure. Without this SFTPGo's usage drifts, even below zero. |
| `setstat`/`fsetstat` with a size | Permission denied, also when shrinking. |
| Write more than 4 MiB past the data received so far | Failure. A file can therefore be up to 4 MiB (sparse, using no disk) larger than the data SFTPGo allowed. |
| Extensions other than `statvfs`, `fstatvfs`, `fsync`, `limits`, `posix-rename` (all `@openssh.com`) | Unsupported, and not advertised. This covers `hardlink` and `copy-data`. |

### What a waiting upload looks like to the client

| Client | Result |
| --- | --- |
| OpenSSH `sftp` 10.0 and Node `ssh2` 1.17 | Measured: waited 50 seconds, then uploaded. Neither has a response timeout by default. |
| FileZilla (default timeout 20 s), WinSCP (default server response timeout 15 s) | **Not tested.** Both use extra connections for parallel transfers, and a queued transfer longer than their timeout is expected to be reported as a time-out: FileZilla retries a few times and then lists the file as failed; WinSCP asks whether to keep waiting or reconnects. SSH keepalives are not expected to prevent this. |

Until that is tested with those programs, tell their users to set simultaneous transfers to 1 (FileZilla) or to turn off background/parallel transfers (WinSCP), or to raise the timeout. With one transfer at a time the client queues by itself and never waits at the server. WinSCP's parallel upload of a single large file writes distant parts from several connections; expect it not to work and turn it off.

## Account and storage behavior

- For approved accounts, the gateway checks chat username/password against the chat server's current verifier, then obtains a random five-second, single-use upstream credential. SFTPGo's external hook redeems that ticket; it never accepts the website password directly, so connecting to its loopback port cannot bypass activity mediation. Upstream authentication refreshes login activity. SFTPGo maintains a hash of its last ephemeral ticket, not the website password; every login calls the hook (no auth cache, alternative key/certificate login or fallback). Website bearer tokens and administrator credentials are not SFTP credentials.
- Each immutable chat user ID and random personal-space generation has an isolated home. Only SFTP list/download/upload/overwrite/delete/rename/create-directory permissions are granted. No shell, exec/SCP, symlink creation, FTP, HTTP file client or WebDAV. This is SFTPGo virtual filesystem isolation, not operating-system user accounts/chroot.
- Capacity is set at approval and defaults to **5 GB = 5,000,000,000 bytes**. Admin → **Users & SFTP** shows each account's creation time, shared last activity, effective expiry, Never expires, capacity and sampled used bytes. Positive capacities can be set independently up to 1 PB. Usage is SFTPGo's tracked logical file bytes, not filesystem allocation or a disk-space reservation. Missing/stale service reports show **Unavailable**, never a fabricated zero. Accounts not yet provisioned in SFTPGo have unavailable usage until first login.
- Successful website or SFTP login/activity slides the same configured `ACCOUNT_INACTIVITY_MS` deadline (default seven days). Idle open SFTP connections do not keep an account alive. A new SFTP request first admitted after the existing deadline cannot revive it. An operation admitted before expiry has at most two seconds to commit its successful result; while admitted, lifecycle expiry is suspended for that account, not extended by a fixed grace on every idle account. **Never expires** disables inactivity expiry only, not login; removing it uses the actual original last activity and can expire the account.
- Lowering capacity below current usage retains files and blocks further growth. Changes disconnect existing SFTP sessions when the next healthy supervisor sweep applies their new quota. New logins use current website policy immediately. Ordinary users cannot read/change the administrator user inventory/policy APIs.

## Flow control and transfer limits

- The gateway accepts the SFTP channel immediately and holds its data until the upstream subsystem is open (OpenSSH sends its first packet without waiting), and after client EOF it answers queued requests and closes the channel.
- The 64-request/1-MiB marks may be exceeded by the packets in the last chunk read. Unread data then waits in ssh2's channel buffer under the 2-MiB SSH window, so one authenticated connection holds a few MiB at most. With 128 connections the theoretical worst case is several hundred MiB.
- Each connection holds at most one admission, so pipelining alone cannot reach the global cap of 64 in-flight admissions (`chat-server/sftp.js`). More than 64 connections with a request in flight at once (the gateway allows 128) would have the excess disconnected.
- A request closes its connection if `begin` or `finish` takes over 5 seconds or the operation outlives its 2-second admission. These routes do not take the website writer gate, but the website is one Node process: a request that rewrites a large chat database still delays SFTP while it runs (see [website load](#website-load-and-interruptions)).
- Throughput is bounded by one `begin` and one `finish` (one small durable write) per 32-KiB request.

## Connection and sign-in limits

The gateway applies these per client address before the SSH handshake, so they cover silent sockets (`scripts/sftp-gateway.js`, `limits`):

| Limit | Value |
| --- | --- |
| Open connections | 128 in total, 16 per address |
| Time to finish signing in | 10 seconds |
| Signed-in connections per username | 4 |
| Idle signed-in connection (no SFTP packet either way) | closed after 15 minutes, unless an upload of it is waiting its turn |
| Write-capable open files per user | 1; further opens [wait](#one-upload-at-a-time) |
| Sign-ins in progress | 8 in total, 4 per address |
| Refused sign-ins | 10 per address in 5 minutes, then refused at the gateway without asking the website |

Unknown usernames are refused without any write. The website keeps its own limit of 10 attempts per address and username in 15 minutes. Clients behind one shared address share the per-address limits. There is no per-account failure limit across addresses, and many addresses together can still occupy all connection slots.

## Website load and interruptions

`begin`, `finish`, `auth`, `gateway-auth` and `tick` do not take the website writer gate and never copy the chat database. A successful request writes one row to `CHAT_DATA_DIR/sftp-activity.sqlite` (WAL, `synchronous=FULL`) before the client gets its reply. The website copies that time into the account and saves it with its next ordinary commit (at least once per `LIFECYCLE_INTERVAL_MS`, by default a minute). A tick takes the gate only to delete an expired account or to assign a home to a new one; otherwise it writes nothing, and it never reports a removal while a website transaction is still open.

Website uploads are received before the gate is taken, so a slow upload blocks neither the website nor SFTP.

A failed or slow supervisor sweep (900-ms control timeout) is retried. The services keep running until no sweep has succeeded for 2.5 seconds; then both are killed (fail closed), and the supervisor starts them again by itself once the website answers. Established connections are lost in that case. A website restart, or a backup that blocks the process for longer than that, behaves this way.

`chat-server/sftp-hardening.test.js` runs the real website, supervisor, guardians and gateway with `chat-server/fake-sftpgo.js` in place of SFTPGo (Linux only). `chat-server/sftp-gateway.test.js` runs the real gateway between pipelining ssh2/OpenSSH clients and a fake backend and upstream (no SFTPGo needed; the OpenSSH case is skipped without `ssh` or on Windows).

`chat-server/sftp-access.test.js` covers the access states and inventory without a supervisor. The real-protocol test in `chat-server/sftp.test.js` includes turning access off and approving again; see [verification](SFTP_VERIFICATION.md#access-on-request-2026-12-29) for what has and has not run.

## Expiry, failures and restore

The operator must run `scripts/sftp-supervisor.js`, never standalone SFTPGo or the gateway. The listener at `SFTP_BIND:SFTP_PORT` belongs to the gateway (maximum 128 SSH connections, one SFTP subsystem per connection, 256-KiB packet bound, output backpressure); SFTPGo listens only on a disposable loopback upstream port. Its upstream SSH host key is pinned. Pipelining clients are flow-controlled, not disconnected: when a connection has 64 requests or 1 MiB queued, the gateway stops reading its SSH channel and resumes as the queue drains (see [flow control](#flow-control-and-transfer-limits)). Every SFTP request except initialization is serialized per connection (a write open [waiting its turn](#one-upload-at-a-time) is set aside): the gateway obtains a backend `begin` admission, forwards the packet, then sends `finish` with the actual result. Only a successful response advances activity, and its SQLite commit must complete **before** the gateway returns that response to the client. This covers stat/list and immediate disconnects. Failed operations do not refresh activity. A two-second admission is a bounded in-flight-work reservation, not arbitrary inactivity grace; expired/replayed/wrong-generation finishes cannot renew it. Restart drops admissions and old finishes fail closed. Gateway authority requests time out after 5 seconds; slow operations may lose their connection rather than return an uncommitted success. This adds per-request HTTP and activity-write overhead and deliberately serializes pipelined operations.

Roughly every 500 ms the supervisor samples usage/health, gets a durable authoritative account inventory, and applies revocation/quota changes. REST connection timestamps are **not** activity authority. Neither healthy nor offline cached registry deadlines authorize deletion: the backend must exclude a generation from its inventory after serialized lifecycle arbitration. Confirmed revocations are tombstoned and purged without retention. Healthy deletion normally follows one sweep (not a hard real-time guarantee).

Two separately scheduled Python guardians own SFTPGo and the gateway. Each checks an absolute `CLOCK_MONOTONIC` deadline at intervals of at most 50 ms while scheduled. Node renews both private pipes only after complete authoritative reconciliation; stale buffered renewals cannot extend a lease. Both services die after a 2.5-second lease even if Node is SIGSTOPped. A Node-local watchdog is additional containment, not independent enforcement. Supervisor control requests time out after 900 ms. A backend/control failure that outlasts the lease closes established sessions and prevents new admission; the supervisor then restarts both services once the backend answers again (retrying at most every 3 seconds).

Expired/deleted accounts are disabled, active connections explicitly closed, then their private home is removed. The external `spaces.json` ledger records irrevocable personal-space tombstones **before** deletion. Permission/storage failures stop the service, retain the tombstone, surface an administrator service error, and retry the purge. They are not reported as successful deletion. During a backend outage, previously confirmed revoked spaces still purge/retry; an unconfirmed cached inactivity deadline alone does **not** trigger irreversible deletion because newer website activity may exist. Bytes remain inaccessible until account expiry can be confirmed. A stopped/killed supervisor cannot perform physical deletion. On Linux, each guardian and its service child install kernel `PR_SET_PDEATHSIG=SIGKILL` and check their parent PID to close launch races, so abrupt Node supervisor death kills both guardians and in turn both service children; bytes await an operator restart for further expiry deletion. This Linux-only containment requires `/usr/bin/python3` and is refused on unsupported platforms.

Personal homes, service database/credentials and the tombstone ledger must be under an absolute `SFTP_ROOT` **outside both the project and website `CHAT_DATA_DIR` trees** (not an ancestor either). Website ZIP backup/restore has no path to these bytes. Do not configure other host backups to include them if the user's exclusion is intended host-wide; this integration only controls website backups.

Account restoration creates a fresh empty personal-space generation for an approved account. Every website snapshot restore also rotates all restored users that had a space to fresh empty generations before publishing the restored databases, even if deletion happened while the supervisor was stopped. Old external homes are revoked/purged on the next reconciliation, never remounted by website restore. This deliberately does not recover or preserve access to old personal bytes as part of website recovery. A previously revoked generation encountered through other stale state is also rotated on authoritative reconciliation. Missing/corrupt tombstone ledgers or unregistered existing homes fail startup; preserve originals and investigate, never recreate an empty registry to bypass it. Deleting the external root/ledger discards this anti-resurrection history and is not an ordinary recovery procedure. The ledger/service state itself is not covered by website backups.

## Protection against wrong website data

The website keeps a random installation ID in `identity.sqlite` (backup and restore carry it along), and the supervisor records it in `SFTP_ROOT/installation.json` on first contact.

- If the website reports another ID (an empty or unrelated data directory), the supervisor stops SFTP and revokes and deletes nothing. It recovers by itself when the right website returns. To move the personal root to another installation on purpose, stop the supervisor and remove `installation.json`; adoption is refused if the registry has live spaces and the website shares no account with it.
- If one sweep would revoke several homes that hold data (10 or more; 3 or more and over half; or all of 2 or more), they are **held**: access is refused and the bytes stay. The supervisor log prints a code; if the website data is right, write that code to `SFTP_ROOT/confirm-purge` and they are purged. A held home that the website lists again, for example after you fix a stale data directory, becomes usable again. A new held home changes the code.
- A single account deletion or expiry is purged at once, as before. Expect a hold after restoring a website snapshot with several users (their old homes are no longer used) or when many accounts expire together.
- The hold does not protect against stale data that revokes fewer homes than the thresholds, and the website itself still archives accounts that such data shows as expired.

## Operator setup (not performed on the running website)

1. Use Linux with `/usr/bin/python3`; select/review a dedicated unprivileged service OS identity and a suitable local filesystem. Obtain and verify the official SFTPGo 2.7.6 release for the host architecture, keeping its `templates/` alongside the executable. Do not run as root. Resource/capacity monitoring, service lifecycle supervision and upgrade/license review remain operator responsibilities.
2. Generate a random 32-byte secret and store its **64 hex characters** in a mode-0600 environment file shared by the website and supervisor; never put it in Git, the UI or command-line arguments. Set `SFTP_ROOT` to an external private directory. This integration creates mode-0700 service directories and mode-0600 config/secret/registry files. Do not allow other local processes/users to modify personal files or the service root.
3. Website environment: `SFTP_ROOT`, `SFTP_SHARED_SECRET`. Existing `CHAT_DATA_DIR`, origin and administrator settings remain unchanged. Missing both SFTP variables disables integration; partial/invalid/overlapping configuration fails startup.
4. Supervisor environment: the same `SFTP_ROOT`, `SFTP_SHARED_SECRET`, `CHAT_DATA_DIR`; absolute `SFTPGO_BINARY`; optional `SFTP_BACKEND_URL` (default `http://127.0.0.1:3000`, loopback HTTP origin only), `SFTP_BIND` (default `127.0.0.1`; optionally explicit Tailnet 100.64.0.0/10 IPv4), `SFTP_PORT` (default 2022), `SFTP_CONTROL_PORT` (default 18080, always loopback). Ports must be distinct and available, between 1024 and 65535. Wildcard/public binds are rejected. No firewall/Tailscale configuration is changed.
5. Explicitly start `node --env-file=/absolute/private/sftp.env scripts/sftp-supervisor.js`. The supervisor creates a separate local service administrator secret in `service/admin.secret` and a private SFTPGo JSON config containing the external-auth bearer secret. It also creates `service/gateway.json` containing the bearer secret and `service/gateway_host_ed25519`, the persistent SSH private host key. Treat all as credentials. Do not manually enable alternate protocols/users/plugins or edit the service database. Client host-key verification is required: record/confirm the generated host-key fingerprint with a trusted administrator before FileZilla/WinSCP use.
6. After any failure, inspect administrator status and private `service/service.log` and `service/gateway.log`, correct the cause, and stop/restart the supervisor explicitly. A `.supervisor-lock` from a crash requires confirming the recorded supervisor PID, both guardians and both service children are gone before removing that lock; never kill an unrelated process or silently steal the lock. Preserve `spaces.json`, `installation.json`, `service/admin.secret`, service database and SSH host keys across restarts.

**Activation gate:** blocked pending independent gateway/activity re-review and owner verification; source is local, not an installed or activated service. The Linux parent-death wrapper protects against abrupt supervisor death, and the supervisor refuses root. Production still needs a reviewed dedicated unprivileged identity and a service manager/restart policy to resume expiry deletion after a process/host outage; kernel containment does not schedule deletion while stopped or guarantee deadlines during host freeze. No systemd unit/configuration, firewall rule, live restart or public listener has been created here. Current repository authorization/session launch blockers still apply.

## Source and protocol references

- Chat gate/routes: `chat-server/server.js`; account/descriptor validation: `chat-server/sftp.js`; activity gateway: `scripts/sftp-gateway.js`; supervisor/registry: `scripts/sftp-supervisor.js` with Linux parent-death containment in `scripts/sftp-child.py`; administrator UI: `chat-ui/src/components/UserStorage.jsx`.
- [Official external authentication](https://docs.sftpgo.com/latest/external-auth/): HTTP POST credentials and returned isolated user; existing sessions are not automatically disconnected by external-auth changes.
- [Pinned upstream REST OpenAPI](https://github.com/drakkan/sftpgo/blob/v2.7.6/openapi/openapi.yaml): `/connections`, `/users/{username}?disconnect=1`, connection deletion, logical `used_quota_size`, millisecond `last_activity`/`expiration_date`.
- [Pinned upstream HTTP header matching](https://github.com/drakkan/sftpgo/blob/v2.7.6/internal/httpclient/httpclient.go): exact hook URL prefix limits where the dedicated bearer header is sent.
- [Executed verification and limits](SFTP_VERIFICATION.md).

### Activity-delivery investigation

Pinned upstream [protocol actions](https://github.com/drakkan/sftpgo/blob/v2.7.6/internal/common/actions.go) do not expose stat/list request activity. [Post-disconnect hook](https://github.com/drakkan/sftpgo/blob/v2.7.6/internal/common/common.go) is asynchronous and supplies username/protocol/duration but no final activity timestamp. These stock facilities cannot establish a complete activity watermark for safe expiry; reordering polls or adding a fixed grace is insufficient. The gateway implements that missing boundary using maintained ssh2 transport and the existing durable writer gate; the owning-lane tests cover the original disconnect/pause cases. Independent re-review remains required.
