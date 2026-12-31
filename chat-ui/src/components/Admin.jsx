import { useCallback, useEffect, useRef, useState } from 'react';
import './Admin.css';
import StorageSettings from './StorageSettings.jsx';
import UserStorage from './UserStorage.jsx';
import BetaUsers from './BetaUsers.jsx';
import AdminAgent from './AdminAgent.jsx';
import { AdminInviteCard } from './InviteCard.jsx';
import { sortInvitations } from '../utils/invitations.js';

const api = '/api/admin';
const pages = [
  ['overview', 'Overview', 'Console summary'],
  ['users', 'Users & SFTP', 'Capacity and account expiry'],
  ['beta', 'Beta', 'Who gets new features first'],
  ['accounts', 'Archived accounts', 'Find and restore accounts'],
  ['conversations', 'Conversation records', 'Website conversations'],
  ['agent', 'Agent', 'Reminders, logs and accounts'],
  ['invites', 'Registration invitations', 'Generate access codes'],
  ['storage', 'Storage & maintenance', 'Durable storage and maintenance policies'],
  ['archives', 'Archive bundles', 'Weekly and monthly bundles'],
];
const date = value => value ? new Date(value).toLocaleString() : 'Not available';
const bytes = value => {
  if (!Number.isFinite(value)) return 'Not available';
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 ** 2).toFixed(1)} MB`;
};

export default function Admin() {
  const [credentials, setCredentials] = useState({ username: '', password: '' });
  const [session, setSession] = useState(null);
  const [page, setPage] = useState('overview');
  const [error, setError] = useState('');
  const [feedbackNotice, setFeedbackNotice] = useState(null);
  const notice = feedbackNotice?.page === page ? feedbackNotice.text : '';
  const setNotice = text => setFeedbackNotice(text ? { text, page } : null);
  const navigate = destination => {
    setFeedbackNotice(null); setError(''); setPage(destination);
  };
  const [busy, setBusy] = useState('');
  const operation = useRef(false);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [count, setCount] = useState(1);
  const [invites, setInvites] = useState([]);
  const [inviteHistory, setInviteHistory] = useState([]);
  const [showUnusable, setShowUnusable] = useState(false);
  const [inviteSort, setInviteSort] = useState({ field: 'createdAt', direction: 'descending' });
  const [inviteLoading, setInviteLoading] = useState(false);
  const [inviteError, setInviteError] = useState('');
  const [inventoryVersion, setInventoryVersion] = useState(0);
  const [openInvite, setOpenInvite] = useState(null);
  const [accounts, setAccounts] = useState([]);
  const [archives, setArchives] = useState([]);
  const [accountSearch, setAccountSearch] = useState('');
  const [accountId, setAccountId] = useState('');
  const [archiveSearch, setArchiveSearch] = useState('');
  const [tier, setTier] = useState('all');
  const [archiveId, setArchiveId] = useState('');
  const [sftpPending, setSftpPending] = useState(0);
  const [reminders, setReminders] = useState([]);
  const [pending, setPending] = useState([]);
  const [reminderCheck, setReminderCheck] = useState(0);
  const checkReminders = useCallback(() => setReminderCheck(value => value + 1), []);
  const token = session?.token;

  useEffect(() => {
    if (!feedbackNotice) return;
    const timer = setTimeout(() => setFeedbackNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [feedbackNotice]);

  const request = useCallback(async (path, options = {}) => {
    const response = await fetch(`${api}${path}`, {
      ...options,
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers },
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const failure = new Error(data.error || `Request failed (${response.status})`);
      failure.status = response.status;
      throw failure;
    }
    return response.status === 204 ? null : response.json();
  }, [token]);

  const refresh = useCallback(async (signal) => {
    setLoading(true);
    try {
      const [accountData, archiveData, userData] = await Promise.all([
        request('/accounts', { signal }), request('/archives', { signal }), request('/users', { signal }),
      ]);
      if (signal?.aborted) return;
      setSftpPending((userData.users || []).filter(user => user.sftpAccess === 'requested').length);
      setAccounts(accountData.archived || []);
      setArchives(archiveData.archives || []);
      setLoaded(true);
      setUpdatedAt(Date.now());
    } finally { if (!signal?.aborted) setLoading(false); }
  }, [request]);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    refresh(controller.signal).catch(err => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [token, refresh]);

  useEffect(() => {
    if (!token || page !== 'invites') return;
    const controller = new AbortController();
    const load = async () => {
      setInviteLoading(true); setInviteError('');
      try {
        const data = await request(`/invites?includeUnusable=${showUnusable}`, { signal: controller.signal });
        if (!controller.signal.aborted) setInviteHistory(data.invites || []);
      } catch (err) {
        if (!controller.signal.aborted) setInviteError(err.message);
      } finally { if (!controller.signal.aborted) setInviteLoading(false); }
    };
    load();
    const timer = setInterval(load, 15000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [token, page, showUnusable, inventoryVersion, request]);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    const load = () => request('/agent/reminders', { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setReminders(data.reminders || []); setPending(data.pending || []); } })
      .catch(() => {});
    load();
    const timer = setInterval(load, 10000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [token, reminderCheck, request]);

  const perform = async (name, action) => {
    if (operation.current) return;
    operation.current = true;
    setBusy(name); setError(''); setNotice('');
    try { await action(); }
    catch (err) { setError(err.message); }
    finally { operation.current = false; setBusy(''); }
  };

  const login = event => {
    event.preventDefault();
    perform('login', async () => {
      const data = await request('/login', { method: 'POST', body: JSON.stringify(credentials) });
      setSession(data);
      setCredentials(value => ({ ...value, password: '' }));
    });
  };
  const logout = () => perform('logout', async () => {
    let expired = false;
    try { await request('/logout', { method: 'POST' }); }
    catch (err) {
      if (err.status !== 401) throw err;
      expired = true;
    }
    setSession(null); setOpenInvite(null); setInvites([]); setAccounts([]); setArchives([]); setReminders([]); setPending([]);
    setInviteHistory([]); setShowUnusable(false); setInviteError('');
    setLoaded(false); setLoading(false); setUpdatedAt(null); setPage('overview');
    setAccountId(''); setArchiveId(''); setAccountSearch(''); setArchiveSearch(''); setTier('all');
    setFeedbackNotice({ page: 'overview', text: expired ? 'Your administrator session has expired. Sign in again.' : 'Signed out.' });
  });
  const createInvites = event => {
    event.preventDefault();
    perform('invites', async () => {
      const data = await request('/invites', { method: 'POST', body: JSON.stringify({ count: Number(count) }) });
      setInvites(data.invites || []);
      setInventoryVersion(value => value + 1);
      setNotice(`Generated ${(data.invites || []).length} invitation codes. Copy them below.`);
    });
  };
  const copyInvites = () => perform('copy', async () => {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard is unavailable. Select and copy the codes below manually.');
    try { await navigator.clipboard.writeText(invites.map(item => item.code).join('\n')); }
    catch { throw new Error('Could not copy. Select and copy the codes below manually.'); }
    setNotice('Invitation codes copied.');
  });
  const copyInvitation = item => perform(`copy-${item.id}`, async () => {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard is unavailable. Use a browser that supports clipboard access.');
    const data = await request(`/invites/${encodeURIComponent(item.id)}/code`, { cache: 'no-store' });
    try { await navigator.clipboard.writeText(data.code); }
    catch { throw new Error('Could not copy the invitation code. Allow clipboard access and try again.'); }
    setNotice('Invitation code copied.');
  });
  const showInvitation = item => perform(`show-${item.id}`, async () => {
    const data = await request(`/invites/${encodeURIComponent(item.id)}/code`, { cache: 'no-store' });
    setOpenInvite({ id: item.id, code: data.code, expiresAt: item.expiresAt, status: item.status });
  });
  const toggleInviteSort = field => setInviteSort(current => ({
    field, direction: current.field === field && current.direction === 'ascending' ? 'descending' : 'ascending',
  }));
  const visibleInvites = sortInvitations(inviteHistory.filter(item => showUnusable || item.status === 'active'), inviteSort);
  const restore = account => perform('restore', async () => {
    await request(`/accounts/${encodeURIComponent(account.userId)}/restore`, { method: 'POST' });
    setNotice(`Account ${account.username} restored.`);
    await refresh();
    setAccountId('');
  });
  const runArchives = () => perform('run', async () => {
    await request('/archives/run', { method: 'POST', body: JSON.stringify({}) });
    setNotice('Due archive jobs finished. If nothing was due, no new bundle was created.');
    await refresh();
  });
  const downloadArchive = archive => perform('download', async () => {
    const response = await fetch(`${api}/archives/${archive.tier}/${encodeURIComponent(archive.name)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || `Archive download failed (${response.status})`);
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url; link.download = archive.name;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice('Download requested in your browser.');
  });

  const selectedAccount = accounts.find(item => item.userId === accountId);
  const selectedArchive = archives.find(item => `${item.tier}/${item.name}` === archiveId);
  const visibleAccounts = accounts.filter(item => `${item.username} ${item.userId}`.toLowerCase().includes(accountSearch.toLowerCase()));
  const visibleArchives = archives.filter(item => (tier === 'all' || item.tier === tier) && item.name.toLowerCase().includes(archiveSearch.toLowerCase()));
  const title = pages.find(item => item[0] === page);
  const dataState = loading ? 'Loading records…' : !loaded ? 'Records could not be loaded. Use Refresh to retry.' : null;

  return (
    <main className={`admin-root ${session ? '' : 'admin-signed-out'}`}>
      {!session ? <section className="admin-login admin-panel">
        <span className="admin-eyebrow">SPICHAT ADMIN</span>
        <h1>Welcome back</h1>
        <p className="admin-muted">Sign in to the separate administrator console. Use locally or through the Tailnet.</p>
        {error && <p className="admin-alert" role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <form onSubmit={login} className="admin-form">
          <label>Administrator account<input required autoComplete="username" value={credentials.username} onChange={e => setCredentials({ ...credentials, username: e.target.value })} /></label>
          <label>Password<input required type="password" autoComplete="current-password" value={credentials.password} onChange={e => setCredentials({ ...credentials, password: e.target.value })} /></label>
          <button disabled={!!busy} type="submit">{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
      </section> : <div className="admin-shell">
        <aside className="admin-sidebar">
          <a className="admin-brand" href="#admin-content">SPICHAT<span>Admin</span></a>
          <nav aria-label="Administration pages">
            {pages.map(([id, label]) => <button key={id} className={page === id ? 'admin-nav-active' : ''} aria-current={page === id ? 'page' : undefined} onClick={() => navigate(id)}>{label}{id === 'users' && sftpPending > 0 && <> <span className="admin-badge" aria-label={`${sftpPending} SFTP requests waiting`}>{sftpPending}</span></>}{id === 'agent' && reminders.length + pending.length > 0 && <> <span className="admin-badge" aria-label={`${reminders.length} reminders, ${pending.length} sites waiting for approval`}>{reminders.length + pending.length}</span></>}</button>)}
          </nav>
          <div className="admin-session"><strong>{session.username || 'Administrator'}</strong><span>Session ends {date(session.expiresAt)}</span><button className="admin-secondary" disabled={!!busy || loading} onClick={logout}>{busy === 'logout' ? 'Signing out…' : 'Sign out'}</button></div>
        </aside>
        <div className="admin-workspace" id="admin-content">
          <header className="admin-header"><div><p className="admin-eyebrow">ADMIN CONSOLE</p><h1>{title[1]}</h1><p className="admin-muted">{title[2]}</p></div><button className="admin-secondary" disabled={!!busy || loading} onClick={() => perform('refresh', () => refresh())}>{loading ? 'Refreshing…' : 'Refresh'}</button></header>
          <div className="admin-feedback" aria-live="polite">{error && <p className="admin-alert" role="alert">{error}</p>}{notice && <p className="admin-notice" role="status">{notice}</p>}</div>
          {page === 'overview' && <>
            <div className="admin-stats">
              {[['Archived accounts', accounts.length, 'accounts'], ['Archive bundles', archives.length, 'archives'], ['Bundle storage', bytes(archives.reduce((sum, item) => sum + (Number(item.size) || 0), 0)), 'archives']].map(([label, value, destination]) => <button className="admin-stat" key={label} onClick={() => navigate(destination)}><span>{label}</span><strong>{loaded ? value : '—'}</strong><small>View records →</small></button>)}
            </div>
            <section className="admin-panel"><h2>Available tools</h2><p className="admin-muted">Counts describe only fetched archived accounts and archive bundles, not all users or total server storage.</p>{dataState && <p role="status">{dataState}</p>}<p className="admin-timestamp">Last successful refresh: {date(updatedAt)}</p><div className="admin-shortcuts"><button onClick={() => navigate('invites')}>Generate invitations</button><button className="admin-secondary" onClick={() => navigate('accounts')}>Review archived accounts</button></div></section>
            <section className="admin-panel"><h2>Conversation tools</h2><p>The Agent page investigates logs and accounts and reads private chats only when you allow it for a question. The separate website conversation records page is not connected yet.</p></section>
          </>}
          {page === 'accounts' && <>
            <p className="admin-muted">This endpoint lists archived accounts only. It is not a directory of active users.</p>
            <label className="admin-search">Search archived accounts<input type="search" placeholder="Username or account ID" value={accountSearch} onChange={e => setAccountSearch(e.target.value)} /></label>
            {dataState && <p role="status">{dataState}</p>}
            {loaded && <div className="admin-split"><section className="admin-panel"><h2>Accounts <span className="admin-badge">{visibleAccounts.length}</span></h2>{visibleAccounts.length ? <ul className="admin-records">{visibleAccounts.map(account => <li key={account.userId}><button className={`admin-record ${accountId === account.userId ? 'admin-record-selected' : ''}`} aria-pressed={accountId === account.userId} onClick={() => setAccountId(account.userId)}><strong>{account.username}</strong><span>{account.userId}</span><small>Archived {date(account.deletedAt)}</small></button></li>)}</ul> : <p className="admin-empty">{accounts.length ? 'No accounts match your search.' : 'No archived accounts.'}</p>}</section><section className="admin-panel admin-details"><h2>Account details</h2>{selectedAccount ? <><dl><dt>Username</dt><dd>{selectedAccount.username}</dd><dt>Account ID</dt><dd>{selectedAccount.userId}</dd><dt>Archived</dt><dd>{date(selectedAccount.deletedAt)}</dd><dt>Reason</dt><dd>{selectedAccount.reason || 'Not provided'}</dd></dl><button disabled={!!busy || loading} onClick={() => restore(selectedAccount)}>{busy === 'restore' ? 'Restoring…' : 'Restore account'}</button></> : <p className="admin-empty">Select an account to view details and restore it.</p>}</section></div>}
          </>}
          {page === 'conversations' && <section className="admin-panel admin-unconnected"><span className="admin-badge">Not connected</span><h2>Website conversation records</h2><p>A dedicated space for reviewing website conversations. Conversation listing, search, message content and attachments are not connected.</p><p className="admin-muted">Administrator access to public, group and private conversations still needs a confirmed permission scope. No private conversation data is fetched.</p></section>}
          {page === 'agent' && <AdminAgent request={request} reminders={reminders} pending={pending} onRefresh={checkReminders} />}
          {page === 'invites' && <section className="admin-panel"><h2>Generate registration invitations</h2><p className="admin-muted">Click a masked token in the inventory to copy its full code, or Show to open it with its status. The inventory refreshes every 15 seconds. Invitation records persist across backend restarts; administrator login does not.</p><form onSubmit={createInvites} className="admin-toolbar"><label>Number of codes<input required type="number" min="1" max="1000" step="1" value={count} onChange={e => setCount(e.target.value)} /></label><button disabled={!!busy} type="submit">{busy === 'invites' ? 'Generating…' : 'Generate codes'}</button></form>{invites.length ? <><div className="admin-section-heading"><h3>Latest generated codes ({invites.length})</h3><button className="admin-secondary" disabled={!!busy} onClick={copyInvites}>Copy codes</button></div><ul className="admin-invites">{invites.map(invite => <li key={invite.code}><code>{invite.code}</code><span>Expires {date(invite.expiresAt)}</span></li>)}</ul></> : <p className="admin-empty">No codes generated in this session.</p>}
            <div className="admin-section-heading"><h3>Invitation history</h3><button className="admin-secondary" disabled={inviteLoading} onClick={() => setInventoryVersion(value => value + 1)}>Refresh invitations</button></div>
            <label className="admin-checkbox"><input type="checkbox" checked={showUnusable} onChange={event => { setInviteHistory([]); setShowUnusable(event.target.checked); }} />Show unusable codes / 顯示不可用的邀請碼（已過期、已兌換、已撤銷）</label>
            {inviteLoading && <p role="status">Loading invitations…</p>}
            {inviteError ? <p className="admin-alert" role="alert">{inviteError} Use Refresh invitations to retry.</p> : <div className="admin-invitation-table" tabIndex="0" role="region" aria-label="Invitation history"><table><thead><tr>{[['codePreview', 'Token'], ['createdAt', 'Generated'], ['createdBy', 'Generated by'], ['expiresAt', 'Expires'], ['status', 'Status']].map(([field, label]) => <th key={field} scope="col" onClick={() => toggleInviteSort(field)} aria-sort={inviteSort.field === field ? inviteSort.direction : 'none'}><button className="admin-sort">{label} <span aria-hidden="true">{inviteSort.field === field ? inviteSort.direction === 'ascending' ? '↑' : '↓' : '↕'}</span></button></th>)}</tr></thead><tbody>{visibleInvites.map(item => <tr key={item.id}><td><button className="admin-code-copy" disabled={!!busy} title="Copy full invitation code" aria-label={`Copy invitation ${item.codePreview}`} onClick={() => copyInvitation(item)}><code>{item.codePreview}</code></button> <button className="admin-secondary" disabled={!!busy} aria-label={`Show invitation ${item.codePreview}`} onClick={() => showInvitation(item)}>Show</button></td><td>{date(item.createdAt)}</td><td>{item.createdBy}</td><td>{date(item.expiresAt)}</td><td>{{ active: 'Active / 可使用', expired: 'Expired / 已經過期', redeemed: 'Redeemed / 已兌換', revoked: 'Revoked / 已撤銷' }[item.status] || 'Unknown'}</td></tr>)}</tbody></table>{!inviteLoading && !visibleInvites.length && <p className="admin-empty">No invitations match this filter.</p>}</div>}
          </section>}
          {page === 'users' && <UserStorage request={request} onPending={setSftpPending} />}
          {page === 'beta' && <BetaUsers request={request} />}
          {page === 'storage' && <StorageSettings request={request} />}
          {page === 'archives' && <>
            <section className="admin-panel"><div className="admin-section-heading"><h2>Archive bundles, not a full backup</h2><button disabled={!!busy || loading} onClick={runArchives}>{busy === 'run' ? 'Running jobs…' : 'Run due archive jobs'}</button></div><p className="admin-muted">These weekly and monthly bundles contain retained archive material. They do not represent a complete application backup and this page does not provide full-system restoration.</p></section>
            <div className="admin-toolbar"><label className="admin-search">Search bundles<input type="search" placeholder="Bundle filename" value={archiveSearch} onChange={e => setArchiveSearch(e.target.value)} /></label><label>Archive tier<select value={tier} onChange={e => setTier(e.target.value)}><option value="all">All tiers</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label></div>
            {dataState && <p role="status">{dataState}</p>}
            {loaded && <div className="admin-split"><section className="admin-panel"><h2>Bundles <span className="admin-badge">{visibleArchives.length}</span></h2>{visibleArchives.length ? <ul className="admin-records">{visibleArchives.map(archive => { const id = `${archive.tier}/${archive.name}`; return <li key={id}><button className={`admin-record ${archiveId === id ? 'admin-record-selected' : ''}`} aria-pressed={archiveId === id} onClick={() => setArchiveId(id)}><strong>{archive.name}</strong><span>{archive.tier} · {bytes(archive.size)}</span></button></li>; })}</ul> : <p className="admin-empty">{archives.length ? 'No bundles match your filters.' : 'No archive bundles yet.'}</p>}</section><section className="admin-panel admin-details"><h2>Bundle details</h2>{selectedArchive ? <><dl><dt>Filename</dt><dd>{selectedArchive.name}</dd><dt>Tier</dt><dd>{selectedArchive.tier}</dd><dt>Size</dt><dd>{bytes(selectedArchive.size)} ({selectedArchive.size} bytes)</dd><dt>SHA-256</dt><dd><code>{selectedArchive.sha256}</code></dd></dl><button disabled={!!busy || loading} onClick={() => downloadArchive(selectedArchive)}>{busy === 'download' ? 'Preparing download…' : 'Download bundle'}</button></> : <p className="admin-empty">Select a bundle to inspect its size and checksum or download it.</p>}</section></div>}
          </>}
        </div>
      </div>}
      {openInvite && <AdminInviteCard key={openInvite.id} invite={openInvite} request={request} onClose={() => setOpenInvite(null)} />}
    </main>
  );
}
