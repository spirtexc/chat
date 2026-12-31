import { useEffect, useRef, useState } from 'react';

const date = value => new Date(value).toLocaleString();
const readText = read => `${date(read.at)} · ${read.admin} read ${read.what}` +
  (read.user ? ` of ${read.user}` : '') + (read.with ? ` with ${read.with}` : '') + (read.group ? ` of group ${read.group}` : '') +
  (read.fileName ? ` "${read.fileName}"` : '') + ` (${read.count})`;

// Model output is shown as plain text only: React escapes it and nothing is
// turned into markup or links.
export default function AdminAgent({ request, reminders, pending, onRefresh }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [question, setQuestion] = useState('');
  const [privateAccess, setPrivateAccess] = useState(false);
  const [waiting, setWaiting] = useState('');
  const [version, setVersion] = useState(0);
  const end = useRef(null);
  const [host, setHost] = useState('');
  // Reload when a new site starts waiting.
  const waitingHosts = pending.map(item => item.host).join();

  useEffect(() => {
    const controller = new AbortController();
    request('/agent', { signal: controller.signal }).then(setStatus)
      .catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [request, version, waitingHosts]);

  const count = status?.history.length || 0;
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [count, waiting]);

  const clearMemory = async item => {
    if (!window.confirm(`Clear what the assistant remembers for ${item.name}? This cannot be undone.`)) return;
    setError('');
    try { await request('/agent/memory/clear', { method: 'POST', body: JSON.stringify({ kind: item.kind, id: item.id }) }); }
    catch (err) { setError(err.message); }
    setVersion(value => value + 1);
  };

  const setSite = async (name, to) => {
    setError('');
    try {
      await request('/agent/sites', { method: 'POST', body: JSON.stringify({ host: name, status: to }) });
      setHost('');
    } catch (err) { setError(err.message); }
    setVersion(value => value + 1);
    onRefresh();
  };

  const ask = async event => {
    event.preventDefault();
    const text = question.trim();
    if (!text || waiting) return;
    const allowed = privateAccess;
    // The switch covers one question only.
    setPrivateAccess(false); setWaiting(text); setError('');
    try {
      await request('/agent/ask', { method: 'POST', body: JSON.stringify({ question: text, privateAccess: allowed }) });
      setQuestion('');
    } catch (err) { setError(err.message); }
    finally { setWaiting(''); setVersion(value => value + 1); onRefresh(); }
  };

  return <>
    <section className="admin-panel">
      <div className="admin-section-heading"><h2>Needs attention <span className="admin-badge">{reminders.length}</span></h2><button className="admin-secondary" onClick={onRefresh}>Check again</button></div>
      {reminders.length ? <ul className="admin-reminders">{reminders.map(item => <li key={item.id} className={`admin-reminder-${item.level}`}>{item.text}<small>{date(item.at)}</small></li>)}</ul>
        : <p className="admin-empty">Nothing to handle: no recent server errors, repeated failed sign-ins, failed backup or low disk space.</p>}
    </section>
    {error && <p className="admin-alert" role="alert">{error}</p>}
    {status && <section className="admin-panel">
      <h2>Web sites <span className="admin-badge">{status.sites.pending.length} waiting</span></h2>
      <p className="admin-muted">The agents contact only approved sites. Anything else is refused and listed here. Approval covers that exact host name, and every page on it.</p>
      {[['pending', 'Waiting for approval'], ['approved', 'Approved'], ['denied', 'Denied']].map(([kind, title]) => <div key={kind}>
        <h3>{title} ({status.sites[kind].length})</h3>
        <ul className="admin-reminders">{status.sites[kind].map(site => <li key={site.host}>
          <code className="admin-web-value">{site.host}</code>
          {site.url && <small>Asked by {site.by === 'admin' ? 'the admin agent' : `user ${site.name}`}: <span className="admin-web-value">{site.url}</span></small>}
          <small>{date(site.at)}</small>
          <span className="admin-actions">
            {kind !== 'approved' && <button onClick={() => setSite(site.host, 'approved')}>Approve</button>}
            {kind !== 'denied' && <button className="admin-secondary" onClick={() => setSite(site.host, 'denied')}>Deny</button>}
            <button className="admin-secondary" onClick={() => setSite(site.host, 'removed')}>Remove</button>
          </span>
        </li>)}</ul>
      </div>)}
      <form className="admin-form" onSubmit={event => { event.preventDefault(); setSite(host.trim(), 'approved'); }}>
        <label>Host name to approve<input required maxLength="253" value={host} onChange={event => setHost(event.target.value)} placeholder="api.tavily.com" /></label>
        <button type="submit" disabled={!host.trim()}>Approve site</button>
      </form>
    </section>}
    <section className="admin-panel">
      <h2>Agent chat</h2>
      <p className="admin-muted">The agent remembers questions asked with the private chat switch off. Type /memory to list what it keeps, or /memory delete 3.</p>
      {!status ? <p role="status">Loading…</p> : <>
        {!status.enabled && <p className="admin-alert">The agent is off. {status.reason}</p>}
        {status.enabled && <p className="admin-muted">Model {status.model}. Web search {status.web.search ? 'available' : 'unavailable'}. Questions and the data the agent reads leave this server and may be recorded by NVIDIA; web requests to approved sites also leave it.</p>}
        {!status.bot.enabled && status.enabled && <p className="admin-alert">Chat assistant off: {status.bot.reason}</p>}
        <ol className="admin-conversation" aria-live="polite">
          {status.history.map((item, index) => <li key={`${item.at}-${index}`}>
            <p className="admin-question">{item.question}{item.privateAccess && <span className="admin-badge">private chats allowed</span>}</p>
            <p className={item.failed ? 'admin-answer admin-answer-failed' : 'admin-answer'}>{item.answer}</p>
            {item.reads.map((read, i) => <p key={i} className="admin-read">Recorded: {readText(read)}</p>)}
            {item.actions.map((action, i) => <p key={i} className="admin-action">{action}</p>)}
          </li>)}
          {waiting && <li><p className="admin-question">{waiting}</p><p className="admin-muted" role="status">Working…</p></li>}
          <li ref={end} aria-hidden="true" />
        </ol>
        <form className="admin-form" onSubmit={ask}>
          <label>Question<textarea required rows="3" maxLength="2000" value={question} disabled={!!waiting} onChange={event => setQuestion(event.target.value)} /></label>
          <label className="admin-checkbox"><input type="checkbox" role="switch" checked={privateAccess} disabled={!status.enabled || !!waiting} onChange={event => setPrivateAccess(event.target.checked)} />Allow reading private chats for this question (recorded)</label>
          <button type="submit" disabled={!!waiting || !question.trim()}>{waiting ? 'Waiting…' : 'Ask'}</button>
        </form>
      </>}
    </section>
    {status && <section className="admin-panel">
      <h2>Assistant memory</h2>
      <p className="admin-muted">What the chat assistant keeps for each private chat and group. Reading it needs the private chat switch.</p>
      {status.memory.length ? <ul className="admin-reminders">{status.memory.map(item => <li key={`${item.kind}-${item.id}`}>
        <span>{item.kind === 'dm' ? 'User' : 'Group'} {item.name} <small>{(item.bytes / 1024).toFixed(1)} KB</small></span>
        <span className="admin-actions"><button className="admin-secondary" onClick={() => clearMemory(item)}>Clear</button></span>
      </li>)}</ul> : <p className="admin-empty">The assistant remembers nothing yet.</p>}
    </section>}
    {status && <section className="admin-panel">
      <h2>Private reads <span className="admin-badge">{status.reads.length}</span></h2>
      {status.reads.length ? <ul className="admin-reads">{status.reads.map((read, index) => <li key={index}>{readText(read)}</li>)}</ul>
        : <p className="admin-empty">The agent has not read any private content.</p>}
    </section>}
  </>;
}
