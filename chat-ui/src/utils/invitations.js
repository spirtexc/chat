export function sortInvitations(items, { field, direction }) {
  const numeric = field === 'createdAt' || field === 'expiresAt';
  const multiplier = direction === 'ascending' ? 1 : -1;
  return [...items].sort((a, b) => {
    const result = numeric
      ? (Number(a[field]) || 0) - (Number(b[field]) || 0)
      : String(a[field] ?? '').localeCompare(String(b[field] ?? ''));
    return result * multiplier || String(a.id).localeCompare(String(b.id));
  });
}

// Status of a user's own code. `outstanding`: the server still lists it, which
// it does only until the code is used or expires. A used code stays used.
export function inviteStatus(invite, outstanding, now) {
  if (invite.status === 'used') return 'used';
  if (invite.expiresAt <= now) return 'expired';
  return outstanding ? 'unused' : 'used';
}

// Why no new code was made. Full slots need no message when the card can show
// the codes that fill them; other failures are always reported.
export function inviteCardError(error, codeCount) {
  return codeCount && error === 'You have no invitation slots available' ? '' : error;
}
