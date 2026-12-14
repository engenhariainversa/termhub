import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ANALYTICS_ENABLED, disableAnalytics, initAnalytics, setLang as setAnalyticsLang, track } from './analytics';
import { CookieBanner } from './CookieBanner';
import { readConsent, subscribeConsent } from './consent';
import { followLegacyUrl } from './legacy-urls';
import { DICT, HTML_LANG, LANG_KEY, LANG_NAMES, LANGS, LangContext, OG_LOCALE, detectLang, isLang, useLang, type Dict, type Lang } from './i18n';

/**
 * What every page of termhub.dev shares: the language switch, analytics and
 * the cookie banner (`Site`), plus the header and footer chrome. The home
 * page and the adjacent ones (/brand/, /security/, /enterprise/, /delete-account/, /terms/, /privacy/) are separate
 * Vite entries, so each mounts its own tree inside a `Site`.
 */

export const APP_URL = 'https://app.termhub.dev';
export const REPO_URL = 'https://github.com/engenhariainversa/termhub';
export const COFFEE_URL = 'https://buymeacoffee.com/pedrogoiania';
/** The company behind the hosted service, the controller named in the terms and the privacy policy. */
export const LEGAL_ENTITY = '8020 Digital Ltda · CNPJ 32.285.763/0001-12';

/** Click handler for the site's calls to action; the navigation itself is untouched. */
export const trackCta = (target: string, location: string) => () => track('cta_click', { target, location });

const CookiesContext = createContext<{ openCookies: () => void }>({ openCookies: () => {} });

export function Logo({ className = 'h-10' }: { className?: string }) {
  return <img src="/logo.svg" alt="termhub" className={className} />;
}

export function Chevron() {
  return <span aria-hidden="true">›</span>;
}

function LangSwitch() {
  const { lang, t, setLang } = useLang();
  return (
    <span className="flex rounded-field border border-border-2 p-0.5 text-caption" role="group" aria-label={t.lang_switch.label}>
      {LANGS.map((l) => (
        <button
          key={l}
          type="button"
          onClick={() => setLang(l)}
          className={`hover-tint tap px-2 py-0.5 font-medium uppercase ${lang === l ? 'bg-surface text-white' : 'text-muted hover:text-frost'}`}
          aria-pressed={lang === l}
          aria-label={LANG_NAMES[l]}
          lang={HTML_LANG[l]}
        >
          {l}
        </button>
      ))}
    </span>
  );
}

/** Sticky header. `nav` is the page's own link list; the logo always goes back to the home page. */
export function SiteHeader({ nav }: { nav?: ReactNode }) {
  const { t } = useLang();
  return (
    <header className="sticky top-0 z-20 bg-canvas/85 shadow-rim backdrop-blur">
      <div className="mx-auto flex h-14 max-w-page items-center px-4 md:px-6">
        <a href="/" aria-label="termhub" className="hover-tint tap min-w-0 shrink px-1 py-1">
          {/* on the narrowest phones the logo gives way, so the button next to it stays on one line */}
          <Logo className="h-7 w-auto max-w-full object-contain object-left" />
        </a>
        {nav && <nav className="ml-6 hidden items-center gap-1 md:flex">{nav}</nav>}
        <div className="ml-auto flex shrink-0 items-center gap-2 pl-2">
          <LangSwitch />
          <a href={REPO_URL} className="btn-ghost hidden px-4 py-1.5 text-body-sm md:inline-flex" onClick={trackCta('github', 'nav')}>{t.hero.repo}</a>
          <a href={APP_URL} className="btn-primary whitespace-nowrap px-4 py-1.5 text-body-sm" onClick={trackCta('app', 'nav')}>{t.nav.app}</a>
        </div>
      </div>
    </header>
  );
}

export function SiteFooter() {
  const { t } = useLang();
  const { openCookies } = useContext(CookiesContext);
  const link = 'hover-tint tap -mx-1.5 px-1.5 py-0.5 hover:text-frost';
  const heading = 'mb-3 text-caption font-medium uppercase tracking-wide text-frost';
  return (
    <footer className="border-t border-border-2">
      {/* three columns from sm up (about, product, legal); stacked on phones */}
      <div className="mx-auto grid max-w-page grid-cols-1 gap-8 px-4 py-8 text-caption text-muted sm:grid-cols-3 md:px-6">
        <div>
          <h2 className={heading}>{t.footer.about}</h2>
          <ul className="flex flex-col items-start gap-2 coarse:gap-4">
            {/* the prerendered page carries the build year; a page hydrated in a later year just updates it */}
            <li suppressHydrationWarning>© {new Date().getFullYear()} termhub · MIT</li>
            <li>{LEGAL_ENTITY}</li>
            <li>{t.footer.made}</li>
            <li><a href={COFFEE_URL} className={link}>{t.footer.coffee}</a></li>
          </ul>
        </div>
        <nav aria-label={t.footer.product}>
          <h2 className={heading}>{t.footer.product}</h2>
          <ul className="flex flex-col items-start gap-2 coarse:gap-4">
            <li><a href={REPO_URL} className={link}>GitHub</a></li>
            <li><a href={`${REPO_URL}/blob/main/README.md`} className={link}>{t.footer.docs}</a></li>
            <li><a href="/enterprise/" className={link}>{t.footer.enterprise}</a></li>
            <li><a href="/security/" className={link}>{t.footer.security}</a></li>
          </ul>
        </nav>
        <nav aria-label={t.footer.legal}>
          <h2 className={heading}>{t.footer.legal}</h2>
          <ul className="flex flex-col items-start gap-2 coarse:gap-4">
            <li><a href="/brand/" className={link}>{t.footer.brand}</a></li>
            <li><a href="/terms/" className={link}>{t.footer.terms}</a></li>
            <li><a href="/privacy/" className={link}>{t.footer.privacy}</a></li>
            <li><a href="/delete-account/" className={link}>{t.footer.deleteAccount}</a></li>
            {ANALYTICS_ENABLED && (
              <li>
                <button type="button" onClick={openCookies} className={link}>
                  {t.footer.cookies}
                </button>
              </li>
            )}
          </ul>
        </nav>
      </div>
    </footer>
  );
}

/**
 * Language, document metadata, analytics and the cookie banner for one page.
 * `meta` picks the page's title/description out of the dictionary, so the
 * `<title>` follows the language switch.
 */
export function Site({ meta, children }: { meta: (t: Dict) => { title: string; description: string }; children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(detectLang);
  // open until the visitor answers; the footer "Cookies" button reopens it to change the choice
  const [cookiesOpen, setCookiesOpen] = useState(() => ANALYTICS_ENABLED && readConsent() === null);
  // the banner comes after the first render, which must match the prerendered home page (main.tsx)
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(followLegacyUrl, []);
  const setLang = (l: Lang) => {
    if (l !== lang) {
      setAnalyticsLang(l);
      track('lang_switch', { lang: l });
    }
    setLangState(l);
    try {
      localStorage.setItem(LANG_KEY, l);
    } catch {
      /* ignore */
    }
  };
  useEffect(() => {
    const m = meta(DICT[lang]);
    document.documentElement.lang = HTML_LANG[lang];
    document.title = m.title;
    document.querySelector('meta[name="description"]')?.setAttribute('content', m.description);
    document.querySelector('meta[property="og:title"]')?.setAttribute('content', m.title);
    document.querySelector('meta[property="og:locale"]')?.setAttribute('content', OG_LOCALE[lang]);
  }, [lang, meta]);
  // A page opened with an explicit ?lang= (the hreflang alternates) is its own canonical URL; the
  // bare URL stays canonical for itself, since it is the x-default that follows the browser language.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('lang');
    if (!isLang(q)) return;
    const canonical = document.querySelector('link[rel="canonical"]');
    const href = canonical?.getAttribute('href');
    if (canonical && href) canonical.setAttribute('href', `${href.split('?')[0]}?lang=${q}`);
  }, []);
  // analytics starts only with a stored "granted"; withdrawing it stops collection at once,
  // without waiting for the next page load
  useEffect(() => {
    if (readConsent() === 'granted') initAnalytics(lang);
    return subscribeConsent((consent) => {
      setCookiesOpen(false);
      if (consent === 'granted') initAnalytics(lang);
      else disableAnalytics();
    });
  }, [lang]);
  return (
    <LangContext.Provider value={{ lang, t: DICT[lang], setLang }}>
      <CookiesContext.Provider value={{ openCookies: () => setCookiesOpen(true) }}>
        {children}
        {ANALYTICS_ENABLED && mounted && <CookieBanner open={cookiesOpen} />}
      </CookiesContext.Provider>
    </LangContext.Provider>
  );
}
