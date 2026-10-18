import { useEffect, useState } from 'react';

const api = '/api/admin';

export default function Admin() {
  const [credentials, setCredentials] = useState({ username: '', password: '' });
  const [session, setSession] = useState(null);
  const [error, setError] = useState('');
  const [count, setCount] = useState(1);
  const [invites, setInvites] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [archives, setArchives] = useState([]);

  const request = async (path, options = {}) => {
    const response = await fetch(`${api}${path}`, {
      ...options,
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(session ? { Authorization: `Bearer ${session.token}` } : {}), ...options.headers }
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || `Request failed (${response.status})`);
    }
    return response.status === 204 ? null : response.json();
  };

  const refresh = async () => {
    const [accountData, archiveData] = await Promise.all([
      request('/accounts'), request('/archives')
    ]);
    setAccounts(accountData.archived || []);
    setArchives(archiveData.archives || []);
  };

  useEffect(() => {
    if (session) refresh().catch(err => setError(err.message));
  // Session changes only when logging in or out.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  const login = async (event) => {
    event.preventDefault();
    setError('');
    try {
      const response = await fetch(`${api}/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials)
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Login failed');
      setSession(data);
      setCredentials(value => ({ ...value, password: '' }));
    } catch (err) { setError(err.message); }
  };

  const createInvites = async (event) => {
    event.preventDefault();
    try {
      const data = await request('/invites', { method: 'POST', body: JSON.stringify({ count: Number(count) }) });
      setInvites(data.invites || []);
      await navigator.clipboard?.writeText(data.invites.map(item => item.code).join('\n')).catch(() => {});
      setError('');
    } catch (err) { setError(err.message); }
  };

  const restore = async (userId) => {
    try {
      await request(`/accounts/${encodeURIComponent(userId)}/restore`, { method: 'POST' });
      await refresh();
    } catch (err) { setError(err.message); }
  };

  const runArchives = async () => {
    try {
      await request('/archives/run', { method: 'POST', body: JSON.stringify({}) });
      await refresh();
    } catch (err) { setError(err.message); }
  };

  const downloadArchive = async (archive) => {
    try {
      const response = await fetch(`${api}/archives/${archive.tier}/${encodeURIComponent(archive.name)}`, {
        headers: { Authorization: `Bearer ${session.token}` }
      });
      if (!response.ok) throw new Error('Archive download failed');
      const link = document.createElement('a');
      const url = URL.createObjectURL(await response.blob());
      link.href = url; link.download = archive.name; link.click(); URL.revokeObjectURL(url);
    } catch (err) { setError(err.message); }
  };

  const logout = async () => {
    try { await request('/logout', { method: 'POST' }); } catch { /* clear local admin session */ }
    setSession(null); setInvites([]); setAccounts([]); setArchives([]);
  };

  return (
    <main style={{ minHeight: '100vh', padding: '2rem', background: 'var(--bg-primary)', color: 'var(--text-primary)' }}>
      <div style={{ maxWidth: 900, margin: '0 auto' }}>
        <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div><h1>Administration</h1><p>Separate administrator console · use locally or through the Tailnet.</p></div>
          {session && <button onClick={logout}>Sign out</button>}
        </header>
        {error && <p role="alert" style={{ color: '#ef4444' }}>{error}</p>}
        {!session ? (
          <form onSubmit={login} style={{ display: 'grid', gap: '1rem', maxWidth: 360, marginTop: '3rem' }}>
            <label>Administrator account<input required autoComplete="username" value={credentials.username} onChange={e => setCredentials({ ...credentials, username: e.target.value })} /></label>
            <label>Password<input required type="password" autoComplete="current-password" value={credentials.password} onChange={e => setCredentials({ ...credentials, password: e.target.value })} /></label>
            <button type="submit">Sign in</button>
          </form>
        ) : (
          <div style={{ display: 'grid', gap: '2rem', marginTop: '2rem' }}>
            <section>
              <h2>Registration invitations</h2>
              <form onSubmit={createInvites} style={{ display: 'flex', gap: '0.75rem' }}>
                <label>Codes to create <input type="number" min="1" max="1000" value={count} onChange={e => setCount(e.target.value)} /></label>
                <button type="submit">Generate</button>
              </form>
              {invites.map(invite => <p key={invite.code}><code>{invite.code}</code> · expires {new Date(invite.expiresAt).toLocaleString()}</p>)}
            </section>
            <section>
              <h2>Archived accounts</h2>
              {accounts.length === 0 ? <p>No archived accounts.</p> : accounts.map(account => (
                <p key={account.userId}>{account.username} · {new Date(account.deletedAt).toLocaleString()} <button onClick={() => restore(account.userId)}>Restore</button></p>
              ))}
            </section>
            <section>
              <h2>Archives</h2>
              <button onClick={runArchives}>Run due archive jobs</button>
              {archives.length === 0 ? <p>No bundles yet.</p> : archives.map(archive => (
                <p key={`${archive.tier}/${archive.name}`}>{archive.tier} · {archive.name} · SHA-256 {archive.sha256}
                  <button onClick={() => downloadArchive(archive)}>Download</button>
                </p>
              ))}
            </section>
          </div>
        )}
      </div>
    </main>
  );
}
