import { useState, useRef } from 'react';

export default function ChatInput({ onSendMessage, onFileUpload, disabled }) {
  const [text, setText] = useState('');
  const fileInputRef = useRef(null);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!text.trim() || disabled) return;
    onSendMessage(text);
    setText('');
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
        title="Attach File"
      >
        📎
      </button>

      <input
        type="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={disabled ? "Chat disabled" : "Type a message..."}
        disabled={disabled}
        className="message-input"
      />
      <button type="submit" disabled={disabled || !text.trim()} className="send-btn">
        Send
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
          background: var(--bg-primary);
          border: 1px solid var(--bg-tertiary);
          color: var(--text-primary);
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
