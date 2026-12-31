# Temporary Chat

A prototype chat application with a React/Vite browser UI and a Node.js/Express + Socket.IO server. New accounts require an invitation; existing users can create up to two active invites. Private conversations use message requests, completed files expire after seven days, inactive accounts are archived/deactivated, and a separate administrator console is available at `/admin`. Local source now persists identity and chat data in separate SQLite files; sessions remain memory-only. Important security/deployment work remains. It is **not safe for sensitive chats or public deployment**; see [Security and deployment](docs/SECURITY.md).

## Run locally

啟動檔：Windows 雙擊 [docs/run.bat](docs/run.bat)；Linux 執行 `./docs/run.sh`。先安裝依賴，詳見[伺服器啟動指南](docs/RUN.md)；既有服務占用埠號時會拒絕啟動，不會自動重啟。

Requirements: Node.js 20+ supported by better-sqlite3 12.4.1, npm, and native-addon support (verified here on Node 24.21.0/Linux ARM64). For development, open two terminals from this directory.

```sh
cd chat-server
npm ci
npm start
```

```sh
cd chat-ui
npm ci
npm run dev
```

Open the Vite URL shown in the UI terminal (normally `http://localhost:5173`). Vite proxies `/api` and `/socket.io` to the server at `127.0.0.1:3000`. New isolated instances persist accounts, invitations, groups, messages and file metadata in project-contained `data/identity.sqlite` and `data/chat.sqlite`. Restart invalidates user/admin sessions and interrupted uploads, not retained records. Uploaded bytes are under `data/uploads/`; `CHAT_DATA_DIR` overrides the root.

For production, build the UI and run only the backend, which serves it at `http://127.0.0.1:3000`: see [production start and autostart](docs/OPERATIONS.md#production-start-and-autostart).

New users need a one-use invitation code at sign-in/registration. The first administrator credential is provisioned locally in the ignored `chat-server/admin-auth.json` file as a salted password hash. Open `/admin` for invite generation, archived-account restoration, archive downloads, and Storage & maintenance policy setup. Backup destination/retention start unset; choose them in Admin. Both Vite and the server bind to loopback; the Tailscale Serve mapping exposes the UI only to the Tailnet. The admin page additionally requires the administrator credential. See [Operations](docs/OPERATIONS.md) for lifecycle and access details.

The UI package has `npm run lint` and `npm run build`. The server package has a focused security integration suite via `npm test`. See [Security and deployment](docs/SECURITY.md) for known limitations and [Operations](docs/OPERATIONS.md) for the current Tailscale setup and its limits.

## Working on the project

You can ask an agent for a feature in plain language—no need to choose files or know the architecture. Or add the idea to [FEATURE_REQUESTS.md](FEATURE_REQUESTS.md). The agent must ask follow-up questions there until it can explain the requested behavior without material assumptions; it waits for your answers before implementation. The workflow, states, local Git progress, changelog, and daily release rules are in [AGENTS.md](AGENTS.md).

## Agents

Optional: an administrator assistant and a chat account `agent` (only for the
[beta users](docs/PRODUCT.md#beta-users-staged-rollout-implemented-not-activated) picked in Admin > Beta), off without an
NVIDIA API key (Node 22.19+). Behavior: [product](docs/PRODUCT.md#agents-implemented-not-verified-against-a-real-model-or-activated);
setup: [operations](docs/OPERATIONS.md#agents). Locally, set `NVIDIA_API_KEY`
before starting the server (`TAVILY_API_KEY` for web search). The agents contact only
sites approved in Admin > Agent.

## Project guide

- [Product behavior and implementation status](docs/PRODUCT.md)
- [Architecture and data flow](docs/ARCHITECTURE.md)
- [Durable storage, backup/restore and controlled cutover](docs/STORAGE_DESIGN.md)
- [Proposed browser session security design — awaiting owner decisions](docs/SESSION_SECURITY_DESIGN.md)
- [HTTP and Socket.IO interface](docs/API.md)
- [Security and deployment constraints](docs/SECURITY.md)
- [Local operations and troubleshooting](docs/OPERATIONS.md)
- [Deployment hardening, monitoring and recovery limits](docs/DEPLOYMENT_READINESS.md)
- [Working-tree reconciliation and verification (2026-10-19)](docs/WORKING_TREE_REVIEW.md)
- [Handoff notes](HANDOFF.md)

## Documentation and contribution rules

The repository's [AGENTS.md](AGENTS.md) defines the feature-request workflow and documentation standard. Keep new and changed documentation consistent with it: distinguish intended behavior from code-verified behavior, update affected guides with code changes, link new docs from the guide, and report only checks actually performed.

### Optional per-user SFTP

Local integration and Admin user capacity/expiry controls are not activated. Each account has SFTP only after the administrator [approves a request](docs/SFTP.md#access-on-request). **Activation blocked:** independent review found lost closed-session SFTP activity can cause erroneous expiry/purge; reliable activity delivery and expiry arbitration remain unresolved. See [SFTP setup, isolation, deletion and backup exclusions](docs/SFTP.md) and [verification evidence](docs/SFTP_VERIFICATION.md). Linux parent-death containment is included; live activation still requires reviewed service identity/restart setup; do not run standalone SFTPGo or assume a website restart enables SFTP.
