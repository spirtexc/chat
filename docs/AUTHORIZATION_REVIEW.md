# HTTP and Socket.IO authorization review

Reviewed 2026-10-19 against `chat-server/server.js` (all 25 declared HTTP routes and all registered Socket.IO handlers). This is an authorization review, not dependency, deployment, resource-exhaustion or full application security certification. No server behavior was changed. Existing dirty changes were preserved.

## Findings (fixed 2026-12-28, `91fcd4f`)

Line numbers elsewhere in this review refer to the 2026-10-19 source.

1. **Medium — hidden DM attachments bypassed request visibility.** A recipient who knew a file ID could download a queued or rejected attachment. History, downloads, upload deduplication and re-attaching now share [`message-access.js`](../chat-server/message-access.js). The same rule applies after either account in the DM is deleted; before, removing the relation also made hidden messages reappear in the other person's history. The uploader always keeps access, and the first-contact attachment stays as visible as its message.
2. **Medium — established socket and inactive accounts.** The 2026-10-19 source refreshed activity without checking the deadline. Source before this fix already checked it, but disconnected before the rejection acknowledgement could be delivered. `message:send` now rejects and acknowledges first, then deactivates and disconnects, without refreshing activity. The other activity paths (HTTP authentication, socket handshake, login, SFTP authentication and admissions) check the deadline before refreshing.

The two former TODO tests in `authorization.test.js` are ordinary tests now, with an added DM attachment case. `message-access.test.js` passes (3/3, Windows, no dependencies). The server integration tests passed on the Pi on 2026-12-28 (`authorization.test.js` 6/6, plus the lifecycle, realtime and security files), run one file at a time in a temporary worktree.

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
| GET /files/:fileId | Owner or authorized message viewer; A/S owner, outsider, group and public grants; L expiry. DM grants follow message visibility. |
| GET /messages | Authenticated public history; group membership; private session/peer pair with request visibility. S forged identity/nonmember denials; L pending/accepted/rejected history. |

Express also supplies HEAD for GET and CORS OPTIONS. HEAD traverses the same middleware; OPTIONS is unauthenticated metadata, not application data. S tests allowed/disallowed preflight. CORS currently advertises only GET/POST even though account deletion is DELETE: cross-origin browser deletion requires a separate CORS correction; same-origin proxy usage is unaffected. This is availability, not an authorization bypass.

## Socket.IO matrix

- Handshake middleware (`server.js:1112`): allowed origin when present; user token (not admin token), unexpired session and active account. S rejects invalid tokens/origins and exercises valid connection. HTTP absence of Origin is intentionally allowed for non-browser clients, not an authentication substitute.
- Connection (`:1130`): joins only own user room and membership-derived group rooms; session expiry disconnect timer. No caller-controlled room join handler exists.
- `message:send` (`:1138`), the **only incoming application event**: rechecks session/account; sender must equal socket identity; validates target; public target fixed; group membership; no self-DM and active private recipient; DM request state/cap; accessible, unexpired file. S covers forged sender, unrelated private/group delivery and reads, nonmember send/invite; L DM accept/reject/queue and deletion; A file attachment denials and valid group/public forwarding. Findings 1 and 2 fixed, see above.
- `disconnect` (`:1215`): timer cleanup only; no data mutation authority.
- Outgoing `message:new`: public to authenticated connections, group to membership rooms, private to participants (queued only to sender). Outgoing `chat:update`: specific affected user/group rooms; no client handler granting authority. S delivery isolation and L lifecycle/DM behavior cover these paths.

## Verification and limits

The new suite uses an ephemeral loopback server and unique temporary CHAT_DATA_DIR; it never reads production archive/upload data. Existing S tests retain their existing fixture layout. No push, deployment, credential change or production restart was performed.

See [Security status](SECURITY.md) for recorded final commands/results and remaining readiness blockers. Admin's fixed 12-hour expiry was source-reviewed, not tested by waiting 12 hours. User expiry, logout and account deletion are runtime tested in S/L. Full adversarial concurrency, deployment network ACLs, browser storage/CSRF, dependencies and durable-storage recovery are outside this card.
