import { useSyncExternalStore } from 'react';

/**
 * Whether a newer build of the web app is live than the one this tab runs. The app never reloads itself
 * after a deploy, so a tab left open for days keeps the old JS: new screens and fixes never show until
 * someone presses F5 (TER-1212 looked unshipped on the web for that reason). Every build names its entry
 * script by content hash (`/assets/index-<hash>.js`), so comparing the one this document loaded with the
 * one the live `index.html` names tells, without any server support, whether a deploy happened since.
 */

/** How often an open tab asks; a focus or a return to the tab also asks, at most once per `MIN_GAP_MS`. */
export const APP_UPDATE_POLL_MS = 10 * 60_000;
const MIN_GAP_MS = 60_000;

const ENTRY = /\/assets\/index-[A-Za-z0-9_-]+\.js/;

/** The entry script an HTML document names, or null. Pure. */
export function entryScriptOf(html: string): string | null {
  return html.match(ENTRY)?.[0] ?? null;
}

/** The entry script this document was loaded with (null in dev, where Vite serves sources). */
function loadedEntry(): string | null {
  if (typeof document === 'undefined') return null;
  for (const s of Array.from(document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]'))) {
    const m = entryScriptOf(s.getAttribute('src') ?? '');
    if (m) return m;
  }
  return null;
}

let available = false;
let lastCheck = 0;
const listeners = new Set<() => void>();
let started = false;

function publish(next: boolean) {
  if (next === available) return;
  available = next;
  listeners.forEach((l) => l());
}

/**
 * Reads the live `index.html` and compares its entry script with this tab's. A failed read (offline,
 * a deploy switching colors) changes nothing. `loaded` and `fetchHtml` are there for the tests.
 */
export async function checkForAppUpdate(
  loaded: string | null = loadedEntry(),
  fetchHtml: () => Promise<string> = async () => {
    const r = await fetch('/', { cache: 'no-store', credentials: 'same-origin' });
    if (!r.ok) throw new Error(String(r.status));
    return r.text();
  },
): Promise<boolean> {
  lastCheck = Date.now();
  if (!loaded) return false;
  try {
    const live = entryScriptOf(await fetchHtml());
    if (live && live !== loaded) publish(true);
  } catch {
    /* keep what we know */
  }
  return available;
}

function checkSoon() {
  if (available || Date.now() - lastCheck < MIN_GAP_MS) return;
  void checkForAppUpdate();
}

function start() {
  if (started || typeof window === 'undefined') return;
  started = true;
  setInterval(checkSoon, APP_UPDATE_POLL_MS);
  window.addEventListener('focus', checkSoon);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkSoon();
  });
}

function subscribe(l: () => void) {
  start();
  listeners.add(l);
  return () => listeners.delete(l);
}

/** True once a newer build than this tab's is live. */
export function useAppUpdateAvailable(): boolean {
  return useSyncExternalStore(subscribe, () => available, () => false);
}

export function resetAppUpdateForTests(): void {
  available = false;
  lastCheck = 0;
}
