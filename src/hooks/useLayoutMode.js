import { useLayoutEffect, useSyncExternalStore } from 'react';

/** Phone/tablet layout only for real browsers: narrow window, or a touch device below 1024px. Electron is always desktop. */
export function decideLayout({ isElectron, width, coarsePointer }) {
  if (isElectron) return 'desktop';
  if (width < 768) return 'mobile';
  if (coarsePointer && width < 1024) return 'mobile';
  return 'desktop';
}

function read() {
  if (typeof window === 'undefined') return 'desktop';
  return decideLayout({
    isElectron: Boolean(window.nexstaff),
    width: window.innerWidth,
    coarsePointer: Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches)
  });
}

function subscribe(cb) {
  window.addEventListener('resize', cb);
  window.addEventListener('orientationchange', cb);
  const mq = window.matchMedia ? window.matchMedia('(pointer: coarse)') : null;
  mq?.addEventListener?.('change', cb);
  return () => {
    window.removeEventListener('resize', cb);
    window.removeEventListener('orientationchange', cb);
    mq?.removeEventListener?.('change', cb);
  };
}

/** 'desktop' | 'mobile'. Also mirrors the result to <html data-layout> so the CSS can key off it. */
export function useLayoutMode() {
  const mode = useSyncExternalStore(subscribe, read, () => 'desktop');
  useLayoutEffect(() => { document.documentElement.dataset.layout = mode; }, [mode]);
  return mode;
}
