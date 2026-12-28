const path = require('node:path');

function readConfig(env = process.env) {
    const host = env.HOST ?? '127.0.0.1';
    if (!['127.0.0.1', '::1'].includes(host)) throw new Error('HOST must be a loopback IP');
    const port = Number(env.PORT ?? 3000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be 1-65535');
    const origins = (env.CORS_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173')
        .split(',').map(value => value.trim()).filter(Boolean);
    if (!origins.length) throw new Error('CORS_ORIGINS must not be empty');
    for (const origin of origins) {
        let url;
        try { url = new URL(origin); } catch { throw new Error('Invalid CORS_ORIGINS entry'); }
        if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) throw new Error('CORS_ORIGINS requires exact HTTP(S) origins');
    }
    if (Boolean(env.ADMIN_USERNAME) !== Boolean(env.ADMIN_PASSWORD)) throw new Error('Set both administrator environment credentials or neither');
    const dataDir = path.resolve(env.CHAT_DATA_DIR || path.join(__dirname, '..', 'data'));
    const uiDir = path.resolve(env.CHAT_UI_DIR || path.join(__dirname, '..', 'chat-ui', 'dist'));
    return { host, port, origins, dataDir, uiDir, adminAuthPath: path.resolve(env.ADMIN_AUTH_PATH || path.join(__dirname, 'admin-auth.json')) };
}
module.exports = { readConfig };
