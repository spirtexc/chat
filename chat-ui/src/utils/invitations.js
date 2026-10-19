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
