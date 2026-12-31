# Agent instructions for this project

## How the user requests work

The user can describe a feature in normal language in chat or add it to `FEATURE_REQUESTS.md`. They do not need to specify files, code, or implementation. Inspect the existing project and requirements before proposing a solution; preserve existing behavior unless the user asked to change it.

### Clarify before implementation

1. Add/update the request in `FEATURE_REQUESTS.md` and set its status to **Questions** when any important part of the behavior is unclear.
2. Put focused questions directly under that idea. Ask about expected user-visible behavior, inputs/results, important edge cases, permissions, and failure behavior as relevant. Do not make the user answer irrelevant implementation details.
3. After each answer, update the request and ask another round if material uncertainty remains. **Do not start implementation while material questions remain unanswered.** Keep the request in Questions and wait.
4. When behavior is clear, write a short behavior summary and acceptance criteria under the request. Only then set **Ready** and proceed. If the user has already fully specified the behavior, do not ask questions just for ceremony.

## Progress states

Use one of these states for each active request and keep it current:

- **Idea** — captured, not yet clarified.
- **Questions** — agent has asked questions and is waiting for answers; list them under the request.
- **Ready** — behavior and acceptance criteria are clear; implementation may begin.
- **In progress** — implementation is underway.
- **Blocked** — state the concrete blocker and what would unblock it.
- **Needs your verification** — implementation is complete; tell the user what to review and how.
- **Ready for daily release** — user verification is complete (or the user explicitly waived it) and the change is eligible for the day's release.
- **Done** — the work has been released, or the user asked for local-only work and it is complete.

Do not say a change is committed, pushed, or released without a real Git commit, push, or release reference. Report what was changed and any checks actually performed; do not claim checks that were not run.

## Parent and subagent workflow

- Keep the parent agent responsive to the user. The parent owns communication, task decomposition, assignment, coordination, and integration; delegate coding work to a subagent even for small implementation tasks.
- Keep dependent **edit → check → local commit** steps in one sequential subagent lane. Do not create separate agents for these stages just to increase parallelism. Follow the existing verification, documentation, and Git rules throughout that lane.
- Run two or three lanes concurrently when tasks belong to independent domains and can proceed independently. Give each lane a bounded write scope, expected result, and verification requirements; do not force parallel work where dependencies make it sequential.
- If a lane discovers shared files, interfaces, or dependencies that could overlap another lane, report the affected scope to the parent before overlapping edits. Pause only the affected portion while unrelated work continues. The parent coordinates ownership and handoffs; workers do not independently coordinate cross-worker changes.
- Once the owning lane finishes, the parent integrates and rechecks the combined result, or gives the existing subagent a follow-up task to finish the dependent work. Do not start another agent solely to replace a lane that can continue the task.
- Routine decomposition, waiting, integration, and reassignment do not require user approval. Keep the user informed of meaningful findings and blockers, and retain any separately required approval for destructive or outbound actions.
- Treat subagent reports as inputs to integration, not proof of completion. Report only outcomes supported by inspected changes, actual checks, and real commit references.

## Local Git, changelog, and GitHub Releases

### Workboard synchronization is part of delivery

- For tracked requests, read the corresponding Workboard card before starting/resuming and use its ID in delegated task briefs. The parent owns card synchronization across direct chat, native child work and scheduled workers.
- Record confirmed owner decisions, implementation commits, actual verification results, changed blockers and remaining work on the card in the same work unit. Updating FEATURE_REQUESTS.md, HANDOFF.md or chat alone is not sufficient. Supersede stale unanswered questions explicitly; find existing cards before idempotently creating missing cards.
- Before reporting completion or handing off/waiting, read back changed cards and verify their stored evidence/status. If card tools are unavailable or fail, state the exact unsynchronized card/result and retry on continuation; never claim synchronization succeeded.
- Preserve the distinction between implemented, independently checked, awaiting owner verification, activated and released. Do not mark Done without the relevant outcome. This workflow rule is not an automatic enforcement hook.

- Keep the user's request and status in `FEATURE_REQUESTS.md`; write completed user-facing changes in `CHANGELOG.md` with the relevant short Git commit hash.
- Make a local Git commit for a completed, reviewable unit of work when the repository is a valid Git checkout. Put its actual short hash in the changelog. Never invent a hash.
- Batch eligible work into **one GitHub Release per day**, only on days with changes. The release notes summarize that day's changes and cite the commit hashes. Do not create empty daily releases.
- Keep work local and report **Blocked** if repository metadata, remotes, or GitHub authentication do not support the requested operation. Do not repair/reinitialize `.git`, change remotes, or discard history as a workaround; explain the exact blocker. Do not imply local commits automatically publish the site.
- Update feature status and changelog with the real outcome. If work is awaiting user verification, do not mark it released or Done.

## Project facts

- `chat-ui/` is a React 19 + Vite frontend; `chat-server/` is a CommonJS Express 5 + Socket.IO server.
- New user-facing features are released to beta users first, using the one list the administrator keeps in Admin > Beta; gate them on the server with `isBetaUser` ([`chat-server/beta.js`](chat-server/beta.js)).
- The server currently listens on `127.0.0.1:3000`; Vite proxies API and WebSocket traffic to it.
- Current implementation and known gaps are described in `docs/PRODUCT.md`, `docs/API.md`, and `docs/SECURITY.md`. Treat source code as evidence of current behavior and label desired behavior separately.
- Do not expose this prototype publicly or use it for sensitive data until the security blockers are resolved.

## Documentation standard

- Treat the checked-out source as evidence of current behavior. Clearly separate intended behavior, current implementation, and anything not verified; never describe a planned or partial feature as complete.
- Keep the project guide accurate whenever code, configuration, interfaces, security posture, or operating procedures change. Update every affected document in the same work unit.
- Put the concise entry point and local quick-start in `README.md`. Put detailed behavior and status in `docs/PRODUCT.md`, component/data flow in `docs/ARCHITECTURE.md`, HTTP and Socket.IO contracts in `docs/API.md`, security findings and launch blockers in `docs/SECURITY.md`, and run/deploy/troubleshooting instructions in `docs/OPERATIONS.md`. Use `HANDOFF.md` only for time-sensitive current environment and continuation notes.
- Link each new guide from the README or the relevant existing guide; avoid duplicate competing instructions. Use relative Markdown links for repository documents and code paths.
- For behavior or interface claims, identify the relevant source file/route/event where useful. Record verification commands and outcomes only when actually run; state what remains unverified.
- Keep docs navigable: descriptive headings, concise paragraphs, tables for status or endpoint inventories, and explicit dates only for snapshots that can go stale. Update the snapshot date when refreshing a status snapshot.
- Before finishing documentation work, cross-check every command, route, event, environment variable, security claim, and linked path against the current source/configuration. Do not add tests or claim runtime verification unless they were requested and performed.
