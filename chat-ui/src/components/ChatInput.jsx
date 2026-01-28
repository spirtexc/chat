import { useState } from 'react';

export default function ChatInput({ onSendMessage, disabled }) {
  const [text, setText] = useState('');

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!text.trim() || disabled) return;
    onSendMessage(text);
    setText('');
  };

  return (
    <form className="chat-input-form" onSubmit={handleSubmit}>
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
          gap: 1rem;
        }

        .message-input {
          flex: 1;
          background: var(--bg-primary);
          border: 1px solid var(--bg-tertiary);
          color: var(--text-primary);
        }

        .send-btn {
          padding: 0 1.5rem;
          min-height: 48px;
        }

        @media (max-width: 480px) {
          .chat-input-form {
            padding: 0.75rem;
            gap: 0.5rem;
          }
          
          .send-btn {
            padding: 0 1rem;
          }
        }
      `}</style>
    </form>
  );
}
