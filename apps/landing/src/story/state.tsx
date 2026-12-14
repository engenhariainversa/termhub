import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { track } from '../analytics';
import type { TeamSize } from '../enterprise/copy';
import { prefersReducedMotion } from '../useReveal';
import { PATHS, chapterAnchor, parseStoryParams, storySearch, type Agent, type ChapterId, type StoryParams, type StoryPath } from './path';

/**
 * The reader's answers, shared by the opening question in the hero, the path chip and the chapters.
 * Read once from the URL; every change goes back to the URL with `replaceState` (no history entry
 * per click) and to analytics, which only records after consent (analytics.ts).
 */

export type PathSource = 'question' | 'switch' | 'ending';

interface StoryState extends StoryParams {
  /** The path being told: the answer, or the default story when there is none. */
  current: StoryPath;
  chapters: ChapterId[];
  choosePath: (path: StoryPath, source: PathSource, opts?: { scroll?: boolean }) => void;
  chooseAgent: (agent: Agent) => void;
  chooseTeam: (team: TeamSize) => void;
  /** Scrolls to the first chapter of the current path and moves focus to its heading. */
  startStory: () => void;
}

const EMPTY: StoryParams = { path: null, agent: null, team: null };

const StoryContext = createContext<StoryState | null>(null);

export function useStory(): StoryState {
  const s = useContext(StoryContext);
  if (!s) throw new Error('useStory outside StoryProvider');
  return s;
}

export { chapterAnchor };

/** Focus the chapter's heading once the scroll is under way; `preventScroll` keeps the smooth scroll. */
export function goToChapter(id: ChapterId) {
  const section = document.getElementById(chapterAnchor(id));
  if (!section) return;
  section.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  section.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
}

export function StoryProvider({ children }: { children: ReactNode }) {
  // the prerender has no window: it tells the default story
  const [params, setParams] = useState<StoryParams>(() => (typeof window === 'undefined' ? EMPTY : parseStoryParams(window.location.search)));

  const write = useCallback((patch: Partial<StoryParams>) => {
    setParams((p) => ({ ...p, ...patch }));
    const search = storySearch(window.location.search, patch);
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${search}${window.location.hash}`);
  }, []);

  // a link of the first release (`?perfil=empresa`) is rewritten to the English params in place
  useEffect(() => {
    const search = storySearch(window.location.search, {});
    if (search !== window.location.search) {
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${search}${window.location.hash}`);
    }
  }, []);

  const current: StoryPath = params.path ?? 'tudo';

  const startStory = useCallback(() => {
    // after React renders the new order
    requestAnimationFrame(() => {
      const first = document.querySelector<HTMLElement>('[data-chapter]')?.dataset.chapter as ChapterId | undefined;
      if (first) goToChapter(first);
    });
  }, []);

  const choosePath = useCallback(
    (path: StoryPath, source: PathSource, opts?: { scroll?: boolean }) => {
      // the team size only means something on the company path
      write(path === 'empresa' ? { path } : { path, team: null });
      track('story_path', { path, source });
      if (opts?.scroll) startStory();
    },
    [write, startStory],
  );

  const chooseAgent = useCallback(
    (agent: Agent) => {
      write({ agent });
      track('story_agent', { agent });
    },
    [write],
  );

  const chooseTeam = useCallback(
    (team: TeamSize) => {
      write({ team });
      track('story_team', { size: team });
    },
    [write],
  );

  const value = useMemo<StoryState>(
    () => ({ ...params, current, chapters: PATHS[current], choosePath, chooseAgent, chooseTeam, startStory }),
    [params, current, choosePath, chooseAgent, chooseTeam, startStory],
  );
  return <StoryContext.Provider value={value}>{children}</StoryContext.Provider>;
}
