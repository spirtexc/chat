import { useMemo } from 'react';

export default function MessageBubble({ message, isOwn, senderName }) {
  const time = useMemo(() => {
    return new Date(message.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }, [message.timestamp]);

  return (
    <div className={`message-row ${isOwn ? 'own' : 'other'}`}>
      <div className="message-content">
        {!isOwn && <div className="sender-name">{senderName || message.senderId}</div>}
        <div className="bubble">
          {message.content}
        </div>
        <div className="timestamp">{time}</div>
      </div>

      <style jsx="true">{`
        .message-row {
          display: flex;
          margin-bottom: 1rem;
          width: 100%;
        }

        .message-row.own {
          justify-content: flex-end;
        }

        .message-row.other {
          justify-content: flex-start;
        }

        .message-content {
          max-width: 70%;
          display: flex;
          flex-direction: column;
        }

        .own .message-content {
          align-items: flex-end;
        }

        .sender-name {
          font-size: 0.75rem;
          color: var(--text-secondary);
          margin-bottom: 0.25rem;
          margin-left: 0.5rem;
        }

        .bubble {
          padding: 0.75rem 1rem;
          border-radius: 18px;
          background: var(--bg-tertiary);
          color: var(--text-primary);
          line-height: 1.4;
          word-break: break-word;
        }

        .own .bubble {
          background: var(--accent-color);
          color: white;
          border-bottom-right-radius: 4px;
        }

        .other .bubble {
          border-bottom-left-radius: 4px;
        }

        .timestamp {
          font-size: 0.7rem;
          color: var(--text-secondary);
          margin-top: 0.25rem;
          opacity: 0.7;
          margin-right: 0.5rem;
        }
        
        .own .timestamp {
            margin-right: 0;
            margin-left: 0.5rem;   
        }
      `}</style>
    </div>
  );
}
