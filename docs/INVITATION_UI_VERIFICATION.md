# Invitation copy, unusable filtering and sorting verification

Implementation: `76726c9` (local only). Workboard: `f1038a75-4ed1-4918-8343-6d94f3441509`.

## Implemented behavior

- The masked token is an accessible copy button; explicit copy retrieves one original full token using admin-authenticated `GET /api/admin/invites/:id/code`, with no-store response/request. Tokens are written to the clipboard without rendering or caching them in inventory state. Clipboard absence/denial and API failures show errors and allow retry; copying never changes invite validity.
- `GET /api/admin/invites` defaults to active-only. `includeUnusable=true` includes all process-lifetime history, including redeemed/expired/revoked codes; `includeExpired=true` remains a legacy opt-in alias. The UI also filters active-only locally when the toggle is off.
- All five headers, including their padding, toggle ascending/descending. Native buttons preserve keyboard access, arrows and `aria-sort` expose direction, timestamps compare numerically, and identity breaks ties consistently. Default order remains generated descending.
- Existing React/CSS, the native clipboard API and a small comparator suffice; no additional table/clipboard dependency.

## Checks actually performed

| Check | Result |
| --- | --- |
| `npm run build` in `chat-ui/` | Passed |
| `npx eslint src/components/Admin.jsx src/utils/invitations.js` in `chat-ui/` | Passed |
| `node --test chat-ui/tests/*.test.js` from root | 8 passed |
| `node --check chat-server/server.js` | Passed |
| `node --test lifecycle.test.js` in `chat-server/` | 6 passed, including admin-only full-code retrieval, no-store, unknown ID, masked inventory and all unusable states |
| `node --test --test-concurrency=1 --test-timeout=20000` in `chat-server/` | 21 passed, 2 known executing authorization TODO reproductions, 0 non-TODO failures; exit 0, 24.76s |
| Synthetic Chromium interactions | Active-only/all-state toggle, five fields ASC/DESC, numeric dates, stable ties, accessible directions, keyboard copy, no full token in DOM, clipboard denial/API failures and retry, inventory failure/retry, 320/390px no document overflow |
| Native Chromium clipboard | Explicit masked-row copy and clipboard readback matched the synthetic original full token |

Disposable browser harnesses: `/tmp/chat-admin-ui-qa/unusable-sort-check.cjs` and `native-clipboard-check.cjs`; screenshots: `unusable-sort-desktop.png`, `unusable-sort-390.png`, `unusable-sort-320.png` in the same directory. Desktop screenshot inspected. Browser checks used synthetic API responses and fixture credentials; lifecycle tests used disposable backend ports/data roots.

An initial broad backend run reported unexpected authorization failures and stalled; only that isolated runner/descendants were stopped. The bounded serial rerun passed all non-TODO tests. This does not establish reliability under concurrent resource load or fix the two documented authorization findings. Browser-harness development also corrected selector/wait and stable-tie expectations before the passing runs.

## Activation and limits

The live backend was not restarted and no live accounts, invites or archives were mutated. The new copy route and complete unusable query require a backend restart; existing records/sessions are process-memory only and would be cleared. Owner approval for this new reset is pending. Vite may serve the changed frontend immediately, but that does not activate the server route. No push, release or public deployment. Real-account UI verification and non-Chromium clipboard behavior remain unverified.

See [administrator UI](ADMIN_UI.md), [API](API.md), [product](PRODUCT.md), [security](SECURITY.md) and [feature status](../FEATURE_REQUESTS.md).
