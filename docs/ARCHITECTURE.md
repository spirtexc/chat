# Architecture and data flow

## Components

- **Browser UI (`chat-ui/`)** — React 19 app. `src/App.jsx` owns the logged-in session, active conversation, message history, polling, and Socket.IO listeners. `src/components/` contains the login, sidebar, message, input, and chat-window UI. `src/services/` wraps authentication, chat, and upload requests.
- **Vite (`chat-ui/vite.config.js`)** — serves the UI and proxies `/api` and `/socket.io` to `http://127.0.0.1:3000` during development.
- **Backend (`chat-server/server.js`)** — CommonJS Express 5 HTTP API, Socket.IO server, bearer-token auth, in-memory records, and disk-backed upload/temp files.
- **Dependencies** — frontend dependencies and scripts are in `chat-ui/package.json`; backend dependencies and the `node --test` suite are in `chat-server/package.json`.

## Main data flows

### Login and authenticated requests

The UI posts username/password to `POST /api/login`. The server creates a new account for a valid unknown username or checks the stored password for an existing username. Passwords use salted Node.js `scrypt`; successful login returns a random bearer token and expiry. The UI stores the response in browser `localStorage` under `chat_session_v1`, sends the token in `Authorization` headers, and supplies it to Socket.IO as handshake auth. The server stores sessions only in memory. Logout revokes the token and disconnects its sockets; server restart clears sessions and all other in-memory records. See [API](API.md) and [Security](SECURITY.md).

### Conversations and messages

`App.jsx` loads the user's chat list and the selected conversation's history through `chatService.js`. It refreshes history and chat lists every two seconds, while also processing `message:new` and `chat:update`. Sending emits `message:send`. The server derives sender identity from the authenticated socket, validates target/membership and attachment access, stores the message in memory, then routes it to the public audience, group room, or the two private user rooms. A socket rate limit is applied. Detailed contracts are in [API](API.md).

### Group membership and private lookup

Group creation adds the authenticated creator as the initial member. A current member may add another existing user by exact username or `#userId`; connected sockets for that user join the group room. Private conversation lookup resolves one exact username or user ID. The server filters private history to the authenticated user and requested peer. There is no invite/request gate for private messages in the current product.

### File upload and download

`uploadService.js` computes a SHA-256 digest, calls `/api/upload/init`, sends sequential raw binary chunks, and calls `/api/upload/complete`. The server stores temporary chunks below `chat-server/temp_uploads/`, checks owner, sequence/index, expected size and quotas, and verifies assembled size/hash before moving bytes into `chat-server/uploads/`. Upload metadata remains in process memory. A download requires authentication and file access as creator or via an attached message in a conversation the caller can access. Restart loses metadata and in-flight upload state; disk bytes may remain orphaned. Limits and cleanup settings are in [Operations](OPERATIONS.md).

## Current data model and persistence

`chat-server/server.js` keeps these process-local structures:

- `users`: keyed by username, with `userId`, `username`, salted password hash, registration date, and last-login time.
- `sessions`: bearer token to user ID and expiry timestamp.
- `messages`: message records with ID, sender, target type/ID, content, optional file ID, and timestamp.
- `groups`: group ID/name and member user IDs.
- `files`: metadata including checksum, original filename, size, MIME value, disk path, creator and creation time.
- `uploads`: in-progress upload metadata and chunk state.

There is no database or migration layer. Users, groups, messages, metadata, sessions, and active uploads disappear when the server restarts. Uploaded files are ordinary files under the server directory and are not currently backed by a documented retention/backup service.

## Trust boundaries and limitations

The browser is untrusted; the server uses its bearer-token identity for protected HTTP requests and authenticated sockets. CORS and initial request/message limits are configured in the server. These controls do not make the prototype production-ready: registration is open, browser tokens are accessible to JavaScript, limits/session storage are process-local, application data is volatile, and the complete authorization/concurrency/deployment review is still open. See [Security](SECURITY.md) before exposing it beyond local development or the private tailnet arrangement.
