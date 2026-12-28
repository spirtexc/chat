import { useLayoutEffect, useRef } from 'react';

const NEAR_BOTTOM = 80;

// Keeps a message list at the bottom only while the reader is there. Otherwise
// the first message starting in view is held in place as content changes size.
// Only real size changes move the view, so re-renders (polling) never scroll.
export function useStickyScroll(chatKey) {
  const areaRef = useRef(null);
  const contentRef = useRef(null);
  const state = useRef({ pinned: true, anchor: null, offset: 0, setTop: null, lastTop: 0 });

  const settle = () => {
    const area = areaRef.current;
    const { pinned, anchor, offset } = state.current;
    if (!area) return;
    if (pinned) area.scrollTop = area.scrollHeight;
    else if (anchor?.isConnected) {
      const shift = anchor.getBoundingClientRect().top - area.getBoundingClientRect().top - offset;
      if (Math.abs(shift) >= 1) area.scrollTop += shift;
    } else return;
    state.current.setTop = state.current.lastTop = area.scrollTop;
  };

  const onScroll = () => {
    const area = areaRef.current;
    const { pinned, setTop, lastTop } = state.current;
    // Ignore the event caused by our own adjustment; content may have grown since.
    if (area.scrollTop === setTop) return;
    const top = area.getBoundingClientRect().top;
    const items = [...contentRef.current.children];
    const anchor = items.find(item => item.getBoundingClientRect().top >= top)
      || items.find(item => item.getBoundingClientRect().bottom > top) || null;
    state.current = {
      // Only moving up leaves the bottom: scroll events can arrive after new
      // content has already increased the distance.
      pinned: area.scrollHeight - area.scrollTop - area.clientHeight <= NEAR_BOTTOM
        || (pinned && area.scrollTop >= lastTop),
      anchor,
      offset: anchor ? anchor.getBoundingClientRect().top - top : 0,
      setTop: null,
      lastTop: area.scrollTop,
    };
  };

  const pinToBottom = () => {
    state.current.pinned = true;
    settle();
  };

  // Opening or switching a chat starts at the latest message.
  useLayoutEffect(() => {
    state.current = { pinned: true, anchor: null, offset: 0, setTop: null, lastTop: 0 };
    if (!areaRef.current) return undefined;
    settle();
    const observer = new ResizeObserver(settle);
    observer.observe(areaRef.current);
    observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [chatKey]);

  return { areaRef, contentRef, onScroll, pinToBottom };
}
