// A nickname never stands alone: the username stays visible next to it.
export function plainName(profile, fallback = '') {
  if (!profile?.username) return fallback;
  return profile.nickname ? `${profile.nickname} (@${profile.username})` : profile.username;
}

export function initial(profile, fallback = '?') {
  const [first] = profile?.nickname || profile?.username || fallback;
  return (first || '?').toUpperCase();
}
