# Existing working-tree reconciliation

Snapshot: **2026-10-19**. Workboard card: `0f5bcd5a-0623-4b90-a0ed-db4eb525579f`.

## Scope and outcome

Reviewed `/home/spi/chat` against local `HEAD` (`92ac4b1`), including the existing untracked authorization test/report. This was a local review and documentation reconciliation, not implementation, release approval, or security sign-off. No application code, tests, manifests, lockfiles, Git configuration, or existing line endings were changed. No commit, push, deployment, production restart, or Tailscale change was performed.

The initial inventory contained 16 modified tracked files and 2 untracked files. A baseline SHA-256 inventory and binary Git diff were saved outside the repository in `/tmp/chat-reconcile-20261019-h7e18h70/`. Temporary evidence is local and may be removed by system cleanup; the findings and outcomes are recorded here for durability.

## Existing changes classified

| Existing path(s) | Evidence and status |
| --- | --- |
| `FEATURE_REQUESTS.md` | Replaces the earlier authorization-policy questions with a separate, still-unanswered conversation-support request; also adds the authorization-review result. Conversation support remains **Questions** and must not be inferred implemented. The earlier group/DM/inactivity questions are addressed by the later lifecycle specification: any-member group invitations, DM requests, and seven-day account inactivity deletion. Preserve these as separate scopes. Lifecycle work remains **Needs your verification**, not released. Authorization review is complete, but sign-off/remediation remains blocked; the prior entry reports a Git identity blocker, which this card neither rechecked nor repaired. |
| `chat-server/package.json` | Corrects `main` to `server.js`, adds `start: node server.js`, replaces the placeholder test script with `node --test`, and adds dev dependency `socket.io-client` (`^4.8.4`). These scripts now match the README's commands and test requirements. |
| `chat-server/package-lock.json` | Root dependency/devDependency declarations match the manifest. 19 added/version-changed package records relative to HEAD, including test-client additions and transitive updates (e.g. parser 4.2.7 and ws 8.21.3). Kept intact; not evidence of a clean dependency audit. |
| `chat-ui/package-lock.json` | UI manifest itself is unchanged; lock root matches it. 66 added/version-changed package records, including Vite 7.3.1 → 7.3.7 and Rollup 4.57.0 → 4.64.7. Build uses Vite 7.3.7 successfully. No dependency audit or cross-platform install verification performed. |
| `chat-ui/src/services/uploadService.js` | Substantive client fix: imports `authService`, supplies bearer headers on upload init, every chunk, and completion, removes the submitted `userId` and hash log. Matches protected server routes in [API](API.md). The positional `userId` argument remains for the current caller; it no longer controls server ownership. Build/static integration checked, not a browser upload round-trip. |
| `chat-ui/.gitignore`, `eslint.config.js`, `index.html`, `src/components/ChatInput.jsx`, `ChatWindow.jsx`, `Login.jsx`, `Sidebar.jsx`, `src/index.css`, `src/main.jsx`, `vite.config.js` | **Ten line-ending-only files**: bytes equal HEAD after CRLF → LF normalization. No new UI behavior, Vite-host restriction, lint rule, ignore rule, or layout change is attributable to these diffs. Existing mixed/CRLF endings were preserved. |
| `chat-server/authorization.test.js` (untracked) | Adds role/token/object-level checks and two executing TODO reproductions. Kept intact and included in copied-suite verification. Not committed or released. |
| `docs/AUTHORIZATION_REVIEW.md` (untracked), `docs/SECURITY.md` | Existing review records all 25 declared HTTP routes and socket handlers, distinguishing review completion from remediation. Two medium findings remain: hidden DM file visibility bypass with a known file ID, and established-socket inactivity revival when the inactivity deadline precedes session expiry. Source and serial reproductions confirm both. See [authorization review](AUTHORIZATION_REVIEW.md). |

Version-record counts include added records, not a promise that all transitive changes were security-reviewed or intentionally selected.

## Documentation conflicts reconciled

- [Product](PRODUCT.md): refreshed snapshot; removed the incorrect assertion that DM/invite lifecycle is absent; retained lack of group roles/admin-only invite controls. Route/event authorization review is complete, but fixes and broader concurrency work are not. File-sharing status explicitly notes the DM visibility defect and authenticated upload client.
- [API](API.md): added the existing admin logout route; clarified pending-message socket routing, authenticated upload calls, and the two authorization exceptions. Defective behavior is not presented as desired policy.
- [Feature requests](../FEATURE_REQUESTS.md): retained unanswered conversation questions, lifecycle owner-verification status, and prior authorization blockers; separated historical checks from current build/lint/TODO results. This local-only review is Done without marking features released.
- [Handoff](../HANDOFF.md): corrected auto-registration/open-registration language; added current reconciliation while keeping old runtime/Git/network observations explicitly historical. No live network observation was refreshed.
- [Security](SECURITY.md): recorded the new verification results without erasing historical provenance. [README](../README.md) links this review.

## Checks actually performed

Node **v24.21.0**, using already-installed dependencies; no install, audit, or lockfile regeneration.

| Command/check | Result |
| --- | --- |
| Manifest dependency/devDependency declarations versus lock root, both packages | Match. UI lock root also unchanged from HEAD. |
| Byte comparison of listed UI files after CRLF normalization | Ten exact line-ending-only matches. |
| `node --check chat-server/server.js` and `node --check chat-server/authorization.test.js` from repository root | Pass. |
| `npm run build` in `chat-ui/` | Pass; Vite 7.3.7, 67 modules, 5.43s. Writes ignored local `dist/` only. |
| `npm run lint` in `chat-ui/` | Fail: 277 errors, 0 warnings; includes generated `.vite/deps` because the config ignores `dist` but not `.vite`. No config was changed. |
| `./node_modules/.bin/eslint src` in `chat-ui/` | Fail: 6 source errors. `ChatWindow.jsx`: unused `alreadyExists`; `Sidebar.jsx`: unused `session` and `showCreateMenu`; `services/auth.js`: unnecessary catch/rethrow; `services/chatService.js`: two unused `userId` parameters. These already exist in HEAD, not introduced by the line-ending changes. |
| Initial `npm test` in temporary copied backend | Reported three non-TODO authorization failures and did not finish; stopped along with its isolated fixture processes. No complete result or root cause established. Do not treat this invocation as passing or assume default parallel reliability. |
| `timeout -k 2s 25s node --test --test-reporter=tap --test-name-pattern='every protected HTTP route' authorization.test.js` in copied backend | Pass: one focused test; exit 0. |
| `timeout -k 2s 50s npm test -- --test-concurrency=1 --test-reporter=tap` in copied backend | Completed exit 0 in 13.30s: **16 tests, 14 pass, 2 TODO, no ordinary failures**. Both TODOs executed and failed secure-behavior assertions: attachment access returned 200 instead of 403; inactive socket send returned true instead of false. Exit 0 is Node TODO semantics, not authorization clearance. |
| `git diff --check` | Fails on pre-existing CRLF additions reported as trailing whitespace. Existing line endings were not normalized. Documentation-only whitespace check is recorded separately in card proof. |

Backend source/tests/package files were copied into `/tmp/chat-reconcile-20261019-h7e18h70/chat-server/`, with a symlink to the existing backend `node_modules`. The new authorization/lifecycle tests use their own temporary data directories; legacy security tests use paths under the copied backend. No real upload/archive data or administrator credential file was copied. Test fixture servers used ephemeral loopback ports and test credentials, not production services. Logs are in the temporary evidence directory (`backend-test.log`, `backend-diagnostic.log`, `backend-serial.log`, `ui-build.log`, `ui-lint.log`, `ui-source-lint.log`, `diff-check.log`).

## Remaining work and review boundary

- Fix the two authorization findings and remove the TODO annotations only when their secure-behavior assertions pass.
- Resolve the six source lint errors and separately exclude generated Vite cache from lint; those code/config fixes are outside this documentation card.
- Investigate the unexpected default-concurrency test failure/hang before relying on `npm test` without the serial override.
- Obtain answers to conversation-support questions before implementation; obtain owner verification of lifecycle UX. No browser/manual UX verification was performed here.
- Durable storage/restart recovery, browser token/CSRF policy, backup/restore, dependency review, and deployment hardening remain separate readiness work. Lockfile updates and a passing build do not satisfy them.
- Preserve all local work for later scoped commits. No changelog hash or release reference is created because this review explicitly forbids committing/publishing.
