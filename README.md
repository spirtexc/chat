# Temporary Chat

A prototype chat application with a React/Vite browser UI and a Node.js/Express + Socket.IO server. New accounts require an invitation; existing users can create up to two active invites. Private conversations use message requests, completed files expire after seven days, inactive accounts are archived/deactivated, and a separate administrator console is available at `/admin`. Most application records and sessions are still memory-only, and important security/deployment work remains. It is **not safe for sensitive chats or public deployment**; see [Security and deployment](docs/SECURITY.md).

## Run locally

Requirements: Node.js and npm. Open two terminals from this directory.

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

Open the Vite URL shown in the UI terminal (normally `http://localhost:5173`). Vite proxies `/api` and `/socket.io` to the server at `127.0.0.1:3000`. The server stores users, groups, messages, sessions, and upload metadata in memory; restarting it clears those records and invalidates sessions. Uploaded bytes are written under `chat-server/uploads/`.

New users need a one-use invitation code at sign-in/registration. The first administrator credential is provisioned locally in the ignored `chat-server/admin-auth.json` file as a salted password hash. Open `/admin` for invite generation, archived-account restoration, and archive downloads. In the current setup both Vite and the server bind to loopback; the existing Tailscale Serve mapping exposes the UI only to the Tailnet. The admin page additionally requires the administrator credential. See [Operations](docs/OPERATIONS.md) for lifecycle and access details.

The UI package has `npm run lint` and `npm run build`. The server package has a focused security integration suite via `npm test`. See [Security and deployment](docs/SECURITY.md) for known limitations and [Operations](docs/OPERATIONS.md) for the current Tailscale setup and its limits.

## Working on the project

You can ask an agent for a feature in plain language—no need to choose files or know the architecture. Or add the idea to [FEATURE_REQUESTS.md](FEATURE_REQUESTS.md). The agent must ask follow-up questions there until it can explain the requested behavior without material assumptions; it waits for your answers before implementation. The workflow, states, local Git progress, changelog, and daily release rules are in [AGENTS.md](AGENTS.md).

## Project guide

- [Product behavior and implementation status](docs/PRODUCT.md)
- [Architecture and data flow](docs/ARCHITECTURE.md)
- [HTTP and Socket.IO interface](docs/API.md)
- [Security and deployment constraints](docs/SECURITY.md)
- [Local operations and troubleshooting](docs/OPERATIONS.md)
- [Deployment hardening, monitoring and recovery limits](docs/DEPLOYMENT_READINESS.md)
- [Handoff notes](HANDOFF.md)

## Documentation and contribution rules

The repository's [AGENTS.md](AGENTS.md) defines the feature-request workflow and documentation standard. Keep new and changed documentation consistent with it: distinguish intended behavior from code-verified behavior, update affected guides with code changes, link new docs from the guide, and report only checks actually performed.
