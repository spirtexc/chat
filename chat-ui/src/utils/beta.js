// The Beta tab's two lists: accounts matching the search, by name.
export function betaLists(users, search = '') {
  const wanted = search.trim().toLowerCase();
  const found = users
    .filter(user => `${user.username} ${user.userId}`.toLowerCase().includes(wanted))
    .sort((a, b) => a.username.localeCompare(b.username));
  return { beta: found.filter(user => user.beta), others: found.filter(user => !user.beta) };
}
