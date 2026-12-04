// The Progresso tab's store (spec 2026-09-26 progress-panel D10): the active epics across the
// user's projects, polled while the tab is focused and re-read when the server says a project changed
// (TER-1233). Same factory shape as the notifications store.
import { create } from 'zustand';
import { sessionEnded } from '@/features/shared/signals';
import { t } from '@/i18n';
import type { TAutomationFeedEvent, TChatEvent, TEpicProgress } from '@/services/api/contract';
import type { Auth, MobileApi } from '@/services/api/types';

export const PROGRESS_POLL_MS = 20_000;
/** A `progress_changed` or automation frame re-reads after this pause, once per burst. */
export const PROGRESS_LIVE_DEBOUNCE_MS = 500;
const AUTO_FAILED = 'Não foi possível marcar o card.';

export interface SessionApi {
  auth(): Auth;
  handleApiError(err: unknown): boolean;
}

export interface ProgressState {
  epics: TEpicProgress[];
  /** The automatic work's feed, newest first; empty for someone with no automatic work. */
  feed: TAutomationFeedEvent[];
  /** A load is in flight (first load, focus, background poll). */
  loading: boolean;
  /** A pull-to-refresh is in flight — only `refresh()` sets it, so the poll never shows the spinner. */
  refreshing: boolean;
  error: string | null;
  /** Tags or untags a card for automatic work (long-press on a card). True once the server confirmed it. */
  setAuto(cardId: string, auto: boolean): Promise<boolean>;
  load(): Promise<void>;
  refresh(): Promise<void>;
  startPolling(): void;
  stopPolling(): void;
}

export function createProgressStore(deps: { api: MobileApi; session: () => SessionApi; events?: { subscribe(fn: (e: TChatEvent) => void): () => void } }) {
  let timer: ReturnType<typeof setInterval> | null = null;
  let live: ReturnType<typeof setTimeout> | null = null;
  // Focus, poll and pull can overlap: only the latest request may write its answer. Bumped on
  // sessionEnded too, so an answer for the previous account never lands.
  let generation = 0;
  const store = create<ProgressState>()((set, get) => ({
    epics: [],
    feed: [],
    loading: false,
    refreshing: false,
    error: null,
    async load() {
      const mine = ++generation;
      set({ loading: true });
      try {
        const res = await deps.api.progress(deps.session().auth(), 'active');
        if (mine !== generation) return;
        set({ epics: res.epics, feed: res.feed, loading: false, error: null });
      } catch (err) {
        if (deps.session().handleApiError(err)) {
          get().stopPolling();
          set({ loading: false });
          return;
        }
        if (mine !== generation) return;
        set({ loading: false, error: t('Não foi possível carregar o progresso.') });
      }
    },
    async setAuto(cardId, auto) {
      try {
        const now = await deps.api.setCardAuto(deps.session().auth(), cardId, auto);
        set((s) => ({ epics: s.epics.map((e) => ({ ...e, cards: e.cards.map((c) => (c.id === cardId ? { ...c, auto: now } : c)) })), error: null }));
        return true;
      } catch (err) {
        if (!deps.session().handleApiError(err)) set({ error: AUTO_FAILED });
        return false;
      }
    },
    async refresh() {
      set({ refreshing: true });
      try {
        await get().load();
      } finally {
        set({ refreshing: false });
      }
    },
    startPolling() {
      get().stopPolling();
      void get().load();
      timer = setInterval(() => void get().load(), PROGRESS_POLL_MS);
    },
    stopPolling() {
      if (timer) clearInterval(timer);
      timer = null;
      if (live) clearTimeout(live);
      live = null;
    },
  }));

  // TER-1233: an agent, a card or the automatic work of one of the person's projects changed — re-read now
  // instead of at the next poll, but only while the tab is on screen (polling), once per burst of frames.
  deps.events?.subscribe((e) => {
    if (e.type !== 'progress_changed' && e.type !== 'automation') return;
    if (!timer || live) return;
    live = setTimeout(() => {
      live = null;
      if (timer) void store.getState().load();
    }, PROGRESS_LIVE_DEBOUNCE_MS);
  });

  // Design spec §5.5: the end of a session resets every store that persists per-session data.
  sessionEnded.subscribe(() => {
    generation++;
    store.getState().stopPolling();
    store.setState({ epics: [], feed: [], error: null, loading: false, refreshing: false });
  });

  return store;
}
