import { useEffect, useRef, useState } from 'react';
import MessageBubble from './MessageBubble';
import ChatInput from './ChatInput';
import { uploadService } from '../services/uploadService';

export default function ChatWindow({ activeChat, messages, currentUser, usernamesMap, onSendMessage, onAddMember, onViewMembers }) {
  const messagesEndRef = useRef(null);
  const [uploadProgress, setUploadProgress] = useState(null); // { fileName, percent }

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, uploadProgress]);

  // Media gets its height after loading; stay at the bottom if we were there.
  const keepBottom = (event) => {
    const area = event.currentTarget;
    const distance = area.scrollHeight - area.scrollTop - area.clientHeight;
    if (distance <= event.target.offsetHeight + 120) area.scrollTop = area.scrollHeight;
  };

  if (!activeChat) {
    return (
      <div className="chat-window empty">
        <p>Select a chat to start messaging</p>
      </div>
    );
  }

  const handleFileUpload = async (file) => {
    if (!file) return;

    // Start Upload
    setUploadProgress({ fileName: file.name, percent: 0 });

    try {
      const { fileId, alreadyExists } = await uploadService.uploadFile(
        file,
        currentUser.userId,
        (percent) => setUploadProgress({ fileName: file.name, percent })
      );

      // Upload complete
      setUploadProgress(null);

      // Auto-send message with file
      // We'll send a generic text or empty text? Backend should handle empty text if fileId exists?
      // Check server.js: it prints payload content. If content is empty, might look weird.
      // Let's send a system-like message or just the filename as text if user didn't type anything.
      // Actually ChatInput treats them separate. 
      // Let's just send the fileId with "Sent a file: name" as text for fallback compatibility.
      onSendMessage("", fileId); // Send empty text, but with fileId

    } catch (error) {
      console.error("Upload failed", error);
      alert("Upload failed: " + error.message);
      setUploadProgress(null);
    }
  };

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

      <div className="messages-area" onLoadCapture={keepBottom} onLoadedMetadataCapture={keepBottom}>
        {messages.map(msg => (
          <MessageBubble
            key={msg.id}
            message={msg}
            isOwn={msg.senderId === currentUser.userId}
            senderName={usernamesMap[msg.senderId]}
          />
        ))}

        {uploadProgress && (
          <div className="upload-progress-bubble">
            <div className="progress-info">
              <span>📎 Uploading {uploadProgress.fileName}...</span>
              <span>{uploadProgress.percent}%</span>
            </div>
            <div className="progress-bar-bg">
              <div className="progress-bar-fill" style={{ width: `${uploadProgress.percent}%` }}></div>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      <ChatInput
        onSendMessage={onSendMessage}
        onFileUpload={handleFileUpload}
        disabled={!!uploadProgress} // Disable input while uploading
      />

      <style jsx="true">{`
        .chat-window {
          flex: 1;
          display: flex;
          flex-direction: column;
          height: 100%;
          min-width: 0;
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

        .upload-progress-bubble {
            align-self: flex-end;
            width: 250px;
            background: var(--bg-secondary);
            padding: 0.8rem;
            border-radius: 8px;
            font-size: 0.8rem;
            border: 1px solid var(--bg-tertiary);
        }

        .progress-info {
            display: flex;
            justify-content: space-between;
            margin-bottom: 0.4rem;
            color: var(--text-primary);
        }

        .progress-bar-bg {
            height: 6px;
            background: var(--bg-tertiary);
            border-radius: 3px;
            overflow: hidden;
        }

        .progress-bar-fill {
            height: 100%;
            background: var(--accent-color);
            transition: width 0.2s;
        }
      `}</style>
    </div>
  );
}
