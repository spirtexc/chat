import { authService } from './auth.js';

async function call(url, { json, body, method = json || body ? 'POST' : 'GET', headers = {} } = {}, fallback = 'Request failed') {
  const response = await authService.authorizedFetch(url, {
    method, cache: 'no-store',
    headers: { ...authService.getAuthHeaders(), ...headers, ...(json && { 'Content-Type': 'application/json' }) },
    body: json ? JSON.stringify(json) : body,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `${fallback} (${response.status})`);
  return data;
}

export const profileService = {
  getProfiles: ids => call(`/api/users/profiles?ids=${encodeURIComponent(ids.join(','))}`),
  setNickname: nickname => call('/api/profile', { json: { nickname } }),
  setUsername: (username, currentPassword) => call('/api/profile/username', { json: { username, currentPassword } }),
  setPassword: (currentPassword, newPassword) => call('/api/profile/password', { json: { currentPassword, newPassword } }),
  setAvatar: image => call('/api/profile/avatar', { body: image, headers: { 'Content-Type': 'application/octet-stream' } }),
  removeAvatar: () => call('/api/profile/avatar/remove', { method: 'POST' }),
  getSftp: () => call('/api/profile/sftp'),
  requestSftp: () => call('/api/profile/sftp/request', { method: 'POST' }),
  deleteAccount: fallback => call('/api/account', { method: 'DELETE' }, fallback),
};
