# HTTP API and realtime events

This is the current interface implemented by `chat-server/server.js` and used by the UI service wrappers. It describes behavior, not a security certification. Ordinary protected requests use `Authorization: Bearer <user-token>`; admin endpoints use a separate `Authorization: Bearer <admin-token>`. Socket.IO uses `auth: { token }` during connection. Both session types are process-memory sessions and are invalidated by server restart or logout. See [Security](SECURITY.md) for remaining risks.

Application API routes are under `/api`. The operational liveness endpoint `GET /healthz` is outside that prefix, unauthenticated, returns `{ "status": "ok" }` with `Cache-Control: no-store`, and is not a durability/readiness check. JSON requests use `application/json`; upload chunks are sent as raw binary bodies. The server applies a 32 KiB JSON body limit and in-memory rate limits ([`rate-limit.js`](../chat-server/rate-limit.js)):

| Limit | Budget | Keyed by |
| --- | --- | --- |
| `/api` with a valid user or admin session | 900 requests/minute | account |
| Other `/api` requests (including invalid tokens) | 300 requests/minute | client address |
| `POST /api/login`, `POST /api/admin/login` (separate counters) | 10 requests/15 minutes | client address |
| Failed passwords, per existing account and for the administrator | 30/15 minutes, then `429` even for the correct password | account |

The client address is the last `X-Forwarded-For` entry when the direct peer is loopback, otherwise the peer address. `429` responses carry `Retry-After`. Internal SFTP routes are not covered by these limits.

## HTTP endpoints

| Method and path | Authentication | Current behavior |
| --- | --- | --- |
| `POST /api/login` | None | Accepts `{ username, password, inviteCode? }`. Existing users sign in with their password. New accounts require a valid, unused invitation code. Returns `{ userId, username, loginTime, token, expiresAt }`. New usernames must be 3–32 ASCII letters/digits/underscore/dot/hyphen; passwords are 8–128 characters. |
| `POST /api/logout` | Bearer token | Revokes that token, disconnects its sockets, returns `204`. |
| `POST /api/invites` | User bearer token | Creates one random, single-use invite if fewer than two unexpired unused invites are outstanding for the caller. Expiry is three days. |
| `GET /api/invites` | User bearer token | Lists the caller's active unused invites. Expired invites are cleaned up and release a slot. |
| `GET /api/profile` | User bearer token | `{ userId, username, nickname, avatar }`; `avatar` is a version string or `null`. |
| `POST /api/profile` | User bearer token | `{ nickname }`, 1–32 characters after trimming, or empty to clear. `400` for control, bidirectional-format or blank-filler characters and for `@`/`#` (and full-width forms). |
| `POST /api/profile/username` | User bearer token | `{ username, currentPassword }`. Registration username rules. `403` wrong password; `409` if, ignoring case, the name belongs to another active or archived account or the administrator. `userId` and sessions are unchanged. |
| `POST /api/profile/password` | User bearer token | `{ currentPassword, newPassword }` (8–128). `403` wrong password. Ends the account's other sessions, sockets and SFTP connections. |
| `POST /api/profile/avatar` | User bearer token | Raw image body, at most 512 KiB (`413`). PNG, JPEG, GIF or WebP judged by content (`415`). Replaces the previous avatar. 20 requests/15 minutes per account. |
| `POST /api/profile/avatar/remove` | User bearer token | Deletes the avatar. |
| `GET /api/profile/sftp` | User bearer token | `{ state, serviceEnabled, quotaBytes, usedBytes, remainingBytes }`. `state` is `none`, `requested`, `approved` or `declined`. The byte fields are `null` unless approved; `usedBytes`/`remainingBytes` are also `null` when not measured. `remainingBytes` is never negative. |
| `POST /api/profile/sftp/request` | User bearer token | Moves `none` or `declined` to `requested`; otherwise changes nothing. Returns the same object. 10 requests/15 minutes per account. |
| `GET /api/users/profiles?ids=id1,id2` | User bearer token | `{ [id]: { username, nickname, avatar } }` for up to 100 IDs; archived or unknown accounts have no nickname or avatar. |
| `GET /api/users/:userId/avatar` | User bearer token | Image bytes with its type, `nosniff`, a sandboxing CSP and `no-store`; `404` if none. |
| `DELETE /api/account` | User bearer token | Archives the account, removes group membership, revokes all sessions and invites, disconnects sockets, and releases the username. Existing authored messages remain and display as `已注銷用戶`. |
| `GET /api/dm-requests` | User bearer token | Lists incoming pending requests with the first message preview. |
| `POST /api/dm-requests/:userId/accept` | User bearer token | Accepts an incoming request, reveals queued messages, and allows normal two-way messaging. |
| `POST /api/dm-requests/:userId/reject` | User bearer token | Rejects a request and discards queued messages; later sends receive the same generic friend-request error. |
| `POST /api/admin/login` | None | Accepts administrator `{ username, password }`; returns a separate 12-hour admin bearer token. For a fresh root, credentials provision from `ADMIN_USERNAME`/`ADMIN_PASSWORD` or the local ignored `chat-server/admin-auth.json` hash file; the stored identity administrator is thereafter authoritative. |
| `/api/admin/*` | Admin bearer token | Admin-only APIs below; an ordinary user token is not sufficient. |
| `POST /api/admin/logout` | Admin bearer token | Revokes the presented administrator session and returns `204`. |
| `GET /api/admin/invites` | Admin bearer token | Returns `{ invites: [{ id, codePreview, createdBy, createdAt, expiresAt, status, redeemedAt?, revokedAt? }] }`, newest first. `codePreview` is the first/last three token characters only; `createdBy` is the generator username captured at creation. Status is `active`, `expired`, `redeemed` or `revoked` (account deletion). Only active rows are returned by default. `?includeUnusable=true` includes expired, redeemed and revoked rows; legacy `?includeExpired=true` is an alias for including all rows. Redeemed rows stay redeemed even after their original expiry. `Cache-Control: no-store`. Durable history in the local source; this inventory never returns full tokens. |
| `GET /api/admin/invites/:id/code` | Admin bearer token | Returns `{ code }` for one inventory ID, including unusable codes; used only on explicit copy or Show. Unknown ID returns 404. `Cache-Control: no-store`. Existing local/Tailscale boundary applies. |
| `POST /api/admin/invites` | Admin bearer token | Accepts `{ count? }` (1–1,000 per request); administrators may create additional batches without a lifetime quota. |
| `GET /api/admin/accounts` | Admin bearer token | Lists archived-account metadata available to this process and local account archive files. |
| `POST /api/admin/accounts/:userId/restore` | Admin bearer token | Explicitly restores an archived account if its username is not currently taken. It does not issue a session. |
| `GET /api/admin/archives` | Admin bearer token | Lists weekly/monthly bundles, manifests, sizes, and SHA-256 checksums. |
| `POST /api/admin/archives/run` | Admin bearer token | Runs due archive jobs. `forceWeekly` / `forceMonthly` are maintenance controls for their corresponding bundling tier. |
| `GET /api/admin/archives/:tier/:name` | Admin bearer token | Downloads one listed `weekly` or `monthly` bundle. |
| `GET /api/chats` | Bearer token | Returns the public chat, groups containing the authenticated user, and private participants found in message history. Identity comes from the token, not a query parameter. |
| `POST /api/groups` | Bearer token | Accepts `{ name }`; creates a group with the caller as its first member and returns the group object. |
| `POST /api/groups/:id/members` | Bearer token | Accepts `{ inputId }` as an exact username or `#userId`. Any current group member may add an existing user. Returns `{ success: true }`, or `{ success: false, message: "Already member" }` if already present. |
| `GET /api/users/resolve?identifier=...` | Bearer token | Resolves an exact username or `#userId` to `{ userId, username }`; this is not prefix search. |
| `GET /api/users/names?ids=id1,id2` | Bearer token | Returns an object mapping up to 100 comma-separated user IDs to display names. A repeated `ids` parameter is `400`. |
| `GET /api/messages?targetId=...&targetType=...` | Bearer token | Returns history for `public`, a group (members only), or the caller's private conversation with the target ID. |
| `POST /api/upload/init` | Bearer token | Accepts `{ filename, size, mime, hash }`; max file size 25 MiB. Limits outstanding uploads to 3 and 50 MiB per user, and 100 and 512 MiB globally. Returns `{ uploadId, exists: false, proof: { nonce, expiresAt } }`, whether or not the content is stored. It no longer returns an existing `fileId`. |
| `POST /api/upload/proof` | Bearer token | Accepts `{ uploadId, proof }` for [instant upload](#instant-upload). Returns `{ fileId, success: true }`, or `409` to upload the chunks instead. `403` another user's upload, `404` unknown upload, `429` over 30 requests/10 minutes per account. |
| `POST /api/upload/chunk?uploadId=...&chunkIndex=...` | Bearer token | Sends one raw chunk (normally 1 MiB). Chunk index, expected byte length, duplicate writes, ownership, and active upload quotas are checked. |
| `POST /api/upload/complete` | Bearer token | Accepts `{ uploadId }`; requires all chunks in order and verifies final size and SHA-256 before returning `{ fileId, success: true }`. Content already stored is not written again. |
| `POST /api/files/:fileId/ticket` | Bearer token | For an accessible audio/video file, returns `{ url, expiresAt }`, where `url` is `/api/media/:fileId?ticket=...`. The ticket is valid 10 minutes (`MEDIA_TICKET_TTL_MS`), for that file and session only; at most 100 are kept per session. `403` no access, `404` unknown, `410` expired/missing, `415` not a streamable type. |
| `GET /api/media/:fileId?ticket=...` | Media ticket | Streams inline with `Accept-Ranges`, single-range `206`, `416`, a media `Content-Type` chosen by extension and `Cache-Control: private, no-store`. Every request re-checks the ticket, session, account and file access: `401`, `403`, `410`, `415` as above. Limited to 600 requests/minute per account (invalid tickets share the 300/minute client-address budget). Does not count as account activity. |
| `GET /api/files/:fileId` | Bearer token | Downloads as `application/octet-stream`. `Content-Disposition` carries an ASCII fallback `filename` (other characters become `_`) and the full name as `filename*=UTF-8''...` (RFC 5987). Access is allowed to the creator or a user with access through a message attachment in a public chat, their private conversation, or a group they belong to. Completed files expire seven days after completion; expired downloads return `410 { error: "File expired" }`. |

Known authorization exceptions: private attachment access currently checks participation, not pending/rejected message visibility; a known file ID can therefore bypass that visibility rule. An established socket also refreshes account activity before checking inactivity, allowing revival when inactivity is configured shorter than session lifetime. See the [confirmed findings](AUTHORIZATION_REVIEW.md); these are defects, not intended policies. The upload client sends bearer authentication for init, each chunk, and completion, and does not submit a trusted `userId`.

Text inputs (names, IDs, codes, hashes, upload and chunk parameters) must be single strings; arrays and objects are refused, with `400` where they would otherwise select or process something.

Errors use JSON `{ error: ... }` (logout is `204`); common statuses include `400` invalid input/invite, `401` missing/expired authentication, `403` denied access/origin, `404` missing resource, `409` conflict, `410` expired file, `413` oversized JSON, and `429` rate/quota limit. A private-message send uses a Socket.IO acknowledgement `{ ok, error?, code?, pending? }`; denied friend requests use the generic text `訊息未發送：用戶未接受好友請求`. The first message is delivered immediately; up to five follow-ups are hidden from the recipient until acceptance. A private message whose `targetId` is the sender's own ID is a [saved message](#saved-messages).

Username and password changes share a budget of 10 requests per 15 minutes per account (`429`), successful or not.

The `user:profile` Socket.IO event `{ userId }` is broadcast to signed-in sockets when a nickname, username or avatar changes.

## Saved messages

`message:send` with `targetType: "private"` and your own user ID as `targetId` stores a note or file for yourself. No DM relation or message request is created and there is no pending limit; the ordinary content, attachment and rate checks apply. `message:new` is emitted once to each of your own sockets and to nobody else. `GET /api/messages` with your own ID returns only these messages, `GET /api/chats` lists the chat under your ID once it has a message, and only you gain access to an attachment through it. They follow message retention, the seven-day file expiry, account archive/restore and backup like other private messages ([tests](../chat-server/self-messages.test.js)).

## Instant upload

`proof` is the hex SHA-256 of the `nonce` string (its 64 ASCII characters) followed by every byte of the file. The server computes the same over its own copy of a file with the upload's SHA-256 and size that is neither expired nor missing. On success the caller gets a new file record with its own name, owner and seven-day expiry; it gives no access to any other record.

Each upload allows one proof, whatever the outcome, within two minutes of `init` (`UPLOAD_PROOF_TTL_MS`). After `409` or `429` the same upload still accepts chunks. The [client](../chat-ui/src/services/uploadService.js) then sends them; after a network or other error it starts a new upload, so a send is not lost. Accessible files are not exempt. A zero-byte file is proved the same way.

## Socket.IO

### Connection and events

Connect through the Vite `/socket.io` proxy in development. Supply the bearer token in the Socket.IO auth object as a string; any other type is refused. Expired/revoked sessions cannot connect; logout and session expiry disconnect existing sockets. An authenticated socket joins its user room and rooms for the user's current groups.

| Direction | Event | Payload / effect |
| --- | --- | --- |
| UI → server | `message:send` | `{ senderId, targetId, targetType, content, fileId? }`, optional acknowledgement. Sender must match the socket's authenticated user. Target type/ID, membership, content length (max 5,000 characters), attachment access, session, and a 60-message/minute socket limit are checked. Private first-contact requests reveal one message; up to five follow-ups are held pending acceptance. |
| server → clients | `message:new` | Stored message `{ senderId, targetId, targetType, content, fileId, id, timestamp, fileName?, fileSize? }`. Public messages go to all connected clients; group messages to that group room; private initial/accepted messages to the two user rooms; queued pending messages only to the sender. |
| server → same account's already-connected sockets | `user:login` | `{ userId, loginTime }`, with Unix epoch milliseconds. Emitted once after each successful ordinary `POST /api/login` (including registration), after session creation. No token, username, or other account data. Not emitted for failed/admin login or socket connection/reconnection. The new logging-in client initializes from its HTTP response; existing tabs refresh chats/DM requests. |
| server → deactivated account's sockets | `user:expired` | `{ userId, expiredAt, reason }`, with Unix epoch milliseconds and `reason` either `"inactive"` or `"manual"`. Emitted once on first account deactivation, before socket disconnection, including inactivity and explicit account deletion. Not emitted for logout or session-token expiry. Client clears the matching account's local session/chat state and disconnects its socket. |
| server → relevant user sockets | `chat:update` | Group-created/member-added/member-removed and DM request-decision updates. |

Lifecycle events use the private `user:<userId>` room, never a global presence broadcast. They are best-effort, live-only notifications with no acknowledgement, persistence or replay; offline/newly connecting clients cannot rely on receiving them. Account deactivation revokes access even if archival fails; the archive worker retries without emitting another `user:expired`. `expiredAt` is the deactivation timestamp, not the bearer token's `expiresAt`. Session expiry/logout still disconnect sockets without either lifecycle event. This change does not add general offline-session recovery or alter browser-token storage.

The UI also polls chat lists/history every two seconds. Keep this document synchronized with server validation, payloads, room routing, and UI wrappers when the interface changes.


### Account-event verification

From `chat-server/`, run `node --test realtime.test.js` for isolated login routing, failed-login/admin/reconnect exclusions, multi-tab account deactivation before disconnect, archive failure/retry, and session-vs-account expiry checks. From `chat-ui/`, run `node --test tests/accountEvents.test.js` for identity filtering and listener cleanup, and `npm run build` for bundle validation. These are automated protocol/subscription checks, not a real-browser interaction test.

## Browser handling of authentication loss

The ordinary client verifies saved sessions against existing `GET /api/chats` before rendering chat. `authService.authorizedFetch` handles `401` for core chat/user-name/account operations independent of response text and invalidates only the token used by that request if it is still current. `403`, `404`, `5xx` and network errors are not treated as automatic logout. Login failures use the separate existing login flow. Socket.IO authentication rejection (`Authentication required`) also clears the matching browser session; a server-forced disconnect prompts HTTP validation. No route or server error/event contract changed.

## Storage and maintenance policy (local source; not activated on preview)

- `GET /api/admin/storage`: administrator-only, `Cache-Control: no-store`; returns `settings` (policy, revision, actor/time and status), `logoutOnRestart: true`, `backupReady`, `setupRequired`, `nextBackup`/`nextCleanup` due timestamps, `schedulerPollSeconds: 60`, and current UTC `cutoff`. Backup previews include `projectRoot`, `backupResolvedDestination`, `backupProjectRelativeLocation`, `backupNamePreview`, `backupPreviewTime` (UTC epoch) and `defaultBackupNameFormat`. Unconfigured backup has null due time.
- `POST /api/admin/storage`: administrator-only JSON partial update with required current `revision`. Fields: `backupIntervalDays`/`cleanupIntervalDays` integers 1–365, `messageRetentionMonths` integer 1–120, `backupRetentionCount` null or integer 1–100, `backupDestination` null or validated project-relative folder (max 128 characters, optional leading `./` and trailing `/`, no traversal/symlinks/live-data or source overlap), and `backupNameFormat` string (max 96 safe letters/digits/`_`/`-`; empty uses `dd-MM-yyyy_HH-mm-ss`, supported numeric UTC tokens `yyyy`, `yy`, `MM`, `dd`, `HH`, `mm`, `ss`; fixed `.zip.bak`). New defaults have `backupLocationVersion: 2`; this internal marker is not an accepted request field. Unversioned saved locations retain legacy data-root/backups semantics until `backupDestination` is explicitly saved. No backup files move on save. Unknown fields fail. Returns updated view; 400 validation, 409 stale revision, 503 storage failure. Settings/audit commit together; Save does not run cleanup/restore/restart.
- File download returns 410 for committed missing bytes as well as expiry. Only backend ENOENT after authorization can persist `missing`; history includes `fileMissing` and unavailable text. Temporary disk errors return 503, never a global missing flag.

Durable mutation responses and success socket events follow a cross-database commit; failed commits return 503/no success event. A network failure can still occur after commit. [Storage design](STORAGE_DESIGN.md) documents setup, conservative failure behavior and operator restore.

## Optional per-user SFTP / administrator user policies

`GET /api/admin/users` requires existing administrator authentication and returns `{sftp:{enabled,available,lastReportAt,error},users:[{userId,username,createdAt,lastActivityAt,expiresAt,expired,neverExpires,quotaBytes,usedBytes,sftpAccess,sftpRequestedAt,beta}]}`. `expiresAt:null` means Never expires; `usedBytes:null` means not currently measured, not zero. No passwords, homes, website tokens or service credentials are returned.

`POST /api/admin/users/:userId/sftp` is administrator-only and accepts `{access, quotaBytes?}`. `access:"approved"` opens SFTP or changes the size (`quotaBytes` as below; default: the account's saved size, else 5,000,000,000). `"declined"` needs a pending request and `"off"` needs approved access, else 409. `quotaBytes` with either of those, or any other value, is 400; an absent or expired account is 404. Turning off keeps the files. Returns `{success,sftpAccess,quotaBytes}`. [States](SFTP.md#access-on-request).

`POST /api/admin/users/:userId/beta` is administrator-only and accepts `{beta: boolean}`: adds the account to or removes it from the [beta users](PRODUCT.md#beta-users-staged-rollout-implemented-not-activated), effective at once, and returns `{success,beta}`. 400 for any other value, 401 without the administrator token, 404 for an absent or expired account and for `agent`.

`POST /api/admin/users/:userId/policy` accepts `{neverExpires:boolean,quotaBytes:integer}` (1–1,000,000,000,000,000 bytes). It requires an active account/admin, persists actor/time on that user, and returns success plus application timing. 400 rejects malformed policy, 404 rejects absent/expired accounts, 401 denies ordinary/anonymous users. It does not refresh user activity. Removing Never expires can immediately make an old inactivity deadline due.

Loopback-only `POST /internal/sftp/auth` and `/internal/sftp/tick` use a dedicated 64-hex secret as Bearer authorization, never website/admin tokens. The external-auth route accepts SFTPGo's official HTTP credential payload and redeems a one-use gateway ticket, returning its isolated user descriptor only while the supervisor lease is healthy; it never directly accepts website passwords. Failure returns 403/503. Tick reports trusted usage/health, irrevocable revoked-space IDs and `empty` (managed spaces with no home directory), receives the website `installation` ID and current authoritative account deadlines/quotas/generations with `enabled` (false while access is off; the space must be kept), and takes the writer gate only when an account must change; connection timestamps do not renew activity. All internal routes are no-store, body/operation bounded and secret-authenticated; the old 600/min request limiter was removed because real SFTP packet-level begin/finish traffic exceeds it. They are not accessible using website/admin tokens; wrong-secret/non-loopback calls are denied. [Operational boundaries and exact failure/deletion semantics](SFTP.md).

### Internal SFTP activity arbitration (operator-private)

`POST /internal/sftp/gateway-auth`, `/auth`, `/begin` and `/finish` require the dedicated loopback bearer secret, never user/admin tokens. Gateway-auth, auth, begin and finish refuse accounts without approved access. Gateway-auth verifies website password and returns a five-second one-use upstream credential plus descriptor. Auth only redeems that credential for SFTPGo, never the website password. Begin/finish take `username` and immutable `space`; begin returns a random two-second operation `token` only for an active managed generation. Finish additionally takes `token` and Boolean `success`: accepted successful results commit `lastActivityAt` before HTTP acknowledgement; failures release without refresh. Replayed, expired or wrong-generation admissions return 403; storage/control errors fail closed. New admission after the original deadline is denied even if another request is in flight. Lifecycle expiry temporarily respects bounded admitted work, not idle sessions. REST tick connection timestamps no longer refresh activity. See [SFTP flow](SFTP.md).

## Agents

| Route | Access | Result |
| --- | --- | --- |
| `GET /api/agent` | signed-in user | `{enabled, userId, username, web}` |
| `GET /api/admin/agent` | administrator | `{enabled, reason, model, visionModel, web:{pages,search}, sites:{approved,denied,pending}, memory:[{kind,id,name,bytes}], bot:{enabled,reason}, history, reads}` |
| `GET /api/admin/agent/reminders` | administrator | `{reminders:[{id, level, text, at}], pending:[{host, status, by, name, url, at}]}` |
| `POST /api/admin/agent/memory/clear` | administrator | Body `{kind: "dm" or "group", id}`. 401, 404 |
| `POST /api/admin/agent/sites` | administrator | Body `{host, status}`: `approved`, `denied` or `removed`, one exact host name. Returns `{sites}`. 400, 401 |
| `POST /api/admin/agent/ask` | administrator | Body `{question, privateAccess}`; private chats are readable only when `privateAccess` is exactly `true`. Returns the answer item with its `reads` and `actions`. 400 bad question, 401, 409 busy, 502 model failure |

The bot uses the ordinary message events; its messages carry `bot: true`. A sender who is not a beta user gets a fixed notice instead of an answer (at most one a minute per conversation). Registration and renaming refuse
`agent`; SFTP and admin policy routes answer 404 for the account.
