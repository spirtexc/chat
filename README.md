# Temporary Chat

A prototype chat application with a React/Vite browser UI and a Node.js/Express + Socket.IO server. It currently supports username/password login with auto-registration, bearer-token sessions, public/group/private conversations, exact username or ID lookup, and chunked file uploads. Application records are still memory-only, and important security/deployment work remains. It is **not safe for sensitive chats or public deployment**; see [Security and deployment](docs/SECURITY.md).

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

The UI package has `npm run lint` and `npm run build`. The server package has a focused security integration suite via `npm test`. See [Security and deployment](docs/SECURITY.md) for known limitations and [Operations](docs/OPERATIONS.md) for the current Tailscale setup and its limits.

## Working on the project

You can ask an agent for a feature in plain language—no need to choose files or know the architecture. Or add the idea to [FEATURE_REQUESTS.md](FEATURE_REQUESTS.md). The agent must ask follow-up questions there until it can explain the requested behavior without material assumptions; it waits for your answers before implementation. The workflow, states, local Git progress, changelog, and daily release rules are in [AGENTS.md](AGENTS.md).

## Project guide

- [Product behavior and implementation status](docs/PRODUCT.md)
- [Architecture and data flow](docs/ARCHITECTURE.md)
- [HTTP and Socket.IO interface](docs/API.md)
- [Security and deployment constraints](docs/SECURITY.md)
- [Local operations and troubleshooting](docs/OPERATIONS.md)
- [Handoff notes](HANDOFF.md)

## Documentation and contribution rules

The repository's [AGENTS.md](AGENTS.md) defines the feature-request workflow and documentation standard. Keep new and changed documentation consistent with it: distinguish intended behavior from code-verified behavior, update affected guides with code changes, link new docs from the guide, and report only checks actually performed.
