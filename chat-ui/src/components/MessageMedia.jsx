import { useEffect, useRef, useState } from 'react';
import { authService } from '../services/auth';
import { useT } from '../utils/i18n';

// Media loaded from a third-party (or any linked) host. The link in the message
// text stays usable if the embed fails.
export function LinkEmbed({ media, onFail }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  const onError = () => {
    setFailed(true);
    onFail?.();
  };

  if (media.kind === 'youtube') {
    return (
      <iframe
        className="media-frame"
        src={media.src}
        title="YouTube video player"
        loading="lazy"
        // YouTube refuses to play without a referrer; only the origin is sent.
        referrerPolicy="strict-origin-when-cross-origin"
        sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
        allow="encrypted-media; picture-in-picture; fullscreen"
        allowFullScreen
      />
    );
  }
  if (media.kind === 'image') {
    return <img className="media-image" src={media.src} alt="Linked image" loading="lazy" referrerPolicy="no-referrer" onError={onError} />;
  }
  if (media.kind === 'video') {
    return <video className="media-video" src={media.src} controls playsInline preload="metadata" onError={onError} />;
  }
  return <audio className="media-audio" src={media.src} controls preload="metadata" onError={onError} />;
}

// Uploaded images need the Authorization header, which <img> cannot send, so
// the bytes are fetched and shown through a temporary blob URL. Video and audio
// stream from a short-lived ticket URL instead. Both wait until scrolled near.
export function UploadedMedia(props) {
  const t = useT();
  const holder = useRef(null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    if (!window.IntersectionObserver) {
      const timer = setTimeout(() => setNear(true));
      return () => clearTimeout(timer);
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      setNear(true);
    }, { rootMargin: '200px' });
    observer.observe(holder.current);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="uploaded-media" ref={holder}>
      {!near ? <div className="media-status">{t('mediaLoading')}</div>
        : props.media.kind === 'image' ? <UploadedImage {...props} /> : <StreamedMedia {...props} />}
    </div>
  );
}

function UploadedImage({ fileId, fileName, media }) {
  const t = useT();
  const [attempt, setAttempt] = useState(0);
  const [url, setUrl] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = null;
    (async () => {
      try {
        const response = await authService.authorizedFetch(`/api/files/${fileId}`, {
          headers: authService.getAuthHeaders(), signal: controller.signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(new Blob([blob], { type: media.type }));
        setUrl(objectUrl);
      } catch {
        if (!controller.signal.aborted) setError('previewFailed');
      }
    })();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [attempt, fileId, media.type]);

  if (error) {
    return (
      <>
        <button type="button" className="media-load" onClick={() => { setError(''); setUrl(null); setAttempt(attempt + 1); }}>{t('retryMedia')}</button>
        <div className="media-status" role="alert">{t(error)}</div>
      </>
    );
  }
  return url
    ? <img className="media-image" src={url} alt={fileName} onError={() => setError('cannotShow')} />
    : <div className="media-status">{t('mediaLoading')}</div>;
}

// The server supports Range requests, so playback starts before the download
// ends and seeking works. A ticket expires after a few minutes; on the next
// failed request a new one is fetched and playback resumes where it was.
function StreamedMedia({ fileId, media }) {
  const t = useT();
  const [attempt, setAttempt] = useState(0);
  const [url, setUrl] = useState(null);
  const [error, setError] = useState('');
  const resume = useRef({ time: 0, playing: false, loadedAt: 0 });

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const response = await authService.authorizedFetch(`/api/files/${fileId}/ticket`, {
          method: 'POST', headers: authService.getAuthHeaders(), signal: controller.signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const ticket = await response.json();
        if (controller.signal.aborted) return;
        resume.current.loadedAt = Date.now();
        setUrl(ticket.url);
      } catch {
        if (!controller.signal.aborted) setError('previewFailed');
      }
    })();
    return () => controller.abort();
  }, [attempt, fileId]);

  const retry = () => {
    setError('');
    setUrl(null);
    setAttempt(value => value + 1);
  };

  if (error) {
    return (
      <>
        <button type="button" className="media-load" onClick={retry}>{t('retryMedia')}</button>
        <div className="media-status" role="alert">{t(error)}</div>
      </>
    );
  }
  if (!url) return <div className="media-status">{t('mediaLoading')}</div>;

  const Player = media.kind === 'video' ? 'video' : 'audio';
  return (
    <Player
      className={`media-${media.kind}`}
      src={url}
      controls
      playsInline
      preload="metadata"
      onPlay={() => { resume.current.playing = true; }}
      onPause={event => { if (!event.currentTarget.error) resume.current.playing = false; }}
      onTimeUpdate={event => { if (event.currentTarget.currentTime) resume.current.time = event.currentTarget.currentTime; }}
      onLoadedMetadata={event => {
        const { time, playing } = resume.current;
        if (time) event.currentTarget.currentTime = time;
        if (playing) event.currentTarget.play().catch(() => {});
      }}
      onError={() => {
        // Failing again right after a new ticket means the file itself.
        if (Date.now() - resume.current.loadedAt < 10_000) setError('cannotPlay');
        else retry();
      }}
    />
  );
}
