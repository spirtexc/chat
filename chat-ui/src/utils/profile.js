// A nickname never stands alone: the username stays visible next to it.
export function plainName(profile, fallback = '') {
  if (!profile?.username) return fallback;
  return profile.nickname ? `${profile.nickname} (@${profile.username})` : profile.username;
}

// Decimal units, as the administrator sets capacity (1 GB = 1,000,000,000 bytes).
export function byteSize(bytes) {
  const [unit, label] = bytes >= 1e9 ? [1e9, 'GB'] : bytes >= 1e6 ? [1e6, 'MB'] : bytes >= 1e3 ? [1e3, 'KB'] : [1, 'B'];
  return `${Number((bytes / unit).toFixed(2))} ${label}`;
}

// The text lines of the profile panel's SFTP section, as [text key, values].
export function sftpLines({ state, serviceEnabled, quotaBytes, usedBytes, remainingBytes }) {
  const lines = [];
  if (state === 'requested') lines.push(['sftpPending']);
  if (state === 'declined') lines.push(['sftpDeclined']);
  if (state === 'approved') {
    lines.push(['sftpApproved'], ['sftpTotal', { size: byteSize(quotaBytes) }]);
    // Unmeasured usage is never shown as zero.
    if (usedBytes === null || remainingBytes === null) lines.push(['sftpUsageUnknown']);
    else lines.push(['sftpUsed', { size: byteSize(usedBytes) }], ['sftpRemaining', { size: byteSize(remainingBytes) }]);
  }
  if (!serviceEnabled) lines.push(['sftpNotEnabled']);
  return lines;
}

export function initial(profile, fallback = '?') {
  const [first] = profile?.nickname || profile?.username || fallback;
  return (first || '?').toUpperCase();
}
