import { useEffect, useRef, useState } from 'react';
import { profileService } from '../services/profileService';
import { LANGUAGES, getLanguage, setLanguage, useT } from '../utils/i18n';
import { Avatar } from './Avatar';
import { prepareAvatar } from '../utils/avatarImage';
import { sftpLines } from '../utils/profile';
import './ProfilePanel.css';

// One form with its own busy state and result line.
function Section({ title, hint, submit, button, disabled, danger, onSubmit, children }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const handle = async event => {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    setBusy(true);
    setResult(null);
    try {
      const message = await onSubmit();
      if (form.isConnected) setResult({ message });
    } catch (error) {
      if (form.isConnected) setResult({ message: error.message, failed: true });
    } finally { setBusy(false); }
  };
  return (
    <form className={`profile-section ${danger ? 'profile-danger' : ''}`} onSubmit={handle} onChange={() => setResult(null)}>
      <h3>{title}</h3>
      {hint && <p className="profile-hint">{hint}</p>}
      {children}
      {submit && <button type="submit" disabled={busy || disabled}>{button}</button>}
      {result?.message && <p className={result.failed ? 'profile-error' : 'profile-ok'} role="status">{result.message}</p>}
    </form>
  );
}

const Field = ({ label, value, onChange, ...input }) => (
  <label>{label}<input {...input} value={value} onChange={event => onChange(event.target.value)} /></label>
);

// Loaded when the panel opens; Refresh reads the current decision and usage again.
function SftpSection() {
  const t = useT();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async action => {
    setBusy(true);
    setError('');
    try { setInfo(await action()); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    let open = true;
    profileService.getSftp().then(value => { if (open) setInfo(value); }, failure => { if (open) setError(failure.message); });
    return () => { open = false; };
  }, []);
  const canAsk = info && (info.state === 'none' || info.state === 'declined');
  return (
    <section className="profile-section">
      <h3>{t('sftpTitle')}</h3>
      <p className="profile-hint">{t('sftpHint')}</p>
      <div role="status">
        {!info && !error && <p className="profile-hint">{t('loading')}</p>}
        {info && sftpLines(info).map(([key, values]) => <p key={key} className="profile-hint">{t(key, values)}</p>)}
      </div>
      {error && <p className="profile-error" role="alert">{error}</p>}
      <div className="profile-row">
        {canAsk && <button type="button" disabled={busy} onClick={() => run(profileService.requestSftp)}>{t(info.state === 'declined' ? 'sftpRequestAgain' : 'sftpRequest')}</button>}
        <button type="button" className="profile-secondary" disabled={busy} onClick={() => run(profileService.getSftp)}>{t('sftpRefresh')}</button>
      </div>
    </section>
  );
}

export default function ProfilePanel({ userId, profile, onSaved, onInvite, onDeleted, onClose }) {
  const t = useT();
  const dialog = useRef(null);
  const [nickname, setNickname] = useState(profile.nickname || '');
  const [username, setUsername] = useState(profile.username);
  const [namePassword, setNamePassword] = useState('');
  const [passwords, setPasswords] = useState({ current: '', next: '', repeat: '' });
  const [confirmation, setConfirmation] = useState('');
  const [avatarError, setAvatarError] = useState('');
  const [avatarNote, setAvatarNote] = useState(''); // a text key

  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  const changeAvatar = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || avatarNote === 'avatarWorking') return;
    setAvatarError('');
    setAvatarNote('avatarWorking');
    try {
      let prepared;
      try { prepared = await prepareAvatar(file); } catch { throw new Error(t('avatarUnreadable')); }
      onSaved(await profileService.setAvatar(prepared.image));
      setAvatarNote(prepared.stillFrame ? 'avatarStill' : '');
    } catch (error) {
      setAvatarNote('');
      setAvatarError(error.message);
    }
  };
  const removeAvatar = async () => {
    setAvatarError('');
    setAvatarNote('');
    try { onSaved(await profileService.removeAvatar()); }
    catch (error) { setAvatarError(error.message); }
  };

  return (
    <dialog ref={dialog} className="profile-panel" aria-labelledby="profile-title" onClose={onClose}>
      <header>
        <h2 id="profile-title">{t('editProfile')}</h2>
        <button type="button" className="profile-secondary" onClick={() => dialog.current.close()}>{t('close')}</button>
      </header>

      <section className="profile-section">
        <h3>{t('avatar')}</h3>
        <div className="profile-row">
          <Avatar userId={userId} profile={profile} size={72} />
          <label className="profile-file">{t('chooseImage')}
            <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={changeAvatar} />
          </label>
          {profile.avatar && <button type="button" className="profile-secondary" onClick={removeAvatar}>{t('removeAvatar')}</button>}
        </div>
        <p className="profile-hint">{t('avatarHint')}</p>
        {avatarNote && <p className="profile-hint" role="status">{t(avatarNote)}</p>}
        {avatarError && <p className="profile-error" role="alert">{avatarError}</p>}
      </section>

      <Section title={t('nickname')} hint={t('nicknameHint')} submit button={t('save')} onSubmit={async () => {
        const saved = await profileService.setNickname(nickname);
        onSaved(saved);
        setNickname(saved.nickname || '');
        return t('saved');
      }}>
        <input aria-label={t('nickname')} value={nickname} maxLength={64} onChange={event => setNickname(event.target.value)} />
      </Section>

      <section className="profile-section">
        <h3>{t('language')}</h3>
        <select aria-label={t('language')} value={getLanguage()} onChange={event => setLanguage(event.target.value)}>
          {Object.entries(LANGUAGES).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </select>
      </section>

      <Section title={t('changeUsername')} hint={t('usernameRules')} submit button={t('save')}
        disabled={username === profile.username || !namePassword} onSubmit={async () => {
          onSaved(await profileService.setUsername(username, namePassword));
          setNamePassword('');
          return t('saved');
        }}>
        <Field label={t('newUsername')} value={username} onChange={setUsername} maxLength={32} autoComplete="username" />
        <Field label={t('currentPassword')} value={namePassword} onChange={setNamePassword} type="password" autoComplete="current-password" />
      </Section>

      <Section title={t('changePassword')} submit button={t('save')}
        disabled={!passwords.current || passwords.next.length < 8 || !passwords.repeat} onSubmit={async () => {
          if (passwords.next !== passwords.repeat) throw new Error(t('passwordMismatch'));
          await profileService.setPassword(passwords.current, passwords.next);
          setPasswords({ current: '', next: '', repeat: '' });
          return t('passwordChanged');
        }}>
        <Field label={t('currentPassword')} value={passwords.current} onChange={current => setPasswords(value => ({ ...value, current }))} type="password" autoComplete="current-password" />
        <Field label={t('newPassword')} value={passwords.next} onChange={next => setPasswords(value => ({ ...value, next }))} type="password" autoComplete="new-password" maxLength={128} />
        <Field label={t('confirmPassword')} value={passwords.repeat} onChange={repeat => setPasswords(value => ({ ...value, repeat }))} type="password" autoComplete="new-password" maxLength={128} />
      </Section>

      <SftpSection />

      <section className="profile-section">
        <h3>{t('invite')}</h3>
        <button type="button" onClick={onInvite}>{t('invite')}</button>
      </section>

      <Section title={t('deleteAccount')} hint={t('deleteWarning')} danger submit button={t('deleteConfirm')}
        disabled={confirmation !== profile.username} onSubmit={async () => {
          if (confirmation !== profile.username) return '';
          await profileService.deleteAccount(t('deleteFailed'));
          onDeleted();
          return '';
        }}>
        <Field label={t('typeUsername', { name: profile.username })} value={confirmation} onChange={setConfirmation} autoComplete="off" />
      </Section>
    </dialog>
  );
}
