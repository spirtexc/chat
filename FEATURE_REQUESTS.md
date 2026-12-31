# Feature requests

Add an idea in your own words. You do not need to know how to code or which files to change. An agent will inspect the project and help shape the behavior with you.

## Active requests

### Beta users: staged rollout

- **Status:** Needs your verification
- **Request (2026-12-31):** "分批上线 用户 admin上一个beta tap 挑到的用户会是beta": roll out in stages; the admin page gets a Beta tab, and the users picked there are beta users.
- **Answer (2026-12-31):** "同一个名单": one beta list for all features; future features also go to beta users first.
- **Proposed defaults the owner did not object to:** only the chat bot `agent` is gated (@ in public, group and private chat, and `/memory`), and the administrator's own Agent tab is unaffected; a non-beta user gets a short fixed notice without a model call; replies to beta users in public and group chats are visible to everyone.
- **Behavior summary:** the administrator adds and removes beta users in Admin > Beta. The list starts empty. The server lets only those accounts use `agent`; changes apply at once.
- **Acceptance criteria:**
  - Only the administrator can see or change the list.
  - A non-beta user gets the notice, at most once a minute per conversation, with no model call, no limit used and nothing in memory.
  - Membership survives restarts, goes with a deleted or expired account and returns on restore.
  - Removing a user keeps their memory.
  - The tab works at phone width.
- **Choices made in implementation (change any of them):** a removed user cannot list or delete their memory until added again; the NVIDIA notice on the chat page stays for everyone, because their public and group messages can still be context for a beta user's question; the admin tab is in English like the rest of the console.
- **Progress:** Implemented, not deployed. Checked on Windows (Node 24.13.0): the two agent test files, 28 of 29 pass (the image test fails as it does without this change); full server suite has no failures that the previous commit does not have; UI tests 37/37; build passes; lint of `src` and `tests` shows only the earlier `Sidebar.jsx` error; Beta tab tried in a browser at 375 px against a local server.
- **Not verified:** a real model reply to a beta user (no key); your review of the tab.
- **To verify:** after deployment, open Admin > Beta. Before adding anyone, send `agent` a message from a test account: it should answer that it is not open yet. Add the account and send again: it answers. Remove it: the notice returns.
- **Workboard:** no card; card tools were not available.
- **Commit:** `acd03ba` on branch `agent`; not pushed, deployed or released.

### Agent features

- **Status:** Needs your verification
- **Request (2026-12-31):** "我要搞agent相关的" (I want to work on agent-related things), on branch `agent`.
- **Related:** [Admin: converse with OpenClaw agents](#admin-converse-with-openclaw-agents) is replaced by this request (2026-12-31).
- **Your answers (2026-12-31):** "给 admin 然后 agent 用 pi hardenss 的 agent 他是来帮我管理 log 和 我可以调查用户": for the administrator only, built on the Pi agent harness (read as the [pi-mono](https://github.com/earendil-works/pi) coding agent, not the Raspberry Pi; to be confirmed), to help manage logs and to investigate users.
- **Current data (source inspection):** the server has nginx access logs and per-port connection logs (30 days); the application's own log lines name no user, so they cannot link an event or IP address to an account.
- **Decided (2026-12-31):** "默认不看用户讯息 除非我强调要看chat内容": by default the agent does not read user messages; it may only when the administrator explicitly asks to see chat content.
- **Decided, second round (2026-12-31):**
  - A switch controls chat content. On: the agent may read private chats. Off: it sees only whom a user has been in contact with.
  - Logs: the agent reminds the administrator what needs handling.
  - The agent chat in the admin page replaces the current OpenClaw agent tab (and the OpenClaw chat request).
  - The agent also takes part in chat: users can message it privately and `@` it in the public channel; an `@` sends it that message; it cannot `@` itself. Groups: "开group也可" (to be clarified).
  - Model: Nemotron; version not chosen.
- **Design constraint proposed by the agent:** the user-facing bot is a separate session with none of the administrator tools (no logs, no user lookup, no other people's chats), so a user cannot talk it into revealing them.
- **Model access (2026-12-31):** "我用的是nim 40rpm": the NVIDIA API (NIM, build.nvidia.com) at 40 requests per minute, not OpenRouter. Proposed model: `nvidia/nemotron-3-super-120b-a12b`; tool calling on this endpoint is not yet verified. The 40 requests are shared by the bot and the administrator agent, so the bot needs a per-user limit that leaves room for the administrator.
- **Privacy risk, to be stated to the owner:** the free endpoint is a trial service, reported as not for production use or personal data, and NVIDIA's model page says input and output are recorded to improve its products. Private chats read with the switch on, and messages sent to the bot, would be recorded. The trial terms themselves were not read.
- **Final answer (2026-12-31):** "用 NIM，按建议": accepts NIM with its recording of private content, and every recommended default.
- **Behavior summary:**
  - *Administrator agent:* a chat in the admin page replaces the OpenClaw agent page. Built on the Pi agent harness with NVIDIA NIM `nvidia/nemotron-3-super-120b-a12b`. It only reads: logs, account details and activity, and whom a user has been in contact with. A switch, off by default and valid for one question, lets it read private chat messages (not file contents); every such read is recorded.
  - *Reminders:* the agent page shows what needs handling (server errors, repeated failed logins, failed backups, low disk), with a count in the navigation. These checks need no model call.
  - *Chat bot `agent`:* users message it privately (no message request or pending limit), `@agent` it in the public channel, or add it to a group and `@agent` there. It sees that message and up to 20 earlier ones of the same conversation, has no tools, and never answers itself. The name cannot be registered or taken by renaming.
  - *Notice:* the chat page tells users that messages to the bot, and private chats the administrator's agent reads, are sent to NVIDIA and recorded.
  - *Limits:* 40 model requests a minute in total, with a share kept for the administrator and a per-user limit for the bot. Without an API key both are off and say so; chat works as before.
- **Acceptance criteria:**
  - Agent routes need administrator authentication; ordinary users get no administrator data.
  - With the switch off no tool can return message content, whatever the prompt says.
  - The bot cannot reach logs, user lookup or other conversations.
  - Failed logins are logged with username and IP; passwords, tokens and message text never appear in logs.
  - The API key comes from server configuration only and reaches neither the browser, the logs nor Git.
  - Tests cover these with a fake model; the existing tests, component lint and the frontend build pass.
- **Added during implementation (2026-12-31), replacing "has no tools" and "20 earlier" above:**
  - "公屏的就看20条讯息 太长的 讯息会自动简短看500字": the bot sees the last 20 messages of the conversation; a longer message is cut to its first 500 characters.
  - "如果他是私聊他每个人都会有独立的 memory… 如果是群聊也是 会有群的memory": each private-chat user and each group has its own memory file, used only there; public has none.
  - "admin 可以用全部功能tools / user 只能 用查找网络资料 和 聊天需要的功能…看图还是可以的": the bot may search the web, read pages and view images of its own conversation, and nothing about the server, accounts or other chats. The administrator agent has those plus its read-only tools.
  - "我批准的网站才能用…第一次会去google 然后我就 approve 之后就能直接进了…admin 可以有批准和不准的 list 每次 request 都会经过这个检查 如果不在列表就添加 默认 不行" (replaces earlier designs with a separate process, a container and per-request approval): every outgoing web request of either agent, each redirect and the search service included, is checked against the administrator's site list. An unlisted host is refused without sending anything and appears as waiting; the agent says it needs approval; once approved, later requests go through. Exact host names; approved, denied and waiting lists with approve, deny, move and remove; a count in the navigation; kept across restarts; changes audited. Viewing chat images is not web access.
- **Design defaults chosen in implementation (change any of them):**
  - The last 20 messages include the triggering one.
  - Memory: written by the server without extra model calls, shortened exchanges addressed to the bot only, 8 KB each, oldest dropped, deleted with the account or group and past message retention, not in backups.
  - Search provider: Tavily (needs your free key). Images use `nvidia/nemotron-3.5-super-vl-120b-a12b` for image questions only.
  - With the private chat switch on, that question has no web tools at all.
  - The bot reads only addresses found by its search or written in the message that called it. At most 50 sites wait at once, 10 per requester; the oldest gives way. A question refused for a site is not replayed: ask again after approving.
  - The account `agent` never expires and is not listed with accounts. If a real account already has the name, the bot stays off and the admin page says so.
  - Leak paths closed after a design review: nothing in the bot's messages is embedded automatically; a question with the private chat switch on has no web tools and its answer is not passed on; the administrator can see the size of and clear each bot memory.
  - "个人可以查询/memory or /memory 删除某一段": users list (`/memory`) and delete (`/memory delete 3`, `删除`, ranges) their own memory; removed exchanges also leave later context; no model call; no reset command (the owner said "不要reset"). Our default: in a group any member does the same with `@agent`. The admin's size-and-clear list stays as a small extra.
  - "memory_admin_spi": the administrator agent keeps `memory_admin_spi.md` in the data area, with the same `/memory` view and delete, without a model call; only it uses the file; nothing from a private-switch question is written.
  - "满了compact 就行": a full memory file has its older entries summarised by the model (no tools, lowest priority), recent ones kept; the summary is numbered and deletable, and expires with its oldest source; without a model, on failure or at the limit the oldest are dropped.
- **Implemented:** the behavior and additions above, except as noted here. Not added: shell, file-writing or any tool that changes the server or data.
- **Checked:** server tests with a fake model and fake search, frontend lint of the changed code, UI tests and production build (results in the session report).
- **Not verified:** any real NIM, Tavily or vision call (no key); tool calling on NIM; the admin page and chat notice were not reviewed by you.
- **To verify:** follow [deploy/vm: Agents](deploy/vm/README.md#agents). Then in Admin > Agent check the reminders, ask "who has <user> contacted?", ask for their messages with the switch off (it must not have them) and on (a record appears). In chat, message `agent` privately, `@agent` in public and in a group you added it to, send it a picture and ask it to search for something: the first try is refused and the site appears in Admin > Agent; approve it (the search service `api.tavily.com` first) and ask again, and deny one.
- **Workboard:** no card; card tools were not available.
- **Commit / release:** `8b817fc`, `41797db`, `289c144` on branch `agent`; pushed 2026-12-31 as [pull request #5](https://github.com/spirtexc/chat/pull/5) into `chat-admin`, not merged, deployed or released.

### Admin page name

Status: **Needs your verification**

- Request: "admin 叫 spichat admin".
- Behavior: on `/admin` the tab title is `spichat admin`, and the sign-in label and sidebar name say the same; other pages stay `spichat`.
- Commit `9f629eb`, deployed to the public server 2026-12-31. To verify: open the admin page and check the tab, sign-in screen and sidebar.

### Browser tab name and icon

Status: **Needs your verification**

- Request: screenshot of the tab; "改图标 chat ui 改成 spichat".
- Behavior: the tab title is `spichat` and the icon is an indigo S-shaped chat bubble on a dark rounded square (the second of six drafts, chosen by the user; redrawn as SVG).
- Commits `02f2424`, `f995ebe`; deployed to the public server 2026-12-31. To verify: reload the site and look at the tab.

### Message box cut off and top bar lost on phones

Status: **Needs your verification**

- Request: phone screenshots; "第一次打开网页时 chatbox 被 link 盖住一半" (the message box is half covered when the page first opens).
- Behavior: on first load the message box is fully visible, and the top bar stays on screen after the keyboard opens and closes.
- Cause: the chat window took the full height under the top bar, so the page was one top bar taller than the screen.
- Deployed to the public server 2026-12-30 (web files rebuilt, no restart; the served page and assets answer 200). To verify: open the site on the phone, check the whole message box shows, then open and close the keyboard.

### SFTP on the public server, backups by the admin rule

Status: **Needs your verification**

- SFTP over the private network only, on port 2022.
- One backup copy on the server and one on the Pi, following Admin > Storage & maintenance.

To verify: sign in with an approved account and upload a file; in Storage & maintenance choose the destination and count, then check that a backup appears.

### Move the chat to a public server

- **Status:** Needs your verification.
- **Request:** Move the chat to the owner's cloud VM and open 443; put every backup on the Pi; log all incoming connections, separately for 22, 80 and 443.
- **Behavior:** The site is served over HTTPS; port 80 only redirects. `/admin`, `/api/admin` and `/internal` answer `404` publicly. Accounts, messages and files moved with the site. SFTP did not move.
- **Implementation:** [deploy/vm](deploy/vm/README.md).
- **Verification (2026-12-30):** HTTPS, the blocked paths, the closed backend port, matching checksums after the move, one certificate renewal dry run and one backup pull were checked. Not tried in a browser; restoring a backup and a server reboot have not been tried.
- **To verify:** sign in on the public address, send a message and a file, and open the private admin address.

### Fix the sign-in bypass after a rollback

- **Status:** Needs your verification.
- **Request:** "修复并部署" (fix and deploy the high-severity authentication bypass).
- **Behavior:** Only the exact token a sign-in returned opens a session, also after a failed or rolled-back request. Files with Chinese or other non-Latin-1 names download with their names. Malformed inputs are refused instead of causing a server error.
- **Acceptance criteria:**
  - After a forced rollback, built-in property names get `401` on administrator and user routes and are refused by Socket.IO.
  - A socket token that is not a string is refused, before and after logout, without a server error.
  - A Chinese-named file downloads with the same bytes and its name.
- **Details:** [Security status](docs/SECURITY.md#fixed-sign-in-bypass-after-a-rolled-back-transaction).
- **Implementation:** `587d1eb`.
- **Verification (2026-12-30):** On a temporary copy on the Pi, all 25 server test files (133 tests, including real SFTPGo) passed, and the 5 new tests failed on `90faa09`. The UI is unchanged; its tests and build were not run, and no browser check was made.
- **Activation:** Live on the Pi since 2026-12-30; on the live site, built-in property names sent as administrator tokens get `401`.
- **To verify after deployment:** sign in again, open `/admin`, and download a file with a Chinese name.

### Saved messages: send to yourself

- **Status:** Needs your verification.
- **Request:** A user may message themself, as a "saved messages / favourites" chat for notes and files; failed sends should say why.
- **Behavior:** A private chat with yourself is labelled **Saved messages / 收藏** in the three interface languages. Text and files are sent without a message request or pending limit and only you can read them. A refused send shows its reason under the bubble, and a refused file shows its name.
- **Acceptance criteria:**
  - Each message is delivered once to each of your open tabs; history holds only your own notes and survives reload, restart, username change, account restore and backup restore.
  - The chat is listed under Private after the first message and never under Message requests.
  - File access, expiry, instant upload and rate limits apply as usual; access between different users is unchanged.
- **Implementation:** `5483aab`. Contract: [API](docs/API.md#saved-messages).
- **Verification (2026-12-29):** On a temporary copy on the Pi, every server test file (including real SFTPGo), the UI tests and the UI build passed. Not tried in a browser.
- **Activation:** Live on the Pi since 2026-12-30.
- **To verify:** press **+** under Private, enter your own username, send text and a file from two tabs, reload, and switch the interface language.

### Instant upload of files the server already has

- **Status:** Needs your verification.
- **Request:** "使用 全站有就秒传" (site-wide instant upload when the server already has the file), then "好，做吧".
- **Behavior:** Sending a file that any account already uploaded, and that is still live, skips the transfer. Each send is its own file with its own name, uploader and seven days; identical content is stored once.
- **Acceptance criteria:**
  - A skip needs the same SHA-256 and size as a file that is neither expired nor missing, plus proof of holding the whole file: SHA-256 of a random, single-use, short-lived server nonce followed by the file. A hash or file ID alone never gives access, and the old file's owner or readers prove it too.
  - A refused, expired or failed proof falls back to an ordinary upload without losing the send. Upload quotas still apply and proofs are rate limited.
  - An ordinary upload of stored content is also kept once. Bytes are removed only after every record using them has expired.
  - Accepted by the owner: someone holding a file can tell that the server already has it.
- **Implementation:** `434e208`. Contract: [API](docs/API.md#instant-upload); limits and risks: [Security](docs/SECURITY.md#instant-upload); storage and rollback: [Architecture](docs/ARCHITECTURE.md#shared-file-content).
- **Defaults chosen by the agent (change if wrong):** nonce lifetime 2 minutes; 30 proofs per account per 10 minutes, after which files upload normally; after expiry one admin-only archive copy is kept per content and the copy in `uploads/` is deleted, including originals of files that expired before this change; files already stored twice are not merged.
- **Verification (2026-12-29):** On the Pi at `434e208`, every server test file (including real SFTPGo), the UI tests, the UI build and an upgrade/rollback run passed. Not tried in a browser.
- **Activation:** Live on the Pi since 2026-12-29.
- **To verify:** send one file from two accounts: the second send should finish at once, and both should download under their own names.

### SFTP access on request

- **Status:** Needs your verification (deployed 2026-12-29; SFTP not activated; independent re-review says do not activate yet, see [SFTP](docs/SFTP.md#re-review-before-activation-2026-12-29)).
- **Request:** "和我request 要sftp才会开给他 我后台approve 看给多少gb" (SFTP is opened only for users who ask; the administrator approves and chooses the size).
- **Behavior / acceptance criteria:** No account has SFTP until the administrator approves it, including existing accounts. A user requests it from the profile panel and sees pending, approved (with size) or declined. In Admin, the administrator sees pending requests, approves with a size in GB (default 5) or declines, can change the size later, and can turn access off. Unapproved accounts cannot sign in over SFTP and get no personal folder. Once approved, the profile panel shows the total size, used space and remaining space (total minus used, never below 0); when usage cannot be measured it shows the total and says used and remaining are unavailable, never zero.
- **Defaults chosen by the agent (change if wrong):** turning access off keeps the files and ends open connections, and approving again brings the same folder back; account deletion and expiry still delete the files; a declined user can ask again; the administrator can approve without a request; restoring a deleted account keeps its approval with an empty folder; restoring a website backup brings back the approvals saved in it; used space is 0 for a folder that was never created.
- **Implementation:** `d84c997`, test fix `8091c25`. Behavior and rollback notes: [SFTP](docs/SFTP.md#access-on-request).
- **Verification:** All server test files (including real SFTPGo), UI tests and the UI build passed on the Pi; see [what ran](docs/SFTP_VERIFICATION.md#access-on-request-2026-12-29). Not yet viewed in a browser.

### Store files by hash

- **Status:** Questions
- **Request:** "我想文件 用哈希值 存文件" (store files by their hash).
- **Current behavior:** Chat uploads are saved as `uploads/<fileId><extension>` of the first upload of that content. The SHA-256 is recorded and checked on completion, and identical content is stored once and shared by later records (`434e208`, see [Instant upload](#instant-upload-of-files-the-server-already-has)). Files are not renamed to their hash. SFTP files are stored under the names the user gives them.
- **ClamAV scanning is still not wired in:** neither ordinary nor instant uploads are scanned.
- **Questions:**
  1. Which files: chat uploads, SFTP files, or both?
  2. What is it for: saving space (identical content stored once), file names on disk that reveal nothing, or checking that files are not damaged?
- **Owner answer (2026-12-29):** "防毒" (protect against viruses). Hash file names alone do not do this; uploads need scanning.
- **Owner decision (2026-12-29):** use ClamAV. Installed on the Pi (1.4.6, `clamav-daemon`, limits in `/etc/clamav/clamd.conf`, original in `clamd.conf.orig`); harmless EICAR samples were detected. Uploads are **not** scanned yet. The daemon uses about 1 GB and is stopped for now after the Pi stopped responding while it ran alongside tests; it is still enabled at boot.
- **Earlier question (answered):** ClamAV scanning on the Pi (needs `sudo` install and about 1 GB or more of memory; 1.9 GiB was available), or a lighter check of each SHA-256 against a list of known malware (catches only exact known files).

### SFTP security fixes

- **Status:** Needs your verification (SFTP is not activated).
- **Request:** Fix the findings of the SFTP security review.
- **Implementation:** `ce3b2b1`, `950a81e`, `528ce32`, `3009a7d`.
- **Still needed before activation:** the real SFTPGo protocol test, an independent re-review and an owner check. Remaining limits are in [SFTP](docs/SFTP.md).

### Edit profile panel

- **Status:** Needs your verification
- **Request:** Clicking your own name opens a panel to edit your profile: interface language, delete account (warn, type your name), invite, display nickname, avatar image, change password, change username.
- **Behavior / acceptance criteria:** As in [Product](docs/PRODUCT.md#profile-panel). The name/avatar block at the top left of the chat area opens the panel.
- **Defaults chosen by the agent (change if wrong):** userId stays the identity across renames; usernames keep registration rules and, for renaming, must be unused (ignoring case) by active and restorable archived accounts and the administrator; renaming and password change need the current password and are rate limited; a password change signs out other sessions; nicknames are 1–32 characters, clearable, without control/bidi characters or `@`/`#`, always shown with the username; avatars are PNG/JPEG/GIF/WebP up to 512 KiB and are deleted with the account. There was no language switch before; English, Traditional and Simplified Chinese were added for the chat and sign-in pages only.
- **Implementation:** `dca7d08` (server), `d0a6d73` (UI), `0e294f3` (SFTP long-name fix found in review), `ed2f4fb`; local branch `chat-admin`.
- **Follow-up (owner, 2026-12-29):** Avatars over 512 KB are compressed automatically instead of rejected. Acceptance: any accepted image ends up within the limit; GIF animation is kept where the browser allows, otherwise the first frame is saved and the user is told. Status of this follow-up: **Needs your verification** (try a large photo and a large animated GIF after the UI is rebuilt).
- **Verification (2026-12-29):** On the Pi at `ed2f4fb`, all server test files passed one at a time (90 tests; the real-SFTPGo test skipped, no binary) and 23 UI tests passed; the UI built. A rollback run started the previous server (`9c0aace`) on data written by this one. In a desktop browser with mocked API responses: panel contents, nickname, avatar resize/upload, language switch, rename with wrong and right password, password form, delete confirmation, Invite, and a 375px layout. Not checked: the panel against the real server in a browser, real phones, or real SFTPGo after a rename.
- **Activation:** Live on the Pi since 2026-12-29.

### SFTP large uploads

- **Status:** Needs your verification (SFTP is not activated on the Pi).
- **Request:** Fix the disconnect on SFTP uploads over about 1 MB.
- **Acceptance criteria:** Large and pipelined transfers complete byte-identical, with per-request admission unchanged and bounded memory.
- **Implementation:** `9f95b3f`, `fac114a`.
- **Not verified:** a real SFTPGo backend, FileZilla/WinSCP, transfers over the Tailnet. Remaining limits are listed in [SFTP](docs/SFTP.md).

### Invitation code card

- **Status:** Needs your verification
- **Request:** "when click invite popup a card user will see the status then i can copy"
- **Behavior / acceptance criteria:** Invite opens an in-page card, not a browser alert, with the full code, Copy with visible feedback and manual-copy fallback, unused/used/expired status kept current, expiry time and Close/Escape. Outstanding codes can be seen again through Invite; administrators can open any inventory code with **Show**. No new code storage or server exposure.
- **Implementation:** `1d03fa3`; `c9dbadd` hides the no-slots message when codes are listed (owner report). Local branch `chat-admin`.
- **Verification (2026-12-29):** UI tests (19) and `authorization.test.js` (7) passed on the Pi and the UI built there. In a desktop browser with mocked API responses: card from Invite, two codes plus the no-slots message, copy success (stubbed clipboard) and failure fallback, used and expired status updates, Escape, and administrator Show with a status change. Not checked: phones, a real system clipboard, or the card against the real server in a browser.
- **Activation:** Live on the Pi since 2026-12-29.

### Stream uploaded video and audio; show link-only messages as media

- **Status:** Needs your verification
- **Request:** Videos should play while downloading. A message containing only a YouTube/GIF link should show just the video or image.
- **Behavior / acceptance criteria:** Uploaded video/audio plays before the download ends and can seek, without the session token in any URL; DM visibility, logout, expiry and account deletion still apply to each request. A single embeddable link with no other text shows only the embed plus **Open original**, falling back to the link if loading fails.
- **Implementation:** `a71c298`, local branch `chat-admin`.
- **Verification (2026-12-29):** All server test files (run one at a time; one SFTP test skipped) and UI tests passed on the Pi, and the UI built there. In a desktop browser with a mocked ticket and local Range server: playback with 16 s of 120 s buffered, seek, recovery with a new ticket after a forced player error, and link-only image/YouTube/broken-link messages. Not checked: phones (including iOS Safari) and the player against the real server in a browser.
- **Activation:** Live on the Pi since 2026-12-29.

### Built UI and start on boot

- **Status:** Needs your verification (live on the Pi since 2026-12-28; an actual reboot not yet tested).
- **Request (owner):** Replace the Vite development server on the Pi with built files and start the chat at boot.
- **Acceptance criteria:** One backend process serves the site and `/admin` on the existing Tailscale URL; no Vite process; it returns after a reboot without anyone logging in; the development workflow still works.
- **How to verify:** Open the Tailscale URL and `/admin`, send a message, then reboot the Pi and open it again.
- **Commit:** `70e9912`.
- **Checked (2026-12-28, temporary worktree on the Pi):** UI build and 17/17 UI tests; all server test files pass one at a time (one SFTP test skipped); launcher start, restart after `kill -9`, single instance, `--stop`, and crontab editing against a stub. Not checked: an actual reboot.
- **Checked after cutover:** Tailscale URL `/` and `/admin` 200, `/api/chats` 401, `/internal` 404, login page renders in Chrome, server restarts after `kill -9`, crontab `@reboot` entry installed, port 5173 closed.

### Separate rate limits per user

- **Status:** Needs your verification (server tests passed on the Pi 2026-12-28; owner check of the deployed behaviour pending).
- **Problem:** Behind Tailscale Serve and Vite, all users shared one request and login limit.
- **Acceptance criteria:** One client's failed sign-ins do not block others; forged forwarded addresses give no new budget to remote users; signed-in users have their own request budget; brute force stays bounded per account.
- **How to verify:** `node --test rate-limit.test.js rate-limit-server.test.js security.test.js` in `chat-server/`; after restart, fail sign-in repeatedly on one device and sign in from another.
- **Commit:** `6bceb7e`.

### Chat scrolling and multiple GIFs

- **Status:** Needs your verification (implemented locally; not pushed or deployed).
- **Reports (owner):** Scrolling up to read history jumps back to the last message; with 2–3 GIFs only the first shows.
- **Acceptance criteria:** Opening or switching a chat shows the latest message. While reading older messages the position stays put through background refreshes, new messages and loading media; your own send goes to the bottom. Every posted link is its own link and embed, including links pasted with no separator and repeats; URLs inside another URL (`?url=https://...`) stay one link.
- **How to verify:** Scroll up in a long chat and wait; paste two Giphy links one after the other and send.
- **Commits:** `ae55cf1` (scrolling), `fcd3b28` (links).

### Play images, video, audio and YouTube links inside chat

- **Status:** Needs your verification (implemented locally; not pushed or deployed).
- **Request (owner):** Linked GIFs/WebP, YouTube links and uploaded files such as `intro_edited.mp4` "should be playable directly".
- **Behavior / acceptance criteria:** Direct `http`/`https` image, mp4/webm and audio links show inline; YouTube watch, `youtu.be` and Shorts links show a `youtube-nocookie.com` player without autoplay. The original link and surrounding text stay; other links are ordinary links. Uploaded images show when scrolled near; uploaded video/audio load and play after pressing Play; Download remains. Uploaded SVG/HTML are never shown inline. File authorization is unchanged. Same behavior in private, group and public chats, for own and received messages, including narrow screens.
- **How to verify:** Send the four examples from your screenshot (Giphy WebP, Giphy GIF, YouTube link, MP4 upload), from both sides, on desktop and phone. Uploaded files older than seven days have expired and will not play.
- **Commit:** `9ab64e1`.

### Per-user SFTP using chat website accounts

- **Status:** In progress (owning-lane activity/expiry repair implemented and checked; independent re-review of the new SSH/SFTP gateway remains required before owner verification or activation).
- **Confirmed behavior:** Real SFTP using chat username/password; automatic private ID-based homes, no SSH shell. Default 5 GB (5,000,000,000 bytes), administrator can adjust each account and view actual used bytes, creation time and effective inactivity expiry. Admin can mark individual accounts **Never expires** (not a login lock). Successful website and SFTP login/activity extend the same inactivity deadline.
- **Expiry / backup:** Expired accounts lose access and personal files are purged without retention. Personal bytes never enter website backup/restore. Restoring website accounts/snapshots must not resurrect deleted personal bytes.
- **Acceptance criteria:** Maintained SFTPGo integration with authoritative website credential checks; password auth only, isolated homes, no symlink creation, FTP/WebDAV/shell disabled; positive per-user quotas and truthful unavailable/stale usage; administrator authorization and validation for changes; effective deadline enforced for existing connections, no revival by post-deadline activity; fail closed on backend/control outage, surface purge errors and bounded scheduling latency honestly. Persistent personal-space revocation outside website snapshots prevents rollback resurrecting spaces. Isolated protocol/auth/traversal/quota/expiry/pinned/failure/backup checks plus frontend build/lint.
- **Scope / operational semantics:** Local source and disposable loopback verification only; no permanent install, existing listener/account/data mutation, restart, push/release or public exposure. Explicit supervisor owns SFTPGo and kills it on heartbeat/control failure. Default listener loopback; optional explicit Tailnet IP only. Physical purge happens on first supervisor deadline sweep (target <= 1 second while healthy); permission/disk errors remain visible and retry without re-enabling access. Busy website storage fails SFTP closed instead of silently skipping expiry enforcement.
- **Preflight:** Official SFTPGo external-auth hook and REST connection/user APIs; Community v2.7.6, AGPL-3.0-only. External auth alone cannot disconnect existing sessions, so a managed supervisor/control lease is required. Maintained ssh2 transport now mediates bounded raw SFTP requests because stock hooks miss stat/list; filesystem/quota handling remains SFTPGo, not a custom filesystem or paid service.

- **Verification:** Real SFTPGo 2.7.6 ARM64 protocol + registry/backup tests 5/5 pass; serial backend 55 actual passes plus two executing failing authorization TODOs; frontend build/scoped lint and synthetic Chromium quota/pin/usage/unavailable/mobile checks pass. Linux kernel parent-death containment verified by actual supervisor SIGKILL. [Evidence and limitations](docs/SFTP_VERIFICATION.md). No live installation/restart, public listener, push or release.
- **Guardian repair:** `9e0313b`; separately scheduled monotonic lease guardian closes established access despite Node SIGSTOP plus backend outage. Real protocol/registry/backup checks 5/5 and adapted independent suspension repro pass. The later protocol admission repair below addresses activity loss; independent re-review remains pending.
- **Activity repair:** `100c1df`; 44/44 focused tests pass (zero skips/failures/TODOs). Pinned maintained ssh2 gateway mediates SFTPGo requests; bounded begin/finish admissions arbitrate with lifecycle expiry, durable success precedes client acknowledgement, and cached deadlines never authorize purge. Real regressions preserve acknowledged bytes after stat at old deadline minus 200 ms plus disconnect, with/without a 900-ms supervisor pause; eventual true inactivity still purges. Independent re-review pending; no live activation.
- **Implementation:** `ac0b689` (local source), exact committed extraction 29/29 focused protocol/backup/storage checks and frontend build/scoped lint pass with installed dependency reuse. Operator must select dedicated unprivileged identity/restart setup and review the documented expiry-outage behavior.

### Backup location preview and configurable archive filename

- **Status:** Needs your verification (local implementation; independent review and isolated browser acceptance complete; owner verification/live activation pending).
- **Confirmed behavior / acceptance criteria:** Resolve populated `./data/backups/` against the project root, not process cwd; `./backups/` changes future storage to the project `backups/` folder. Show absolute-location preview as input changes. Preserve legacy destinations and backups without moving/deleting data. Real ZIP archives use fixed `.zip.bak`; configurable numeric UTC tokens `yyyy`, `yy`, `MM`, `dd`, `HH`, `mm`, `ss` and safe literal prefixes. Default `dd-MM-yyyy_HH-mm-ss` produces `20-10-2026_14-30-00.zip.bak`; blank uses default, omitted components remain omitted. Do not overwrite collisions. Keep coherent verified databases+files, bounded safe extraction, durable publication/retention and legacy directory restore. Report revision-conflict guidance only on HTTP 409.
- **User clarification:** The repeated old absolute destination was a typo; follow the edited relative location. IBM-style datetime formats are the reference, not a requirement to support all IBM patterns. [IBM numeric token reference](https://www.ibm.com/docs/en/app-connect/11.0.0?topic=function-formatting-parsing-datetimes-as-strings).
- **Scope:** Local source/tests/docs only; no live restart or settings mutation, push or deployment.
- **Commit:** `48a2f3d`, mobile wrapping/review `2f9efeb`; exact committed extraction also passes 29/29 focused tests, frontend build and component lint (installed dependencies reused, not a fresh install). Not released or activated.
- **Verification:** Final focused backend tests 29/29, frontend build and component lint pass; full suite 50 actual passes plus two pre-existing failing authorization TODOs. [Evidence and explicit limits](docs/BACKUP_ARCHIVE_VERIFICATION.md). Independent 29/29 exact-source tests and Chromium default/custom/blank/omitted previews, disposable save/reload, validation/conflict and 320/390px layouts pass. Review-discovered long-name/path overflow is fixed and rechecked with accepted 96/128-character inputs. Owner verification and live activation remain; no live service/settings changes.

### Repair launcher Tailnet origin configuration

- **Status:** Needs your verification
- **Behavior / acceptance criteria:** Windows/Linux launchers accept explicit `--env-file` paths (including spaces), use Node native parsing and validate runtime configuration before either service starts. Local-only defaults remain; Tailnet requires an exact configured origin. Never stop existing listeners, rewrite origins, or expose the backend.
- **Diagnosis:** The current launcher-started backend omitted `CORS_ORIGINS`, so Tailnet API requests are rejected while loopback reaches authentication. Current process holds both SQLite databases; historical memory-only status is not evidence for this new process.
- **Verification:** Bash/Node syntax plus seven isolated argument/env/config/owned-process checks pass. Windows execution remains unverified. Fix staged locally; live activation is coordinated separately and requires session re-login after restart. No live process changes by implementation lane.

### 可執行伺服器啟動檔（Windows .bat／Linux .sh）

- **Status:** Needs your verification
- **User clarification:** 要類似 Windows `.bat` 的啟動檔，不只是說明文件。
- **Commit / release:** `f720e65`；本機實作，未推送／部署／發布。
- **Behavior / acceptance criteria:** `docs/run.bat` 開啟前後端命令視窗，Linux `docs/run.sh` 一併啟動前後端並管理本次子程序。相對啟動檔定位專案；檢查 Node/npm／依賴／預設埠號，錯誤清楚顯示且不終止既有服務、不自動安裝、不改配置。保留舊記憶體資料切換限制與 RUN.md 說明。
- **Scope:** 使用既有 npm scripts 與 Node/Bash/Windows cmd，不加套件。不啟動或重啟現有服務。
- **Verification:** Bash／Node 語法與隔離 stub 路徑驗證；Windows 實機未驗證（此主機無 cmd.exe）。未安裝依賴、未啟動真服務、未推送／部署／發布。請確認啟動檔使用方式；先前文件提交 `75afc89`。


### Invitation row copy, unusable filter and column sorting

- **Status:** In progress
- **Board:** `f1038a75-4ed1-4918-8343-6d94f3441509` on `chat-website-readiness`.
- **Behavior / acceptance criteria:** Clicking a masked token copies the full original invitation code, including older rows retained in the current process. Keep full values out of the table/list response and fetch on demand under existing admin authentication, with explicit copy success/failure feedback. Rename the default-off toggle to Show unusable codes; default list contains active codes only, enabling it also shows expired/redeemed/revoked entries. Every invitation table header toggles ascending/descending sorting for its field, with correct numeric timestamps and visible/accessibility sort direction. Preserve generation/batch copying and five-second feedback behavior.
- **Scope / runtime boundary:** Existing React/CSS; no library needed. Historical full-code copy needs a new authenticated backend route. Do not restart/reset the live memory-only service without owner authorization for the current data loss; stage and verify first. No new durable storage.
- **Verification:** Pending implementation and isolated checks.


### Clear stale user login after backend restart

- **Status:** Needs your verification
- **Board:** `5c271963-7894-45da-b2ea-f26a5470e9c9` on `chat-website-readiness`.
- **Behavior / acceptance criteria:** Validate saved user sessions with the backend before showing chat. Protected API 401 or socket authentication rejection clears the matching browser session and cached chat state, returning to Login. Expired/malformed saved sessions cannot enter chat. Network failures and non-auth errors do not erase a valid saved token; initial verification offers Retry. Delayed responses from an old session must not affect a newer login. Normal short disconnections must not force logout.
- **Scope:** Frontend correction using existing authenticated APIs; no new authentication policy, backend restart or live data reset.
- **Commit / release:** `c28fb80` (local implementation). Existing Vite preview serves the corrected frontend; owner UI verification pending, no push/public deployment.
- **Verification:** Six frontend unit tests pass, including matching-token 401 invalidation, stale response isolation, non-auth/network preservation, malformed session cleanup and account-event cleanup. Eight isolated Chromium scenarios passed with a disposable backend/Vite: valid restore, transient outage, real backend restart via HTTP and Socket rejection, stale reload without chat-shell flash, startup network/403/404/500 Retry, local TTL, malformed cache and cross-tab clearing. Component/service lint and production build passed. A separate browser against the real Tailnet URL with a synthetic obsolete token also returned Login, removed storage and never rendered the chat shell. No real login/live backend restart/account mutation, push or public deployment.


### Invitation inventory and transient administrator feedback

- **Status:** Needs your verification
- **Board:** `398bc7f0-ca8d-4c53-8928-c3416a739d0f` on `chat-website-readiness`.
- **Behavior / acceptance criteria:** Success messages disappear after five seconds and never carry into another section, including delayed responses. Registration invitations lists generated time, generator, only the first/last three token characters, expiry time, and active/expired/redeemed status. Expired items are hidden by default behind an opt-in checkbox; redeemed items remain identifiable after original expiry. Existing generation/copy and single-use/quota behavior remain intact. Inventory is admin-only and never returns full historical tokens. Account deletion marks outstanding invites revoked.
- **Data boundary:** History covers codes generated during the current backend process; browser reload/re-login can reload it. No durable storage or reconstruction of already discarded history. New full codes remain copyable only in the generating browser session.
- **Verification:** Component ESLint, frontend production build and six lifecycle integration tests passed. Isolated Chromium checks passed for metadata/masks/status, default filter/toggle, five-second notice lifetime, batch preservation, navigation/late-result isolation, inventory failure/retry and 320/390px overflow. No live invitation/account mutations. Serial full backend suite: 21 pass, 0 non-TODO failures, 2 pre-existing executing failing authorization TODOs.
- **Commit / release:** `2534274` (local implementation); no push, release or live backend restart.
- **Preview activation:** Owner approved the memory-only data reset. Restarted the private preview backend with the existing explicit-origin environment (PID 259936, Gateway process `quiet-glade`); no ingress/config changes. Health and Tailnet `/admin` returned 200; unauthenticated inventory returned 401 with the exact allowed Tailnet origin; untrusted origin returned 403. New backend code is running; real administrator sign-in/inventory interaction remains for owner verification. Prior runtime accounts/sessions/invites were cleared by the approved restart. No push or public deployment.

### Repair Tailnet administrator preview origin rejection

- **Status:** Needs your verification
- **Behavior / acceptance criteria:** Existing Tailnet admin URL must reach authenticated APIs without `Origin not allowed`; retain exact-origin restrictions, loopback listeners and admin authentication.
- **Outcome:** Started stopped preview services with explicit private origin configuration; documented reproducible restart command. HTTPS page 200, unauthenticated API 401 with correct CORS origin, untrusted origin 403. No Tailscale mapping changes, push or public deployment. Real admin login awaits owner verification.

### Login and account-expiry realtime events

- **Status:** Done (requested local-only implementation)
- **Scope:** Workboard card `9160bc37-1f9e-4b37-afa7-86bbc8ef4d69`; local-only implementation, no publish/deploy.
- **Behavior summary:** Account-scoped lifecycle notifications, not global online presence. Successful ordinary login notifies already-connected sockets for that user; account deactivation (inactivity or manual deletion) notifies that user's sockets before disconnect. Token expiry/logout remain separate and do not report account deletion.
- **Acceptance criteria:** Minimal documented payloads contain no credentials; failed/admin logins, socket reconnects, logout and session expiry do not emit login/account-expiry notifications. Account notification is emitted once even if disk archival retries. Client refreshes account lists on login and clears the matching expired account's local session/chat state and socket. Other accounts are unaffected. Integration tests, client subscription tests and build pass; existing unrelated changes preserved.
- **Verification:** Serial backend suite: 20 pass, 0 non-TODO failures, 2 existing executing failing authorization TODOs. New isolated realtime integration tests: 4 pass; client identity/subscription cleanup tests: 2 pass. Frontend production build and `npx eslint src/App.jsx src/services/accountEvents.js` pass; backend syntax and task-path whitespace checks pass. Whole-tree whitespace check still reports pre-existing CRLF/trailing-whitespace changes; unrelated files were preserved. Real-browser account-event interaction was not verified.
- **Commit / release:** `43cc0c4` (local implementation). No push, deploy, live restart or release.

### Admin interface navigation and data presentation

- **Status:** Needs your verification
- **Your answers:** Owner approved the proposed left navigation / right workspace layout, with website conversation records and OpenClaw agent chat as separate sections.
- **Behavior summary:** Reorganize the existing administrator console only; preserve authentication and existing invitation, archived-account restoration and bundle-download behavior. Use existing React/CSS without adding a dashboard library. Provide overview links, searchable archived-account and archive lists, responsive navigation, loading/error/empty states and explicit unavailable states for unconnected features.
- **Acceptance criteria:** Overview counts describe only fetched archived accounts/bundles, not all users or a complete backup. Existing actions remain functional with busy/feedback states. Conversation records and Agent workspace have separate clearly marked not-yet-connected pages; no simulated messages, Gateway connection or expanded data visibility. Mobile can scroll and use navigation. Build and component lint pass. No push/deploy or backend restart.
- **Scope boundary:** The material permission and session-continuation questions in the two independent requests below remain pending; this approval is for presentation, not those backend behaviors.
- **Verification:** Production build and component-scoped ESLint passed. Disposable Chromium API-fixture checks covered navigation, separate unavailable tools, account search/details and restore success/409, archive filters/details/null manifests/download success/error, invite duplicate prevention/error recovery, refresh failure/retry, and logout expiry/network/5xx behavior. Desktop and 390px/320px mobile layouts were visually inspected with no page-wide horizontal overflow or uncaught browser errors. Fixtures intercepted all API calls; no real admin credentials or live account/archive mutations were used. Local and Tailnet `/admin` returned 200; unauthenticated real admin API returned 401. Real administrator login/actions remain for owner verification. Temporary QA artifacts: `/tmp/chat-admin-ui-qa/`.
- **Commit / release:** `e3fda7b` (local interface implementation); not pushed, deployed or released. Owner verification pending.

### Deployment hardening and operational readiness

- **Status:** Blocked
- **Scope:** Workboard card `691c1877-ea71-4860-ba89-756aa4caf370`; local-only hardening, no deployment or public exposure.
- **Behavior / acceptance criteria:** Remove machine-specific default origins; validate loopback listener/configuration; keep credentials external; provide non-sensitive health and bounded monitoring checks; remove identifying/debug error logs; document HTTPS/WSS ingress, alerting, incident response, and honest backup/recovery limits. Preserve unrelated working-tree changes. No data-retention/session-policy decisions are inferred.
- **Dependencies:** Complete backup/restore remains dependent on the pending durable-storage decisions; cookie/CSRF migration has its own pending owner questions.
- **Progress / blocker:** Independent local hardening is implemented and verified: 16 backend passes plus the 2 existing failing TODO security reproductions. [Runbook and evidence](docs/DEPLOYMENT_READINESS.md). Full readiness requires the pending storage retention/session decisions and durable backup/restore implementation, browser/session decision, and separately authorized live ingress/monitoring setup/validation. No running service or Tailnet configuration changed.
- **Commit / release:** `0a70b8e` (local hardening only); no push, deployment, or release.


<!-- Copy the template below for each new idea. Keep agent questions and your answers in this same entry. -->

### Admin: inspect website conversation records

- **Status:** Questions
- **Idea:** Provide a separate admin-page feature for viewing website users' conversation records. This is not the OpenClaw agent chat feature.
- **Questions:**
  - May administrators inspect all public, group and private conversations, including attachments, or a narrower scope?
- **Your answers:**
  - Both website conversation-record inspection and OpenClaw agent chat are wanted, as two distinct admin-page functions.
- **Behavior summary / acceptance criteria:** Separate admin-only conversation-record interface; ordinary user accounts must not gain access. Exact conversation/attachment visibility remains unconfirmed. Do not assume permission to expose every private conversation.
- **Progress / blocker:** Waiting for conversation visibility scope; implementation has not started.
- **Commit:** Not committed.
- **Release:** Not released.

### Admin: converse with OpenClaw agents

- **Status:** Idea (superseded 2026-12-31 by [Agent features](#agent-features); its open question no longer applies)
- **Idea:** Provide an independent admin-page feature for conversing with OpenClaw agents; do not mix its sessions or messages with website users' chats.
- **Questions:**
  - Should administrators be able to continue existing OpenClaw conversations as well as start new ones, or only start new conversations?
- **Your answers:**
  - Both this feature and website conversation-record inspection are wanted, as separate admin-page functions.
- **Behavior summary / acceptance criteria:** Separate administrator-only OpenClaw chat interface, distinct from website conversation records. Existing-session access and continuation scope remain unconfirmed. Preserve the existing local/Tailscale-only admin boundary; do not expose Gateway credentials to ordinary users.
- **Progress / blocker:** Waiting for session continuation scope; implementation has not started.
- **Commit:** Not committed.
- **Release:** Not released.

### Invitation, DM, account, file, and archive lifecycle

- **Status:** Needs your verification
- **Idea:** Add invite-only account creation, DM requests, account deletion/restore, seven-day file expiry, and protected two-tier archives.
- **Your answers:** Account inactivity is measured from last authenticated activity. Admin operations use a separate page reachable only locally or over Tailscale. The Tailnet is the allowed network; administrator login uses the credentials supplied in chat.
- **Agreed behavior:** Implement requirements 1–8 in the supplied lifecycle specification. Preserve existing any-member group invite behavior unless changed separately. Use UTC calendar weeks and months for weekly/monthly archive bundles. Delete inactive accounts after seven days without authenticated activity.
- **Acceptance criteria:** Registration requires a one-use 3-day invite; user invite capacity is at most two active codes and returns on expiry; concurrent redemption is single-use. DM first-message request, accept/reject, five-message pending cap, generic send failure, and no-self-DM all work. Account deletion removes membership/sessions and socket access, invalidates inviter codes, preserves messages as “已注銷用戶”, archives private account data, and never auto-restores. Files expire seven days after completion, appear as “已過期”, move into protected archive, and return a clear expired response. Admin-only archive read/restore works. Weekly/monthly archives are manifest-backed, idempotent, and retry-safe. Allow/deny tests and the full test/syntax checks pass.
- **Progress / blocker:** Lifecycle implementation and its earlier 11-test verification are recorded in local history; user verification is still pending. Reconciliation on 2026-10-19: the expanded serial backend suite has 14 passes and 2 executing failing TODO reproductions of unresolved authorization defects; frontend build passes, but full/source-only lint fail. See [working-tree review](docs/WORKING_TREE_REVIEW.md). The app remains unsuitable for public hosting until the authorization findings, durable storage, browser token/CSRF decision, backups, and deployment hardening are addressed.
- **Commit:** `2640eda` (local implementation; not released).
- **Release:** Not released.

### HTTP and Socket.IO authorization review

- **Status:** Needs your verification
- **Fix (2026-12-28):** Both findings fixed locally in `91fcd4f` at the owner's request; run `node --test` in `chat-server/`, then restart the backend. Not pushed or deployed. The entries below are the earlier history.
- **Scope / acceptance criteria:** Workboard card `3d8dcf5f-67ad-4111-8315-500de9aeff53`: review every route/event against SECURITY.md, add missing allow/deny tests, run checks, preserve unrelated changes.
- **Progress:** Review and tests complete; [matrix and findings](docs/AUTHORIZATION_REVIEW.md). Full backend suite: 14 pass plus 2 executing TODO reproductions of unresolved medium-severity authorization defects. No server behavior changed.
- **Blocker:** The earlier missing Git author identity was resolved after owner confirmation: repository-local author/committer is spirtexc with the account's GitHub noreply Email, and both Git identity checks pass. Authorization sign-off still requires remediation of the two documented findings; this identity fix alone does not complete the review/remediation card.
- **Commit / release:** Not committed, pushed, deployed or released. Board contains verification evidence.

### Durable storage and backup/restore

- **Status:** Needs your verification (local implementation; Astra round 2 passes both findings and scoped Luna UI acceptance complete; owner verification and live activation/cutover separate).
- **Confirmed storage requirements:** Separate project-contained identity SQLite (administrator/user accounts and invitation tokens) from chat/message/file metadata SQLite. Portable relative attachment paths and backend-confirmed persisted missing-file status; client errors alone cannot invalidate files. Domain separation is not backup redundancy. Restore both databases and attachments/archives consistently; runtime data stays out of Git. Details: [storage design](docs/STORAGE_DESIGN.md).
- **Owner decisions (2026-10-20):** Restart logs out users and administrators. Back up every seven days; every seven days check for and delete chat messages older than one calendar month. Failed writes/migrations roll back; corruption preserves originals and requires a verified backup, never silent empty-file replacement. This update does not enable deletion or authorize a live reset/restart.
- **Admin settings requirement (2026-10-20):** Put adjustable storage/maintenance policies in an administrator-only “Storage & maintenance” section, not source-code edits or backend inspection. Backup interval defaults to seven days, message retention to one calendar month, and cleanup cadence to seven days. Backup retention count/duration and a constrained project-contained backup destination are Admin setup choices; no unapproved values are invented. Keep restart logout as the fixed current policy, not a new switch for durable sessions.
- **Scope:** Workboard card `eda8a036-8af3-49d7-a749-9d5faed439cd`; local durable storage, migration, complete backups/restores, retention, file cleanup and the Admin policy interface. No deployment.
- **Implemented locally:** Pinned `better-sqlite3`; identity/chat ATTACH with DELETE/FULL cross-database transactions, entity diffs and commit-before-response/event gate; persisted Admin policy/audit; quiescent verified complete snapshots and new-root restore; scheduled calendar-month message cleanup; backend-confirmed missing-file metadata and non-destructive orphan quarantine. No automatic restart or attachment/archive purge. Existing live memory needs a separately reviewed coherent exporter or explicit loss acceptance before any stop; [cutover plan](docs/STORAGE_DESIGN.md#existing-live-memory-only-process-controlled-cutover-plan).
- **Behavior summary / acceptance criteria:** Preserve acknowledged records across crash/restart and verify a consistent dual-database/files backup restored to a different root; reject corrupt/incompatible input without overwriting originals. Admin policy reads/writes require server-side administrator authorization and bounded/type/unit/path validation. Save settings durably and atomically with actor/time/revision audit metadata; failed or stale updates leave the previous policy intact. Show effective values, setup-required states, next run, last success/failure and actionable errors. Backup destination must remain within the project-approved backup root; no arbitrary filesystem writes. Saving a shorter message-retention period explains the new cutoff and next scheduled cleanup, but does not immediately purge data. Verify policy persistence, permission denial, validation, failure handling and the Admin UI in addition to storage/recovery checks.
- **Progress / remaining gates:** Local implementation and isolated verification complete. Astra round 2 passes both high-finding fixes with independent 24/24 checks and probes. Luna native Chromium acceptance covers main controls/defaults/validation/conflict/keyboard/mobile layout plus populated backup/cleanup success, actual cleanup failure with last-success/error display, Reload and retry recovery. Backup-failure UI branch remains untested. Owner verification remains; this is not release/Done. Live-memory export/cutover and activation remain separately authorized work; no current live state was reset or migrated.
- **Commit / release:** `f786412`, `bf92974` and `48421b0` (local implementation/follow-up/remediation); evidence commits `e923af8`, `1b7fa31`, `4f6eb04`. Independent review and scoped UI results are recorded, not a release approval. Not pushed, deployed, activated or released.

- **Executed verification:** Full serial backend suite: 45 actual passes, 0 non-TODO failures, 2 pre-existing executing failing authorization TODOs (47 total); exact committed backend 42/42; independent focused checks 24/24 plus COMMIT/fsync probes. Coverage includes: SIGKILL/restart, attached-transaction rollback, failed HTTP/socket writes, policy permissions/audit/revision, complete snapshot/restore and corrupt/tampered/symlink rejection, UTC calendar cleanup, read-only errors and recovery-point retention. Scoped Admin/storage/attachment component lint and frontend production build pass. [Evidence and explicit untested items](docs/STORAGE_VERIFICATION.md). No live restart, cutover, push or deployment.

### Browser session security and token migration

- **Status:** Questions
- **Scope:** Workboard card `76f27e80-be3a-4c62-9a17-e630178f2706`; compare browser credentials, specify expiry/revocation/restart, then implement/test after material behavior decisions. Local-only; no publish/deploy.
- **Design:** [Browser session comparison and proposed migration](docs/SESSION_SECURITY_DESIGN.md). Recommend same-origin HttpOnly Secure SameSite=Lax cookies with session-bound CSRF and exact HTTP/WebSocket Origin checks for users/admins. Proposal only; current bearer/localStorage behavior unchanged.
- **Questions:**
  1. Approve HTTPS cookie sessions, an explicit separate loopback-only HTTP development mode, shared same-host login/logout across tabs, admin login surviving reload until its 12-hour expiry, and one-time fresh sign-in after migration? Recommended: yes. One process would not simultaneously serve insecure local HTTP login and secure Tailnet login; use secure mode/local HTTPS or separate dev configuration.
  2. Keep user sessions invalidated by backend restart (recommended, preserving current behavior), or survive until expiry/revocation? Same pending decision as the storage request, not an independent policy. Admin restart and all backup restores invalidate sessions either way.
- **Your answers:** Pending.
- **Behavior summary / acceptance criteria:** Proposed in the design, not Ready: no JS-readable authentication IDs, role separation, CSRF/origin allow/deny tests including uploads and direct WebSockets, HTTP/socket revocation and expiry, safe cross-tab identity changes, honest offline logout, selected restart policy and real-browser HTTP/HTTPS verification.
- **Progress / blocker:** Investigation/specification complete; material browser/deployment and restart decisions require owner input under the card and AGENTS.md. No runtime changes or runtime tests performed; preserve other local work. Coordinate any durable-session option with storage card `eda8a036-8af3-49d7-a749-9d5faed439cd`.
- **Commit / release:** Not committed, pushed, deployed or released.

### Invitation row copying, unusable filter and table sorting

- **Status:** Needs your verification
- **Behavior / acceptance criteria:** Clicking a masked inventory token copies its original full code through an administrator-authenticated, no-store, on-demand endpoint; inventory remains masked. Report clipboard failures without exposing the token. Default inventory shows active codes only; “Show unusable codes” includes expired, redeemed and revoked history. All five column headers (including header padding) toggle ascending/descending with keyboard access and direction indicators; date columns sort timestamps numerically. Preserve existing history/generation, network boundary and unrelated work.
- **Implementation:** `76726c9`, local only. Existing React/CSS, native clipboard and a small timestamp/text comparator are sufficient; no additional library. Card `f1038a75-4ed1-4918-8343-6d94f3441509`.
- **Verification:** Build/component lint, eight frontend tests, six lifecycle tests and synthetic Chromium checks passed, including real clipboard readback, error/retry, all five headers in both directions and narrow layouts. Full bounded serial backend run: 21 passes, 2 pre-existing executing authorization TODO reproductions, no non-TODO failures. [Evidence and limitations](docs/INVITATION_UI_VERIFICATION.md).
- **Activation:** Live backend not restarted; row-copy API/full unusable filtering need the new server process. Current accounts/sessions/invitations are memory-only, so this new reset requires owner approval. Frontend can load through Vite; this is not full live activation.
- **Commit / release:** `76726c9`; no push, public deployment or release.

## Completed requests

### Review and reconcile existing uncommitted project changes

- **Status:** Done (requested local-only review).
- **Scope:** Workboard card `0f5bcd5a-0623-4b90-a0ed-db4eb525579f`; preserve existing changes, inventory substantive versus line-ending-only changes, and reconcile documentation.
- **Result:** [Review and verification evidence](docs/WORKING_TREE_REVIEW.md). Existing application/test/lockfile content preserved. Product/API/handoff claims corrected; unresolved authorization findings and lint failures remain explicit. This does not mark implementation features verified by the owner or ready for release.
- **Commit / release:** Intentionally not committed, pushed, deployed, or released under this card’s scope.

Move released requests here after release, retaining their commit and release references; explicitly requested local-only work may also be Done. The user-facing change summary belongs in `CHANGELOG.md`.


### Backend error monitor: classify logs and create Workboard backlog only

- **Status:** Done (local monitoring configuration; no deployment).
- **Commit:** `0f75a40` (local-only).
- **Behavior / acceptance criteria:** Existing 30-minute backend error watch uses only OpenRouter Nemotron free to classify bounded sanitized new logs and create idempotent normal backlog cards on `chat-website-readiness`; never repairs code, dispatches/claims work or starts hidden workers. Confirmed card receipts gate checkpoint advancement; create failure retains pending errors. Keep persistent visible monitoring history and preserve unrelated automation/Git state.
- **Verification:** Real Nemotron read-only tool smoke and synthetic error→card→duplicate retry→receipt/ack→empty repeat passed. Actual rejected create retained isolated offset0/pending1. Five isolated regression tests passed. Real headless clean gate executed without model; natural 30-minute tick/restart recovery not observed. See [monitor evidence](scripts/server-error-watch-verification.md) for exact runs and capability limits. No production log mutation, application repair, push/deploy or live backend restart.
