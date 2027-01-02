import { Fragment, useMemo, useState } from 'react';
import { authService } from '../services/auth';
import { embedsFor, soleEmbed, splitLinks, uploadedMedia } from '../utils/media';
import { LinkEmbed, UploadedMedia } from './MessageMedia';
import { Avatar, NameTag } from './Avatar';
import { useT } from '../utils/i18n';
import { failureReason } from '../utils/chat';

export default function MessageBubble({ message, isOwn, sender }) {
  const t = useT();
  const time = useMemo(() => {
    return new Date(message.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }, [message.timestamp]);

  const segments = useMemo(() => splitLinks(message.content), [message.content]);
  const embeds = useMemo(() => embedsFor(segments), [segments]);
  const sole = useMemo(() => soleEmbed(segments), [segments]);
  const [soleFailed, setSoleFailed] = useState(false);
  const fileAvailable = !!message.fileId && !message.fileMissing && !message.fileExpired;
  const fileMedia = fileAvailable ? uploadedMedia(message.fileName) : null;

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
      <div className={`message-content ${fileMedia || (!message.fileId && embeds.length) ? 'has-media' : ''}`}>
        {!isOwn && <div className="sender-name"><Avatar userId={message.senderId} profile={sender} size={22} /> <NameTag profile={sender} fallback={message.senderId} /></div>}
        <div className={`bubble ${message.sendFailed ? 'failed' : ''}`}>
          {message.fileId ? (
            <>
            {fileMedia && <UploadedMedia key={message.fileId} fileId={message.fileId} fileName={message.fileName} media={fileMedia} />}
            <div className="file-attachment">
              <div className="file-icon">📄</div>
              <div className="file-details">
                <div className="file-name">{message.fileMissing ? '已失效' : message.fileExpired ? '已過期' : (message.fileName || t('unknownFile'))}</div>
                <div className="file-size">{message.fileSize ? (message.fileSize / 1024).toFixed(1) + ' KB' : ''}</div>
                {!message.fileMissing && !message.fileExpired && <a
                  href={`/api/files/${message.fileId}`}
                  download
                  className="download-link"
                  onClick={handleDownload}
                >
                  {t('download')}
                </a>}
              </div>
            </div>
            </>
          ) : sole && !soleFailed ? (
            <>
              <LinkEmbed media={sole} onFail={() => setSoleFailed(true)} />
              <a className="media-source" href={segments.find(segment => segment.type === 'link').value} target="_blank" rel="noopener noreferrer">{t('openOriginal')}</a>
            </>
          ) : message.content ? (
            <>
              <div className="message-text">
                {segments.map((segment, index) => segment.type === 'link'
                  ? <Fragment key={index}>
                      {segments[index - 1]?.type === 'link' && ' '}
                      <a className="message-link" href={segment.value} target="_blank" rel="noopener noreferrer">{segment.value}</a>
                    </Fragment>
                  : segment.value)}
              </div>
              {!sole && embeds.map((media, index) => <LinkEmbed key={`${index}:${media.src}`} media={media} />)}
            </>
          ) : message.sentFile ? `📎 ${message.failedFileName || t('unknownFile')}`
            : (message.sendFailed ? t('notSent') : '')}
          {message.sendFailed && <span className="send-failed" aria-hidden="true">❗</span>}
        </div>
        {message.sendFailed && <div className="send-error" role="alert">
          {message.sentFile && `${t('fileNotSent')} · `}{failureReason(message, t)}
        </div>}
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

        .message-content { min-width: 0; }
        .message-content.has-media { width: min(70%, 440px); }
        .message-content.has-media .bubble { width: 100%; }

        @media (max-width: 480px) {
          .message-content { max-width: 85%; }
          .message-content.has-media { width: 85%; }
        }

        .message-text { white-space: pre-wrap; }
        .media-source { display: block; font-size: 0.75rem; color: inherit; opacity: 0.75; text-align: right; }
        .message-link { color: inherit; text-decoration: underline; }
        .media-image, .media-video, .media-frame, .media-audio { display: block; max-width: 100%; margin: 0.5rem 0; border: 0; border-radius: 8px; }
        .media-image, .media-video { height: auto; max-height: 360px; }
        .media-video, .media-audio, .media-frame { width: 100%; }
        .media-frame { aspect-ratio: 16 / 9; }
        .uploaded-media { margin-bottom: 0.5rem; }
        .media-load { padding: 0.5rem 0.9rem; font-size: 0.85rem; background: var(--bg-secondary); }
        .media-status { font-size: 0.8rem; opacity: 0.85; }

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
          overflow-wrap: anywhere;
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
        .send-failed { position: absolute; right: 0.55rem; top: 0.55rem; color: #ef4444; }
        .send-error { color: #ef4444; font-size: 0.75rem; margin-top: 0.25rem; overflow-wrap: anywhere; }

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
            min-width: 0;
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
