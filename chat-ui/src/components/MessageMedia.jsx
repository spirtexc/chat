import { useEffect, useRef, useState } from 'react';
import { authService } from '../services/auth';

// Media loaded from a third-party (or any linked) host. The link in the message
// text stays usable if the embed fails.
export function LinkEmbed({ media }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  const onError = () => setFailed(true);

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

// Uploaded files need the Authorization header, which media elements cannot
// send, so the bytes are fetched and shown through a temporary blob URL.
// Images load when scrolled near; video and audio wait for a click.
export function UploadedMedia({ fileId, fileName, media }) {
  const holder = useRef(null);
  const [requested, setRequested] = useState(false);
  const [url, setUrl] = useState(null);
  const [error, setError] = useState('');
  const isImage = media.kind === 'image';

  useEffect(() => {
    if (!isImage) return undefined;
    if (!window.IntersectionObserver) {
      const timer = setTimeout(() => setRequested(true));
      return () => clearTimeout(timer);
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      setRequested(true);
    }, { rootMargin: '200px' });
    observer.observe(holder.current);
    return () => observer.disconnect();
  }, [isImage]);

  useEffect(() => {
    if (!requested) return undefined;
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
        if (controller.signal.aborted) return;
        setError('Could not load preview');
        setRequested(false);
      }
    })();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [requested, fileId, media.type]);

  const load = () => {
    setError('');
    setRequested(true);
  };
  const onError = () => setError('This browser cannot show this file; use Download');

  return (
    <div className="uploaded-media" ref={holder}>
      {url && !error && media.kind === 'image' && <img className="media-image" src={url} alt={fileName} onError={onError} />}
      {url && !error && media.kind === 'video' && <video className="media-video" src={url} controls autoPlay playsInline onError={onError} />}
      {url && !error && media.kind === 'audio' && <audio className="media-audio" src={url} controls autoPlay onError={onError} />}
      {!url && (isImage && !error
        ? <div className="media-status">Loading image…</div>
        : <button type="button" className="media-load" onClick={load} disabled={requested}>
            {requested ? 'Loading…' : isImage ? 'Retry image' : `▶ Play ${media.kind}`}
          </button>)}
      {error && <div className="media-status" role="alert">{error}</div>}
    </div>
  );
}
