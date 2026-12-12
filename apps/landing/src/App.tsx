import { HeroCarousel } from './HeroCarousel';
import { useLang, type Dict } from './i18n';
import { Chevron, REPO_URL, Site, SiteFooter, SiteHeader, trackCta } from './Site';
import { Opening } from './story/Opening';
import { StoryProvider, useStory } from './story/state';
import { Story } from './story/Story';

/**
 * The home page (TER-1334): a hero that asks how the reader will use termhub, then the story whose
 * chapters follow the answer (src/story/). Spec: docs/superpowers/specs/2026-12-12-landing-storytelling-design.md.
 */

function Hero() {
  const { t } = useLang();
  const { agent } = useStory();
  return (
    <section className="mx-auto grid max-w-page items-center gap-10 px-4 pb-16 pt-12 md:grid-cols-2 md:px-6 md:pt-16">
      <div>
        <p className="mb-4 inline-flex items-center gap-2 rounded-field border border-border-2 bg-canvas px-3 py-1 text-caption text-frost">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" /> {t.hero.badge}
        </p>
        <h1 className="text-heading-lg [text-wrap:balance] md:text-[44px] lg:text-[48px]">
          {t.hero.title_a}
          <span className="text-accent">{t.hero.title_b}</span>.
        </h1>
        <p className="mt-5 max-w-xl text-subheading text-frost">{t.hero.lead}</p>
        <Opening />
        <p className="mt-4 text-caption text-muted">
          <a href={REPO_URL} className="hover-tint tap px-1 py-0.5 hover:text-frost" onClick={trackCta('github', 'hero')}>
            {t.hero.repo} <Chevron />
          </a>
          {' · '}
          {t.hero.cta_hint}
        </p>
      </div>
      <HeroCarousel agent={agent ?? 'claude'} />
    </section>
  );
}

export function Page() {
  const { t } = useLang();
  return (
    <StoryProvider>
      <div className="min-h-full">
        <SiteHeader
          nav={
            <>
              <a href="#historia" className="nav-link">{t.nav.story}</a>
              <a href="/enterprise/" className="nav-link">{t.nav.enterprise}</a>
              <a href="/security/" className="nav-link hidden lg:inline-flex">{t.nav.security}</a>
              <a href="#faq" className="nav-link hidden lg:inline-flex">{t.nav.faq}</a>
              <a href={REPO_URL} className="nav-link hidden lg:inline-flex">{t.nav.github}</a>
            </>
          }
        />
        <main>
          <Hero />
          <Story />
        </main>
        <SiteFooter />
      </div>
    </StoryProvider>
  );
}

const meta = (t: Dict) => t.meta;

export function App() {
  return (
    <Site meta={meta}>
      <Page />
    </Site>
  );
}
