import { useEffect, useState } from 'react';
import { loadAvatar } from '../services/avatarCache';
import { initial } from '../utils/profile';
import './Avatar.css';

export function Avatar({ userId, profile, size = 32 }) {
  const version = profile?.avatar;
  const [image, setImage] = useState(null); // { version, url }

  useEffect(() => {
    if (!version) return;
    let active = true;
    loadAvatar(userId, version).then(url => { if (active) setImage({ userId, version, url }); }, () => {});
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
