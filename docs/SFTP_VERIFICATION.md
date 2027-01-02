# SFTP verification (local, 2026-10-20)

Not an activation/release or independent security sign-off. Production listeners, accounts, files, environment and service managers were not changed. Official SFTPGo release was downloaded only under `/tmp/chat-sftp-baseline/`; the initial protocol test dependency `ssh2` was installed only in that disposable prefix. The activity-gateway repair subsequently pins `ssh2@1.17.0` in backend manifests and installs it in the local checkout (`npm install --save-exact ssh2@1.17.0 --ignore-scripts`, audit reported zero vulnerabilities); no production service was installed/restarted. Existing other application dependencies were reused (not a fresh install).

## Independent adversarial findings and guardian repair

- **Original HIGH baseline:** successful stat at old deadline minus 200 ms, followed by immediate disconnect, is absent from `/connections`; the baseline archives/purges active bytes. A 900-ms supervisor pause also exposes expiry-before-activity arbitration. The owning-lane repair below addresses both; independent re-review remains pending and activation stays blocked.
- **Guardian repair `9e0313b`:** real SFTPGo protocol/registry/backup suite passes **5/5** after adding Node SIGSTOP plus backend shutdown for 3.5 seconds, asserting established access fails; retained tests cover actual nested SFTPGo control SIGSTOP and supervisor SIGKILL. Adapted independent `/tmp/sftp-fixed-stalled-supervisor.cjs` also reports `existingSFTPAccessRejected:true`. Node → Python guardian → SFTPGo is now the process topology. The separate guardian enforces absolute monotonic leases; no whole-host-freeze scheduling guarantee is claimed. Exact source commit `9f4926f` extracted to `/tmp/chat-sftp-guardian-exact-gkcmwozo` subsequently passes **35/35** SFTP/storage/persistence/lifecycle tests with real SFTPGo ARM64 and installed dependency reuse, zero skips/failures/TODOs. These are owning-lane checks, not independent sign-off.

## Owning-lane activity gateway repair `100c1df` (independent re-review pending)

- Pinned `ssh2@1.17.0` gateway mediates bounded SFTP requests before loopback-only SFTPGo; random five-second one-use upstream credentials prevent bypass using the website password. Backend begin/finish admissions share `DurabilityGate` with lifecycle expiry. Successful protocol results are withheld until activity commits; errors, replay, expired admission and changed generations cannot refresh. In-flight admissions last at most two seconds; new work cannot chain itself past an expired original deadline. Cached registry deadlines never authorize physical purge.
- Final command: `SFTPGO_TEST_BINARY=/tmp/chat-sftp-baseline/arm64/sftpgo node --test --test-concurrency=1 chat-server/sftp.test.js chat-server/storage.test.js chat-server/persistence.test.js chat-server/lifecycle.test.js chat-server/backup-policy.test.js` — **44/44 pass**, zero skips/failures/TODOs. Log: `/tmp/sftp-activity-final-checks.log`. This is owning-lane verification, not independent sign-off. Tests use synthetic loopback roots and installed dependency reuse.
- Real nested regressions: stat at old deadline minus 200 ms, immediate disconnect, bytes/account remain past old deadline, then eventual true inactivity purges; repeat with 900-ms supervisor suspension. SQLite is read independently to confirm the acknowledged last activity is persisted. Real direct-upstream website-password authentication is denied while gateway login works. Also includes 256-KiB upload/download round-trip and prior quota, isolation, restore, offline revocation, supervisor/control SIGSTOP, parent SIGKILL and backend outage cases.
- Original independent repro scripts adapted **only by this owning lane** to current source and preservation assertions: `/tmp/sftp-activity-fixed-disconnect.cjs`, `/tmp/sftp-activity-fixed-boundary.cjs`. Logs with matching basename show activity 200/199 ms before the old deadline and `archived:false`, `homePurged:false`. They were run after adding upstream ticket isolation; the final tracked suite additionally covers the later output-backpressure/resource-bound tightening. These runs do not constitute independent review.
- Existing adapted guardian repro `/tmp/sftp-fixed-stalled-supervisor.cjs` against current checkout: `/tmp/sftp-activity-guardian-recheck.log` reports supervisor stopped 3500 ms, backend stopped, `existingSFTPAccessRejected:true`. Both service processes now have independent guardian/parent-death chains; the final tracked suite retains that regression.
- Syntax checks for backend, SFTP admission module, supervisor and gateway pass. Earlier intermediate gateway startup/auth-close and timing failures were fixed and rerun; not counted as passes. No frontend change in this repair, so frontend checks were not unnecessarily repeated. Full backend suite was not rerun; older authorization TODOs remain explicitly outstanding.
- Limits: no FileZilla/WinSCP or real-network throughput/large-client compatibility benchmark; gateway serializes pipelined requests, adds HTTP/SQLite round trips, caps each frame at 256 KiB, queued work at 64 requests/1 MiB and SSH connections at 128, and applies output backpressure. Slow/unavailable authority/operations close the connection instead of acknowledging uncommitted success. Independent security review of this new boundary, owner verification and live setup remain pending.

## Earlier executed baseline

- Exact source commit **`ac0b689`** extracted with `git archive` under `/tmp/chat-sftp-committed-capnol__`: **29/29 focused protocol/backup/storage tests pass**, 0 skips/failures/TODOs, using native SFTPGo 2.7.6 and existing installed dependencies. Exact committed frontend build and scoped Admin/UserStorage lint also pass. Full extraction output: `/tmp/chat-sftp-baseline/committed-tests.log`. This includes whole-website restore generation rotation, Linux parent-death containment and managed-space admission. It is an owning-lane check, not independent review.

- `SFTPGO_TEST_BINARY=/tmp/chat-sftp-baseline/arm64/sftpgo SFTP_TEST_SSH2=/tmp/chat-sftp-baseline/test-deps/node_modules/ssh2 node --test chat-server/sftp.test.js`: **5/5 pass**, including a real SFTPGo 2.7.6 ARM64 service on disposable loopback ports/data roots and synthetic credentials. Without `SFTPGO_TEST_BINARY`, normal test runs execute **4 passes + 1 explicit protocol skip**, not five protocol passes.
- Real protocol checks: password allow/deny; administrator inventory unauthorized/validation denial; separate Alice/Bob homes; cross-user traversal denied; symlink and SSH exec denied; file upload/read/list; quota enforcement and real logical usage; lowering quota below used bytes keeps files and blocks growth; website account pinning survives inactivity; SFTP activity extends shared deadline; old idle connection cannot revive an expired account; home removed after expiry; restored account gets an empty new generation; wedged control plane is killed and status becomes unavailable; explicit supervisor recovery; actual supervisor SIGKILL causes owned SFTPGo death via Linux parent-death launcher; explicit stale-lock recovery after verifying child death; backend outage kills established access and rejects new logins.
- Registry unit/fault checks: irrevocable tombstones survive reopen and stale observations; active spaces cannot purge; invalid/traversal IDs reject; nested symlink deletion does not touch its target; inaccessible personal-directory purge fails (unprivileged UID), stays revoked, then succeeds after permissions repair; unconfirmed offline cached deadlines do not irreversibly purge.
- Real website ZIP backup/restore: actual external private-file content absent from archive entries; user quota/pinning metadata restores while personal-space generation changes; no personal homes created by website restore. Runtime config rejects personal-root overlap with project/website data.
- Full serial backend run `node --test --test-concurrency=1 chat-server/*.test.js` with protocol environment: **55 actual passes, 0 non-TODO failures, 2 executing failing authorization TODOs, 57 total**. Existing private-DM attachment visibility TODO still fails. The established-socket TODO now fails through disconnection rather than its old acknowledgement expectation: sender admission was corrected to check inactivity before refreshing activity, but the old untracked TODO harness was not claimed as repaired/passed. Full suite log: `/tmp/chat-sftp-baseline/backend-tests.log`. Later focused reruns cover subsequent SFTP-only containment/admission hardening; the full suite was not rerun unnecessarily after those isolated changes.
- `node --test --test-concurrency=1 chat-server/lifecycle.test.js chat-server/persistence.test.js`: **11/11 pass** (also included in full suite).
- `npm run build` and scoped `npx eslint src/components/Admin.jsx src/components/UserStorage.jsx` in `chat-ui`: pass.
- Synthetic Chromium through isolated Vite on loopback: administrator navigation, actual quota/pin form request and reload, creation/effective-expiry/usage display, unavailable usage and purge-error display, 320/390/1280px no document-wide horizontal overflow and no uncaught page errors. All APIs were intercepted with fixtures, no live credentials or account mutations. Screenshots and checker: `/tmp/chat-sftp-baseline/admin-users-*.png`, `ui-check.cjs`.

## Limits / owner review

- Independent source security review and owner verification remain pending. New activity-gateway source is **In progress pending independent re-review**, not Done/released; owner verification follows that review.
- Real FileZilla/WinSCP interaction, Tailnet address binding/firewall, a dedicated service identity/service manager, physical disk-full/power loss, host freeze, Windows/macOS and actual live installation were not tested. This runner deliberately supports Linux only and refuses root; `/usr/bin/python3` is required for parent-death containment.
- Physical deletion cannot be guaranteed while the host/supervisor is stopped, storage rejects deletion, or backend authority cannot confirm the current deadline. Access fails closed, known revocations retry, uncertain bytes remain inaccessible. No retention/archive is deliberately created. See [exact semantics/setup](SFTP.md).
- Files modified outside SFTPGo are unsupported and can invalidate tracked logical usage; capacity is not a physical disk reservation. Service usage not yet sampled is unavailable, not zero.
- Initial attempt used wrong-architecture upstream x86_64 binary and failed startup; the later real protocol passes use native ARM64. Early startup/template and test-harness failures were fixed and rerun, not counted as passes.

## Hardening after the security review (snapshot 2026-12-29)

Run on the Raspberry Pi (Linux ARM64, Node 24.21.0) in a temporary worktree with temporary data, each `chat-server/*.test.js` file on its own: 100 tests, 99 passed, 0 failed, 1 skipped (the real-SFTPGo protocol test; no binary was supplied, so its updated assertions have **not** run). `sftp-hardening.test.js` uses `fake-sftpgo.js`, not SFTPGo.

Against the previous sources (`33cbf68`) with the new tests, all 5 hardening tests, 3 gateway limit tests and the registry hold test failed.

| Backend-only measurement (median) | 20,000 messages before → after | 50,000 messages before → after |
| --- | --- | --- |
| `begin` + `finish` | 406 → 5 ms | 1035 → 4 ms |
| Idle `tick` | 206 → 3 ms | 513 → 2 ms |
| One ordinary website request (unchanged) | 204 → 205 ms | 518 → 517 ms |

An SFTP `stat` through the gateway with 50,000 messages took a median of 52 ms.

## One upload at a time (2026-12-29, `448af91`)

Run on the Raspberry Pi (Node 24.21.0, real SFTPGo 2.7.6), from a temporary copy under `/tmp` with temporary data and the live checkout's `node_modules`, one test file at a time. The sources tested are those committed in `448af91`.

| Files | Result |
| --- | --- |
| `sftp-quota.test.js` (new, real SFTPGo) | 6 passed (1 test with 5 subtests) |
| `sftp-gateway.test.js` (fake backend and upstream) | 12 passed |
| `sftp-hardening.test.js` (`fake-sftpgo.js`) | 6 passed |
| `sftp.test.js` with real SFTPGo | 11 passed |
| `sftp-access.test.js` | 6 passed |

Other backend test files, the frontend tests and the build were not run.

Measured through a throwaway stack with a 1,000,000-byte quota, before (`9cc4d7b`) and after:

| Case | Before | After |
| --- | --- | --- |
| 12 files of 900,000 bytes, one connection | 12 stored, 10,800,000 bytes | 1 stored, 900,000 |
| The same over four connections | 10,800,000 bytes | 900,000 |
| `setstat`/`fsetstat` to 5,000,000 bytes | 5,000,000 on disk | refused |
| Write at offset 50,000,000 | 50,000,000 logical | refused |
| Rename of three files while open (600,000 bytes) | SFTPGo counted 0 | refused; counted 600,000 |
| Delete of a file while open | SFTPGo counted less than stored, later below zero | refused |
| Services killed mid-upload (200,000 bytes) | partial file not counted | recounted on restart |

With SFTPGo itself, a single upload larger than the quota was refused and left no file, and usage was already updated when the next open followed a `CLOSE`. OpenSSH `sftp` 10.0 and `ssh2` uploads queued for 50 seconds both succeeded. FileZilla and WinSCP were not tested. No independent review of this change has been done, and SFTP is still not activated.

## Access on request (2026-12-29)

Run on the Raspberry Pi (Node 24.21.0) at `d84c997`, in a temporary worktree with temporary data, each file on its own. This first run was **interrupted** when the Pi stopped responding.

| Files | Result |
| --- | --- |
| `authorization`, `backup-policy`, `lifecycle`, `media-stream`, `media-tickets`, `message-access`, `operations`, `persistence`, `profile-validation`, `profile`, `rate-limit-server`, `rate-limit`, `realtime`, `security`, `sftp-access`, `sftp-gateway` (`*.test.js`) | 72 tests passed, 0 failed, 0 skipped |
| `sftp-hardening`, `sftp`, `static-ui`, `storage`, `writer-lock` (`*.test.js`) | **No result** |
| `chat-ui` tests and `npm run build` | **Not run** |

The files without a result were run later the same day at `6e1af98`, with ClamAV stopped to free memory:

| Files | Result |
| --- | --- |
| `sftp-hardening` (6), `static-ui` (1), `storage` (19), `writer-lock` (1), `sftp` with real SFTPGo 2.7.6 (11) | 38 tests passed, 0 failed, 0 skipped |
| `chat-ui` tests | 27 passed |
| `npm run build` | Succeeded |

This includes the real-protocol check that turning access off refuses sign-in and keeps the files, and that approving again shows them. The panel and admin page have not been viewed in a browser.
