import { authService } from './auth.js';

// Avatars need the Authorization header, so they are fetched once per version
// and shown through blob URLs that last until sign-out.
const cache = new Map();

export function loadAvatar(userId, version) {
  const key = `${userId}:${version}`;
  if (!cache.has(key)) {
    const request = authService.authorizedFetch(`/api/users/${encodeURIComponent(userId)}/avatar?v=${version}`, {
      headers: authService.getAuthHeaders(),
    }).then(async response => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return URL.createObjectURL(await response.blob());
    });
    request.catch(() => cache.delete(key));
    cache.set(key, request);
  }
  return cache.get(key);
}

export function clearAvatarCache() {
  for (const request of cache.values()) request.then(url => URL.revokeObjectURL(url), () => {});
  cache.clear();
}
