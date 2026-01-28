import { useState, useEffect, useCallback } from 'react';
import Login from './components/Login';
import Sidebar from './components/Sidebar';
import ChatWindow from './components/ChatWindow';
import { authService } from './services/auth';
import { chatService } from './services/chatService';

function App() {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  const [chats, setChats] = useState({ public: null, groups: [], privates: [] });
  const [activeChat, setActiveChat] = useState(null);
  const [messages, setMessages] = useState([]);
  const [usernamesMap, setUsernamesMap] = useState({}); // { [userId]: username }

  // 1. Check Session
  useEffect(() => {
    const savedSession = authService.getSession();
    if (savedSession) {
      setSession(savedSession);
    }
    setLoading(false);
  }, []);

  // 2. Load Chats when session exists
  const loadChats = useCallback(async () => {
    if (!session) return;
    try {
      const userChats = await chatService.getUserChats(session.userId);
      setChats(userChats);
      // If no active chat, default to Public
      if (!activeChat) {
        setActiveChat(userChats.public);
      }
    } catch (err) {
      console.error("Failed to load chats:", err);
      // If it's a 404, the server likely restarted and lost our session
      if (err.message.includes("404")) {
        handleLogout();
        alert("Session expired or server restarted. Please login again.");
      }
    }
  }, [session, activeChat]);

  useEffect(() => {
    if (session) {
      loadChats();
    }
  }, [session, loadChats]);

  // 3. Poll Messages for Active Chat & Refresh Lists
  useEffect(() => {
    if (!session || !activeChat) return;

    const fetchMessages = async () => {
      try {
        const msgs = await chatService.getMessages(activeChat.id, activeChat.type, session.userId);
        setMessages(msgs);
      } catch (err) {
        console.error("Fetch messages error:", err);
      }
    };

    fetchMessages(); // Initial fetch

    const intervalId = setInterval(async () => {
      await fetchMessages();
      try {
        const userChats = await chatService.getUserChats(session.userId);
        setChats(userChats);
      } catch (err) {
        // Silent fail on background refresh unless critical
      }
    }, 2000);

    return () => clearInterval(intervalId);
  }, [session, activeChat]);

  // 4. Socket Listeners for Real-time
  useEffect(() => {
    if (!session) return;
    const socket = chatService.connect();

    const handleNewMessage = (msg) => {
      // Update UI if for active chat
      if (activeChat && msg.targetType === activeChat.type) {
        const isMatch = activeChat.type === 'private'
          ? ((msg.senderId === activeChat.id && msg.targetId === session.userId) ||
            (msg.senderId === session.userId && msg.targetId === activeChat.id))
          : (msg.targetId === activeChat.id);

        if (isMatch) {
          setMessages(prev => {
            // Avoid duplicates if polling and socket hit at same time
            if (prev.find(m => m.id === msg.id)) return prev;
            return [...prev, msg];
          });
        }
      }

      // Always refresh chats list to show new privates/groups in sidebar
      loadChats();
    };

    socket.on('message:new', handleNewMessage);
    socket.on('chat:update', loadChats);

    return () => {
      socket.off('message:new', handleNewMessage);
      socket.off('chat:update', loadChats);
    };
  }, [session, activeChat, loadChats]);

  // 5. Build Usernames Map for Messages
  useEffect(() => {
    if (!messages.length) return;

    const resolveUsernames = async () => {
      const missingIds = [...new Set(messages.map(m => m.senderId))]
        .filter(id => !usernamesMap[id]);

      if (missingIds.length === 0) return;

      try {
        const newNames = await authService.getUsernames(missingIds);
        setUsernamesMap(prev => ({ ...prev, ...newNames }));
      } catch (err) {
        console.error("Failed to resolve usernames for messages:", err);
      }
    };

    resolveUsernames();
  }, [messages, usernamesMap]);


  const handleLogin = (newSession) => {
    setSession(newSession);
  };

  const handleLogout = () => {
    authService.logout();
    setSession(null);
    setActiveChat(null);
    setMessages([]);
    setIsSidebarOpen(false);
  };

  const handleSelectChat = (chat) => {
    setActiveChat(chat);
    setIsSidebarOpen(false); // Close sidebar on mobile after selection
  };

  const handleSendMessage = (text, fileId) => {
    if (!activeChat || !session) return;
    chatService.sendMessage(session.userId, activeChat.id, activeChat.type, text, fileId);
    // Optimistic update or wait for socket? 
    // Socket will come back fast. Let's wait for socket for simplicity or optimistic.
    // For now, let's trust socket.
  };

  const handleCreateGroup = async (name) => {
    const newGroup = await chatService.createGroup(name, session.userId);
    loadChats();
    setActiveChat(newGroup);
  };

  const handleCreatePrivate = async (targetId) => {
    try {
      const newPrivate = await chatService.createPrivateChat(session.userId, targetId);
      loadChats();
      setActiveChat(newPrivate);
    } catch (err) {
      alert("Error starting private chat: " + err.message);
    }
  };

  const handleAddMember = async () => {
    if (!activeChat || activeChat.type !== 'group') return;
    const identifier = prompt("Enter Username or User ID to add:");
    if (identifier) {
      try {
        const success = await chatService.addGroupMember(activeChat.id, identifier);
        if (success) {
          alert("Member added!");
        } else {
          alert("Failed to add member (maybe already exists?)");
        }
      } catch (err) {
        alert("Error adding member: " + err.message);
      }
    }
  };

  const handleViewMembers = async () => {
    if (!activeChat || activeChat.type !== 'group') return;

    try {
      const members = activeChat.members;
      const usernamesMap = await authService.getUsernames(members);

      const validMembers = members.map(id => {
        const name = usernamesMap[id] || 'Unknown User';
        return `- ${name} (@${id})`;
      });

      alert(`Group Members (${validMembers.length}):\n\n${validMembers.join('\n')}`);
    } catch (err) {
      alert("Error fetching members: " + err.message);
    }
  };

  if (loading) return <div className="loading-screen">Loading...</div>;

  if (!session) {
    return <Login onLoginSuccess={handleLogin} />;
  }

  return (
    <div className="app-layout">
      <Sidebar
        session={session}
        chats={chats}
        activeChat={activeChat}
        onSelectChat={handleSelectChat}
        onCreateGroup={handleCreateGroup}
        onCreatePrivate={handleCreatePrivate}
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
      />

      <main className="main-content">
        <div className="top-bar">
          <div className="left-group">
            <button
              className="menu-toggle"
              onClick={() => setIsSidebarOpen(true)}
              aria-label="Toggle Sidebar"
            >
              ☰
            </button>
            <div className="user-info">
              <div className="avatar">{session.username[0].toUpperCase()}</div>
              <div className="details">
                <span className="username">{session.username}</span>
                <span className="userid">#{session.userId}</span>
              </div>
            </div>
          </div>
          <button onClick={handleLogout} className="logout-btn">Logout</button>
        </div>

        <ChatWindow
          activeChat={activeChat}
          messages={messages}
          currentUser={session}
          usernamesMap={usernamesMap}
          onSendMessage={handleSendMessage}
          onAddMember={handleAddMember}
          onViewMembers={handleViewMembers}
        />
      </main>

      <style jsx="true">{`
        .app-layout {
          display: flex;
          height: 100dvh;
          background: var(--bg-primary);
          overflow: hidden;
        }

        .main-content {
          flex: 1;
          display: flex;
          flex-direction: column;
          background: var(--bg-primary);
          overflow: hidden;
          width: 100%;
        }

        .top-bar {
          height: 64px;
          border-bottom: 1px solid var(--bg-tertiary);
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 0 1rem;
          background: var(--bg-secondary);
        }

        .left-group {
          display: flex;
          align-items: center;
          gap: 1rem;
        }

        .menu-toggle {
          display: none;
          background: transparent;
          border: none;
          color: var(--text-primary);
          font-size: 1.5rem;
          padding: 0.5rem;
          cursor: pointer;
        }

        @media (max-width: 768px) {
          .menu-toggle {
            display: block;
          }
        }

        .user-info {
          display: flex;
          align-items: center;
          gap: 0.75rem;
        }

        .avatar {
          width: 32px;
          height: 32px;
          background: var(--accent-color);
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          font-weight: 600;
          color: white;
          font-size: 0.9rem;
        }

        .details {
          display: flex;
          flex-direction: column;
          line-height: 1.2;
        }

        .userid {
          font-size: 0.75rem;
          color: var(--text-secondary);
        }

        .logout-btn {
          background: transparent;
          border: 1px solid var(--bg-tertiary);
          padding: 0.4rem 0.8rem;
          font-size: 0.85rem;
          color: var(--text-secondary);
          cursor: pointer;
        }
        
        .logout-btn:hover {
          color: var(--text-primary);
          border-color: var(--text-primary);
        }

        .loading-screen {
          height: 100vh;
          display: flex;
          align-items: center;
          justify-content: center;
          color: var(--text-secondary);
        }
      `}</style>
    </div>
  );
}

export default App;
