# Product behavior and implementation status

**Status snapshot: 2026-10-20.** Intended behavior below is drawn from the supplied temporary-chat specification and clarified feature request in [FEATURE_REQUESTS.md](../FEATURE_REQUESTS.md). Lifecycle behavior is implemented in the source and covered by `chat-server/lifecycle.test.js`; final full-suite verification is tracked in [Security](SECURITY.md).

## Intended product

### Accounts and lifecycle

- Existing accounts use username/password login. New accounts require a random, single-use invitation code that expires after three days. Admins can generate batches without a lifetime quota; other users can have two active unused codes.
- User ID is the unique identity; a display username is not sufficient identity where duplicates are allowed.
- Seven days without authenticated activity deactivates and archives an account. Manual deletion is also available; admins can explicitly restore an archived account if its username is free.
- A separate `/admin` page handles invitations, archive downloads, and restoration. Current Vite/server setup binds to loopback; Tailscale Serve is tailnet-only. Admin APIs also require their own administrator login.

### Conversations and messages

- Three conversation types: one global **Public** channel, **Groups**, and **Private** chats.
- Public messages target `targetType=public`, `targetId=public`.
- A group has a generated ID, name, and member user IDs; the creator starts as a member. Group access should be limited to members.
- A private conversation is between two user IDs; routing must not depend on ambiguous username matches.
- First-contact DM delivers one message, with up to five later messages held from the recipient until acceptance. Rejection hides queued messages and later sends fail with a generic reason.
- A private chat with yourself is **Saved messages / 收藏**, for notes and files. Start it with **+** under Private and your own username; it appears in the list after the first message. It has no message request or pending limit, is visible only to you, and files in it still expire after seven days ([contract](API.md#saved-messages)).
- A refused send shows its reason under the bubble; a refused file also shows its name. Reasons written by the server are not translated, except the message-request one. Refused bubbles are kept only until the page is reloaded.

### Files

- Users can attach uploaded files to chat messages. Files expire seven days after upload completion, are visibly marked `已過期`, and downloads return HTTP 410. Expired file bytes are included in protected weekly/monthly archive bundles.
- Sending a file the server already holds (same content, still live, from any account) skips the transfer once the browser proves it has the whole file. Every send is a separate file with its own name, sender and seven days; identical content is stored once. Someone who has a file can therefore tell that it is already on the server. Files are not virus scanned.

### Inline media and links

`http`/`https` links in message text are clickable ([parser](../chat-ui/src/utils/media.js), [components](../chat-ui/src/components/MessageMedia.jsx)). Private, group and public chats share this rendering.

| Content | Shown as |
| --- | --- |
| Link whose path ends in png, jpg, jpeg, gif, webp or avif | Inline image |
| Link ending in mp4, webm, or mp3, wav, ogg, m4a, aac, flac, opus | Video or audio player |
| YouTube `watch`, `youtu.be` or `shorts` link on an exact YouTube host with a valid video ID | `youtube-nocookie.com` player, no autoplay |
| Uploaded image (also bmp) | Inline image, fetched when scrolled near |
| Uploaded video (also m4v, mov, ogv) or audio | Player that streams while downloading and can seek, loaded when scrolled near |

A message that is only one embeddable link (image, video, audio or YouTube) shows the player or image without the URL text, with an **Open original** link; if the image or file fails to load, the normal link is shown instead. A YouTube frame does not report failures, so an unavailable video shows YouTube's own message.

Up to 20 links per message are embedded, repeats included. Links glued together are split at each inner `http(s)://`, unless punctuation such as `=`, `/`, `?` or `#` before it shows it belongs to the outer URL. Uploaded types are chosen by filename extension, and codec support depends on the browser; Download remains. Expired or missing files are not previewed. A linked embed that fails to load is hidden and its link remains; `http` media may be blocked on an `https` page. The request list in the sidebar still shows plain text.

The message box is multi-line: Enter sends, Shift+Enter adds a line, and line breaks are displayed. One file can be attached at a time.

The message list opens at the latest message and follows new content only while the reader is within 80 px of the bottom, or after the reader sends; otherwise the reading position is held ([scroll hook](../chat-ui/src/utils/useStickyScroll.js)).

## Current implementation versus intended behavior

| Area | Current source behavior | Status / remaining gap |
| --- | --- | --- |
| Login and registration | Existing accounts require their password; new accounts require a single-use, three-day invite. Passwords use salted `scrypt`; legacy Base64 passwords upgrade on successful login. | Implemented; local source persists users and invitations in identity SQLite; preview cutover remains separate. Same-name re-registration receives a new ID after account deletion. |
| Sessions and expiry | User login issues a random bearer token with a default seven-day TTL; authenticated activity refreshes the inactivity clock. After seven inactive days the account is archived/deleted. Admin login has a separate 12-hour in-memory token. | Partial: tokens and sessions are memory-only; browser token remains in `localStorage`; restart invalidates sessions; committed account/message metadata persists in the local source. |
| Public chat | Public room is listed; authenticated users can send messages to the public target. Public messages are emitted to all connected sockets. | Prototype behavior implemented with durable identities/history in local source; moderation, public deployment and production abuse controls remain absent. |
| Groups | Authenticated user can create a group; any group member can add another existing user by exact username or `#userId`. Group history/send is membership-checked and messages are routed to group rooms. | Basic behavior implemented; group roles/admin-only invitation controls are not implemented. Account invitation codes and the separate DM-request lifecycle are implemented; any-member group invitation remains the agreed policy. |
| Private chat and lookup | Authenticated exact username/`#userId` lookup returns active users. Private first-contact messages create a pending request; accept reveals queued messages, reject blocks future delivery with generic failure text. | Implemented with five queued-message maximum; relationship state persists in chat SQLite. |
| Messaging and realtime | Authenticated socket sender is checked against payload; target type, group membership, content length, session, and message rate are checked. Messages are durably committed before acknowledgement; UI also polls every two seconds. | Partial: the two findings from the route/event authorization review are fixed in source (see [review](AUTHORIZATION_REVIEW.md)); broader adversarial concurrency/data review and live durable cutover remain open. |
| File sharing | Authenticated chunk upload enforces 25 MiB max, exact chunk lengths, ownership, quotas and stale cleanup; completion verifies size/hash. Stored content is skipped after a [proof of possession](API.md#instant-upload) and kept once. Completed files expire after seven days, are marked expired in message metadata, and are compressed into admin-only archive bundles. | Retention/archive lifecycle implemented; upload client supplies bearer headers on init/chunk/complete. Committed file metadata survives restart; backend-confirmed missing status persists and disables download links. Attachment access follows message visibility, so queued/rejected DM attachments are not available to the recipient. |
| Realtime account events | `user:login` notifies existing same-account tabs after successful login; `user:expired` notifies that account before inactivity/manual deactivation disconnects its sockets. Client refreshes lists or clears the expired session. `message:new` and `chat:update` remain present. | Implemented as private, live-only notifications, not global online presence or replay. Token expiry/logout remain separate. See [event contracts](API.md#connection-and-events). |
| Persistence | Identity/chat data use separate project-contained SQLite files with consistent verified backups; sessions/interrupted uploads remain in memory. | Local implementation verified in disposable roots, not activated on the existing preview. Admin backup setup and controlled cutover remain separate; archive bundles are not full snapshots. |
| Deployment | Server defaults to loopback and serves the built UI; a launcher and `crontab` autostart are provided ([Operations](OPERATIONS.md#production-start-and-autostart)). Vite is for development. Tailnet-only access through Tailscale Serve. | Cutover on the host is a manual step. Do not expose publicly; HTTPS/WSS ingress alone does not close application blockers. |

## Source map

- UI behavior and polling: `chat-ui/src/App.jsx`
- Login/session storage: `chat-ui/src/services/auth.js`
- Chat API and Socket.IO client: `chat-ui/src/services/chatService.js`
- Upload client: `chat-ui/src/services/uploadService.js`
- Server routes, authorization, sockets, and storage: `chat-server/server.js`
- HTTP/socket contract: [API](API.md)
- Security findings and launch gates: [Security](SECURITY.md)

Refresh this snapshot whenever behavior changes. Preserve the distinction between **intended**, **implemented**, and **verified** behavior; list actual check results separately in the relevant guide or changelog.

## Profile panel

Clicking your name and picture at the top left of the chat page opens **Edit profile** ([component](../chat-ui/src/components/ProfilePanel.jsx)):

| Item | Behavior |
| --- | --- |
| Avatar | Any accepted image is made to fit the 512 KiB server limit in the browser. PNG/JPEG/WebP photos are centre-cropped to at most 256×256. A GIF within the limit is sent unchanged; a larger animated GIF is centre-cropped, scaled to 160px or less and, if needed, thinned to fewer frames (at most 60, same total duration). Where the browser cannot decode animation (no `ImageDecoder`), only the first frame is saved and the user is told. Sources: [`avatarImage.js`](../chat-ui/src/utils/avatarImage.js), [`gif.js`](../chat-ui/src/utils/gif.js). Replaces the letter circle in messages, private chats, requests and the header. |
| Display nickname | 1–32 characters, optional, not unique. Wherever it appears, the `@username` is shown with it. |
| Interface language | English, 繁體中文 or 简体中文 for the chat and sign-in pages; kept per browser. The administrator console and server error messages are not translated. |
| Change username | Needs the current password. Sign in (website and SFTP) with the new name; history, DMs, groups, files and SFTP files stay. |
| Change password | Needs the current password; signs out every other session. |
| SFTP file access | Request it; shows waiting, declined (can ask again) or approved with total, used and remaining space. See [SFTP](SFTP.md#access-on-request). |
| Invite | Opens the invitation card. |
| Delete account | Warns, and needs the username typed exactly. |

Logout stays in the top bar. An account's avatar is deleted with the account and does not return if an administrator restores it; the nickname does. A deleted account's username can still be registered again by someone new, as before; renaming to it is refused while the old account can be restored.

## Invitation card

**Invite** in the profile panel creates a code and opens a card ([component](../chat-ui/src/components/InviteCard.jsx)) listing the user's outstanding codes, each with its status, expiry time and a Copy button. The new code is also copied automatically when the browser allows it; if copying fails the code is selected for manual copying. When both slots are taken the card just lists the existing codes; the no-slots message appears only if there is no code to show. While the card is open and the page visible, status refreshes every 5 seconds: the server lists only outstanding codes, so one that disappears before expiry is shown as used. Used and expired codes are not listed again after the card is closed. Escape or Close dismisses it.

In the administrator inventory, **Show** opens the same card for any listed code, with the status reported by the server (including revoked).

## Invitation inventory

The administrator registration-invitations page lists durable code history with generator, generation/expiry times, masked first/last three token characters, and active/expired/redeemed/revoked status. Unusable rows (expired, redeemed and revoked) are hidden by default; the “Show unusable codes” checkbox includes them. Redeemed records retain that status after original expiry. Each table header toggles ascending/descending sorting; dates use numeric timestamps. History survives browser and backend restarts in the local durable implementation. Clicking a masked token copies its full original code through an admin-only on-demand endpoint; the list stays masked. Newly generated batches also remain copyable in the generating browser session. Success notices close after five seconds or section navigation. See [Administrator interface](ADMIN_UI.md).

## Stale browser login recovery

Saved user login data is not accepted as proof of server authentication. Before showing chat, the client verifies the saved token using `GET /api/chats`. A protected core-chat API `401`, Socket.IO `Authentication required` rejection, or local session expiry clears the matching saved login and in-memory chat state, returning to Login. Server disconnects are confirmed through the existing HTTP authentication boundary. Initial verification network/non-auth errors show Retry without deleting the token or revealing the chat shell. Transient transport errors alone do not force logout. This is a frontend recovery fix, not durable server session/account storage.

### Local backup-location and filename update

Admin Storage & maintenance now has populated project-relative backup location, draft absolute-path preview, configurable limited numeric UTC datetime filename format and `.zip.bak` preview. New snapshots are genuine verified ZIP archives; existing directory snapshots and destinations remain usable. See [format, migration, limits and recovery contract](STORAGE_DESIGN.md). Local implementation only; no live restart or settings update for this change.

## Optional personal SFTP (implemented locally, not activated)

An account has no SFTP until the user's request is approved (or the administrator approves it unasked) with a size, default 5 decimal GB; it then uses its website credentials for its isolated space. The profile panel shows the decision and the total, used and remaining space. Admin → Users & SFTP lists pending requests first (with a count in the navigation), can approve, decline, resize and turn access off (files are kept), and lists creation/shared activity/effective expiry, per-user capacity, measured logical usage and Never expires. Website and successful SFTP activity share inactivity expiry. Expiry revokes sessions and deletes personal files without retention; personal bytes are excluded from website backup/restore. Faults show unavailable usage and stop SFTP access; physical deletion can remain pending during authority/filesystem failures. [Behavior, setup and activation gate](SFTP.md). No live service or public listener was enabled.

## Beta users: staged rollout (implemented; not activated)

New user-facing features go to beta users first. The administrator picks them in
Admin > Beta; one list serves every such feature, and it starts empty. Changes
apply to the next message, without a restart. Membership is stored on the account:
it survives restarts and backups, stops working when the account is deleted or
expires, and returns if the account is restored. A new account is never on it.
Source: `chat-server/beta.js`.

Gated today: only the chat account `agent`. The administrator's Agent page is not
affected. For anyone not on the list (the last three points are proposed defaults
the owner did not object to):

- A private message or `@agent` to the bot, including `/memory`, gets a fixed
  "not open to you yet" notice: no model call, no request limit used, nothing
  written to memory. At most one notice a minute per user and conversation;
  further messages get no answer.
- Replies to beta users in public and groups are ordinary messages everyone reads.
- Removing someone keeps their memory, but they cannot list or delete it until
  added again (the administrator can clear it in Admin > Agent).

Their public and group messages can still be among the last 20 that the bot reads
when a beta user calls it, so the notice about NVIDIA is still shown to everyone.

## Agents (implemented; not verified against a real model or activated)

Both need `NVIDIA_API_KEY` and Node 22.19 or newer; without them they are off,
the admin page says why, and chat is unchanged. Source: `chat-server/agent/`.

| Behavior | Administrator agent | Chat account `agent` |
| --- | --- | --- |
| Where | Admin > Agent | Private chat; `@agent` in public or in a group it was added to; [beta users](#beta-users-staged-rollout-implemented-not-activated) only |
| Sees | Server event log, nginx and port logs, accounts, contacts without content, reminders | The last 20 messages of that conversation (each cut to 500 characters) and its own memory of it |
| Private messages | Only for a question with the switch on; each read is recorded | Only its own chat with that user |
| Web | Search and page reading on approved sites; none for a question with the private chat switch on | Search and pages from results or the triggering message, on approved sites |
| Images | Of private chats, with the switch on, recorded | Only from the same conversation |
| Changes to server or data | None | Posts its replies |

- Web sites: default is no. A request to an unlisted host is refused and the
  host waits in Admin > Agent with who asked and the address, with a count in the
  navigation. Approving lets later requests through (ask again); denying keeps
  refusing. Exact host names, so `www.` and the search service `api.tavily.com`
  are separate entries. Redirects are checked hop by hop.
- Reminders are server rules, shown even without a key: recent server errors,
  5 failed sign-ins in 10 minutes for one name or address, a failed backup, under
  10% free disk.
- The administrator conversation is kept in memory and ends at restart; the
  record of private reads is kept on disk.
- The chat page embeds nothing from the assistant's messages; its links open only
  on a click. Admin > Agent lists memory sizes and can clear them.
- Users manage their memory by messaging the bot, without a model call or limit:
  `/memory` lists numbered entries (10 per page, `/memory 2`), `/memory delete 3`
  or `2-4` (also `删除`) removes them. Numbers are never reused. In a group, any
  member does the same with `@agent /memory` (our default). A removed exchange
  also leaves the bot's recent-message context; chat history is not deleted.
  Public has no memory.
- Memory: one file per private-chat user and per group (none for public), and
  `agent/memory_admin_spi.md` for the administrator agent, which the bot never
  reads. 8 KB each, removed with the account or group and past message retention;
  not backed up.
- A full memory is compacted: older entries become one model-written summary, a
  numbered entry that `/memory` lists and can delete; recent ones stay word for
  word. Summaries run one at a time after replies, only while little of the limit
  is used. Without a model or on failure the oldest entries are dropped instead.
  A summary expires with its oldest source.
- The administrator agent remembers questions asked with the private chat switch
  off (never anything from a switched-on question). `/memory` and `/memory delete`
  work in its chat, also without a model.
- The name `agent` is reserved. The account cannot sign in, never expires and
  needs no message request.
- Limits: 40 model requests a minute, 10 kept for the administrator, 5 per user.
  A failing model affects only the reply.
