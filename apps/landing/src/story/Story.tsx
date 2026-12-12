import { useEffect, useRef, useState } from 'react';
import { track } from '../analytics';
import { ENTERPRISE_COPY } from '../enterprise/copy';
import { useLang } from '../i18n';
import { Compare, Faq } from '../sections';
import { APP_URL, REPO_URL, trackCta } from '../Site';
import { WaitlistForm } from '../WaitlistForm';
import { STORY_COPY } from './copy';
import { Chapter, type ChapterStep } from './Chapter';
import type { ChapterId } from './path';
import { PathNav } from './PathNav';
import { useStory } from './state';

/** The chapter on screen: the one crossing the upper middle of the viewport. */
function useActiveChapter(chapters: ChapterId[]) {
  const [active, setActive] = useState<ChapterId | null>(null);
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActive((e.target as HTMLElement).dataset.chapter as ChapterId);
      },
      { rootMargin: '-35% 0px -60% 0px' },
    );
    document.querySelectorAll('[data-chapter]').forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [chapters]);
  return active;
}

function SwitchLink({ to, label }: { to: 'individual' | 'empresa'; label: string }) {
  const { choosePath } = useStory();
  return (
    <button type="button" className="section-link mt-6" onClick={() => choosePath(to, 'ending', { scroll: true })}>
      {label} ›
    </button>
  );
}

export function Story() {
  const { lang, t } = useLang();
  const copy = STORY_COPY[lang];
  const ent = ENTERPRISE_COPY[lang];
  const { current, chapters, team } = useStory();
  const active = useActiveChapter(chapters);

  // one `story_chapter` per chapter reached, per path, per page view
  const seen = useRef(new Set<string>());
  useEffect(() => {
    if (!active) return;
    const key = `${current}:${active}`;
    if (seen.current.has(key)) return;
    seen.current.add(key);
    track('story_chapter', { path: current, chapter: active });
  }, [active, current]);

  const flowSteps: ChapterStep[] = ent.flow.steps.map((s) => ({ title: s.title, text: s.text, tag: ent.status[s.status] }));
  const contactHref = `/enterprise/${team ? `?time=${encodeURIComponent(team)}` : ''}#contato`;

  const render = (id: ChapterId, i: number) => {
    const n = i + 1;
    switch (id) {
      case 'terminais':
        return (
          <Chapter key={id} id={id} number={n} aliases={['recursos']}>
            <div className="mt-12 grid gap-5 sm:grid-cols-3">
              {t.numbers.map((num) => (
                <div key={num.label}>
                  <p className="text-heading-lg font-medium text-white">{num.value}</p>
                  <p className="mt-1.5 text-body-sm text-frost">{num.label}</p>
                </div>
              ))}
            </div>
          </Chapter>
        );
      case 'agentes':
        return (
          <Chapter key={id} id={id} number={n} aliases={['agentes']}>
            <p className="mt-8 max-w-2xl text-body-sm text-muted">{t.agents.note}</p>
          </Chapter>
        );
      case 'comece':
        return (
          <Chapter key={id} id={id} number={n} variant="grid" steps={t.how.steps} aliases={['como-funciona']}>
            <div className="mt-5 rounded-card border border-border-2 bg-surface p-5">
              <p className="mb-2 text-caption uppercase tracking-wide text-muted">{t.how.stack_label}</p>
              <p className="text-body-sm text-frost">{t.how.stack}</p>
            </div>
          </Chapter>
        );
      case 'times':
        return (
          <Chapter key={id} id={id} number={n}>
            <ol className="mt-8 flex flex-wrap gap-2">
              {ent.flow.steps.map((s, k) => (
                <li key={s.title} className="flex items-center gap-2 rounded-full border border-border-2 bg-surface px-3 py-1 text-body-sm text-frost">
                  <span className="font-mono text-caption text-accent">{k + 1}</span> {s.title}
                </li>
              ))}
            </ol>
            <SwitchLink to="empresa" label={copy.endings.times_cta} />
          </Chapter>
        );
      case 'fluxo':
        return <Chapter key={id} id={id} number={n} steps={flowSteps} />;
      case 'orgs':
        return <Chapter key={id} id={id} number={n} variant="grid" steps={ent.org.items} />;
      case 'ti':
        return (
          <Chapter key={id} id={id} number={n}>
            <a href="/security/" className="section-link mt-8" onClick={trackCta('security', 'story')}>
              {copy.endings.security} ›
            </a>
          </Chapter>
        );
      case 'dia-a-dia':
        return <Chapter key={id} id={id} number={n} variant="grid" />;
      case 'fim-individual':
        return (
          <Chapter key={id} id={id} number={n} aliases={['cloud']}>
            <div className="mt-10 grid gap-10 md:grid-cols-2">
              <div>
                <p className="inline-flex items-center gap-2 rounded-field border border-border-2 bg-canvas px-3 py-1 text-caption text-frost">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" /> {t.cloud.badge}
                </p>
                <h3 className="mt-4 text-heading-sm">{t.cloud.title}</h3>
                <p className="mt-3 max-w-xl text-body text-frost">{t.cloud.lead}</p>
                <ul className="mt-5 space-y-2 text-body-sm">
                  {t.cloud.perks.map((p) => (
                    <li key={p} className="flex gap-2">
                      <span className="text-accent">✓</span>
                      <span className="text-frost">{p}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-7 flex flex-wrap gap-3">
                  <a href={`${REPO_URL}#production-docker`} className="btn-ghost" onClick={trackCta('install', 'story')}>{copy.endings.install}</a>
                  <a href={APP_URL} className="btn-ghost" onClick={trackCta('app', 'story')}>{t.cta.app}</a>
                </div>
                {current !== 'empresa' && <SwitchLink to="empresa" label={copy.endings.to_empresa} />}
              </div>
              <div className="rounded-card border border-border-2 bg-surface p-5">
                <h3 className="mb-4 text-subheading">{t.cloud.form.title}</h3>
                <WaitlistForm />
              </div>
            </div>
          </Chapter>
        );
      case 'fim-empresa':
        return (
          <Chapter key={id} id={id} number={n}>
            <ul className="mt-6 space-y-2 text-body-sm">
              {ent.contact.perks.map((p) => (
                <li key={p} className="flex gap-2">
                  <span className="text-accent">✓</span>
                  <span className="text-frost">{p}</span>
                </li>
              ))}
            </ul>
            <div className="mt-8 flex flex-wrap gap-3">
              <a href={contactHref} className="btn-primary" onClick={trackCta('enterprise_contact', 'story')}>{copy.endings.contact}</a>
              <a href="/security/" className="btn-ghost" onClick={trackCta('security', 'story')}>{copy.endings.security}</a>
              <a href="/enterprise/" className="btn-ghost" onClick={trackCta('enterprise', 'story')}>{copy.endings.enterprise}</a>
            </div>
            <SwitchLink to="individual" label={copy.endings.to_individual} />
          </Chapter>
        );
      default:
        return <Chapter key={id} id={id} number={n} />;
    }
  };

  return (
    <div id="historia" className="scroll-mt-14">
      <PathNav activeChapter={active} />
      {chapters.map((id, i) => (id === 'comece' ? [render(id, i), <Compare key="comparar" />] : render(id, i)))}
      <Faq />
    </div>
  );
}
