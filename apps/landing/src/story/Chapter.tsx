import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLang } from '../i18n';
import { useReveal } from '../useReveal';
import { STORY_COPY } from './copy';
import type { ChapterId } from './path';
import { chapterAnchor, useStory } from './state';
import { ChapterVisual, hasVisual } from './visuals';

export interface ChapterStep {
  title: string;
  text: string;
  /** A per-step status tag (the ticket flow uses the /enterprise ones). */
  tag?: string;
}

interface ChapterProps {
  id: ChapterId;
  /** Position in the current path, from 1. */
  number: number;
  /** Replaces the copy's steps (chapters that reuse /enterprise or i18n text). */
  steps?: ChapterStep[];
  /** `grid` lays the steps out as cards, for chapters without a picture. */
  variant?: 'story' | 'grid';
  /** Old anchors (#recursos, #cloud…) that land on this chapter. */
  aliases?: string[];
  children?: ReactNode;
}

/** Index of the step closest to the middle of the viewport, as the reader scrolls. */
function useActiveStep(count: number) {
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLLIElement | null)[]>([]);
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || count === 0) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.step));
      },
      { rootMargin: '-45% 0px -45% 0px' },
    );
    refs.current.slice(0, count).forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, [count]);
  return { active, setActive, refs };
}

function StepItem({ step, index, active, onPick, itemRef }: { step: ChapterStep; index: number; active: boolean; onPick: () => void; itemRef: (el: HTMLLIElement | null) => void }) {
  const reveal = useReveal<HTMLDivElement>();
  return (
    <li ref={itemRef} data-step={index} onClick={onPick} className="cursor-default">
      <div
        ref={reveal}
        className={`reveal rounded-card border-l-2 py-3 pl-5 pr-2 transition-colors duration-200 md:py-5 ${active ? 'border-accent' : 'border-border-2'}`}
      >
        <h3 className={`flex flex-wrap items-center gap-2 text-body ${active ? 'text-white' : 'text-frost'}`}>
          {step.title}
          {step.tag && <span className="rounded-full border border-border-2 px-2 text-caption font-normal text-muted">{step.tag}</span>}
        </h3>
        <p className="mt-1.5 text-body-sm text-frost">{step.text}</p>
      </div>
    </li>
  );
}

export function Chapter({ id, number, steps: stepsOverride, variant = 'story', aliases = [], children }: ChapterProps) {
  const { lang } = useLang();
  const { agent } = useStory();
  const copy = STORY_COPY[lang];
  const c = copy.chapters[id];
  const steps: ChapterStep[] = stepsOverride ?? c.steps;
  const withVisual = variant === 'story' && hasVisual(id) && steps.length > 0;
  const { active, setActive, refs } = useActiveStep(withVisual ? steps.length : 0);
  const head = useReveal<HTMLDivElement>();

  return (
    <section id={chapterAnchor(id)} data-chapter={id} aria-labelledby={`${id}-title`} className="relative scroll-mt-28 border-t border-border-2">
      {aliases.map((a) => (
        <span key={a} id={a} className="absolute -top-28 left-0" aria-hidden="true" />
      ))}
      <div className="mx-auto max-w-page px-4 py-16 md:px-6 md:py-24">
        <div ref={head} className="reveal">
          <p className="flex flex-wrap items-center gap-2 font-mono text-caption uppercase tracking-wide text-accent">
            {copy.chapter_label} {String(number).padStart(2, '0')}
            {c.early && <span className="rounded-full border border-border-2 px-2 normal-case tracking-normal text-frost">{copy.early}</span>}
          </p>
          <h2 id={`${id}-title`} tabIndex={-1} className="mt-3 text-heading-sm [text-wrap:balance] focus:outline-none md:text-heading-lg">
            {c.title}
          </h2>
          <p className="mt-4 max-w-2xl text-subheading text-frost">{c.lead}</p>
        </div>

        {withVisual ? (
          <div className="mt-10 grid gap-8 md:grid-cols-2 md:gap-12">
            <div className="md:order-2">
              <div className="story-visual md:sticky md:top-36" aria-hidden="true">
                <ChapterVisual id={id} step={active} agent={agent ?? 'claude'} />
              </div>
            </div>
            <ol className="space-y-2 md:order-1 md:space-y-6 md:py-[12vh]">
              {steps.map((s, i) => (
                <StepItem
                  key={s.title}
                  step={s}
                  index={i}
                  active={i === active}
                  onPick={() => setActive(i)}
                  itemRef={(el) => {
                    refs.current[i] = el;
                  }}
                />
              ))}
            </ol>
          </div>
        ) : steps.length > 0 ? (
          <ul className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {steps.map((s) => (
              <li key={s.title} className="rounded-card border border-border-2 bg-surface p-5">
                <h3 className="text-body">{s.title}</h3>
                <p className="mt-1.5 text-body-sm text-frost">{s.text}</p>
              </li>
            ))}
          </ul>
        ) : null}

        {children}
      </div>
    </section>
  );
}
