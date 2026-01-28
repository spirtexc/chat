import { useEffect, useRef } from 'react';
import MessageBubble from './MessageBubble';
import ChatInput from './ChatInput';

export default function ChatWindow({ activeChat, messages, currentUser, usernamesMap, onSendMessage, onAddMember, onViewMembers }) {
  const messagesEndRef = useRef(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  if (!activeChat) {
    return (
      <div className="chat-window empty">
        <p>Select a chat to start messaging</p>
      </div>
    );
  }

  return (
    <div className="chat-window">
      <header className="chat-header">
        <div className="chat-info">
          <h2>{activeChat.name}</h2>
          <span className="chat-type">{activeChat.type}</span>
          {activeChat.type === 'group' && (
            <div className="header-actions">
              <button className="header-add-btn" onClick={onViewMembers} title="View Members">
                👥 <span>Members</span>
              </button>
              <button className="header-add-btn" onClick={onAddMember} title="Add Member">
                ➕ <span>Add</span>
              </button>
            </div>
          )}
        </div>
      </header>

      <div className="messages-area">
        {messages.map(msg => (
          <MessageBubble
            key={msg.id}
            message={msg}
            isOwn={msg.senderId === currentUser.userId}
            senderName={usernamesMap[msg.senderId]}
          />
        ))}
        <div ref={messagesEndRef} />
      </div>

      <ChatInput onSendMessage={onSendMessage} disabled={false} />

      <style jsx="true">{`
        .chat-window {
          flex: 1;
          display: flex;
          flex-direction: column;
          height: 100%;
          background: var(--bg-primary);
          position: relative;
        }

        .chat-window.empty {
          align-items: center;
          justify-content: center;
          color: var(--text-secondary);
        }

        .chat-header {
          height: 64px;
          border-bottom: 1px solid var(--bg-tertiary);
          display: flex;
          align-items: center;
          padding: 0 1rem;
          background: var(--bg-secondary);
        }

        .chat-info {
          display: flex;
          align-items: center;
          gap: 0.5rem;
          width: 100%;
          overflow: hidden;
        }

        .chat-info h2 {
          font-size: 1rem;
          font-weight: 600;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .chat-type {
          font-size: 0.7rem;
          color: var(--text-secondary);
          text-transform: uppercase;
          background: var(--bg-tertiary);
          padding: 0.1rem 0.3rem;
          border-radius: 4px;
          flex-shrink: 0;
        }

        .header-actions {
          display: flex;
          gap: 0.5rem;
          margin-left: auto;
        }

        .header-add-btn {
            font-size: 0.7rem;
            padding: 0.4rem 0.6rem;
            background: var(--bg-tertiary);
            color: var(--text-secondary);
            border: 1px solid rgba(255,255,255,0.1);
            white-space: nowrap;
        }

        @media (max-width: 480px) {
          .header-add-btn span {
            display: none;
          }
        }

        .header-add-btn:hover {
            background: var(--accent-color);
            color: white;
            border-color: transparent;
        }

        .messages-area {
          flex: 1;
          overflow-y: auto;
          padding: 1rem;
          display: flex;
          flex-direction: column;
          gap: 0.5rem;
        }
      `}</style>
    </div>
  );
}
