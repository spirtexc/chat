// One-shot, read-only loopback probe. A supervisor may use exit code 1 to alert.
(async () => {
  try {
    const target = new URL(process.env.CHAT_HEALTH_URL || 'http://127.0.0.1:3000/healthz');
    if (target.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(target.hostname) ||
        target.username || target.password || target.pathname !== '/healthz' || target.search || target.hash) {
      throw new Error('Invalid health URL');
    }
    const response = await fetch(target, { signal: AbortSignal.timeout(3000), redirect: 'error' });
    // Bound response consumption even if the target is not the expected service.
    const reader = response.body.getReader();
    let body = '';
    let bytes = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > 1024) throw new Error('Oversized health response');
        body += Buffer.from(value).toString('utf8');
      }
    } finally { await reader.cancel(); }
    if (!response.ok || JSON.parse(body).status !== 'ok') throw new Error('Unhealthy');
    process.stdout.write('chat backend live\n');
  } catch {
    process.stderr.write('chat backend health check failed\n');
    process.exitCode = 1;
  }
})();
