# Backup location and ZIP naming verification

Local-only implementation; independent high-risk review and isolated browser acceptance are complete. Owner verification and live activation remain. No live service, accounts, settings, restarts, push or deployment were touched.

## Executed checks

- `node --test --test-concurrency=1 chat-server/backup-policy.test.js chat-server/storage.test.js chat-server/persistence.test.js`: **29/29 pass** against final working source. Includes UTC default/prefix/omitted components, project destination/default/overlap/symlink validation, legacy exact-location upgrade without file moves, legacy-directory and genuine-ZIP restore, collision preservation, unsafe ZIP headers/path traversal/symlink/duplicate/expansion rejection, corrupt archive content, coherent databases+attachments, nested directory/archive/ancestor fsync and publication failure preserving prior recovery points.
- Full backend `node --test --test-concurrency=1`: **50 actual passes**, **2 existing executing failing authorization TODOs**, zero non-TODO failures (52 total). This preceded the final targeted policy-context tightening and backward-clock retention protection; final affected focused tests above pass after those changes. Existing authorization TODOs are not passes.
- `npm run build` in `chat-ui`: pass.
- `npx eslint src/components/StorageSettings.jsx` in `chat-ui`: pass.
- npm installation/audit of pinned `adm-zip` 0.6.1: zero reported vulnerabilities. Registry preflight also checked `date-fns` 4.4.0; narrow safe UTC numeric-token formatting does not require its larger parser/locale contract.

Existing unrelated CRLF working-tree edits cause global `git diff --check` noise; scoped staged whitespace checks are the relevant gate. Unrelated edits remain outside this commit.

## Exact committed-source verification

Implementation commit `48a2f3d` was exported with `git archive HEAD` to a disposable `/tmp/chat-backup-committed-*` extraction. Installed backend/frontend `node_modules` were reused by symlink (not a fresh dependency install). The same 29/29 focused tests, frontend build and component lint passed there. This extraction excludes all unrelated dirty work.

## Limits and remaining checks

- Isolated browser interaction is verified below. Live Admin authentication/save/reload, live activation, Windows/other-filesystem hard-link/fsync behavior, physical power-loss/disk-full and off-host recovery remain unverified.
- ZIP processing is in memory with fixed 512 MiB compressed/expanded, 10,000-file and 1000:1 per-entry expansion bounds; larger or excessively compressible installations fail before publication. Backups remain same-disk and unencrypted unless an operator separately copies/protects them.
- Numeric pattern syntax is a limited documented IBM-style subset, not full IBM formatter compatibility. Preview uses explicit UTC and the form's recorded preview instant, not a live ticking clock. Filename omissions are respected, so coarse/constant formats can collide and require a format or time change; existing files are never overwritten.
- Legacy location settings retain their old interpretation until location is explicitly saved. New project-relative locations never move old backups. Legacy directory snapshots remain restorable.

Review [storage design](STORAGE_DESIGN.md) for complete path, publication and restore constraints.

## Independent review and isolated browser acceptance

Independent reviewer inspected implementation `48a2f3d` and documentation `aefef09`, including `backup-policy.js`, `backup-archive.js`, `maintenance.js`, `storage.js` and `StorageSettings.jsx`, against transactional-storage-recovery publication requirements. No confirmed storage correctness blocker was found in that source review; this is not a physical fault or security certification.

Reviewer independently reran the focused command above against `/tmp/chat-backup-committed-rbbkde2j`: **29/29 pass, no failures, skips or executing TODOs**. Installed dependencies were reused, not freshly installed.

Chromium (`/usr/bin/chromium`) with Playwright used the exact extracted committed `StorageSettings` and styles on an isolated loopback-only Vite instance. The component request transport was intercepted with synthetic responses backed by real `Storage.view()` / `Storage.updateSettings()` and disposable SQLite data. This verifies rendered interactions and real settings validation, **not** live Admin authentication, live API routing, saved production policy or deployment. No existing service/settings were changed or restarted.

Browser checks passed for populated default location and resolved path, editing `./backups/`, default/custom/component-omitted/literal-only/blank filename previews, save/reload, actual disposable settings persistence, validation-error versus HTTP 409 conflict guidance, preservation of failed-save drafts and explicit reload discarding edits. No browser page exceptions occurred. Normal-value layouts had no horizontal overflow at 390px and 320px.

Final review disposition: **P2 fixed and rechecked by the same reviewer** (fix `2f9efeb`; tested component bytes match that commit). A permitted 96-letter literal name initially expanded the 320px view to 987px scroll width. Component-local `overflow-wrap: anywhere` now wraps preview and saved-policy text without changing global styles. The exact fixed component was copied into the disposable committed-source extraction; Chromium rechecked normal/error/save/reload behavior and accepted 96-character literal names plus 128-character relative locations at both widths, including save/reload through disposable real Storage settings. Root scroll/client width remained 390/390 and 320/320; panel scroll/client width remained 356/356 and 286/286. No horizontal overflow or browser page exceptions. Component ESLint and the frontend production build passed from that extraction after the fix. No storage source changed during this remediation, so the independently executed 29/29 backend result still applies. No open confirmed finding remains within this review scope.

Disposable review harness and screenshots: `/tmp/backup-review.cjs`, `/tmp/backup-review-desktop.png`, `/tmp/backup-review-390.png`, `/tmp/backup-review-320.png`, `/tmp/backup-review-long-320.png`, `/tmp/backup-review-long-390.png`. These temporary artifacts are local evidence, not committed product assets.
