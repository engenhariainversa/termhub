import { useEffect, useRef } from 'react';
import { useMonitor } from './monitor';

export { liveProjectOf, type LiveChangeListener } from './live-change';

/** Frames come in bursts (a move writes the card, links a tab, starts an agent): one re-read per burst. */
export const LIVE_RELOAD_DEBOUNCE_MS = 600;

/**
 * Re-runs `reload` when the monitor says something of `projectId` changed (any project when it is
 * undefined), once per burst. While the page is hidden it only remembers, and re-reads when it is
 * shown again: nobody pays for a screen nobody is looking at.
 */
export function useLiveReload(reload: () => unknown, projectId?: string): void {
  const { onLiveChange } = useMonitor();
  const latest = useRef(reload);
  latest.current = reload;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let missed = false;
    const fire = () => {
      timer = null;
      if (document.visibilityState === 'hidden') {
        missed = true;
        return;
      }
      void latest.current();
    };
    const off = onLiveChange((changed) => {
      if (projectId && changed && changed !== projectId) return;
      if (!timer) timer = setTimeout(fire, LIVE_RELOAD_DEBOUNCE_MS);
    });
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !missed) return;
      missed = false;
      void latest.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      off();
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [onLiveChange, projectId]);
}
