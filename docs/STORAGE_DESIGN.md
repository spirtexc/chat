# Durable storage and recovery

## Status and activation boundary

Local implementation, not activated on the existing preview. The running memory-only process and its data must not be stopped, migrated, deleted or restarted by this work. Astra round 2 passes both high-finding fixes and Luna scoped Admin UI acceptance is recorded; owner verification and live cutover remain separate, not release approval. See [verification evidence](STORAGE_VERIFICATION.md).

Owner decisions: separate identity/chat SQLite files; restart logs out users and administrators; seven-day backup and cleanup cadences; delete messages older than one UTC calendar month at cleanup. Backup destination and snapshot retention are explicit Admin setup choices, initially unset. Message retention does not authorize attachment/archive purging. Changing settings is not a live restart, restore or immediate purge.

## Persistence and consistency

`chat-server/storage.js` uses pinned `better-sqlite3` 12.4.1. Default root is `data/` resolved from the repository, independent of working directory. `CHAT_DATA_DIR` overrides it. All runtime material is ignored by Git. Directories/database/backup files are restricted to 0700/0600. No application-level encryption is supplied.

| Database | Persisted collections |
| --- | --- |
| `identity.sqlite` (`main`) | Users, invitations/history, archived-account indexes/snapshots, pending account archives, provisioned administrator hash, settings and revision audit |
| `chat.sqlite` (attached as `chat`) | Groups/membership, messages, file metadata, DM relations |

Entities use collection/id primary-keyed JSON rows, not whole-object snapshots. A history index covers collection, target, timestamp and ID. Runtime reads currently use the loaded in-memory cache; the index does not imply paginated SQL history. Domain relationships are enforced by application logic, not relational foreign keys. `foreign_key_check` does not independently certify those relationships.

Version 1 is transactionally initialized in a fresh pair. Each pair has a shared installation ID and matching generation. Existing unknown/zero/future versions, missing halves, mismatched generations and integrity failures refuse startup; files are not replaced with empty databases. No forward version beyond v1 exists yet, so there is no fabricated multi-version migration claim. An incomplete first initialization requires operator recovery into a fresh root, preserving the failed root.

A single SQLite connection uses `ATTACH`, **DELETE rollback journals**, `synchronous=FULL` on both databases and a 3000ms SQLite busy timeout. SQLite's rollback super-journal makes attached-database commits atomic on a supported local filesystem. WAL is deliberately not used: WAL cannot provide this cross-file commit guarantee. See [SQLite multi-file atomic commit](https://www.sqlite.org/atomiccommit.html#multi_file_commit) and [ATTACH transaction limits](https://www.sqlite.org/lang_attach.html). Do not deploy this design on a network filesystem or with multiple application instances.

`durability-gate.js` serializes HTTP routes, socket mutations, lifecycle jobs and maintenance. Each application operation opens `BEGIN IMMEDIATE`; entity diffs, Admin policy and audit changes share that transaction. HTTP headers/success bodies and socket success acknowledgements/broadcasts follow COMMIT. Failed SQL writes roll back both SQL and cache state; buffered events are discarded. HTTP 5xx responses roll back request mutations. Queue is limited to 100 waiting operations with a five-second wait. Periodic lifecycle jobs skip a busy gate instead of accumulating stale cleanup work.

A failure in the shared save/COMMIT boundary stops new and queued HTTP, socket and background operations (including exclusive maintenance) until operator recovery/restart rather than accepting writes against uncertain storage. Ordinary work/validation exceptions roll back without poisoning admission; a rollback failure also closes admission. An HTTP connection closing before the operation settles discards its transaction and buffered events. Async archive/chunk writers retain their gate hold until their callbacks finish, then roll back and release: no abandoned cache mutation can enter a later commit. Post-commit transport failure cannot undo already committed data. SQLite faults can therefore leave a committed result whose response was not received; clients must not interpret a network error as proof that nothing committed.

SIGTERM/SIGINT stop new admission, reject queued writers, and drain the active async writer before closing SQLite/releasing ownership; shutdown never races an old tar worker against a new instance. A PID writer lock prevents concurrent application/restore ownership of a root. After SIGKILL only a definitely nonexistent owner PID permits automatic stale-lock reclamation; ambiguous/PID-reused locks fail closed. Never remove a lock just because a request failed.

## Sessions, administrator provisioning and files

Bearer user/admin sessions and interrupted uploads are memory-only and never included in SQL or backups. Restart/restore invalidate old tokens. Administrator credentials are provisioned from the existing external source on first creation only; thereafter the stored administrator hash is authoritative. Merely changing environment credentials does not rotate an existing durable administrator. A validated operator credential-rotation flow is not part of this change.

Files store validated relative paths under the data root. Startup rejects symlinked path components. File download checks authorization first; only backend `ENOENT` persists `missing`/`missingAt`. Permission, I/O, transport and authorization failures do not mark files missing. History returns `fileMissing`; the UI hides unavailable download links. Restoring bytes alone does not clear a committed missing flag; explicit validated reconciliation is required. No public client “mark missing” API is supplied.

Completion writes and fsyncs verified bytes and the upload directory before committing metadata; temporary chunks are removed only after commit. A crash before metadata commit leaves unreferenced bytes, not an authorized attachment. `reconciliation.js` quarantines unreferenced completed uploads at startup with a fsynced source/size/checksum report; it never adopts or deletes unknown bytes. Quarantine has no automatic purge. Interrupted temp uploads retain existing age guards and active-writer exclusion.

Expiry/archive transitions use verified copies, retaining source bytes; they do not move the only source ahead of the SQL commit. Retry from either committed old or new metadata remains possible. This intentionally increases disk usage; no new attachment-purge policy is inferred. Account tombstones, revoked invitations, membership/DM removal and pending archive snapshots commit together. The account JSON mirror is retryable and never authorizes an account restore without a committed database snapshot. Admin restore may use a durable pending snapshot with the same user ID; an active or different-ID username still conflicts. Existing archive bundles still consolidate verified weekly inputs into monthly bundles; these are not full backups. Manual due-archive runs first stage currently due expiries under the gate, including expiries deferred during slow uploads.

## Admin storage and maintenance settings

`GET`/`POST /api/admin/storage` use the existing separate server-side administrator authorization. `StorageSettings.jsx` supplies the `/admin` navigation section. Saved values, unsaved edits, setup requirements, revision/actor/time, due times and actual last attempts/success/failure are shown. Reload refreshes outcomes; status is not an invented live progress meter. Failed saves preserve edits; revision conflicts require reload and reapply.

| Setting | Initial value | Server bounds |
| --- | --- | --- |
| Backup interval | 7 days | Integer 1–365 days |
| Backup retention | Unset / setup required | Integer 1–100 verified snapshots, or null |
| Backup destination | Unset / setup required | Relative folder under `data/backups/`, maximum 128 characters; no absolute paths, traversal, empty components, backslashes or symlinks |
| Message retention | 1 calendar month | Integer 1–120 months |
| Cleanup cadence | 7 days | Integer 1–365 days |

Updates require current `revision`; unknown fields, wrong types and out-of-range values fail. Policy and credential-free audit row commit atomically. Saving shorter retention does not immediately delete messages. Calendar cutoff subtracts UTC months, retaining time of day and clamping March 31 to February's last day. Rows strictly older than cutoff are deleted; equality is retained. Startup/restore also apply the configured cutoff before history is served so old snapshots cannot resurrect retained history.

The 60-second maintenance poll runs while the server is up, under exclusive application quiescence. No automatic restart is involved. Due time is last success (or initial anchor) plus cadence; a past due time means overdue, not a promise of exact execution. Retry is at least one minute after the last attempt. Backups remain unscheduled until destination and retention are configured; cleanup does not depend on backup setup. A started attempt without a recorded finish is shown as potentially interrupted, not successful. Failures preserve the prior last-success time and report bounded actionable errors.

## Complete backup and restore

`maintenance.js` executes backups under the same exclusive gate **outside an open SQL transaction**. No application metadata/files/archive writer can run during the synchronous copy. Incomplete uploads are excluded. Copy both clean rollback-journal databases, completed-upload and full archive trees, checksum manifest, fsync files/directories, validate the copied databases/settings/pair and referenced attachment checksums, then fsync every staged file and directory bottom-up after validation closes SQLite, and fsync destination ancestors through the filesystem root before atomic publication. Fsync the publication directory and ancestors again after rename, before reporting success or pruning any prior verified recovery point. An fsync failure is a failed attempt, even if the renamed snapshot is already visible; older recovery points remain untouched. Quarantine and temporary uploads are not included; they are uncommitted salvage, not application state.

Destination is constrained beneath the data root's `backups/`. Backup retention considers only this application's named snapshots whose manifests, databases and attachment checksums revalidate; failed/tampered snapshots are not deletion candidates. Retention never removes the last verified point. Changing destination leaves prior-location backups alone. Same-disk snapshots do not protect against disk loss; off-device encrypted copies remain a separate operator concern.

Manual restore is local-only:

```sh
node chat-server/maintenance.js restore /absolute/path/to/snapshot /absolute/path/to/new-empty-root
```

Restore checks manifest version, exact file inventory, relative paths, duplicate entries, sizes, hashes, symlinks, database integrity/schema/pair/generation and file references. It stages in a sibling directory and publishes only to a new/empty root, never overwriting an installation. It applies message cutoff with original timestamps and records recovery point. After closing SQLite it syncs the complete staged tree bottom-up and destination ancestors, then renames and syncs those ancestors again before success. A post-rename sync failure can leave a visible target but is not acknowledged as a successful restore; preserve the source snapshot and investigate before using that target. It never starts a server, restores session credentials, revives deleted accounts automatically or resets account/file timestamps. Corrupt originals remain untouched; no valid recovery point means stop, not silently start empty. Recovery to an older point loses later acknowledged records; report that point explicitly.

## Existing live memory-only process: controlled cutover plan

1. Do not run the new server against an existing root or stop the live process during implementation/review. Keep the current process alive and preserve its original disk artifacts separately when cutover is authorized.
2. The old running source has **no supported in-process export endpoint**. An offline disk copy cannot reconstruct current users, messages or file authorization. This implementation must not claim a lossless importer can recover data it never received.
3. A lossless cutover needs a separately reviewed/export-capable bridge in that existing process, a controlled pause of HTTP/socket/lifecycle mutations, and a coherent export of all durable collections plus verified relative file/archive inventory. Attaching a debugger/heap dump is not silently authorized. Verify exported counts, identities, memberships, message/file hashes and policy against the old process before any stop. Exclude sessions and interrupted uploads. Protect export credentials/content as private data.
4. If no safe exporter is available, the only alternative is a separately explicit owner decision accepting live-memory loss. Do not infer it from storage implementation approval.
5. Import the validated export into a new root, rehearse restart and backup/restore, retain old root/process until reconciliation passes, then obtain separate activation authorization. No live cutover, exporter attachment, production migration or service reset occurred here.

## Remaining review / operational limits

Astra round 2 and Luna scoped browser acceptance are recorded in [verification evidence](STORAGE_VERIFICATION.md). Backup-failure UI, live cutover/export, physical disk-full/power-loss drills, destination-device restore and off-host recovery remain unverified; owner verification remains. Existing unrelated authorization TODO failures and cookie/CSRF decisions remain open. Single-process, synchronous prototype-scale storage is not a high-volume/multi-instance design. See [operations](OPERATIONS.md) and [security](SECURITY.md).
