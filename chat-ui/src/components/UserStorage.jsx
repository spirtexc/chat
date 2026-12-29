import { useCallback, useEffect, useState } from 'react';
const stamp = value => value ? new Date(value).toLocaleString() : 'Never expires';
const size = value => value === null ? 'Unavailable' : `${(value / 1e9).toLocaleString(undefined, { maximumFractionDigits: 3 })} GB`;
const SFTP_STATUS = { none: 'Off', requested: 'Requested, waiting for your decision', approved: 'On', declined: 'Declined' };
export default function UserStorage({ request, onPending }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async signal => {
    const result = await request('/users', { signal });
    if (signal?.aborted) return;
    setData(result);
    onPending?.(result.users.filter(user => user.sftpAccess === 'requested').length);
  }, [request, onPending]);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [load]);
  const refresh = async () => {
    setBusy(true); setError(''); setNotice('');
    try { await load(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const save = async (event, user) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const quotaBytes = Math.round(Number(form.get('quota')) * 1e9);
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await request(`/users/${encodeURIComponent(user.userId)}/policy`, { method: 'POST', body: JSON.stringify({ quotaBytes, neverExpires: form.get('neverExpires') === 'on' }) });
      await load(); setNotice(`Saved ${user.username}. ${result.application}`);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  // The size field of the account's card applies to approval as well as to saving.
  const decide = async (event, user, access) => {
    const form = event.currentTarget.form;
    if (busy || (access === 'approved' && !form.reportValidity())) return;
    const quotaBytes = access === 'approved' ? Math.round(Number(new FormData(form).get('quota')) * 1e9) : undefined;
    setBusy(true); setError(''); setNotice('');
    try {
      await request(`/users/${encodeURIComponent(user.userId)}/sftp`, { method: 'POST', body: JSON.stringify({ access, quotaBytes }) });
      await load();
      setNotice(access === 'approved' ? `SFTP approved for ${user.username}.` : access === 'declined' ? `Request from ${user.username} declined.` : `SFTP turned off for ${user.username}. Files are kept.`);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  // Waiting requests first, oldest first.
  const users = [...(data?.users || [])].sort((a, b) => (a.sftpRequestedAt || Infinity) - (b.sftpRequestedAt || Infinity));
  const pending = users.filter(user => user.sftpAccess === 'requested').length;
  return <section className="admin-panel"><div className="admin-section-heading"><h2>Users & SFTP storage</h2><button disabled={busy} onClick={refresh}>Refresh</button></div>
    <p>SFTP is off for every account until you approve it. Default capacity: 5 GB (1 GB = 1,000,000,000 bytes). Turning SFTP off refuses sign-in and keeps the files. Website and successful SFTP activity extend the same inactivity deadline. Never expires prevents inactivity expiry; it does not lock login.</p>
    <p>Expired accounts lose access and personal SFTP files are deleted without retention. Personal files are not included in website backups.</p>
    {error && <p role="alert" className="admin-error">{error}</p>}{notice && <p role="status">{notice}</p>}
    {!data ? <p>Loading users…</p> : <>
      <p role="status">SFTP: {!data.sftp.enabled ? 'Not configured' : data.sftp.available ? `Available · usage sampled ${stamp(data.sftp.lastReportAt)}` : 'Unavailable · usage is not current'}{data.sftp.error ? ` · ${data.sftp.error}` : ''}</p>
      {pending > 0 && <p role="status" className="admin-notice"><strong>{pending} SFTP request{pending === 1 ? '' : 's'} waiting.</strong> Listed first below.</p>}
      {!data.users.length && <p>No active accounts.</p>}
      {users.map(user => <form key={`${user.userId}:${user.quotaBytes}:${user.neverExpires}:${user.sftpAccess}`} className="admin-panel" onSubmit={event => save(event, user)}>
        <h3 style={{ overflowWrap: 'anywhere' }}>{user.username} {user.sftpAccess === 'requested' && <span className="admin-badge">SFTP request</span>}</h3>
        <p>SFTP: {SFTP_STATUS[user.sftpAccess]}{user.sftpRequestedAt ? ` · asked ${new Date(user.sftpRequestedAt).toLocaleString()}` : ''}</p>
        <p>Created: {stamp(user.createdAt)}<br />Last activity: {stamp(user.lastActivityAt)}<br />Effective expiry: {user.expired ? 'Expired · removal pending' : stamp(user.expiresAt)}<br />Used: {size(user.usedBytes)} / {size(user.quotaBytes)}</p>
        <div className="admin-toolbar"><label>Capacity (GB)<input name="quota" type="number" min="0.000000001" max="1000000" step="0.000000001" required defaultValue={user.quotaBytes / 1e9} disabled={busy || user.expired} /></label>
          <label><input name="neverExpires" type="checkbox" defaultChecked={user.neverExpires} disabled={busy || user.expired} />Never expires</label>
          <button disabled={busy || user.expired}>Save account policy</button>
          {user.sftpAccess !== 'approved' && <button type="button" disabled={busy || user.expired} onClick={event => decide(event, user, 'approved')}>Approve SFTP</button>}
          {user.sftpAccess === 'requested' && <button type="button" className="admin-secondary" disabled={busy || user.expired} onClick={event => decide(event, user, 'declined')}>Decline</button>}
          {user.sftpAccess === 'approved' && <button type="button" className="admin-secondary" disabled={busy || user.expired} onClick={event => decide(event, user, 'off')}>Turn SFTP off</button>}</div>
        <p className="admin-muted">Quota changes disconnect existing SFTP sessions on the next healthy sweep. Reducing below usage keeps existing files but blocks further growth. Removing Never expires uses the original last activity and may expire the account.</p>
      </form>)}
    </>}
  </section>;
}
