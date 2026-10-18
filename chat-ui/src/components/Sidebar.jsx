import { useState } from 'react';

export default function Sidebar({ session, chats, activeChat, onSelectChat, onCreateGroup, onCreatePrivate, dmRequests = [], onDMRequestDecision, isOpen, onClose }) {
    const [showCreateMenu, setShowCreateMenu] = useState(false);

    const isActive = (chat) => chat && activeChat?.id === chat.id && activeChat?.type === chat.type;

    const handleCreateClick = (type) => {
        setShowCreateMenu(false);
        if (type === 'group') {
            const name = prompt("Enter Group Name:");
            if (name) onCreateGroup(name);
        } else {
            const targetId = prompt("Enter Username or User ID to chat with:");
            if (targetId) onCreatePrivate(targetId);
        }
    };

    return (
        <>
            {isOpen && <div className="sidebar-overlay" onClick={onClose} />}
            <aside className={`sidebar ${isOpen ? 'open' : ''}`}>
                <div className="section">
                    <h3 className="section-title">Public</h3>
                    <div
                        className={`chat-item ${isActive(chats.public) ? 'active' : ''}`}
                        onClick={() => onSelectChat(chats.public)}
                    >
                        # Public Chat
                    </div>
                </div>

                <div className="section">
                    <h3 className="section-title">
                        Groups
                        <button className="add-btn" onClick={() => handleCreateClick('group')}>+</button>
                    </h3>
                    {chats.groups.length === 0 && <div className="empty-list">No groups</div>}
                    {chats.groups.map(g => (
                        <div
                            key={g.id}
                            className={`chat-item ${isActive(g) ? 'active' : ''}`}
                            onClick={() => onSelectChat(g)}
                        >
                            # {g.name}
                        </div>
                    ))}
                </div>

                <div className="section">
                    <h3 className="section-title">Message requests</h3>
                    {dmRequests.length === 0 && <div className="empty-list">No requests</div>}
                    {dmRequests.map(request => (
                        <div className="request-card" key={request.userId}>
                            <button className="request-name" onClick={() => onSelectChat({ id: request.userId, name: request.username, type: 'private' })}>
                                @{request.username}: {request.firstMessage?.content || 'File request'}
                            </button>
                            <div className="request-actions">
                                <button onClick={() => onDMRequestDecision(request.userId, 'accept')}>Accept</button>
                                <button onClick={() => onDMRequestDecision(request.userId, 'reject')}>Decline</button>
                            </div>
                        </div>
                    ))}
                </div>

                <div className="section">
                    <h3 className="section-title">
                        Private
                        <button className="add-btn" onClick={() => handleCreateClick('private')}>+</button>
                    </h3>
                    {chats.privates.length === 0 && <div className="empty-list">No chats</div>}
                    {chats.privates.map(p => (
                        <div
                            key={p.id}
                            className={`chat-item ${isActive(p) ? 'active' : ''}`}
                            onClick={() => onSelectChat(p)}
                        >
                            @ {p.name}
                        </div>
                    ))}
                </div>

                <style jsx="true">{`
        .sidebar {
          width: 260px;
          background: var(--bg-secondary);
          border-right: 1px solid var(--bg-tertiary);
          display: flex;
          flex-direction: column;
          padding: 1.5rem 1rem;
          gap: 2rem;
          overflow-y: auto;
          transition: transform 0.3s ease;
        }

        @media (max-width: 768px) {
          .sidebar {
            position: fixed;
            top: 0;
            left: 0;
            height: 100dvh;
            z-index: 1001;
            transform: translateX(-100%);
            box-shadow: 10px 0 30px rgba(0,0,0,0.5);
          }

          .sidebar.open {
            transform: translateX(0);
          }

          .sidebar-overlay {
            position: fixed;
            top: 0;
            left: 0;
            width: 100vw;
            height: 100dvh;
            background: rgba(0,0,0,0.6);
            backdrop-filter: blur(4px);
            z-index: 1000;
          }
        }

        .section-title {
          font-size: 0.75rem;
          text-transform: uppercase;
          letter-spacing: 0.1em;
          color: var(--text-secondary);
          margin-bottom: 0.75rem;
          display: flex;
          justify-content: space-between;
          align-items: center;
        }

        .add-btn {
          background: transparent;
          color: var(--text-secondary);
          padding: 0;
          width: 20px;
          height: 20px;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        
        .add-btn:hover {
          background: var(--bg-tertiary);
          color: var(--text-primary);
        }

        .chat-item {
          padding: 0.75rem 1rem;
          margin-bottom: 0.25rem;
          border-radius: var(--border-radius);
          cursor: pointer;
          color: var(--text-secondary);
          font-size: 0.95rem;
          transition: all 0.2s;
        }

        @media (max-width: 768px) {
          .chat-item {
            padding: 1rem 1.25rem;
            font-size: 1.05rem;
            margin-bottom: 0.5rem;
          }
          
          .section-title {
            padding: 0 0.5rem;
          }
        }

        .chat-item:hover {
          background: var(--bg-tertiary);
          color: var(--text-primary);
        }

        .chat-item.active {
          background: var(--accent-color);
          color: white;
        }

        .empty-list {
          font-size: 0.85rem;
          color: var(--text-secondary);
          opacity: 0.5;
          padding-left: 1rem;
          font-style: italic;
        }
        .request-card { margin: 0.4rem 0; padding: 0.6rem; border-radius: var(--border-radius); background: var(--bg-tertiary); }
        .request-name { width: 100%; overflow: hidden; text-align: left; background: transparent; color: var(--text-primary); font-size: 0.78rem; padding: 0.2rem; }
        .request-actions { display: flex; gap: 0.35rem; margin-top: 0.4rem; }
        .request-actions button { flex: 1; font-size: 0.7rem; padding: 0.3rem; }
      `}</style>
            </aside>
        </>
    );
}
