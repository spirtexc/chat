import { useEffect, useRef, useState } from 'react';
import { profileService } from '../services/profileService';
import { LANGUAGES, getLanguage, setLanguage, useT } from '../utils/i18n';
import { Avatar } from './Avatar';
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

// Scales a photo to a small centred square. A GIF keeps its animation.
async function prepareAvatar(file) {
  if (file.type === 'image/gif') return file;
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.min(256, side);
  canvas.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('empty')), 'image/png'));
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

  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  const changeAvatar = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setAvatarError('');
    try {
      let image;
      try { image = await prepareAvatar(file); } catch { throw new Error(t('avatarUnreadable')); }
      onSaved(await profileService.setAvatar(image));
    } catch (error) { setAvatarError(error.message); }
  };
  const removeAvatar = async () => {
    setAvatarError('');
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
