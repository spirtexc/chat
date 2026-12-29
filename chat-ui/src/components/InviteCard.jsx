import { useEffect, useRef, useState } from 'react';
import { inviteStatus } from '../utils/invitations.js';
import { useT } from '../utils/i18n.js';
import './InviteCard.css';

const STATUSES = ['unused', 'used', 'expired', 'revoked'];
const POLL_MS = 5000;

// Calls load() while the card is open and the page is visible; returns an error message.
function usePoll(load) {
  const latest = useRef(load);
  const [error, setError] = useState('');
  useEffect(() => { latest.current = load; });
  useEffect(() => {
    let stopped = false;
    const run = async () => {
      if (document.visibilityState === 'hidden') return;
      try { await latest.current(() => stopped); if (!stopped) setError(''); }
      catch { if (!stopped) setError('statusStale'); }
    };
    run();
    const timer = setInterval(run, POLL_MS);
    return () => { stopped = true; clearInterval(timer); };
  }, []);
  return error;
}

function InviteRow({ invite, autoCopied }) {
  const t = useT();
  const field = useRef(null);
  const [feedback, setFeedback] = useState(autoCopied ? 'copied' : '');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(invite.code);
      setFeedback('copied');
    } catch {
      // No clipboard (plain http, or permission denied): leave the code selected.
      field.current.focus();
      field.current.select();
      setFeedback('copyFailed');
    }
  };
  return (
    <li className="invite-item">
      <textarea ref={field} readOnly rows={2} value={invite.code} aria-label={t('inviteTitle')} onFocus={event => event.target.select()} />
      <div className="invite-meta">
        <span className={`invite-status invite-status-${invite.status}`}>{STATUSES.includes(invite.status) ? t(invite.status) : '?'}</span>
        <span>{t('expires', { time: new Date(invite.expiresAt).toLocaleString() })}</span>
      </div>
      <button type="button" onClick={copy}>{t('copy')}</button>
      <p className="invite-feedback" role="status">{feedback && t(feedback)}</p>
    </li>
  );
}

function InviteDialog({ invites, errors, copiedCode, onClose }) {
  const t = useT();
  const dialog = useRef(null);
  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="invite-card" aria-labelledby="invite-card-title" onClose={onClose}>
      <h2 id="invite-card-title">{t('inviteTitle')}</h2>
      {errors.filter(Boolean).map(text => <p key={text} className="invite-error" role="alert">{text}</p>)}
      {invites.length > 0 && <ul>{invites.map(invite => <InviteRow key={invite.code} invite={invite} autoCopied={invite.code === copiedCode} />)}</ul>}
      <button type="button" className="invite-close" onClick={() => dialog.current.close()}>{t('close')}</button>
    </dialog>
  );
}

// The signed-in user's codes. The server lists only outstanding ones, so one
// that disappears before its expiry has been used.
export function MyInviteCard({ initial, error, copiedCode, loadInvites, onClose }) {
  const t = useT();
  const [invites, setInvites] = useState(() => initial.map(invite => ({ ...invite, status: 'unused' })));
  const pollError = usePoll(async stopped => {
    const { invites: outstanding, now } = await loadInvites();
    if (stopped()) return;
    const codes = new Set(outstanding.map(invite => invite.code));
    setInvites(current => current.map(invite => ({ ...invite, status: inviteStatus(invite, codes.has(invite.code), now) })));
  });
  return <InviteDialog invites={invites} errors={[error, pollError && t(pollError)]} copiedCode={copiedCode} onClose={onClose} />;
}

// One code reopened from the administrator inventory, which reports its status.
export function AdminInviteCard({ invite, request, onClose }) {
  const t = useT();
  const [current, setCurrent] = useState(invite);
  const pollError = usePoll(async stopped => {
    const data = await request('/invites?includeUnusable=true', { cache: 'no-store' });
    const found = data.invites.find(item => item.id === invite.id);
    if (!found || stopped()) return;
    setCurrent({ ...invite, status: found.status });
  });
  const status = { active: 'unused', redeemed: 'used' }[current.status] || current.status;
  return <InviteDialog invites={[{ ...current, status }]} errors={[pollError && t(pollError)]} onClose={onClose} />;
}
