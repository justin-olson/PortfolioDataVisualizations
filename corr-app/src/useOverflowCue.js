import { useEffect, useState } from 'react';

// Tracks whether a horizontally scrollable element overflows and whether it is scrolled
// to its far edge, so a "more to the right" cue shows when, and only when, it is needed.
// Use the returned `ref` as a callback ref on the scroller.
export function useOverflowCue() {
  const [el, setEl] = useState(null);
  const [cue, setCue] = useState({ overflow: false, atEnd: true });

  useEffect(() => {
    if (!el) return undefined;
    const measure = () => {
      const overflow = el.scrollWidth - el.clientWidth > 1;
      const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
      setCue((c) => (c.overflow === overflow && c.atEnd === atEnd ? c : { overflow, atEnd }));
    };
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    window.addEventListener('resize', measure);
    return () => {
      el.removeEventListener('scroll', measure);
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [el]);

  return { ref: setEl, overflow: cue.overflow, atEnd: cue.atEnd };
}
