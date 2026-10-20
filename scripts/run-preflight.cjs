// Read-only checks shared by the Windows and Linux development launchers.
const net = require('node:net');
const path = require('node:path');
const { createRequire } = require('node:module');

async function main() {
    const [major, minor] = process.versions.node.split('.').map(Number);
    if (!((major === 20 && minor >= 19) || (major === 22 && minor >= 12) || major === 24)) {
        throw new Error('Use Node 20.19+, 22.12+ (22.x), or 24.x; see docs/RUN.md.');
    }
    if ((process.env.HOST && process.env.HOST !== '127.0.0.1') ||
        (process.env.PORT && process.env.PORT !== '3000')) {
        throw new Error('This launcher requires HOST=127.0.0.1 and PORT=3000 for the existing Vite proxy.');
    }
    const config = require('../chat-server/runtime-config').readConfig();
    console.log(`Backend browser origins: ${config.origins.join(', ')}`);
    const root = path.resolve(__dirname, '..');
    const backend = createRequire(path.join(root, 'chat-server', 'package.json'));
    const frontend = createRequire(path.join(root, 'chat-ui', 'package.json'));
    try {
        const Database = backend('better-sqlite3');
        const probe = new Database(':memory:');
        probe.close();
        backend.resolve('express');
        backend.resolve('cors');
        backend.resolve('socket.io');
        frontend.resolve('react');
        frontend.resolve('react-dom');
        frontend.resolve('socket.io-client');
        frontend.resolve('@vitejs/plugin-react');
        frontend.resolve('vite');
    } catch {
        throw new Error('Dependencies missing/incompatible. Run npm ci in chat-server and chat-ui; see docs/RUN.md.');
    }
    // Bind only briefly; never contact, terminate or replace an existing listener.
    for (const port of [3000, 5173]) {
        await new Promise((resolve, reject) => {
            const server = net.createServer();
            server.once('error', () => reject(new Error(`Port ${port} unavailable. Existing services were NOT stopped.`)));
            server.listen({ host: '127.0.0.1', port, exclusive: true }, () => server.close(resolve));
        });
    }
}

main().catch(error => {
    console.error(`Cannot start chat: ${error.message}`);
    process.exitCode = 1;
});
