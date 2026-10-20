# Round 2 independent re-review — PASS for both reported high findings

Reviewed fixes 48421b0 and docs 4f6eb04. Working backend diff against 48421b0 is empty; before/after porcelain status is identical. Read updated STORAGE_VERIFICATION.md and implementation evidence, inspected new tests and source. No shared file edits or live-service operations. Disposable test roots and synthetic credentials only.

## Finding 1: PASS — shared commit failure closes admission
References: chat-server/durability-gate.js:28–42,6–16,51–58,60–79; server.js:475,1212,1241.
The save/COMMIT catch now sets failed before rollback/release for all HTTP and gate.run callers. HTTP, socket handshake/message and lifecycle paths converge on that boundary. New admission checks failed; release rejects queued waiters; maintenance exclusive admission is also refused after poisoning. Deferred effects are not flushed on failed commit. Rollback failure also sets failed. Normal operation/validation exceptions remain recoverable rather than poisoning the gate.
Independently executed adapted original probe: gate.failed=true; subsequent write persisted=false. Reran regression for one-shot COMMIT failure with queued/new/exclusive attempts, effects suppression, cache/SQL rollback and explicit reopen recovery. Socket SQL-save integration regression confirms failure acknowledgement/no message broadcast and subsequent HTTP 503 until disposable-server recovery. Existing HTTP failure integration remains passing.
This closes the original finding; it does not certify every possible hardware/driver failure mode or assert that arbitrary maintenance SQL errors use this same gate.commit boundary (maintenance runs under exclusive without a gate transaction).

## Finding 2: PASS — durable tree publication precedes pruning/success
References: chat-server/maintenance.js:48–68,84–96,106–121.
After validation closes SQLite, syncTree flushes files and directories bottom-up. syncAncestors flushes destination ancestors through filesystem root both before and after rename. Retention begins only after these calls return successfully. Restore syncs after its SQL cutoff/status mutation and close, before rename, then flushes ancestors before success. Prepublication exceptions clean only staging; postpublication exceptions return failure while leaving the visible published target and preserving prior backup/source recovery point. No false success on the injected failure paths.
Independently reran original fsync instrumentation: staged uploads directory and all destination ancestors now appear in both backup and restore logs. Reran nested archive directory ordering, new destination ancestry, prune ordering, backup pre/post-rename sync failures, restore pre-rename and post-rename ancestor failures. All pass.

## Independent executed checks
- node --test --test-concurrency=1 chat-server/storage.test.js chat-server/persistence.test.js: 24/24 pass, 0 failures/TODO, 7985ms; [focused.tap](focused.tap).
- Adapted original COMMIT probe: pass; [commit-probe.log](commit-probe.log).
- Original fsync instrumentation probe: pass; review fsync instrumentation output (summarized above; raw disposable paths not archived).
- git diff --quiet 48421b0 -- chat-server: exit 0.
- Before/after working-tree status: identical.
Implementation's committed 42/42 and working-tree 45 actual passes plus 2 failing authorization TODOs were inspected as supplied evidence, not independently rerun or relabeled as this review's executions.

## Result and limits
No new blocking regression identified in these fixes. Both original high findings closed for this local source review. Existing two authorization TODO failures remain unresolved and are NOT passes. No physical power-loss/disk-full/device/off-host restore, full hardware fault matrix, natural seven-day timer, UI/browser acceptance, live activation/cutover/export, real credentials or production operations tested. This is not public-launch approval. Bootstrap remains outside this task and incomplete. Parent retains UI/cutover/remaining-security coordination.

## Archive scope

Reviewer-authored round-2 report retained with temporary harness paths replaced by descriptive labels. Only synthetic-data test output is archived; no database, credentials, browser profile or private live data is included. This PASS closes the two reported high findings, not unrelated authorization findings or production readiness.
