import { useEffect, useRef, useState } from 'react';

const fields = ['backupIntervalDays', 'backupRetentionCount', 'backupDestination', 'backupNameFormat', 'messageRetentionMonths', 'cleanupIntervalDays'];
const time = value => value ? new Date(value).toLocaleString() : 'Not available';
const draftOf = view => ({...Object.fromEntries(['revision', ...fields].map(key => [key, view.settings[key] ?? ''])), backupDestination: view.backupProjectRelativeLocation, backupNameFormat: view.settings.backupNameFormat || view.defaultBackupNameFormat});
const previewName = (pattern, now) => {
  const date = new Date(now), pad = value => String(value).padStart(2, '0');
  const tokens = { yyyy: String(date.getUTCFullYear()).padStart(4, '0'), yy: pad(date.getUTCFullYear() % 100), MM: pad(date.getUTCMonth() + 1), dd: pad(date.getUTCDate()), HH: pad(date.getUTCHours()), mm: pad(date.getUTCMinutes()), ss: pad(date.getUTCSeconds()) };
  return `${(pattern || 'dd-MM-yyyy_HH-mm-ss').replace(/yyyy|yy|MM|dd|HH|mm|ss/g, token => tokens[token])}.zip.bak`;
};
const previewLocation = (root, location) => {
  const relative = location.replace(/^\.\//, '').replace(/\/$/, '');
  return relative && relative.split('/').every(part => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(part) && part !== '..' && part !== '.') ? `${root}/${relative}` : 'Enter a valid project-relative folder';
};

export default function StorageSettings({ request }) {
  const [view, setView] = useState(null);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState('');
  const operation = useRef(false);
  const alive = useRef(true);
  const load = async () => {
    if (operation.current) return;
    operation.current = true; setBusy(true); setError(''); setConflict(false);
    try { const next = await request('/storage', { cache: 'no-store' }); if (alive.current) { setView(next); setDraft(draftOf(next)); } }
    catch (failure) { if (alive.current) { setError(failure.message); setConflict(failure.status === 409); } }
    finally { operation.current = false; if (alive.current) setBusy(false); }
  };
  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    request('/storage', { signal: controller.signal, cache: 'no-store' }).then(next => {
      if (!controller.signal.aborted) { setView(next); setDraft(draftOf(next)); }
    }).catch(failure => { if (!controller.signal.aborted) setError(failure.message); });
    return () => { alive.current = false; controller.abort(); };
  }, [request]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 5000); return () => clearTimeout(timer); }, [notice]);
  const save = async event => {
    event.preventDefault();
    if (operation.current) return;
    operation.current = true; setBusy(true); setError(''); setConflict(false); setNotice('');
    const input = Object.fromEntries(Object.entries(draft).map(([key, value]) => [key,
      ['backupDestination', 'backupNameFormat'].includes(key) ? value : key === 'backupRetentionCount' && value === '' ? null : Number(value)]));
    try {
      const next = await request('/storage', { method: 'POST', body: JSON.stringify(input) });
      if (alive.current) { setView(next); setDraft(draftOf(next)); setNotice('Policy saved. No immediate cleanup, restore or restart was performed.'); }
    } catch (failure) { if (alive.current) { setError(failure.message); setConflict(failure.status === 409); } }
    finally { operation.current = false; if (alive.current) setBusy(false); }
  };
  const changed = draft && view && JSON.stringify(draft) !== JSON.stringify(draftOf(view));
  return <section className="admin-panel admin-storage" style={{ overflowWrap: 'anywhere' }}>
    <div className="admin-section-heading"><h2>Storage &amp; maintenance</h2><button className="admin-secondary" disabled={busy} onClick={load}>{busy ? 'Working…' : 'Reload saved policy & status'}</button></div>
    {error && <p className="admin-alert" role="alert">{error} {conflict ? 'Your edits are preserved. Reload to resolve the revision conflict (discards edits).' : view ? 'Your edits are preserved. Correct the value and save again.' : 'Use Reload to retry.'}</p>}
    {notice && <p className="admin-notice" role="status">{notice}</p>}
    {!view && !error && <p role="status">Loading storage policy…</p>}
    {view && <>
      <p role="status">{view.backupReady ? 'Backup configured' : 'Setup required: choose backup destination and retention. No backup is scheduled.'}</p>
      <p>Users and administrators are logged out on every backend restart. This policy is fixed.</p>
      <dl><dt>Saved revision</dt><dd>{view.settings.revision} · {view.settings.actor || 'Initial policy'} · {time(view.settings.changedAt)}</dd>
        <dt>Saved backup policy</dt><dd>Every {view.settings.backupIntervalDays} days · keep {view.settings.backupRetentionCount ?? 'not configured'} verified snapshots · {view.backupResolvedDestination || 'destination not configured'}</dd>
        <dt>Saved message policy</dt><dd>{view.settings.messageRetentionMonths} calendar month(s), checked every {view.settings.cleanupIntervalDays} days</dd>
        <dt>Next backup due</dt><dd>{time(view.nextBackup)}</dd><dt>Next cleanup due</dt><dd>{time(view.nextCleanup)}</dd>
        <dt>Current saved-policy message cutoff (UTC)</dt><dd>{new Date(view.cutoff).toISOString()}</dd></dl>
      <p className="admin-muted">Due jobs are checked every {view.schedulerPollSeconds} seconds while the backend runs; downtime or busy storage delays execution. Calendar cutoffs use UTC and clamp to the last valid day of the target month.</p>
      <form className="admin-form" onSubmit={save}>
        {[['backupIntervalDays', 'Backup interval (days)', 365], ['backupRetentionCount', 'Verified backup snapshots to keep (setup required)', 100], ['messageRetentionMonths', 'Message retention (calendar months)', 120], ['cleanupIntervalDays', 'Message cleanup interval (days)', 365]].map(([key, label, max]) => <label key={key}>{label}<input type="number" min="1" max={max} step="1" required={key !== 'backupRetentionCount'} value={draft[key]} disabled={busy} onChange={event => setDraft({ ...draft, [key]: event.target.value })} /></label>)}
        <label>Backup location<input value={draft.backupDestination} maxLength="128" placeholder="./data/backups/" required disabled={busy} onChange={event => setDraft({ ...draft, backupDestination: event.target.value })} /></label>
        <p>Actual location: <output>{previewLocation(view.projectRoot, draft.backupDestination)}</output></p>
        <p>Relative to the project folder, not the process working directory. ./ and a trailing / are accepted. Changing location does not move or delete old backups.</p>
        {view.settings.backupLocationVersion !== 2 && <p>Legacy location preserved. Saving this displayed project-relative location upgrades the setting without moving existing backups.</p>}
        <label>Backup name format (UTC)<input value={draft.backupNameFormat} maxLength="96" placeholder="dd-MM-yyyy_HH-mm-ss" disabled={busy} onChange={event => setDraft({ ...draft, backupNameFormat: event.target.value })} /></label>
        <p>Backup name: <output>{previewName(draft.backupNameFormat, view.backupPreviewTime)}</output></p>
        <p>Numeric tokens: yyyy or yy (year), MM (month), dd (day), HH (24-hour), mm (minute), ss (second). Safe letters, digits, _ and - are literals. Blank uses dd-MM-yyyy_HH-mm-ss; omitted components are not added. .zip.bak is fixed; collisions fail without overwriting.</p>
        <p>Backup retention removes only older verified snapshots in the selected destination, never the last verified recovery point. Changing destination does not remove snapshots from the previous destination. Same-disk backups do not protect against disk loss.</p>
        <p>{changed ? 'Unsaved changes. ' : 'Saved values shown. '}Saving shorter retention does not delete messages now; the new cutoff applies at the next configured cleanup. Message cleanup does not purge attachment or account archive bytes.</p>
        <button type="submit" disabled={busy || !changed}>{busy ? 'Saving…' : 'Save policy'}</button>
      </form>
      <h3>Recorded maintenance outcomes</h3>
      {['backup', 'cleanup'].map(kind => { const result = view.settings.status[kind]; return <section key={kind}><h4>{kind === 'backup' ? 'Backup' : 'Message cleanup'}</h4>{!result ? <p>No attempt recorded.</p> : <><p>Last attempt: {time(result.lastAttempt)} · Last success: {time(result.lastSuccess)}</p>{result.running && <p role="status">An attempt started; completion has not been recorded. It may have been interrupted.</p>}{result.error && <p className="admin-alert">{result.error}</p>}{result.recoveryPoint && <p>Recovery point: {result.recoveryPoint}</p>}{result.cutoff && <p>Last cutoff: {new Date(result.cutoff).toISOString()} · Messages deleted: {result.deleted}</p>}</>}</section>; })}
    </>}
  </section>;
}
