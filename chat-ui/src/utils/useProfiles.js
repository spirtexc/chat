import { useCallback, useEffect, useRef, useState } from 'react';
import { profileService } from '../services/profileService';
import { chatService } from '../services/chatService';

// Profiles of everyone currently on screen, reloaded when the server says one
// changed and after a reconnect.
export function useProfiles(session, ids) {
  const [profiles, setProfiles] = useState({});
  const requested = useRef(new Set());
  const token = session?.token;

  const fetchProfiles = useCallback(async wanted => {
    for (let at = 0; at < wanted.length; at += 100) {
      const batch = wanted.slice(at, at + 100);
      batch.forEach(id => requested.current.add(id));
      try {
        const data = await profileService.getProfiles(batch);
        if (!requested.current.has(batch[0])) return; // cleared while loading
        setProfiles(current => ({ ...current, ...data }));
      } catch {
        batch.forEach(id => requested.current.delete(id));
      }
    }
  }, []);

  const missing = [...new Set(ids.filter(Boolean))].sort().join(',');
  useEffect(() => {
    if (!token) return;
    const wanted = missing.split(',').filter(id => id && !requested.current.has(id));
    if (wanted.length) fetchProfiles(wanted);
  }, [token, missing, fetchProfiles, profiles]);

  useEffect(() => {
    if (!token) return;
    const socket = chatService.connect();
    const changed = event => { if (event?.userId) fetchProfiles([event.userId]); };
    const reconnected = () => fetchProfiles([...requested.current]);
    socket.on('user:profile', changed);
    socket.on('connect', reconnected);
    const known = requested.current;
    return () => {
      socket.off('user:profile', changed);
      socket.off('connect', reconnected);
      known.clear();
      setProfiles({});
    };
  }, [token, fetchProfiles]);

  const update = useCallback(({ userId, ...data }) => setProfiles(current => ({ ...current, [userId]: data })), []);
  return [profiles, update];
}
