# Feature requests

Add an idea in your own words. You do not need to know how to code or which files to change. An agent will inspect the project and help shape the behavior with you.

## Active requests

<!-- Copy the template below for each new idea. Keep agent questions and your answers in this same entry. -->

### Complete the authorization review

- **Status:** Questions
- **Idea:** Close the remaining authorization and concurrency items from the pre-launch security review.
- **Questions from the agent:**
  - Should group invitations be restricted to the creator/admin, or can any member invite?
  - Should private messages allow unsolicited DMs (but reject self-messages), or require recipient consent?
  - Should inactive accounts reject incoming messages, or should expiry remain session-only?
- **Your answers:** _Waiting for your choices._
- **Agreed behavior:** _Pending policy decisions._
- **Acceptance criteria:** Upload cleanup cannot delete an active transfer; late chunks fail clearly; authorization behavior matches the chosen policies and has positive/negative tests.
- **Progress / blocker:** Upload cleanup race and bounded upload lifetime are implemented; 6 server tests pass. Waiting for the three authorization policy choices.
- **Commit:** `5f79b71` (server hardening and upload handling)
- **Release:** _Not released._

## Completed requests

Move completed requests here after release, retaining their commit and release references. The user-facing change summary belongs in `CHANGELOG.md`.
