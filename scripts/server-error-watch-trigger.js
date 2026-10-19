// OpenClaw condition-script API, not a Node entry point. No model on quiet ticks.
const result = await exec({ command: 'node /home/spi/chat/scripts/server-error-watch.cjs scan' });
if (result?.status === 'error' || (result?.exitCode != null && result.exitCode !== 0)) throw Error('Error-watch scan failed; inspect automation history');
const scan = JSON.parse(String(result?.aggregated ?? '').trim());
if (!Array.isArray(scan.entries) || !/^[a-f0-9]{64}$/.test(scan.scanId)) throw Error('Invalid error-watch scan result');
if (!scan.entries.length) return { fire: false };
// Durable receipts already exist for a repeated fingerprint: no reclassification needed.
if (scan.entries.every(entry => entry.recordedCardId)) {
  const ack = await exec({ command: `node /home/spi/chat/scripts/server-error-watch.cjs ack ${scan.scanId}` });
  const receipt = JSON.parse(String(ack?.aggregated ?? '').trim());
  if (!receipt.acknowledged) throw Error('Error-watch acknowledgement failed');
  return { fire: false };
}
return { fire: true, message: JSON.stringify(scan) };
