import { renderToString } from 'react-dom/server';
import { Page } from './App';
import { DICT, LangContext } from './i18n';

/**
 * The home page as static HTML (TER-1334): the default story in pt, injected into dist/index.html at
 * build time (scripts/prerender.mjs), so crawlers and readers without JavaScript get every chapter.
 * main.tsx mounts the app over it with createRoot, which replaces this markup with the reader's
 * language and path. No `Site` here: it reads window (language, consent) and has nothing to render.
 */
export function render(): string {
  return renderToString(
    <LangContext.Provider value={{ lang: 'pt', t: DICT.pt, setLang: () => {} }}>
      <Page />
    </LangContext.Provider>,
  );
}
