import { useState } from 'react';
import { authService } from '../services/auth';
import { useT } from '../utils/i18n';

export default function Login({ onLoginSuccess }) {
    const t = useT();
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [inviteCode, setInviteCode] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!username || !password) return;

        setLoading(true);
        setError(null);

        try {
            const session = await authService.login(username, password, inviteCode.trim());
            onLoginSuccess(session);
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="login-container">
            <div className="login-card">
                <h2 className="login-title">{t('welcome')}</h2>
                <p className="login-subtitle">{t('loginSubtitle')}</p>

                <form onSubmit={handleSubmit} className="login-form">
                    <div className="input-group">
                        <label htmlFor="username">{t('username')}</label>
                        <input
                            id="username"
                            type="text"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            placeholder={t('usernameHint')}
                            autoComplete="username"
                        />
                    </div>

                    <div className="input-group">
                        <label htmlFor="inviteCode">{t('inviteLabel')}</label>
                        <input
                            id="inviteCode"
                            type="text"
                            value={inviteCode}
                            onChange={(e) => setInviteCode(e.target.value)}
                            placeholder={t('inviteHint')}
                            autoComplete="off"
                        />
                    </div>

                    <div className="input-group">
                        <label htmlFor="password">{t('password')}</label>
                        <input
                            id="password"
                            type="password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder={t('passwordHint')}
                            autoComplete="current-password"
                        />
                    </div>

                    {error && <div className="error-message">{error}</div>}

                    <button type="submit" disabled={loading} className="login-button">
                        {loading ? <span className="loader"></span> : t('enterChat')}
                    </button>
                </form>

                <p className="login-footer">
                    {t('inviteOnly')}
                </p>
            </div>

            <style jsx="true">{`
        .login-container {
          min-height: 100vh;
          display: flex;
          align-items: center;
          justify-content: center;
          background: radial-gradient(circle at top right, #1e293b, #0f172a);
          width: 100%;
          animation: fadeIn 0.5s ease-out;
        }

        .login-card {
          background: var(--bg-secondary);
          padding: 2.5rem;
          border-radius: 20px;
          border: 1px solid rgba(255, 255, 255, 0.05);
          width: 100%;
          max-width: 400px;
          box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.5);
          backdrop-filter: blur(10px);
        }

        .login-title {
          font-size: 1.8rem;
          font-weight: 700;
          margin-bottom: 0.5rem;
          background: linear-gradient(to right, #fff, #94a3b8);
          -webkit-background-clip: text;
          -webkit-text-fill-color: transparent;
          text-align: center;
        }

        .login-subtitle {
          color: var(--text-secondary);
          text-align: center;
          margin-bottom: 2rem;
          font-size: 0.95rem;
        }

        .login-form {
          display: flex;
          flex-direction: column;
          gap: 1.5rem;
        }

        .input-group {
          display: flex;
          flex-direction: column;
          gap: 0.5rem;
        }

        .input-group label {
          font-size: 0.85rem;
          font-weight: 500;
          color: var(--text-secondary);
          margin-left: 4px;
        }

        .error-message {
          color: var(--danger);
          font-size: 0.9rem;
          text-align: center;
          background: rgba(239, 68, 68, 0.1);
          padding: 0.5rem;
          border-radius: 8px;
        }

        .login-button {
          margin-top: 0.5rem;
          height: 48px;
          font-size: 1rem;
        }
        
        .login-footer {
          margin-top: 2rem;
          text-align: center;
          font-size: 0.85rem;
          color: var(--text-secondary);
          opacity: 0.7;
        }

        .loader {
          width: 20px;
          height: 20px;
          border: 2px solid #fff;
          border-bottom-color: transparent;
          border-radius: 50%;
          display: inline-block;
          animation: rotation 1s linear infinite;
        }

        @keyframes rotation {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
        
        @keyframes fadeIn {
          from { opacity: 0; transform: translateY(10px); }
          to { opacity: 1; transform: translateY(0); }
        }
      `}</style>
        </div>
    );
}
