# Administrator interface

The separate `/admin` page uses `chat-ui/src/components/Admin.jsx` and scoped `Admin.css`. It keeps the existing administrator login and bearer token in React memory; reloading requires signing in again. This presentation update does not change authentication, network access or data-visibility permissions.

## Navigation and data

| Section | Available behavior | Limits |
| --- | --- | --- |
| Overview | Links to management sections; counts of fetched archived accounts, downloadable bundles and total bundle bytes | Not a total-user/activity dashboard, storage-capacity report or health monitor |
| Account management | Search archived accounts by username/ID, inspect details and explicitly restore | Existing `/api/admin/accounts` supplies archived accounts only, not all active users; restoration may fail if the name is already taken |
| Website conversation records | Separate unavailable-state page | No chat records are fetched; administrator conversation/attachment visibility still awaits an owner decision |
| Beta | Search active accounts, add to or remove from the beta users | One [list](PRODUCT.md#beta-users-staged-rollout-implemented-not-activated) for every staged feature; uses `GET /api/admin/users` and `POST /api/admin/users/:userId/beta`; `BetaUsers.jsx` |
| Agent | Reminders, agent chat, private-read record | See [agents](PRODUCT.md#agents-implemented-not-verified-against-a-real-model-or-activated); replaces the OpenClaw page |
| Registration invitations | Generate/copy one-use, three-day codes; inventory includes generated time, generator, masked token, expiry and active/expired/redeemed/revoked status | Unusable rows (expired/redeemed/revoked) hidden by default; “Show unusable codes” opts in. Click a masked token to copy its full original code; all five headers toggle ascending/descending with numeric date sorting. Inventory refreshes every 15 seconds or manually and includes ordinary-user codes. Backend process-lifetime records only; older discarded history cannot be recovered |
| Archives | Search filenames, filter weekly/monthly bundles, inspect size/checksum, download and run due archive jobs | Existing account/file bundles are not complete database/application backups; a successful due-job run may create no new bundles |

Success notices disappear after five seconds and are cleared when navigating; delayed action feedback stays scoped to its originating section. The full newest code batch remains available for copying after its notice disappears, until reload/sign-out. Historical inventory displays only token first/last three characters. Copy fetches one full code on demand and writes it directly to the clipboard without unmasking the row; failure shows a retryable error. Failed inventory requests show an explicit retry message rather than an empty-success state.

The console uses responsive navigation and a scrollable workspace to accommodate the global chat UI's fixed-height layout. Lists have loading, empty, failure and action-feedback states. Unavailable features are visibly marked rather than populated with simulated records.

## Storage and maintenance settings

Local source adds a separate administrator-only section, backed by `GET`/`POST /api/admin/storage`. It shows effective versus unsaved policy, setup-required destination/retention, revision/actor/time, due times and actual recorded outcomes. Backups start unconfigured; backup/cleanup cadence is seven days, message retention one UTC calendar month. Save is atomic and revisioned, preserves edits on failure and does not immediately purge, restart or restore. Reload refreshes policy/status and discards drafts. Administrator/user restart logout is fixed.

The page explains count-based backup retention, constrained relative destination, UTC month-end cutoff, next-cycle cleanup and same-disk recovery limits. Restore remains an operator-only validated-new-root workflow. The existing preview is not activated; Luna scoped native Chromium acceptance passed controls/layout and populated success/cleanup-failure/recovery displays; backup-failure UI remains untested and owner verification remains. See [final evidence](STORAGE_VERIFICATION.md#final-independent-acceptance-disposition-2026-10-20). See [storage design](STORAGE_DESIGN.md#admin-storage-and-maintenance-settings).

## Existing API boundary

The UI reuses `POST /api/admin/login`, `POST /api/admin/logout`, `GET /api/admin/accounts`, `POST /api/admin/accounts/:userId/restore`, `POST /api/admin/invites`, `GET /api/admin/invites`, `GET /api/admin/invites/:id/code`, `GET /api/admin/archives`, `POST /api/admin/archives/run` and `GET /api/admin/archives/:tier/:name`. The invitation inventory route is admin-only; no OpenClaw credentials are introduced. Contracts remain in [API](API.md).

## Review

Open `/admin` through the existing local/Tailscale development URL and sign in with the existing administrator account. Review desktop and narrow-screen navigation, overview labels, archived-account and bundle searches, and the separate unavailable pages. Existing data-changing actions still operate on the real backend; use them intentionally.

Copy/filter/sort checks and the pending backend activation are recorded in [invitation verification](INVITATION_UI_VERIFICATION.md). Other verification outcomes are recorded under the corresponding entry in [Feature requests](../FEATURE_REQUESTS.md). Automated fixture-based browser checks, when recorded there, exercise frontend behavior using isolated synthetic API responses, not the real administrator's credentials or live account/archive mutations. They do not establish real-account authentication or production readiness.

See [Product](PRODUCT.md), [Architecture](ARCHITECTURE.md) and [Security](SECURITY.md) for existing behavior and unresolved launch blockers.
