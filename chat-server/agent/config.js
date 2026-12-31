'use strict';
// Agent settings come from the server environment only. The key is never sent to
// a browser, written to a log or stored in the data directory.
const MIN_NODE = [22, 19];
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];

function positive(value, fallback, max = 1_000_000_000) {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 && number <= max ? number : fallback;
}
// HTTPS only, except a service on this host.
function serviceUrl(value) {
    let url;
    try { url = new URL(value); } catch { return null; }
    if (url.username || url.password) return null;
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.includes(url.hostname))) return null;
    return url.href.replace(/\/$/, '');
}
function nodeSupported(version = process.versions.node) {
    const [major, minor] = version.split('.').map(Number);
    return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

function readAgentConfig(env = process.env) {
    const apiKey = (env.NVIDIA_API_KEY || '').trim();
    const baseUrl = serviceUrl(env.AGENT_BASE_URL || 'https://integrate.api.nvidia.com/v1');
    const reason = !apiKey ? 'No model API key is configured (NVIDIA_API_KEY).'
        : !baseUrl ? 'AGENT_BASE_URL must be an https URL.'
        : !nodeSupported() ? `The agent needs Node ${MIN_NODE.join('.')} or newer.`
        : null;
    const perMinute = positive(env.AGENT_REQUESTS_PER_MINUTE, 40, 40);
    return {
        enabled: !reason, reason, apiKey, baseUrl,
        model: env.AGENT_MODEL || 'nvidia/nemotron-3-super-120b-a12b',
        // Used only to look at images. Set it empty to turn image viewing off.
        visionModel: env.AGENT_VISION_MODEL ?? 'nvidia/nemotron-3.5-super-vl-120b-a12b',
        perMinute, reserve: Math.min(10, perMinute),
        userPerMinute: positive(env.AGENT_USER_REQUESTS_PER_MINUTE, 5),
        botTimeoutMs: positive(env.AGENT_BOT_TIMEOUT_MS, 60_000),
        adminTimeoutMs: positive(env.AGENT_ADMIN_TIMEOUT_MS, 120_000),
        imageMaxBytes: positive(env.AGENT_IMAGE_MAX_BYTES, 4 * 1024 * 1024),
        logDirs: { nginx: env.AGENT_NGINX_LOG_DIR || '/var/log/nginx', ports: env.AGENT_PORT_LOG_DIR || '/var/log/incoming' },
        // Web access, limited to the sites the administrator approved.
        search: { provider: env.AGENT_SEARCH_PROVIDER || 'tavily', apiKey: (env.TAVILY_API_KEY || '').trim(),
            url: serviceUrl(env.AGENT_SEARCH_URL || 'https://api.tavily.com/search') },
    };
}
module.exports = { readAgentConfig, nodeSupported, serviceUrl };
