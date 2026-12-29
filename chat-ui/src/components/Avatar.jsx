import { useEffect, useState } from 'react';
import { authService } from '../services/auth';
import { initial } from '../utils/profile';
import './Avatar.css';

// Avatars need the Authorization header, so they are fetched once per version
// and shown through blob URLs that last until sign-out.
const cache = new Map();

function load(userId, version) {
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

export function Avatar({ userId, profile, size = 32 }) {
  const version = profile?.avatar;
  const [image, setImage] = useState(null); // { version, url }

  useEffect(() => {
    if (!version) return;
    let active = true;
    load(userId, version).then(url => { if (active) setImage({ userId, version, url }); }, () => {});
    return () => { active = false; };
  }, [userId, version]);

  const style = { width: size, height: size, fontSize: size * 0.45 };
  return image && image.userId === userId && image.version === version
    ? <img className="avatar-circle" style={style} src={image.url} alt="" />
    : <span className="avatar-circle" style={style} aria-hidden="true">{initial(profile)}</span>;
}

// Nickname (if any) followed by the @username that identifies the account.
export function NameTag({ profile, fallback }) {
  if (!profile?.username) return <bdi>{fallback}</bdi>;
  if (!profile.nickname) return <bdi>{profile.username}</bdi>;
  return <><bdi>{profile.nickname}</bdi> <span className="handle">@{profile.username}</span></>;
}
