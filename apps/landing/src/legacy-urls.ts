import { CHAPTERS, chapterAnchor, legacyChapterAnchor } from './story/path';

/**
 * termhub URLs are always in English (CLAUDE.md). The landing's first anchors were Portuguese; links
 * to them are already out there, so a page opened with one moves to the English anchor (`Site`), and so do the
 * Portuguese params of /enterprise/.
 * Old paths (/termos/, …) are 301s in nginx.conf; old story params are rewritten by story/state.tsx.
 */
const LEGACY_ANCHORS: Record<string, string> = {
  historia: 'story',
  contato: 'contact',
  comparar: 'compare',
  destaques: 'highlights',
  arquitetura: 'architecture',
  dominios: 'domains',
  fluxo: 'flow',
  organizacoes: 'organizations',
  pedido: 'request',
  dados: 'data',
  prazos: 'deadlines',
  historico: 'history',
  simbolo: 'symbol',
  logotipo: 'logo',
  cores: 'colors',
  tipografia: 'typography',
  uso: 'usage',
};

/** A Portuguese anchor (`#contato`, `#capitulo-fluxo`) → its English one (`#contact`), or null. */
export function englishHash(hash: string): string | null {
  const name = hash.replace(/^#/, '');
  if (!name) return null;
  if (LEGACY_ANCHORS[name]) return `#${LEGACY_ANCHORS[name]}`;
  const id = CHAPTERS.find((c) => legacyChapterAnchor(c) === name);
  return id ? `#${chapterAnchor(id)}` : null;
}

/** Portuguese query params of a page outside the story (the home's are handled by story/path.ts). */
const LEGACY_PARAMS: Record<string, Record<string, string>> = { '/enterprise/': { time: 'team' } };

/** `search` with this page's Portuguese params renamed to English (`?time=` → `?team=`). */
export function englishSearch(pathname: string, search: string): string {
  const renames = LEGACY_PARAMS[pathname];
  if (!renames) return search;
  const q = new URLSearchParams(search);
  for (const [old, name] of Object.entries(renames)) {
    const value = q.get(old);
    if (value === null) continue;
    q.delete(old);
    if (!q.has(name)) q.set(name, value);
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** Rewrites a Portuguese anchor or param in the address bar; scrolls to the English anchor once rendered. */
export function followLegacyUrl(): void {
  const { pathname, search, hash } = window.location;
  const newSearch = englishSearch(pathname, search);
  const newHash = englishHash(hash);
  if (newSearch === search && !newHash) return;
  window.history.replaceState(window.history.state, '', `${pathname}${newSearch}${newHash ?? hash}`);
  if (newHash) requestAnimationFrame(() => document.getElementById(newHash.slice(1))?.scrollIntoView({ block: 'start' }));
}
