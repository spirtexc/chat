# Browser session security decision

## Status and owner decisions

**Proposed, not approved or implemented.** Workboard card `76f27e80-be3a-4c62-9a17-e630178f2706`; source inspection: 2026-10-19. No application code, dependencies, live services or deployment changed. This document is an implementation specification for review, not a claim that cookie or CSRF controls exist.

Two owner decisions are required:

1. Approve same-origin cookies for users and administrators: HTTPS outside local development, explicit loopback-only HTTP development exception, shared identity/logout across same-host browser tabs, administrator login restored across page reload until its 12-hour expiry, and one-time sign-in again after migration? Recommended: yes. Separate frontend/API origins, cross-site embedding and bearer API compatibility are not included.
2. Keep user logins invalidated on backend restart (recommended, matching current behavior), or persist them until expiry/revocation? This is the **same pending question** as [durable storage](STORAGE_DESIGN.md#sessions-and-interrupted-uploads); record one answer in both requests. Administrators remain restart-invalidated and backup restore invalidates every session either way. Durable user sessions require the storage implementation, not a standalone token file.

These are material browser/deployment choices. The card explicitly requires owner approval, and [AGENTS.md](../AGENTS.md#clarify-before-implementation) says not to implement while material questions remain unanswered.

## Current source evidence

- `chat-server/server.js`: `/api/login` returns a 32-byte random bearer token with a fixed seven-day default lifetime (`SESSION_TTL_MS`); `requireAuth` and Socket.IO handshake authenticate against process-memory `DB.sessions`. Restart loses sessions **and currently all live accounts/chat metadata**. This card does not make application data durable.
- `/api/logout` revokes the current user session and disconnects its sockets. Account deletion revokes all that user's sessions/sockets. HTTP, socket handshake and message sending check session expiry; timers disconnect expiring sockets. HTTP/handshake check account inactivity. The established-socket inactivity ordering defect remains tracked in [authorization review](AUTHORIZATION_REVIEW.md); migration must not hide it.
- `/api/admin/login` issues a distinct memory-only bearer with 12-hour expiry; `requireAdmin` checks it per request. Administrator logout removes that session. `chat-ui/src/components/Admin.jsx` holds its token only in React memory; reload currently loses the UI login, though the server token remains valid until expiry/restart.
- `chat-ui/src/services/auth.js` stores the whole ordinary login response in `localStorage` under `chat_session_v1`. HTTP calls use Authorization headers; `chatService.js` sends the token through Socket.IO auth. Downloads and uploads use the same bearer headers.
- `chat-ui/vite.config.js` proxies `/api` and `/socket.io` on the UI origin; local dev is HTTP on loopback. [Operations](OPERATIONS.md) records Tailnet HTTPS terminating before loopback Vite/backend. Configured origins also contain the Tailnet URL. HTTP CORS credentials are currently disabled; missing Origin is currently allowed. CORS alone is not sufficient protection once browsers attach cookies automatically.

## Options

| Model | Benefit | Cost / exposure | Decision proposal |
| --- | --- | --- | --- |
| localStorage bearer (current) | Reload persistence; no ambient-cookie CSRF | Same-origin XSS can steal a reusable credential; stored credential survives browser restart | Replace |
| sessionStorage or JS-memory bearer | Limits persistence; tab isolation possible | XSS can still steal active bearer; memory-only requires sign-in on reload unless a refresh mechanism is added | Not preferred |
| HttpOnly Secure SameSite cookie plus server sessions and CSRF | JS cannot read authentication credential; centralized revocation; works with existing same-origin proxy | Ambient credentials require CSRF and WebSocket-origin defenses; shared browser identity; HTTPS/local-mode distinction | Recommended |
| Short-lived access JWT plus refresh cookie | Useful with separately operated API ecosystems | Adds refresh rotation/reuse detection; JWT alone cannot immediately revoke sockets or access; CSRF still required for refresh | Unnecessary here |

HttpOnly reduces credential extraction; it does **not** stop XSS from making authorized requests or reading chats. CSP/XSS review remains separate. SameSite is defense-in-depth, not a replacement for CSRF checks; sibling origins can be same-site. Cookies are not port-isolated, so use a dedicated HTTPS hostname and do not share it with untrusted applications.

## Proposed contract (not current API)

### Credential transport and browser state

- Fresh random opaque 256-bit session ID on each successful login; hash session IDs with SHA-256 for server lookup. Never return the ID in JSON, logs, URL, Socket.IO auth payload, localStorage or sessionStorage. Keep user/admin session namespaces and CSRF secrets separate.
- HTTPS cookies: `__Host-chat_session` and `__Host-chat_admin_session`, `HttpOnly; Secure; SameSite=Lax; Path=/`, no Domain. Distinct names do not isolate same-origin JavaScript; the separate admin network/login boundary remains necessary.
- User cookie Max-Age must not exceed fixed server expiry (seven-day default); admin cookie lifetime at most 12 hours. No sliding refresh or remember-me change. Server expiry is authoritative even if browser retains a cookie. Lax allows ordinary incoming links; cross-site embedding/requests are unsupported.
- Default to secure cookies. An explicit development-only mode may use separate non-prefixed cookie names without Secure, accepted only with loopback bind and exact loopback browser origins; reject non-loopback configurations. Do not automatically downgrade based on Host or forwarded headers. HTTPS Tailnet mode stays secure despite internal HTTP hops. Reusing the same development process for plain HTTP and Tailnet HTTPS is not supported by this proposal; use secure mode/local HTTPS or separate isolated dev configuration. No new environment variable name is an existing contract yet.
- Login JSON contains identity/expiry and a per-session synchronizer CSRF token, never the session ID. Proposed authenticated `GET /api/session` and `GET /api/admin/session` return identity/expiry/CSRF for reload bootstrap with `Cache-Control: no-store`; other auth-sensitive responses also disable caching. CSRF values stay in JS memory, not persistent storage. Fetch uses same-origin credentials; no credentialed cross-origin CORS support is needed.
- Remove `chat_session_v1` at bootstrap; never exchange its old bearer for a cookie. Migration invalidates all old sessions and requires fresh sign-in. Remove Authorization and handshake-token fallback rather than retaining the vulnerable browser path. Update all services, downloads, uploads, account deletion and admin routes, plus existing integration clients/tests.

### CSRF and Socket.IO

- Every unsafe HTTP request (including upload chunks, logout and DELETE account) requires an exact configured browser Origin and session-bound `X-CSRF-Token`, checked before mutations or upload writes. Reject absent/null/foreign origins and absent/wrong/cross-role tokens with 403. Do not infer trusted browser origin from untrusted Host/forwarded headers. Permit only safe non-mutating GET/HEAD and narrowly validated preflight without CSRF.
- Login has no session-bound token yet: require exact Origin, JSON Content-Type, and a custom same-origin request header; reject form/simple requests, missing/null Origin, and foreign preflight. Prevent login CSRF/session fixation; mint a fresh session and CSRF secret after credential validation. No cookie-authenticated state-changing GET routes.
- Enforce exact Origin at the Engine.IO admission layer for **both polling and direct WebSocket upgrade**, before connection side effects; CORS middleware alone does not protect WebSockets. Authenticate via handshake cookie and bind its session to the connection. Socket.IO auth carries only the matching CSRF token; reject foreign/missing Origin and invalid token/session. Account/session authorization still runs at connection and every application event.
- Before each event, validate expiry, revocation and account inactivity **before** refreshing activity. Maintain expiry timers and immediate disconnect on revocation/deletion. Login replacement in the same browser revokes the prior same-role session/sockets; other devices remain logged in. Logout affects all tabs sharing that cookie, not every device. Broadcast only a session-changed notification (no credential) so tabs clear/re-bootstrap identity before more actions; handle mismatched/in-flight identities fail-closed.

### Expiry, revocation, restart and failures

- Fixed user seven-day/admin 12-hour expiry; preserve configurable user TTL and seven-day account inactivity. Expired/deleted/restored accounts never inherit sessions. Ordinary logout revokes the current session; account deletion/inactivity revokes all associated sessions. Clear cookies with the same name/path/security attributes. Invalid session requests return 401; CSRF failures return 403 without changing state.
- On successful logout, revoke server state before acknowledging. If offline, clear visible private state but show that server logout is unconfirmed; JavaScript cannot delete an HttpOnly cookie. Retry revocation after connectivity returns rather than promising completed logout. Other tabs revalidate on focus/reconnect and any 401/403; identity changes must not silently rerun a mutation.
- Recommended restart policy: keep session stores in memory, so all cookies become unusable after restart. No graceful-shutdown-only revocation requirement. Future durable application storage must not accidentally persist sessions.
- If owner chooses durable user sessions: persist digests, user IDs, expiry/revocation and CSRF verification material transactionally in the selected store; check on every request/event and disconnect on revocation. Admin sessions remain memory-only. Restore excludes/invalidates session records so old backups cannot resurrect access. Multi-instance invalidation is out of scope for this single-process prototype.
- No new admin revoke-all UI or password-change API is included. An operator restart revokes all memory-only sessions; a durable-session choice additionally needs a documented local revoke-all operation before completion. Expiry and logout must work independently of browser clocks and maintenance sweeps.

## Implementation and verification after approval

1. Record both answers here and in Feature requests/storage design; set request Ready. Implement backend credential/CSRF/origin helpers and cookie parsing (reject malformed/duplicate session cookies), then integrate user/admin HTTP and Engine.IO/Socket.IO. Do not restart or modify live services as part of local tests.
2. Migrate UI bootstrap, auth errors, cross-tab notification, downloads/uploads and logout; remove bearer/storage paths. Keep admin/user separation and existing account/file lifecycle behavior. Update API, architecture, security, product and operations guides to actual implemented behavior.
3. Use isolated backend copies, disposable data roots and test credentials. Test cookie attributes, no token JSON/storage leakage, user/admin separation, fixation/rotation, duplicate cookies, old bearer rejection, invalid CSRF on every mutation class, form/login CSRF, missing/null/foreign Origin, same-site sibling origin, preflight and direct WebSocket/polling rejection.
4. Verify allowed HTTP/upload/download and socket flows, reload, tab identity switch/logout, offline logout warning/retry, expiry and established socket disconnect, account deletion/inactivity, restart invalidation, and restore non-resurrection. If durable sessions selected, test restart survival plus persistent revocation; storage card is a prerequisite.
5. Run serial backend suite, frontend build and lint; distinguish existing failing TODO security reproductions from passes. Exercise real browser cookie/CSRF behavior on isolated HTTP loopback mode and HTTPS mode, including reverse-proxy WebSocket upgrades. Do not claim HTTPS/proxy or browser verification from Node tests. Record unavailable checks as unverified rather than changing a live Serve mapping.

## Work completed and verification

Source inspection and design only; runtime acceptance tests above are **not run**. No cookie/CSRF implementation, migration, service restart, publication or deployment. Existing unrelated local changes preserved. Documentation whitespace/link checks are recorded on the Workboard card; owner approval remains the blocker. The partial decision unit remains uncommitted while awaiting answers.
