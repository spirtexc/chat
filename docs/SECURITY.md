# Security status

This remains a prototype and is **not ready for public hosting**. The current implementation stores application data in memory and has not had a full security review. Configure `CORS_ORIGINS` for exact frontend origins; defaults are local Vite origins only.

## Findings and progress

### Addressed in the current local changes

- **Credential disclosure in logs:** removed login header/body logging, which included the plaintext password.
- **Weak password storage:** new passwords use Node's `scrypt` with a random per-password salt; a successful login upgrades the old reversible Base64 representation.
- **No authenticated identity:** login now returns a random bearer token; protected HTTP endpoints and Socket.IO connections require it. Sender identity is derived from the token, not trusted from the message payload. Logout revokes the token.
- **Authorization gaps:** chat reads use the authenticated identity; group message reads/sends and membership changes check membership; private messages are delivered only to the two participants; group messages use member rooms; file downloads and message attachments check file access.
- **Error disclosure:** login and general HTTP error responses no longer return stack traces or internal details. Message bodies and password fields are not logged.
- **Unsafe expired-account replacement:** expiration no longer lets someone claim an existing username with a new password. Expiration applies to sessions instead of replacing the account.
- **Unbounded upload metadata/chunks:** metadata is capped at 25 MB, chunk bodies at 1 MB with exact expected sizes, indexes/sequences are checked, SHA-256 and assembled size are verified, duplicate/concurrent chunks are rejected, upload actions require the owner, active upload quotas are enforced, and stale/unresumable temp data is cleaned.
- **Unsafe downloaded content:** file responses use `application/octet-stream` and a sanitized attachment filename.

## Remaining TODOs and verification plan

These items remain open. Do not expose the app publicly until the applicable items are completed and their verification passes.

### P0 — access boundary and abuse controls

- [x] **Restrict CORS for HTTP and Socket.IO** to configured frontend origins; local Vite origins are the default. Credentials remain disabled.
  - Verify: requests from an allowed origin succeed; an untrusted origin is rejected for both HTTP and websocket handshake, including preflight.
- [x] **Add initial rate limits and input limits** for login and API requests, JSON body size, and Socket.IO message rate. Limits are process-memory/IP-based and need shared storage or trusted-ingress enforcement for multi-instance/proxied deployments.
  - Verify: repeated login attempts and oversized/invalid request bodies are throttled/rejected; legitimate requests still work.
- [ ] **Decide account-creation policy.** Unknown usernames still auto-register. New usernames are limited to 3–32 ASCII letters/digits/underscore/dot/hyphen; new passwords must be at least 8 characters. Decide whether open registration should be replaced with invites or explicit registration.
  - Verify: boundary/invalid credentials are rejected consistently; registration and login behavior matches the documented policy.
- [ ] **Complete authorization review** for every HTTP route and Socket.IO event. Initial tests cover forged senders, private/group delivery and reads, non-member invites, upload ownership, guessed file access, logout, and expiry; the remaining route/event matrix still needs review.
  - Verify: add negative tests using two or more users: forged sender, non-member group read/send/invite, unrelated private read/send, revoked/expired token, and guessed file IDs all fail; legitimate participants succeed.

### P1 — data integrity and account/session safety

- [x] **Implement upload integrity and resource controls:** contiguous chunk count, exact assembled size and SHA-256, duplicate chunks, per-chunk size, concurrent completion, per-user/global active quotas, and stale-temp cleanup are implemented. Adversarial concurrency review remains part of the full security review.
  - Verify: altered/missing/duplicate/oversized chunks fail without publishing a file; valid upload/download round-trips with matching size/hash; abandoned uploads are cleaned.
- [ ] **Choose session storage and browser token handling.** Current sessions are in server memory and the browser uses `localStorage`; define restart behavior, revocation, and XSS exposure tradeoffs. Prefer an HttpOnly Secure SameSite cookie if the deployment model supports it, with CSRF protections as needed.
  - Verify: logout/revocation invalidates HTTP and established socket sessions; expiry is enforced; restart behavior matches the chosen design; browser storage matches the security decision.
- [ ] **Replace volatile application storage** with durable storage and define migrations, backup/restore, retention, and uploaded-file cleanup.
  - Verify: restart preserves expected users/messages/groups/files; backup restore is exercised; orphaned file/temp cleanup is checked.

### P2 — deployment and operational readiness

- [ ] **Configure deployment security:** HTTPS/WSS, environment-based origins and secrets, non-debug error handling, safe logs, monitoring/alerting, backups, and recovery steps.
  - Verify: deployment rejects plaintext external traffic where applicable; secrets are not in source/logs; error responses expose no internals; restore and incident steps are documented.
- [ ] **Run a full security review** of dependencies, data flows, authorization, privacy, and deployment configuration; resolve findings and document residual risks.
  - Verify: record review scope, findings, fixes, and explicit residual-risk acceptance before any public launch.

## Verification status

- `npm test` in `chat-server/`: 3 focused security integration tests pass, including allowed/denied HTTP and Socket.IO origins, bad socket token, HTTP auth/logout/expiry, login throttle, invalid inputs, group/private authorization, upload integrity/ownership/quotas/cleanup, and file download access.
- `node --check server.js` in `chat-server/`: passes.
- `npm run build` in `chat-ui/`: passes.
- `npm audit` in both `chat-server/` and `chat-ui/`: zero reported vulnerabilities after non-breaking updates.
- These are selected checks, not a full security review or production security certification.
