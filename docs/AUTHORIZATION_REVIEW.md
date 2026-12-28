# HTTP and Socket.IO authorization review

Reviewed 2026-10-19 against `chat-server/server.js` (all 25 declared HTTP routes and all registered Socket.IO handlers). This is an authorization review, not dependency, deployment, resource-exhaustion or full application security certification. No server behavior was changed. Existing dirty changes were preserved.

## Confirmed findings (unresolved)

1. **Medium — hidden DM attachments bypass request visibility.** `server.js:1028–1035` grants file access to either private participant without checking whether the message is visible under the pending/rejected relation policy at lines 1073–1082. With a known file ID, the recipient can download a queued attachment before accepting, and after rejecting (both HTTP 200 instead of 403). The same helper authorizes deduplication and attachment forwarding, so it also permits redistributing that inaccessible message's file. IDs are random; this reproduction assumes knowledge of the ID, not a practical brute-force attack. Use a shared message-visibility predicate for history and file grants. Test: `queued and rejected private attachments must remain inaccessible to recipient`.
2. **Medium — established socket can revive an inactive account.** `server.js:1146–1149` checks only account existence, then refreshes activity before the inactivity sweep. A previously connected user sending between the inactivity deadline and next lifecycle sweep remains active, unlike HTTP/handshake checks. Reproduced with 500ms inactivity and a 60s sweep; sending at 650ms succeeds. The sweep window is normally up to 60s, but this requires a still-valid session. With the default equal seven-day session/inactivity lifetimes, session expiry ordinarily wins first; the defect is reachable when inactivity is configured shorter than session lifetime (as in the reproduction). Check inactivity before refreshing activity, and revoke/disconnect consistently. Test: `inactive established socket must not revive account before lifecycle sweep`.

Both reproductions run as explicit Node test TODOs: they execute and fail their secure-behavior assertions. **A zero test-process exit status is not clearance of these findings.** Remove TODO annotations when fixing them. Remediation remains required before authorization sign-off/public hosting.

## Route matrix

All paths below are relative to `/api`. A = new `authorization.test.js`; S = `security.test.js`; L = `lifecycle.test.js`. A tests every protected route for missing, invalid, wrong-role and revoked tokens. Positive and object-level checks are indicated separately.

| Method/path | Boundary and positive/negative evidence |
| --- | --- |
| POST /login | Public; password for existing identity, single-use invitation for new identity. A wrong password; S login; L missing/reused/expired invitations and concurrency. |
| POST /admin/login | Public; separate administrator credential. A bad/good credential. |
| POST /admin/logout | Admin only; revokes only presented admin session. A success then all admin routes rejected. |
| POST /admin/invites | Admin only; bounded batch. A/L authenticated creation, A wrong-role rejection. |
| GET /admin/accounts | Admin only; archived summaries, not credentials. A/L positive. |
| GET /admin/archives | Admin only; archive list/manifest. L positive and user rejection. |
| POST /admin/archives/run | Admin only; archive creation/retry. L success/failure/retry. |
| GET /admin/archives/:tier/:name | Admin only; tier allowlist and basename restriction, no arbitrary path. L authorized actual bundle download; A unauthenticated/wrong-role denial. |
| POST /admin/accounts/:userId/restore | Admin only; archived identity, username conflict check. L restore and re-login. |
| POST /invites | User only; creator from session, two-code quota. A forged creator ignored; L limits. |
| GET /invites | User only; own codes. A other user's query cannot leak codes. |
| POST /logout | User only; presented token removed, matching sockets disconnected. A all routes deny revoked token; S disconnect. |
| DELETE /account | User only; deletes session identity, not caller-specified target. A forged ID leaves victim active; L membership/session/socket revocation. |
| GET /chats | User only; memberships/DM participants filtered by session. A forged query ignored; S/L legitimate chats. |
| GET /dm-requests | User only; own pending incoming requests. A recipient success and outsider empty list. |
| POST /dm-requests/:userId/:decision | Only pending recipient may accept/reject. A requester/outsider denied, recipient success, repeated decision denied; L accept/reject effects. |
| POST /groups | User only; session becomes creator/member. A/S forged creator ignored. |
| POST /groups/:id/members | Any existing member may invite an active user (intentional existing policy, not owner-only). S nonmember denied/member succeeds. |
| GET /users/resolve | Any authenticated user may discover active username/ID. A positive exact public fields; L deleted identities. Not a private directory. |
| GET /users/names | Any authenticated user may resolve up to 100 IDs to display names. A positive exact mapping. No credential fields. |
| POST /upload/init | User only; owner from session; dedup requires existing file access. A same hash does not disclose unrelated file ID, owner dedup succeeds. |
| POST /upload/chunk | Upload owner only. S foreign owner denied and valid write succeeds. |
| POST /upload/complete | Upload owner only. A foreign completion denied, owner succeeds; S integrity checks. |
| GET /files/:fileId | Owner or authorized message viewer; A/S owner, outsider, group and public grants; L expiry. **Finding 1: DM visibility incomplete.** |
| GET /messages | Authenticated public history; group membership; private session/peer pair with request visibility. S forged identity/nonmember denials; L pending/accepted/rejected history. |

Express also supplies HEAD for GET and CORS OPTIONS. HEAD traverses the same middleware; OPTIONS is unauthenticated metadata, not application data. S tests allowed/disallowed preflight. CORS currently advertises only GET/POST even though account deletion is DELETE: cross-origin browser deletion requires a separate CORS correction; same-origin proxy usage is unaffected. This is availability, not an authorization bypass.

## Socket.IO matrix

- Handshake middleware (`server.js:1112`): allowed origin when present; user token (not admin token), unexpired session and active account. S rejects invalid tokens/origins and exercises valid connection. HTTP absence of Origin is intentionally allowed for non-browser clients, not an authentication substitute.
- Connection (`:1130`): joins only own user room and membership-derived group rooms; session expiry disconnect timer. No caller-controlled room join handler exists.
- `message:send` (`:1138`), the **only incoming application event**: rechecks session/account; sender must equal socket identity; validates target; public target fixed; group membership; no self-DM and active private recipient; DM request state/cap; accessible, unexpired file. S covers forged sender, unrelated private/group delivery and reads, nonmember send/invite; L DM accept/reject/queue and deletion; A file attachment denials and valid group/public forwarding. **Findings 1 and 2 remain.**
- `disconnect` (`:1215`): timer cleanup only; no data mutation authority.
- Outgoing `message:new`: public to authenticated connections, group to membership rooms, private to participants (queued only to sender). Outgoing `chat:update`: specific affected user/group rooms; no client handler granting authority. S delivery isolation and L lifecycle/DM behavior cover these paths.

## Verification and limits

The new suite uses an ephemeral loopback server and unique temporary CHAT_DATA_DIR; it never reads production archive/upload data. Existing S tests retain their existing fixture layout. No push, deployment, credential change or production restart was performed.

See [Security status](SECURITY.md) for recorded final commands/results and remaining readiness blockers. Admin's fixed 12-hour expiry was source-reviewed, not tested by waiting 12 hours. User expiry, logout and account deletion are runtime tested in S/L. Full adversarial concurrency, deployment network ACLs, browser storage/CSRF, dependencies and durable-storage recovery are outside this card.
