# Security status

This remains a prototype and is **not ready for public hosting**. Current source persists identity and chat data in two SQLite databases; sessions stay in memory. The operator reports that the running copy was started from this source with SQLite (not verified from this repository). Independent data/security review remains pending. Configure `CORS_ORIGINS` for exact frontend origins; defaults are local Vite origins only.

## Findings and progress

### Addressed in the current local changes

- **Credential disclosure in logs:** removed login header/body logging, which included the plaintext password.
- **Weak password storage:** new passwords use Node's `scrypt` with a random per-password salt; a successful login upgrades the old reversible Base64 representation.
- **No authenticated identity:** login now returns a random bearer token; protected HTTP endpoints and Socket.IO connections require it. Sender identity is derived from the token, not trusted from the message payload. Logout revokes the token.
- **Authorization gaps:** chat reads use the authenticated identity; group message reads/sends and membership changes check membership; private messages are delivered only to the two participants; group messages use member rooms; file downloads and message attachments check file access.
- **Error disclosure:** login and general HTTP error responses no longer return stack traces or internal details. Message bodies and password fields are not logged.
- **Account takeover through expiry:** expired accounts are archived before the username is released. A same-name registration requires a new invitation and receives a new user ID; only an explicit admin action restores the old account.
- **Open registration and unmediated DMs:** new accounts now require a single-use three-day invite; user invite slots are capped at two and admins can create invite batches. First-contact DMs expose only the initial message until acceptance, cap queued messages at five, allow rejection, reject self-DMs, and use a generic failure reason.
- **Account/file/archive lifecycle:** seven days without authenticated activity causes account archival/deletion, removes group memberships, revokes sessions/invites, and disconnects sockets. Admins can explicitly restore archived accounts. Completed files expire after seven days; expired downloads return 410 and archive bundles are available only through admin-authenticated routes.
- **Administrator surface:** a separate `/admin` page and API use a separate credential and token. The backend (and Vite in development) binds to loopback and Tailscale Serve is tailnet-only; this is a deployment boundary, not a general network ACL for arbitrary hosting.
- **Production serving:** the backend serves the built UI, so no development server (with its source files and tooling) needs to be exposed. It rejects a `Host` other than loopback or an allowed origin's host name (DNS rebinding), and answers `404` to `/internal/*` requests that carry `X-Forwarded-For` or a non-loopback `Host`, so the SFTP control routes stay unreachable through Tailscale Serve (their shared secret still applies). UI responses send `nosniff`, `X-Frame-Options: DENY` and a referrer policy. There is no Content-Security-Policy.
- **Unbounded upload metadata/chunks:** metadata is capped at 25 MB, chunk bodies at 1 MB with exact expected sizes, indexes/sequences are checked, SHA-256 and assembled size are verified, duplicate/concurrent chunks are rejected, upload actions require the owner, active upload quotas are enforced, and stale/unresumable temp data is cleaned.
- **Unsafe downloaded content:** file responses use `application/octet-stream` and a sanitized attachment filename.
- **Inline media:** message text is rendered as React text and `http`/`https` anchors, never as HTML. Links with embedded credentials are not embedded; YouTube hosts are matched exactly and the video ID is validated. Uploaded image previews reuse the authorized `GET /api/files/:fileId` request (bearer header, files not public) and a blob URL that is revoked when the message is unmounted. The blob type comes from an image/video/audio allowlist, so uploaded SVG and HTML are not rendered.
- **Media streaming:** `<video>`/`<audio>` cannot send a bearer header, so they use a random ticket in the URL, never the session token ([tickets](../chat-server/media-tickets.js)). A ticket is bound to one file and one session, lasts 10 minutes and is held in memory. Each request re-checks the session, account expiry and message visibility; only audio/video extensions are served, inline with `nosniff`. Limits: anyone who obtains the URL within its lifetime can fetch that file while the session stays valid; logout or lost access stops new requests but not a response already being sent (at most one file, 25 MiB).

### Fixed: sign-in bypass after a rolled-back transaction

Severity: high (full administrator access without credentials). Fixed in source; a running copy is protected only once it has been updated and restarted.

- **What was wrong:** the session, account and file maps have no prototype, but rolling back a transaction restored them as ordinary objects. From then until restart, a token naming a built-in object property passed the administrator check on every `/api/admin` route. Anyone who could reach the site could cause such a rollback without signing in, through a malformed Socket.IO token. Ordinary request errors could cause one too.
- **Related:** a Socket.IO token that was not a string (for example the real token inside an array) was accepted and survived logout. Downloading a file whose name is not Latin-1 failed with an error, which also rolled back.
- **Fix:** rollback restores the maps without a prototype ([durability gate](../chat-server/durability-gate.js)). Sessions are selected only by a string that the map itself holds, with a numeric expiry, and request-supplied names, codes and IDs are looked up the same way ([server](../chat-server/server.js)). Array, object or missing values that used to cause a server error are refused with `400`.
- **After updating:** the restart ends all sessions. Because earlier use would not necessarily leave a trace, an operator should review invitations, account restores, SFTP decisions, storage settings and archive downloads.
- **Regression test:** [prototype-keys.test.js](../chat-server/prototype-keys.test.js).

### Instant upload

- A hash or file ID gives no access. Skipping an upload needs SHA-256 over a random nonce and the whole file; the nonce is bound to one user's upload, works once and expires after two minutes. The result is a new record owned by the caller, so [attachment access](../chat-server/message-access.js) to other records is unchanged.
- **Accepted:** someone holding a file can learn that the server already has it (the send finishes at once), though not who sent it or where.
- `init` answers the same for stored and unknown content. A proof request for stored content takes longer (the server hashes up to 25 MiB), so someone who knows only a hash and size could still infer its existence by timing.
- Server hashing is bounded by one proof per upload, the existing upload quotas and 30 proof requests per account per 10 minutes. The limit is in memory and per account; several accounts multiply it.
- Anyone who obtains a whole file can upload it under their own account, as before.
- Uploads are **not virus scanned** (ClamAV is not wired in). Instant upload adds no new bytes, but a later scanner must cover all records sharing content.

### Profiles

- `userId`, not the username, is the identity for sessions, messages, groups, DMs and file access, so a rename transfers nothing to another account. Renaming and password changes need the current password and are limited to 10 attempts per 15 minutes per account. A stolen session can still change the nickname and avatar.
- Nicknames reject control, bidirectional and invisible characters and `@`/`#`, and are always shown with the `@username`. Look-alike letters in nicknames or usernames are not detected.
- Avatars are accepted by content (never SVG), capped at 512 KiB, served only to signed-in users with `nosniff` and a sandboxing CSP. Pixel dimensions are not checked, so a crafted small file could be expensive for a viewer to decode. Every signed-in user can see every nickname and avatar.
- A freed username can be registered or taken by someone else; the permanent `#userId` distinguishes them.

### Privacy note: external embeds

Viewing a chat makes the viewer's browser contact Giphy, YouTube or whatever host a message links to, without a click. That host, chosen by the message sender, sees the viewer's IP address, browser details and request time. Images are requested without a referrer; the YouTube frame, and normally linked video/audio, send the chat site's origin (not the page path). A sender can also point an embed at an address on the viewer's own network, causing a plain GET from their browser. There is no setting to turn automatic embeds off and no media proxy.

## Remaining TODOs and verification plan

These items remain open. Do not expose the app publicly until the applicable items are completed and their verification passes.

### P0 — access boundary and abuse controls

- [x] **Restrict CORS for HTTP and Socket.IO** to configured frontend origins; local Vite origins are the default. Credentials remain disabled.
  - Verify: requests from an allowed origin succeed; an untrusted origin is rejected for both HTTP and websocket handshake, including preflight.
- [x] **Add initial rate limits and input limits** for login and API requests, JSON body size, and Socket.IO message rate. Limits are process-memory and need shared storage for multi-instance deployments. Keys and budgets: [API](API.md). Forwarded client addresses rely on the Tailscale Serve -> backend (loopback) chain, in development with the Vite proxy between them: Tailscale Serve replaces `X-Forwarded-For` with the source address ([`addProxyForwardedHeaders`](https://github.com/tailscale/tailscale/blob/main/ipn/ipnlocal/serve.go), upstream `main`, not checked against the installed version) and the Vite proxy, when used, passes it unchanged. Processes on the host itself (or an SSH tunnel to it) can forge the header and get new per-client budgets; the per-account failed-password cap still applies to them. A different ingress, or enabling Vite `xfwd`, needs this re-checked. Known trade-offs: someone with three or more client addresses can lock an account or the administrator sign-in for 15 minutes; a device using both its Tailscale IPv4 and IPv6 addresses has two client budgets.
  - Verify: repeated login attempts and oversized/invalid request bodies are throttled/rejected; legitimate requests still work.
- [x] **Close open account creation.** New accounts require a valid, unexpired, single-use invitation; user capacity is two active codes. Admins create invites through the separate admin API.
  - Verify: missing/expired/reused codes, concurrent redemption, capacity, expiry slot return, and inviter deletion are covered in `lifecycle.test.js`.
- [x] **Complete authorization review** for every HTTP route and Socket.IO event. The [route/event matrix and findings](AUTHORIZATION_REVIEW.md) cover all 25 declared routes and registered socket handlers; expanded tests cover role separation, revoked tokens, identity scoping, DM decisions, upload completion, deduplication and attachment access.
- [x] **Remediate authorization findings** (`91fcd4f`; server integration tests passed on the Pi 2026-12-28): attachment access follows DM message visibility, and a send on an expired account is rejected without refreshing activity. See [review](AUTHORIZATION_REVIEW.md).
  - Verify: add negative tests using two or more users: forged sender, non-member group read/send/invite, unrelated private read/send, revoked/expired token, and guessed file IDs all fail; legitimate participants succeed.

### P1 — data integrity and account/session safety

- [x] **Implement upload integrity and resource controls:** contiguous chunk count, exact assembled size and SHA-256, duplicate chunks, per-chunk size, concurrent completion, per-user/global active quotas, and stale-temp cleanup are implemented. Adversarial concurrency review remains part of the full security review.
  - Verify: altered/missing/duplicate/oversized chunks fail without publishing a file; valid upload/download round-trips with matching size/hash; abandoned uploads are cleaned.
- [ ] **Choose session storage and browser token handling.** Current sessions are in server memory and the browser uses `localStorage`; define restart behavior, revocation, and XSS exposure tradeoffs. Prefer an HttpOnly Secure SameSite cookie if the deployment model supports it, with CSRF protections as needed.
  - Verify: logout/revocation invalidates HTTP and established socket sessions; expiry is enforced; restart behavior matches the chosen design; browser storage matches the security decision.
  - Decision proposal: [cookie/CSRF alternatives, migration contract and owner questions](SESSION_SECURITY_DESIGN.md). Restart logout is decided; browser/deployment questions remain. No cookie migration yet.
- [ ] **Activate reviewed durable application storage** with durable storage and define migrations, backup/restore, retention, and uploaded-file cleanup.
  - Verify: restart preserves expected users/messages/groups/files; backup restore is exercised; orphaned file/temp cleanup is checked.

- [x] **Implement requested account, DM-request, file-expiry, and archive policies.** See [Product](PRODUCT.md) and [API](API.md) for the current contracts. Archive bundles are filesystem artifacts, not a replacement for persistent application storage.
  - Verify: `lifecycle.test.js` exercises allow/deny behavior, account/socket/session deletion, fresh same-name signup, explicit admin restore, seven-day file expiry (using a shortened test retention), active-upload protection, archive failure/retry, weekly/monthly bundling, and admin-only access.

### P2 — deployment and operational readiness

Local hardening now validates loopback listener/ports/origins, removes the machine-specific default origin, supports an external admin hash path, strips identifying/debug log details, and supplies a non-sensitive liveness probe. See [operational readiness and recovery limits](DEPLOYMENT_READINESS.md). Full readiness remains blocked on durable storage/restore, session decisions, actual TLS/WSS verification, and operator monitoring/alert setup; no deployment performed.

- [ ] **Configure deployment security:** HTTPS/WSS, environment-based origins and secrets, non-debug error handling, safe logs, monitoring/alerting, backups, and recovery steps.
  - Verify: deployment rejects plaintext external traffic where applicable; secrets are not in source/logs; error responses expose no internals; restore and incident steps are documented.
- [ ] **Run a full security review** of dependencies, data flows, authorization, privacy, and deployment configuration; resolve findings and document residual risks.
  - Verify: record review scope, findings, fixes, and explicit residual-risk acceptance before any public launch.

## Verification status

Deployment-hardening checks on 2026-10-19: focused operations tests 2/2 passed; full isolated serial backend suite 16 passes plus the same 2 executing failing authorization TODO reproductions (18 total, exit 0). Syntax checks passed. [Commands, runtime-inspection results and unverified gates](DEPLOYMENT_READINESS.md#verification-performed). No deployment, UI test, complete restore, live TLS/WSS or alert-delivery verification performed.

Latest working-tree reconciliation: 2026-10-19; [inventory, detailed results, and limits](WORKING_TREE_REVIEW.md). On Node v24.21.0, the full suite in a temporary copied backend passed serially with **14 passes and 2 executing failing TODO reproductions** (`npm test -- --test-concurrency=1 --test-reporter=tap`, 13.30s). An initial concurrent run reported unexpected failures and hung; it was stopped along with only its isolated child processes. The focused retry passed; the serial result does not establish concurrent-run reliability. Frontend build passed (Vite 7.3.7); full lint failed with 277 errors, and source-only ESLint failed with 6 errors. Syntax checks for server and authorization tests passed. No dependency audit or browser verification was performed.

Earlier authorization-review results below are retained for provenance. Frontend results below are historical from 2026-10-18; the current rerun results above supersede them.

- `npm test` in `chat-server/`: **16 tests: 14 pass, 2 TODO reproductions fail their secure-behavior assertions**, no other failures (8.32s). TODOs are not skipped: hidden attachment downloads return 200 instead of 403, and an inactive socket send returns `ok: true`. Exit 0 reflects Node TODO semantics, not a clean security review.
- `node --test chat-server/authorization.test.js` from repository root: 3 pass, 2 failing TODO reproductions (3.67s).
- `node --check authorization.test.js` in `chat-server/`: passes.
- `node --check server.js` in `chat-server/`: passes.
- `npm run build` in `chat-ui/`: passes.
- Targeted ESLint on `src/App.jsx`, `src/main.jsx`, `src/components/Admin.jsx`, and `src/components/MessageBubble.jsx`: passes.
- `npm run lint` in `chat-ui/`: still fails because ESLint includes generated `.vite/deps` and reports existing source warnings in other modified UI files; this feature did not change the lint configuration.
- Dependency audit was not rerun as part of this feature.
- These are selected checks, not a full security review or production security certification. The app remains **not ready for public hosting** while durable storage, cookie/CSRF migration, backup/restore operations, and deployment hardening remain open.

## Administrative invitation inventory

`GET /api/admin/invites` uses the existing administrator bearer boundary, returns `Cache-Control: no-store`, and exposes only masked token prefixes/suffixes with generator/timestamps/status. The inventory itself never returns full tokens. `GET /api/admin/invites/:id/code` returns one full original code on explicit administrator copy, including unusable codes, under the same admin/network boundary and with `Cache-Control: no-store`. The UI writes the token to the clipboard without rendering or retaining it in inventory state. Creation/ordinary-user active-code flows still return full codes. History persists in identity SQLite in the local source; storage policy changes have a separate revision audit.

## Stale-session frontend recovery

The user chat shell now requires a successful initial server token check rather than trusting `chat_session_v1` alone. Protected core-user API `401`, socket authentication rejection and local TTL invalidate only the matching current token, clear cached chat state and return to Login. Delayed old-token failures do not log out a newer login. Initial verification failures leave chat hidden and offer Retry; ordinary network/non-auth errors do not revoke login. This does not change the existing server authorization boundary, localStorage token threat model, or the fixed session-logout-on-restart policy.

## Durable local implementation boundary

Dual SQLite and full snapshot/restore are implemented and isolated-tested, DELETE/FULL attached commits serialize with filesystem maintenance; settings require administrator authentication and atomic audit/revision validation. Corruption, missing database halves, unknown schemas and pair/generation mismatches fail closed. Backups include password hashes, invitation codes and retained message/file data; protect them as private. Destination is project-contained, not arbitrary filesystem access. There is no at-rest encryption or multi-instance guarantee. Aborted async HTTP writers keep their gate hold until work settles, then roll back without leaking cache mutations into later writes. See [storage design](STORAGE_DESIGN.md) and [executed evidence](STORAGE_VERIFICATION.md).

## Local SFTP integration (not activated / not launch approval)

SFTP is closed per account until the administrator [approves it](SFTP.md#access-on-request); the server checks approval at sign-in and on every SFTP request. Turning it off keeps the files. Rolling back to an older server opens SFTP to every account, so stop the supervisor first.

The gateway applies SSH-window backpressure to pipelined requests (queue marks of 64 requests/1 MiB per connection) rather than disconnecting; admission and ordering are unchanged. Sign-in has a 10-second deadline, connections and sign-in attempts are capped per address and per account, and idle sessions close ([limits](SFTP.md#connection-and-sign-in-limits)). The SFTP control routes do not take the website writer gate. A website that reports another installation ID cannot revoke personal files, and mass revocation waits for operator confirmation ([details](SFTP.md#protection-against-wrong-website-data)). Each user can have only one file open for writing at a time; other uploads wait ([flow and limits](SFTP.md#re-review-before-activation-2026-12-29)). Still open from the security review: no global disk limit across accounts, no per-account sign-in limit across addresses, and website logout does not end SFTP connections. The pinned-ssh2 gateway validates website passwords through a dedicated loopback secret; SFTPGo external auth only redeems five-second single-use gateway tickets (direct website-password login to its internal port is denied), with no key/certificate fallback, shell/exec/SCP, FTP, WebDAV or web file client. User homes use immutable IDs plus random generations and limited permissions (no symlinks); administration exposes no credentials or home paths. External authentication does not revoke existing connections by itself: the owning supervisor explicitly closes them and kills the service on failed/expired authority lease. Personal data and persistent revocation history live outside website backup/restore trees. [Detailed source/contracts](SFTP.md).

Linux `scripts/sftp-child.py` is an independently scheduled guardian enforcing a 2.5-second monotonic lease even while Node is SIGSTOPped; both guardians and their gateway/SFTPGo children install kernel PR_SET_PDEATHSIG(SIGKILL) plus launch-race parent-PID checks. **Activation remains blocked pending independent re-review:** owning-lane protocol regressions now pass for last-moment stat followed by disconnect and for a 900-ms supervisor pause. A pinned-ssh2 raw SFTP gateway performs per-request backend admission and commits successful activity before returning the result; failed requests do not refresh. Bounded admissions serialize with backend lifecycle expiry, and local cached deadlines no longer authorize purge. The original guardian finding remains covered. This is not independent sign-off of the new gateway; per-request protocol forwarding, failure behavior and resource bounds must be reviewed. The runner requires Linux, `/usr/bin/python3` and an unprivileged UID; other platforms fail startup. Live activation still needs reviewed dedicated service identity and restart management. Neither the supervisor nor the kernel can guarantee host-stall deadlines or successful deletion during storage outages. Purge failures retain revocation and retry; uncertain authority stops access but does not delete based on stale activity. Dedicated OS identity, firewall/Tailnet restrictions and service-manager setup have not been performed or verified. Existing website authorization/session findings are not resolved by this feature.

## Agents (2026-12-31; not independently reviewed, not activated)

Controls: admin routes need the administrator session; private-message tools are
not registered without the switch; the bot has no server, account or log tools
and reads only its own conversation; no tool changes server data; the model key
stays in the server environment; failed sign-ins and errors are logged without
passwords, tokens or message text; the agents contact only hosts the
administrator approved, checked in the server on every request and redirect.

The chat assistant answers [beta users](PRODUCT.md#beta-users-staged-rollout-implemented-not-activated)
only, checked in `agent/bot.js` before any command, limit, model call or memory
write; the list is changed only through an administrator route. This narrows who
can call the bot, not what it reads: other people's messages in the same public
or group chat still reach the model as context. A request already queued when
someone is removed is still answered.

Limits that remain:

- **Prompt injection.** Messages, names, log lines, memory, images and web pages
  are untrusted and can steer either agent's words. The system prompts say so,
  which is not a guarantee. The bound is what each agent has tools for: check
  its claims, and treat links in answers with care (they are shown as text).
- **Data leaving the server.** NVIDIA's trial service records input and output;
  its terms were not read. That includes messages to the bot with recent context
  and images, and whatever the administrator agent reads, including account and
  log data such as IP addresses. Search queries go to Tavily.
- **Exfiltration through the web.** Approval is per host, not per request. Once a
  host is approved, injected text can make an agent send conversation words to it
  in a search query or an address without further approval. The bot only reads
  addresses from search results or the triggering message, but its search queries
  are free text. Do not approve hosts where others can read what is requested.
  There is no network-level isolation: the agents run inside the chat server.
- Anyone who can message the bot can add host names to the waiting list (bounded).
- **Closed leak paths.** The assistant's messages are marked by the server and the
  chat page embeds no image, audio, video or player from them; a link loads only
  when clicked (which sends its address to that site, so read it first). The admin
  agent page shows plain text only. A question with the private chat switch on has
  no web tools, and its answer is not given to later questions. A person who
  copies a bot's link into their own message gets the normal embedding.
- Poisoned bot memory persists until removed: the user (any member, for a group)
  uses `/memory delete`; Admin > Agent can clear a memory without reading it.
  Deleting an entry hides that message and its reply from the bot; a later reply
  or another member's message that repeated the content is not hidden.
- A username typed in the wrong field (for example a password with only letters
  and digits) can appear in the failed-sign-in log as the username.
- Memory and the event log are plain files in the data area. Full memories are
  sent to NVIDIA to be summarised; a summary is model output built from untrusted
  text and can carry an injected instruction forward until deleted or expired.
- The administrator memory keeps account and log facts from earlier answers. A
  later question with web access can see them and, on approved sites, send them in
  a query. Nothing from a private-switch question is written to it.
- Address checks (`agent/web.js`) and the site list are tested. `npm audit` reports older vulnerabilities in existing
  server dependencies (body-parser, engine.io, ws, socket.io-adapter, semver);
  they are not from the agent packages and are not fixed here.
