# Backup location and ZIP naming verification

Local-only implementation; owner verification and independent high-risk review remain. No live service, accounts, settings, restarts, push or deployment were touched.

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

- Actual browser interaction, live Admin save/reload, live activation, Windows/other-filesystem hard-link/fsync behavior, physical power-loss/disk-full and off-host recovery are not proven by these tests.
- ZIP processing is in memory with fixed 512 MiB compressed/expanded, 10,000-file and 1000:1 per-entry expansion bounds; larger or excessively compressible installations fail before publication. Backups remain same-disk and unencrypted unless an operator separately copies/protects them.
- Numeric pattern syntax is a limited documented IBM-style subset, not full IBM formatter compatibility. Preview uses explicit UTC and the form's recorded preview instant, not a live ticking clock. Filename omissions are respected, so coarse/constant formats can collide and require a format or time change; existing files are never overwritten.
- Legacy location settings retain their old interpretation until location is explicitly saved. New project-relative locations never move old backups. Legacy directory snapshots remain restorable.

Review [storage design](STORAGE_DESIGN.md) for complete path, publication and restore constraints.
