import { useEffect, useRef, useState } from 'react';
import { useLang } from '../i18n';
import { STORY_COPY } from './copy';
import { STORY_PATHS, type ChapterId } from './path';
import { chapterAnchor, useStory } from './state';

/**
 * Under the header while the story is on screen: the path being told with a switch, and the progress
 * through its chapters (a bar on phones, a rail of dots on wide screens).
 */
export function PathNav({ activeChapter }: { activeChapter: ChapterId | null }) {
  const { lang } = useLang();
  const copy = STORY_COPY[lang];
  const { current, chapters, choosePath } = useStory();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const index = activeChapter ? chapters.indexOf(activeChapter) : -1;
  const progress = index < 0 ? 0 : ((index + 1) / chapters.length) * 100;

  // close the menu on Escape or a click outside it
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const onClick = (e: MouseEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  return (
    <>
      <div className="sticky top-14 z-10 border-b border-border-2 bg-canvas/90 backdrop-blur">
        <div ref={wrap} className="relative mx-auto flex h-11 max-w-page items-center gap-3 px-4 md:px-6">
          <button
            type="button"
            aria-expanded={open}
            aria-haspopup="true"
            aria-controls="path-menu"
            onClick={() => setOpen((v) => !v)}
            className="hover-tint tap flex shrink-0 items-center gap-1.5 whitespace-nowrap px-2 py-1 text-body-sm"
          >
            <span className="text-muted">{copy.nav.path_label}:</span>
            <span className="font-medium text-white">{copy.nav.paths[current]}</span>
            <span className="text-accent">· {copy.nav.change}</span>
          </button>
          {activeChapter && (
            <span className="ml-auto min-w-0 truncate text-caption text-muted">
              {String(index + 1).padStart(2, '0')}/{String(chapters.length).padStart(2, '0')}
              <span className="hidden sm:inline"> · {copy.chapters[activeChapter].title}</span>
            </span>
          )}
          {open && (
            <div id="path-menu" role="group" aria-label={copy.nav.menu_label} className="absolute left-4 top-full mt-1 flex flex-col gap-1 rounded-card border border-border-2 bg-surface p-1.5 md:left-6">
              {STORY_PATHS.map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={p === current}
                  onClick={() => {
                    setOpen(false);
                    if (p !== current) choosePath(p, 'switch', { scroll: true });
                  }}
                  className={`hover-tint tap px-3 py-1.5 text-left text-body-sm ${p === current ? 'text-white' : 'text-frost'}`}
                >
                  {p === current ? '● ' : '○ '}
                  {copy.nav.paths[p]}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="h-0.5 bg-border-2" aria-hidden="true">
          <div className="story-progress h-full bg-accent" style={{ width: `${progress}%` }} />
        </div>
      </div>

      <nav aria-label={copy.nav.rail_label} className="fixed right-4 top-1/2 z-10 hidden -translate-y-1/2 xl:block">
        <ol className="flex flex-col gap-2.5">
          {chapters.map((id, i) => (
            <li key={id}>
              <a
                href={`#${chapterAnchor(id)}`}
                aria-label={`${String(i + 1).padStart(2, '0')} · ${copy.chapters[id].title}`}
                aria-current={id === activeChapter ? 'step' : undefined}
                title={copy.chapters[id].title}
                className="tap block p-1"
              >
                <span className={`block h-2 w-2 rounded-full transition-colors ${id === activeChapter ? 'bg-accent' : i < index ? 'bg-frost/50' : 'bg-border-2'}`} />
              </a>
            </li>
          ))}
        </ol>
      </nav>
    </>
  );
}
