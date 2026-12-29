import { useState, useEffect, useCallback, useRef } from 'react';
import Login from './components/Login';
import Sidebar from './components/Sidebar';
import ChatWindow from './components/ChatWindow';
import { MyInviteCard } from './components/InviteCard';
import { inviteCardError } from './utils/invitations';
import { authService } from './services/auth';
import { chatService } from './services/chatService';
import { subscribeAccountEvents } from './services/accountEvents';

function App() {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sessionCheckError, setSessionCheckError] = useState('');
  const [sessionCheckVersion, setSessionCheckVersion] = useState(0);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  const [chats, setChats] = useState({ public: null, groups: [], privates: [] });
  const [activeChat, setActiveChat] = useState(null);
  const [messages, setMessages] = useState([]);
  const [usernamesMap, setUsernamesMap] = useState({}); // { [userId]: username }
  const [dmRequests, setDmRequests] = useState([]);
  const [failedMessages, setFailedMessages] = useState([]);
  const [inviteCard, setInviteCard] = useState(null);
  const inviteBusy = useRef(false);

  const clearLocalSession = useCallback(() => {
    authService.clearSession();
    chatService.disconnect();
    setSession(null);
    setSessionCheckError('');
    setLoading(false);
    setChats({ public: null, groups: [], privates: [] });
    setActiveChat(null);
    setMessages([]);
    setUsernamesMap({});
    setDmRequests([]);
    setFailedMessages([]);
    setInviteCard(null);
    setIsSidebarOpen(false);
  }, []);

  const handleLogout = useCallback(() => {
    authService.logout();
    clearLocalSession();
  }, [clearLocalSession]);

  // 1. Check Session
  useEffect(() => authService.onSessionInvalid(clearLocalSession), [clearLocalSession]);

  useEffect(() => {
    const onStorage = event => {
      if ((event.key === null || event.key === 'chat_session_v1') && !authService.getSession()) clearLocalSession();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [clearLocalSession]);

  useEffect(() => {
    const controller = new AbortController();
    const check = async () => {
      setLoading(true); setSessionCheckError('');
      const savedSession = authService.getSession();
      try {
        if (!savedSession) return;
        if (savedSession.expiresAt <= Date.now()) {
          authService.invalidateSession(savedSession.token);
          return;
        }
        const response = await authService.authorizedFetch('/api/chats', {
          headers: { Authorization: `Bearer ${savedSession.token}` }, signal: controller.signal,
        });
        if (!response.ok) {
          if (response.status === 401) return;
          throw new Error('Session verification unavailable');
        }
        if (savedSession.expiresAt <= Date.now()) {
          authService.invalidateSession(savedSession.token);
          return;
        }
        if (!controller.signal.aborted && authService.isCurrentSession(savedSession.token)) setSession(savedSession);
      } catch {
        if (!controller.signal.aborted && authService.isCurrentSession(savedSession?.token)) {
          setSessionCheckError('Unable to verify your session. Check your connection and retry.');
        }
      } finally { if (!controller.signal.aborted) setLoading(false); }
    };
    check();
    return () => controller.abort();
  }, [sessionCheckVersion]);

  useEffect(() => {
    if (!session) return;
    let timer;
    const checkExpiry = () => {
      const remaining = session.expiresAt - Date.now();
      if (remaining <= 0) authService.invalidateSession(session.token);
      else timer = setTimeout(checkExpiry, Math.min(remaining, 2147483647));
    };
    checkExpiry();
    return () => clearTimeout(timer);
  }, [session]);

  // 2. Load Chats when session exists
  const loadChats = useCallback(async () => {
    if (!session) return;
    try {
      const userChats = await chatService.getUserChats(session.userId);
      if (!authService.isCurrentSession(session.token)) return;
      setChats(userChats);
      // If no active chat, default to Public
      if (!activeChat) {
        setActiveChat(userChats.public);
      }
    } catch (err) {
      console.error("Failed to load chats:", err);
    }
  }, [session, activeChat]);

  const loadDMRequests = useCallback(async () => {
    if (!session) return;
    try {
      const requests = await chatService.getDMRequests();
      if (authService.isCurrentSession(session.token)) setDmRequests(requests);
    } catch { /* background refresh */ }
  }, [session]);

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
        if (authService.isCurrentSession(session.token)) setMessages(msgs);
      } catch (err) {
        console.error("Fetch messages error:", err);
      }
    };

    fetchMessages(); // Initial fetch

    const intervalId = setInterval(async () => {
      await fetchMessages();
      try {
        const userChats = await chatService.getUserChats(session.userId);
        if (!authService.isCurrentSession(session.token)) return;
        setChats(userChats);
        loadDMRequests();
      } catch {
        // Silent fail on background refresh unless critical
      }
    }, 2000);

    return () => clearInterval(intervalId);
  }, [session, activeChat, loadDMRequests]);

  // 4. Socket Listeners for Real-time
  useEffect(() => {
    if (!session) return;
    const socket = chatService.connect();
    const handleConnectError = error => {
      if (error.message === 'Authentication required') authService.invalidateSession(session.token);
    };
    const handleDisconnect = reason => {
      if (reason !== 'io server disconnect') return;
      // A server disconnect may be token expiry/revocation, not account deletion.
      // Confirm through HTTP; network failures alone do not invalidate login.
      chatService.getUserChats(session.userId).catch(() => {});
    };
    socket.on('connect_error', handleConnectError);
    socket.on('disconnect', handleDisconnect);

    const handleNewMessage = (msg) => {
      if (!authService.isCurrentSession(session.token)) return;
      // Update UI if for active chat
      if (activeChat && msg.targetType === activeChat.type) {
        const isMatch = activeChat.type === 'private'
          ? ((msg.senderId === activeChat.id && msg.targetId === session.userId) ||
            (msg.senderId === session.userId && msg.targetId === activeChat.id))
          : (msg.targetId === activeChat.id);

        if (isMatch) {
          setMessages(prev => {
            const existingIndex = prev.findIndex(m => m.id === msg.id);
            if (existingIndex !== -1) {
              if (!msg.sendFailed) return prev;
              return prev.map(message => message.id === msg.id ? { ...message, ...msg } : message);
            }
            return [...prev, msg];
          });
        }
      }

      // Always refresh chats list to show new privates/groups in sidebar
      loadChats();
      loadDMRequests();
    };

    socket.on('message:new', handleNewMessage);
    const handleChatUpdate = () => { loadChats(); loadDMRequests(); };
    socket.on('chat:update', handleChatUpdate);
    const unsubscribeAccountEvents = subscribeAccountEvents(socket, session.userId, {
      onLogin: handleChatUpdate,
      onExpired: clearLocalSession
    });

    return () => {
      socket.off('connect_error', handleConnectError);
      socket.off('disconnect', handleDisconnect);
      unsubscribeAccountEvents();
      socket.off('message:new', handleNewMessage);
      socket.off('chat:update', handleChatUpdate);
    };
  }, [session, activeChat, loadChats, loadDMRequests, clearLocalSession]);

  // 5. Build Usernames Map for Messages
  useEffect(() => {
    if (!messages.length) return;

    const resolveUsernames = async () => {
      const missingIds = [...new Set(messages.map(m => m.senderId))]
        .filter(id => !usernamesMap[id]);

      if (missingIds.length === 0) return;

      try {
        const newNames = await authService.getUsernames(missingIds);
        if (authService.isCurrentSession(session?.token)) setUsernamesMap(prev => ({ ...prev, ...newNames }));
      } catch (err) {
        console.error("Failed to resolve usernames for messages:", err);
      }
    };

    resolveUsernames();
  }, [messages, usernamesMap, session]);


  const handleLogin = (newSession) => {
    setSession(newSession);
  };

  const handleSelectChat = (chat) => {
    setActiveChat(chat);
    setIsSidebarOpen(false); // Close sidebar on mobile after selection
  };

  const handleSendMessage = (text, fileId) => {
    if (!activeChat || !session) return;
    const target = activeChat;
    chatService.sendMessage(session.userId, target.id, target.type, text, fileId).then(result => {
      if (!authService.isCurrentSession(session.token)) return;
      if (result?.ok) return;
      setFailedMessages(prev => [...prev, {
        id: `failed-${Date.now()}-${Math.random()}`, senderId: session.userId,
        targetId: target.id, targetType: target.type, content: text, timestamp: Date.now(),
        sendFailed: true, error: result?.error || '訊息未發送：用戶未接受好友請求'
      }]);
    }).catch(() => {});
    // Optimistic update or wait for socket? 
    // Socket will come back fast. Let's wait for socket for simplicity or optimistic.
    // For now, let's trust socket.
  };

  const handleCreateInvite = async () => {
    if (inviteBusy.current) return;
    inviteBusy.current = true;
    try {
      let invite = null, error = '', invites = [], copiedCode = '';
      try { invite = await chatService.createInvite(); }
      catch (failure) { error = failure.message; }
      // Also show earlier outstanding codes, e.g. when both slots are taken.
      try { invites = (await chatService.getInvites()).invites; } catch { /* the new code is still shown */ }
      if (!authService.isCurrentSession(session.token)) return;
      if (invite) {
        invites = [invite, ...invites.filter(item => item.code !== invite.code)];
        try { await navigator.clipboard.writeText(invite.code); copiedCode = invite.code; } catch { /* the card has a Copy button */ }
      }
      setInviteCard({ invites, error: inviteCardError(error, invites.length), copiedCode });
    } finally { inviteBusy.current = false; }
  };

  const handleDMRequestDecision = async (userId, decision) => {
    try {
      await chatService.decideDMRequest(userId, decision);
      await loadDMRequests();
      if (!authService.isCurrentSession(session.token)) return;
      if (decision === 'accept') {
        setActiveChat({ id: userId, name: usernamesMap[userId] || userId, type: 'private' });
        await loadChats();
      }
    } catch (error) { alert(error.message); }
  };

  const handleDeleteAccount = async () => {
    if (!window.confirm('Delete this account? Group membership and sessions will be removed.')) return;
    try {
      const response = await authService.authorizedFetch('/api/account', { method: 'DELETE', headers: authService.getAuthHeaders() });
      if (!response.ok) throw new Error('Account deletion failed');
      handleLogout();
    } catch (error) { alert(error.message); }
  };

  const handleCreateGroup = async (name) => {
    const newGroup = await chatService.createGroup(name, session.userId);
    if (!authService.isCurrentSession(session.token)) return;
    loadChats();
    setActiveChat(newGroup);
  };

  const handleCreatePrivate = async (targetId) => {
    try {
      const newPrivate = await chatService.createPrivateChat(session.userId, targetId);
      if (!authService.isCurrentSession(session.token)) return;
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

  if (sessionCheckError) return <div className="loading-screen" role="alert">
    <p>{sessionCheckError}</p><button onClick={() => setSessionCheckVersion(value => value + 1)}>Retry</button>
  </div>;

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
        dmRequests={dmRequests}
        onDMRequestDecision={handleDMRequestDecision}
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
          <div className="account-actions">
            <button onClick={handleCreateInvite} className="logout-btn">Invite</button>
            <button onClick={handleDeleteAccount} className="logout-btn">Delete account</button>
            <button onClick={handleLogout} className="logout-btn">Logout</button>
          </div>
        </div>

        <ChatWindow
          activeChat={activeChat}
          messages={[...messages, ...failedMessages.filter(m => activeChat && m.targetType === activeChat.type && m.targetId === activeChat.id)]}
          currentUser={session}
          usernamesMap={usernamesMap}
          onSendMessage={handleSendMessage}
          onAddMember={handleAddMember}
          onViewMembers={handleViewMembers}
        />
      </main>
      {inviteCard && <MyInviteCard initial={inviteCard.invites} error={inviteCard.error} copiedCode={inviteCard.copiedCode}
        loadInvites={chatService.getInvites} onClose={() => setInviteCard(null)} />}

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

        .account-actions { display: flex; gap: 0.5rem; }
        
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
