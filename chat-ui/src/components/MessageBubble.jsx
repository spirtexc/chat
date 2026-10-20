import { useMemo } from 'react';
import { authService } from '../services/auth';

export default function MessageBubble({ message, isOwn, senderName }) {
  const time = useMemo(() => {
    return new Date(message.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }, [message.timestamp]);

  const handleDownload = async (e) => {
    e.stopPropagation(); // Prevent bubbling if needed
    e.preventDefault();
    const response = await fetch(`/api/files/${message.fileId}`, { headers: authService.getAuthHeaders() });
    if (!response.ok) return;
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = message.fileName || 'download';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className={`message-row ${isOwn ? 'own' : 'other'}`}>
      <div className="message-content">
        {!isOwn && <div className="sender-name">{senderName || message.senderId}</div>}
        <div className={`bubble ${message.sendFailed ? 'failed' : ''}`}>
          {message.fileId ? (
            <div className="file-attachment">
              <div className="file-icon">📄</div>
              <div className="file-details">
                <div className="file-name">{message.fileMissing ? '已失效' : message.fileExpired ? '已過期' : (message.fileName || "Unknown File")}</div>
                <div className="file-size">{message.fileSize ? (message.fileSize / 1024).toFixed(1) + ' KB' : ''}</div>
                {!message.fileMissing && !message.fileExpired && <a
                  href={`/api/files/${message.fileId}`}
                  download
                  className="download-link"
                  onClick={handleDownload}
                >
                  Download
                </a>}
              </div>
            </div>
          ) : (message.content || (message.sendFailed ? '訊息未發送' : ''))}
          {message.sendFailed && <span className="send-failed" title={message.sendError || message.error}>❗</span>}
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

        .bubble.failed { position: relative; padding-right: 2rem; }
        .send-failed { position: absolute; right: 0.55rem; top: 0.55rem; color: #ef4444; cursor: help; }

        .file-attachment {
            display: flex;
            align-items: center;
            gap: 0.8rem;
        }

        .file-icon {
            font-size: 2rem;
        }

        .file-details {
            display: flex;
            flex-direction: column;
        }

        .file-name {
            font-weight: 600;
            font-size: 0.9rem;
        }

        .file-size {
            font-size: 0.75rem;
            opacity: 0.8;
            margin-bottom: 0.2rem;
        }

        .download-link {
            font-size: 0.8rem;
            color: inherit;
            text-decoration: underline;
            opacity: 0.9;
            cursor: pointer;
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
