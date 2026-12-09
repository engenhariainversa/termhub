/**
 * TER-1269: a link into the organization onboarding (the landing's /enterprise page sends people to
 * `/organizations/start`) must survive the login screen, which always lands on "/". Only those paths are kept:
 * every other deep link behaves as before. Kept in sessionStorage, so it belongs to this tab only.
 */
const KEY = 'termhub.after-login';
const KEPT = /^\/organizations\/(?:start|[\w-]{1,64}\/start)(?:\?[\w=&-]*)?$/;

export function rememberAfterLogin(path: string): void {
  if (!KEPT.test(path)) return;
  try {
    sessionStorage.setItem(KEY, path);
  } catch {
    // storage blocked: the person just lands on the home page
  }
}

/** The kept path, once: reading it clears it. */
export function takeAfterLogin(): string | null {
  try {
    const path = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return path && KEPT.test(path) ? path : null;
  } catch {
    return null;
  }
}
