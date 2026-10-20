# Storage implementation verification

Snapshot: 2026-10-20. Local source only; no live restart, data migration, deletion, ingress change, push or deployment. Owner/independent acceptance is pending. Synthetic test credentials only; no real administrator password was used.

## Astra high-finding remediation (2026-10-20)

Fix commit: `48421b0`. Independent Astra review of `bf92974` failed two high findings; acceptance is **pending re-review**, not inferred from implementation checks. Report/probes: `/tmp/chat-storage-security-review/REPORT.md`.

- Shared save/COMMIT failures now poison admission before rollback for HTTP, socket and lifecycle `gate.run` callers. Queued/new run and exclusive maintenance writers are rejected. Operation/validation exceptions still roll back without poisoning; rollback failure also closes admission. The original gate is never reset automatically.
- Backup/restore now fsync the complete staged tree bottom-up **after** SQLite validation/mutation closes, including nested upload/archive directories, and fsync destination ancestors through `/` before rename and again after rename. Backup pruning happens only after durable publication. Any sync failure throws; a post-rename failure may leave a visible target but no success is returned and the previous backup/source recovery point remains preserved.
- Seven new regressions cover one-shot COMMIT failure, blocked queued/new/maintenance writes, suppressed events/cache rollback, explicit reopen recovery, normal validation recovery, nested directory/ancestor ordering on first-created paths, prune ordering, backup pre/post-publication sync faults, and restore pre/post-publication sync faults. The socket integration scenario now verifies HTTP admission stays closed until isolated server recovery.

Executed remediation evidence (all disposable data roots, synthetic credentials):

| Check | Actual result |
| --- | --- |
| Full serial backend `node --test --test-concurrency=1 chat-server/*.test.js` | **45 actual passes**, zero non-TODO failures, **2 existing executing failing authorization TODOs**, 47 total, 41.84s |
| Exact `48421b0` backend + tracked health script, extracted into `/tmp` | **42/42 pass**, zero failures/TODOs, 29.59s; installed dependencies reused |
| Final focused `node --test --test-concurrency=1 chat-server/storage.test.js chat-server/persistence.test.js` | **24/24 pass**, zero failures/TODOs |
| Original Astra fsync probe rerun | Pass execution; logs now include staging `uploads/` plus destination ancestors for backup and restore |
| Adapted Astra COMMIT probe (second write must reject) | `gate.failed=true; subsequent write persisted=false` |
| `node --check` on both changed modules and tests | Pass |
| Scoped `git diff --check` | Pass |

Evidence: `/tmp/chat-storage-fix-verification/{full.tap,focused.tap,focused-final.tap,fsync-probe.log,commit-probe.js,commit-probe.log,committed.tap,committed-final.tap}`. The first exact-source extraction omitted tracked `scripts/check-health.cjs`, producing one operations-test failure in `committed.tap`; the corrected extraction includes tracked `chat-server/` and `scripts/` from `48421b0` and reuses installed dependency binaries (not a new clean dependency install). No failed check is counted as passed. `focused.tap` is the earlier 23/23 run before the seventh restore-publication test; use `focused-final.tap` for final focused coverage. No physical power-loss, disk-full, device/off-host recovery or browser acceptance is claimed. No live data/restart/cutover/migration/push/deployment; unrelated baseline dirty work is excluded from the fix commits. Parent owns returning these fixes to the same Astra reviewer.

## Earlier implementation checks

| Command / scope | Actual result |
| --- | --- |
| `node --test --test-concurrency=1 chat-server/*.test.js` | 40 total: **38 actual passes**, zero non-TODO failures, **2 existing executing failing authorization TODOs**, latest full working-tree run |
| Exact committed `bf92974` backend extracted into `/tmp`, clean-install dependencies, serial suite | **35/35 pass**, no TODOs in the committed snapshot (the 5-test authorization review is preserved uncommitted baseline), 25.97s |
| Exact committed `bf92974` frontend extraction build + changed-component lint | Pass; independent of unrelated dirty frontend edits |
| `node --test --test-concurrency=1 chat-server/persistence.test.js chat-server/storage.test.js` | 17/17 pass (5 integration, 12 storage scenarios); affected lifecycle/storage rerun after the final archive change: 23/23 pass |
| `node --test tests/*.test.js` in `chat-ui/` | 8/8 pass |
| `npx eslint src/components/StorageSettings.jsx src/components/Admin.jsx src/components/MessageBubble.jsx` in `chat-ui/` | Pass |
| `npm run build` in `chat-ui/` | Pass, Vite 7.3.7, 71 modules |
| `npm run lint` in `chat-ui/` | **Fails: 274 existing whole-tree errors**; changed components pass the scoped command above. Existing ChatWindow/Sidebar unused-variable errors and other non-task files were preserved |
| `npm ci --prefix /tmp/chat-storage-clean-install` using copied backend package/lock, then instantiate SQLite | Pass on Node 24.21.0, Linux aarch64; native binding reports SQLite 3.50.4. Install reported zero vulnerabilities and an install-script-policy warning; binding creation/query actually executed successfully |
| `node --check` on server, storage, gate, maintenance, reconciliation and new test files | Pass |
| Task-scoped `git diff --check` | Pass; unrelated dirty files were not reformatted |

The full-suite exit code is not an authorization sign-off: Node's TODO semantics permit exit 0 while these assertions fail:

1. Queued/rejected DM attachment downloads return 200 instead of required 403.
2. An established inactive socket can refresh activity before inactivity rejection and returns `ok: true`.

Neither pre-existing defect is repaired or counted as a pass by this work. The uncommitted baseline `authorization.test.js` supplies those reproductions; it is intentionally not absorbed into the storage commit.

## Coverage actually exercised

- API-created users, groups/membership, messages, accepted DM state, file metadata and attachment bytes survive SIGKILL/restart. Old user/admin tokens return 401; stored accounts can log in again with the same IDs.
- Backend-confirmed ENOENT becomes persisted `missing` and appears in loaded history after another crash/restart.
- Attached DELETE/FULL transaction killed after both database writes but before COMMIT recovers the pre-transaction identity and chat states together.
- Injected SQL failures during invitation redemption, message send, account deletion and completed-file metadata produce no success acknowledgement/half durable state. No buffered `message:new` escapes a failed send. File chunks remain recoverable after completion commit failure.
- Durable account tombstone/pending archive retry survives SIGKILL; no account access is restored without explicit administrator action. Administrator restore from a still-pending durable snapshot retains the same ID. A failed JSON mirror is retried after restart.
- Graceful drain rejects queued/new writers and waits for the active writer before shutdown can release root ownership.
- Aborting a raw chunk request drains/rolls back that operation, then later authenticated HTTP/group writes still succeed. A partial upload cannot be completed successfully.
- SQL query-only failure restores cache, and policy audit-trigger failure atomically leaves old revision/values intact. Revision conflicts, wrong types/bounds, unknown fields and malicious destinations fail. Anonymous and ordinary-user GET/POST policy requests return 401.
- Snapshot contains both databases and file hashes, restores into a different root, retains settings, restores no sessions, and preserves authoritative records/bytes. Tampered bytes, symlink roots/ancestors, nonempty overwrite, incomplete/corrupt/future/generation-mismatched database pairs fail without replacing originals.
- UTC March-end/leap-year calendar subtraction clamps correctly. Policy save does not purge. Due cleanup and its outcome commit together; injected cleanup failure preserves message rows. Cleanup does not remove attachment bytes.
- Backup failure leaves previous points intact. Retention with count 1 actually retains only the newly verified point, never zero. Backup rejects an open write transaction. Concurrent application writers wait for the gate.
- Unreferenced completed bytes move to quarantine with checksum/source report; referenced files remain untouched; retry is idempotent. Temp cleanup still protects active slow writers.

## Isolation and correction notes

All final backend runs use disposable OS-temp roots. On the initial run, legacy `security.test.js` lacked `CHAT_DATA_DIR` and wrote synthetic data into the **new source default** `data/`, not the running old preview's `chat-server/` root. Its path assumptions also became invalid. The test harness was corrected to create/clean independent temp roots before final verification. Initial synthetic artifacts were provenance-checked and moved to `/tmp/chat-storage-initial-synthetic-preserved/`, not used as an activation database. The existing running server PID 259936/cwd was read-only inspected and was not stopped or reconfigured; it uses the old default. Never use an accidental test root for cutover.

An initial writer-gate regression queued periodic cleanup jobs behind a slow upload, allowing post-chunk expiry before completion. Fixed by coalescing/skipping periodic work while the writer is busy; the slow-upload test now passes in focused and full runs. Premature HTTP close now holds asynchronous writers through their completion callback before rollback/release, rather than failing the entire service on an ordinary disconnect. An exact-commit extraction exposed an additional archive timing race (33 pass, 1 failure): a slow upload could defer expiry past a manual due-archive request. Fixed manual archive execution to stage due expiries under the same gate; the affected 23-scenario rerun passed. No failing check was counted as a pass.

## Explicitly untested / not completed by implementation lane

- Independent stronger security/data review and Luna ordinary UI/browser acceptance (parent owns these). No browser interaction, responsive-layout inspection or screenshot evidence is claimed for this new section.
- Existing live-memory export, old-process debugger attachment, cutover/import, production activation and any live maintenance execution. The old process has no supported coherent exporter; [cutover plan](STORAGE_DESIGN.md#existing-live-memory-only-process-controlled-cutover-plan) requires separately reviewed export or explicit loss acceptance before stopping it.
- Physical disk-full, power-loss, filesystem fault, destination-device/OS and off-host recovery drills. SQL abort/query-only/SIGKILL tests are evidence for their actual injected conditions, not these unexecuted conditions.
- A natural seven-day timer run, real user policy configuration and backup retention of real private data. Due-job execution is tested with explicit isolated timestamps.
- Forward schema migrations beyond initial v1, high-volume/multi-instance/network-filesystem behavior, credential rotation, at-rest encryption and automatic purge of attachment/archive/quarantine bytes.

## Review entry points

- `chat-server/storage.js`: domains, pair/generation checks, paths, entity diffs, policy/audit.
- `chat-server/durability-gate.js`: serialized writes, rollback, post-commit delivery, aborted async holds.
- `chat-server/maintenance.js`: quiescent complete backup, validation, retention, new-root restore and scheduler.
- `chat-server/reconciliation.js`: non-destructive orphan handling.
- `chat-server/server.js`: integration, file missing status, archive source preservation and durable account snapshots.
- `chat-ui/src/components/StorageSettings.jsx`: editable policy, honest setup/outcomes, errors/revisions and no immediate purge.

See [storage contract](STORAGE_DESIGN.md), [Admin guide](ADMIN_UI.md) and [operations](OPERATIONS.md).

Implementation refs: initial `f786412`, recorded handoff `e923af8`, shutdown/deferred-expiry/pending-restore follow-up `bf92974`. Changelog records real implementation hashes; no publication occurred.
