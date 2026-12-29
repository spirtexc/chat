import { useState, useRef } from 'react';
import { pasteSeparator } from '../utils/media';
import { useT } from '../utils/i18n';

export default function ChatInput({ onSendMessage, onFileUpload, disabled }) {
  const t = useT();
  const [text, setText] = useState('');
  const fileInputRef = useRef(null);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!text.trim() || disabled) return;
    onSendMessage(text.trim());
    setText('');
  };

  // Enter sends, Shift+Enter adds a line. Enter that confirms an IME candidate
  // (Chinese input) does neither.
  const handleKeyDown = (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
    handleSubmit(e);
  };

  const handlePaste = (e) => {
    const pasted = e.clipboardData.getData('text');
    const field = e.target;
    const separator = pasteSeparator(field.value.slice(0, field.selectionStart), pasted);
    if (!separator) return;
    e.preventDefault();
    field.setRangeText(separator + pasted, field.selectionStart, field.selectionEnd, 'end');
    setText(field.value);
  };

  const handleFileChange = (e) => {
    if (e.target.files && e.target.files[0]) {
      onFileUpload(e.target.files[0]);
      e.target.value = null; // Reset input
    }
  };

  return (
    <form className="chat-input-form" onSubmit={handleSubmit}>
      <input
        type="file"
        ref={fileInputRef}
        style={{ display: 'none' }}
        onChange={handleFileChange}
      />

      <button
        type="button"
        className="attach-btn"
        onClick={() => fileInputRef.current?.click()}
        disabled={disabled}
        title={t('attach')}
      >
        📎
      </button>

      <textarea
        rows={Math.min(4, text.split('\n').length)}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        placeholder={t(disabled ? 'chatDisabled' : 'messagePlaceholder')}
        disabled={disabled}
        className="message-input"
      />
      <button type="submit" disabled={disabled || !text.trim()} className="send-btn">
        {t('send')}
      </button>

      <style jsx="true">{`
        .chat-input-form {
          padding: 1rem;
          background: var(--bg-secondary);
          border-top: 1px solid var(--bg-tertiary);
          display: flex;
          gap: 0.5rem;
          align-items: center;
        }

        .message-input {
          flex: 1;
          min-width: 0;
          background: var(--bg-primary);
          border: 1px solid var(--bg-tertiary);
          color: var(--text-primary);
          padding: 0.75rem 1rem;
          border-radius: var(--border-radius);
          outline: none;
          font: inherit;
          line-height: 1.4;
          resize: none;
        }

        .message-input:focus {
          border-color: var(--accent-color);
        }

        .send-btn {
          padding: 0 1.5rem;
          height: 48px;
        }

        .attach-btn {
          width: 48px;
          height: 48px;
          background: transparent;
          border: 1px solid var(--bg-tertiary);
          color: var(--text-secondary);
          font-size: 1.2rem;
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
        }

        .attach-btn:hover {
          color: var(--accent-color);
          border-color: var(--accent-color);
          background: rgba(255, 255, 255, 0.05);
        }

        @media (max-width: 480px) {
          .chat-input-form {
            padding: 0.75rem;
          }
          
          .send-btn {
            padding: 0 1rem;
          }
        }
      `}</style>
    </form>
  );
}
