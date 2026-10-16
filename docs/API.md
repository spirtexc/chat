# HTTP API and realtime events

This is the current interface implemented by `chat-server/server.js` and used by the UI service wrappers. It describes behavior, not a security certification. Requests other than login require `Authorization: Bearer <token>`; Socket.IO uses `auth: { token }` during connection. Tokens are process-memory sessions and are invalidated by server restart or logout. See [Security](SECURITY.md) for remaining risks.

All API routes are under `/api`. JSON requests use `application/json`; upload chunks are sent as raw binary bodies. The server applies a 32 KiB JSON body limit, an IP-based API limit of 300 requests/minute, and a login limit of 10 requests/15 minutes. These counters are in memory and use the direct peer IP.

## HTTP endpoints

| Method and path | Authentication | Current behavior |
| --- | --- | --- |
| `POST /api/login` | None | Accepts `{ username, password }`. Creates an account for a previously unseen valid username, or checks the existing account password. Returns `{ userId, username, loginTime, token, expiresAt }`. New usernames must be 3–32 ASCII letters/digits/underscore/dot/hyphen; new passwords are 8–128 characters. Existing password input is capped at 128 characters. |
| `POST /api/logout` | Bearer token | Revokes that token, disconnects its sockets, returns `204`. |
| `GET /api/chats` | Bearer token | Returns the public chat, groups containing the authenticated user, and private participants found in message history. Identity comes from the token, not a query parameter. |
| `POST /api/groups` | Bearer token | Accepts `{ name }`; creates a group with the caller as its first member and returns the group object. |
| `POST /api/groups/:id/members` | Bearer token | Accepts `{ inputId }` as an exact username or `#userId`. Any current group member may add an existing user. Returns `{ success: true }`, or `{ success: false, message: "Already member" }` if already present. |
| `GET /api/users/resolve?identifier=...` | Bearer token | Resolves an exact username or `#userId` to `{ userId, username }`; this is not prefix search. |
| `GET /api/users/names?ids=id1,id2` | Bearer token | Returns an object mapping up to 100 comma-separated user IDs to display names. |
| `GET /api/messages?targetId=...&targetType=...` | Bearer token | Returns history for `public`, a group (members only), or the caller's private conversation with the target ID. |
| `POST /api/upload/init` | Bearer token | Accepts `{ filename, size, mime, hash }`; max file size 25 MiB. Limits outstanding uploads to 3 and 50 MiB per user, and 100 and 512 MiB globally. Returns `{ uploadId, exists }` or a deduplicated `{ fileId, exists: true }` when an accessible file with the same size/hash exists. |
| `POST /api/upload/chunk?uploadId=...&chunkIndex=...` | Bearer token | Sends one raw chunk (normally 1 MiB). Chunk index, expected byte length, duplicate writes, ownership, and active upload quotas are checked. |
| `POST /api/upload/complete` | Bearer token | Accepts `{ uploadId }`; requires all chunks in order and verifies final size and SHA-256 before returning `{ fileId, success: true }`. |
| `GET /api/files/:fileId` | Bearer token | Downloads as `application/octet-stream` with a sanitized attachment filename. Access is allowed to the creator or a user with access through a message attachment in a public chat, their private conversation, or a group they belong to. |

Errors use JSON `{ error: ... }` (logout is `204`); common statuses include `400` invalid input, `401` missing/expired authentication, `403` denied access/origin, `404` missing resource, `409` upload conflict, `413` oversized JSON, and `429` rate/quota limit. Exact error wording is not a stable API contract.

## Socket.IO

### Connection and events

Connect through the Vite `/socket.io` proxy in development. Supply the bearer token in the Socket.IO auth object. Expired/revoked sessions cannot connect; logout and session expiry disconnect existing sockets. An authenticated socket joins its user room and rooms for the user's current groups.

| Direction | Event | Payload / effect |
| --- | --- | --- |
| UI → server | `message:send` | `{ senderId, targetId, targetType, content, fileId? }`. Sender must match the socket's authenticated user. Target type/ID, membership, content length (max 5,000 characters), attachment access, session, and a 60-message/minute socket limit are checked. Invalid/rate-limited events are silently ignored. |
| server → clients | `message:new` | Stored message `{ senderId, targetId, targetType, content, fileId, id, timestamp, fileName?, fileSize? }`. Public messages go to all connected clients; group messages to that group room; private messages to the two user rooms. |
| server → relevant user sockets | `chat:update` | Group-created and member-added updates. The current events are `{ type: "group_created", group }` and `{ type: "member_added", groupId, userId }`. |

The UI also polls chat lists/history every two seconds. Keep this document synchronized with server validation, payloads, room routing, and UI wrappers when the interface changes.
