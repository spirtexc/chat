import { useCallback, useEffect, useState } from 'react';
import { betaLists } from '../utils/beta.js';

export default function BetaUsers({ request }) {
  const [users, setUsers] = useState(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async signal => {
    const result = await request('/users', { signal });
    if (!signal?.aborted) setUsers(result.users);
  }, [request]);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [load]);

  const run = async action => {
    setBusy(true); setError(''); setNotice('');
    try { await action(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const change = (user, beta) => run(async () => {
    await request(`/users/${encodeURIComponent(user.userId)}/beta`, { method: 'POST', body: JSON.stringify({ beta }) });
    await load();
    setNotice(beta ? `${user.username} is now a beta user.` : `${user.username} is no longer a beta user.`);
  });

  const lists = betaLists(users || [], search);
  const rows = (list, beta, empty) => list.length ? <ul className="admin-records">{list.map(user => <li key={user.userId} className="admin-beta-row">
    <span>{user.username}</span>
    <button className={beta ? 'admin-secondary' : undefined} disabled={busy} aria-label={beta ? `Remove ${user.username} from beta` : `Add ${user.username} to beta`} onClick={() => change(user, !beta)}>{beta ? 'Remove' : 'Add to beta'}</button>
  </li>)}</ul> : <p className="admin-empty">{search.trim() ? 'No accounts match your search.' : empty}</p>;

  return <>
    <section className="admin-panel">
      <div className="admin-section-heading"><h2>Staged rollout</h2><button className="admin-secondary" disabled={busy} onClick={() => run(() => load())}>Refresh</button></div>
      <p className="admin-muted">New features are released to beta users first. One list serves every feature. Changes apply at once.</p>
      <p className="admin-muted">Beta only today: the chat assistant <strong>agent</strong> (mentions, private messages and /memory). Others get a short notice that it is not open to them. Removing someone keeps what the assistant remembers. Your own Agent page is not affected.</p>
      {error && <p role="alert" className="admin-alert">{error}</p>}
      {notice && <p role="status" className="admin-notice">{notice}</p>}
      <label className="admin-search">Search accounts<input type="search" placeholder="Username or account ID" value={search} onChange={event => setSearch(event.target.value)} /></label>
    </section>
    {!users ? <p role="status">{error ? 'Accounts could not be loaded. Use Refresh to retry.' : 'Loading accounts…'}</p> : <div className="admin-split">
      <section className="admin-panel"><h2>Beta users <span className="admin-badge">{lists.beta.length}</span></h2>{rows(lists.beta, true, 'No beta users yet. Nobody can use the beta features.')}</section>
      <section className="admin-panel"><h2>Other accounts <span className="admin-badge">{lists.others.length}</span></h2>{rows(lists.others, false, 'Every account is a beta user.')}</section>
    </div>}
  </>;
}
