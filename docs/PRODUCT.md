# Product behavior and implementation status

**Status snapshot: 2026-10-16.** Intended behavior below is drawn from the supplied temporary-chat specification and the clarified feature request in [FEATURE_REQUESTS.md](../FEATURE_REQUESTS.md). Current behavior is based on source inspection, not a new end-to-end test run. Do not treat an intended rule as implemented unless the status says so.

## Intended product

### Accounts and lifecycle

- Username/password login creates an account when the username is new; existing accounts require the correct password.
- User ID is the unique identity; a display username is not sufficient identity where duplicates are allowed.
- Account inactivity, invite-only registration, account deletion/restore, and archive lifecycle are described in the active feature request. It is **not Ready** until the administrator bootstrap/setup questions are resolved.

### Conversations and messages

- Three conversation types: one global **Public** channel, **Groups**, and **Private** chats.
- Public messages target `targetType=public`, `targetId=public`.
- A group has a generated ID, name, and member user IDs; the creator starts as a member. Group access should be limited to members.
- A private conversation is between two user IDs; routing must not depend on ambiguous username matches.
- The UI provides a public channel, group management, and private chat lookup. Product requirements for DM requests are part of the unresolved lifecycle request.

### Files

- Users can attach uploaded files to chat messages. The lifecycle feature request proposes seven-day expiry, protected archives, and explicit expired-file handling; these behaviors are not implemented yet.

## Current implementation versus intended behavior

| Area | Current source behavior | Status / remaining gap |
| --- | --- | --- |
| Login and registration | `POST /api/login` creates unknown accounts with valid username/password lengths; known usernames require the existing password. Passwords use salted `scrypt`; legacy Base64 passwords are upgraded on successful login. | Partial: registration is open; no invite flow or account deletion exists. Username is the user map key, so duplicate usernames cannot be represented. |
| Sessions and expiry | Login issues a random bearer token with a default seven-day TTL. Protected HTTP routes and Socket.IO require it; logout revokes the token and disconnects its sockets. | Partial: tokens and sessions are memory-only; browser token is in `localStorage`; server restart invalidates sessions. There is no separate persistent account-inactivity lifecycle. |
| Public chat | Public room is listed; authenticated users can send messages to the public target. Public messages are emitted to all connected sockets. | Prototype behavior implemented; persistence, moderation, durable identity, and production abuse controls remain absent. |
| Groups | Authenticated user can create a group; any group member can add another existing user by exact username or `#userId`. Group history/send is membership-checked and messages are routed to group rooms. | Basic behavior implemented; roles/admin controls and DM/invite lifecycle are not implemented. |
| Private chat and lookup | Authenticated exact username/`#userId` lookup returns a user. Private history and message delivery are limited to the two user IDs. | Basic DM implemented; no request/accept/reject workflow, username collision handling, or account inactivity checks. |
| Messaging and realtime | Authenticated socket sender is checked against payload; target type, group membership, content length, session, and message rate are checked. Messages are in memory; UI also polls every two seconds. | Partial: full authorization/event/concurrency review remains open; no durable history. |
| File sharing | Authenticated chunk upload enforces 25 MiB max, exact chunk lengths/order, owner, quotas and stale cleanup; completion verifies size and SHA-256. Download uses attachment content type and checks creator or conversation access. | Partial: metadata is memory-only; no retention expiry, protected archive, durable storage, or restore lifecycle. |
| Realtime presence/expiry events | `message:new` and group-related `chat:update` are present. | Intended `user:login` and `user:expired` events are not implemented. |
| Persistence | Users, groups, messages, sessions, and file metadata are process memory; upload bytes are on disk. | Not production-ready: restart loses records/metadata; files may remain orphaned. Backups and restore are not configured. |
| Deployment | Server defaults to loopback; Vite proxies API/socket traffic. A tailnet-only Tailscale Serve setup is recorded in [HANDOFF.md](../HANDOFF.md). | Development-only. Do not expose publicly; HTTPS/WSS ingress alone does not close application and persistence blockers. |

## Source map

- UI behavior and polling: `chat-ui/src/App.jsx`
- Login/session storage: `chat-ui/src/services/auth.js`
- Chat API and Socket.IO client: `chat-ui/src/services/chatService.js`
- Upload client: `chat-ui/src/services/uploadService.js`
- Server routes, authorization, sockets, and storage: `chat-server/server.js`
- HTTP/socket contract: [API](API.md)
- Security findings and launch gates: [Security](SECURITY.md)

Refresh this snapshot whenever behavior changes. Preserve the distinction between **intended**, **implemented**, and **verified** behavior; list actual check results separately in the relevant guide or changelog.
