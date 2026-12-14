import { TEAM_SIZES, type TeamSize } from '../enterprise/copy';

/**
 * The story of the home page (TER-1334): which chapters a reader sees, in which order, after answering
 * "Como você vai usar o termhub?". Spec: docs/superpowers/specs/2026-12-12-landing-storytelling-design.md.
 * The answer lives in the URL (`?profile=`, `?agent=`, `?team=`) so a path can be linked directly. URLs are
 * always in English (CLAUDE.md); the Portuguese ones of the first release (`?perfil=empresa`, `?agente=`,
 * `?time=`) are still read, and the page rewrites them to the English form.
 */

export type StoryPath = 'individual' | 'empresa' | 'tudo';
export const STORY_PATHS: StoryPath[] = ['individual', 'empresa', 'tudo'];

export const CHAPTERS = [
  'terminais',
  'agentes',
  'chat',
  'bolso',
  'board',
  'memoria',
  'comece',
  'times',
  'fim-individual',
  'fluxo',
  'aprovacao',
  'autonomia',
  'orgs',
  'ti',
  'dia-a-dia',
  'fim-empresa',
] as const;
export type ChapterId = (typeof CHAPTERS)[number];

/** Each chapter's anchor in the URL (`#chapter-terminals`): English, like every termhub URL. */
const CHAPTER_SLUG: Record<ChapterId, string> = {
  terminais: 'terminals',
  agentes: 'agents',
  chat: 'chat',
  bolso: 'pocket',
  board: 'board',
  memoria: 'memory',
  comece: 'get-started',
  times: 'teams',
  'fim-individual': 'end-individual',
  fluxo: 'flow',
  aprovacao: 'approval',
  autonomia: 'autonomy',
  orgs: 'orgs',
  ti: 'it',
  'dia-a-dia': 'day-to-day',
  'fim-empresa': 'end-company',
};
export const chapterAnchor = (id: ChapterId) => `chapter-${CHAPTER_SLUG[id]}`;
/** The first release's Portuguese anchor (`#capitulo-fluxo`), rewritten by legacy-urls.ts. */
export const legacyChapterAnchor = (id: ChapterId) => `capitulo-${id}`;

const INDIVIDUAL: ChapterId[] = ['terminais', 'agentes', 'chat', 'bolso', 'board', 'memoria', 'comece'];

export const PATHS: Record<StoryPath, ChapterId[]> = {
  individual: [...INDIVIDUAL, 'fim-individual'],
  empresa: ['fluxo', 'aprovacao', 'autonomia', 'orgs', 'ti', 'dia-a-dia', 'fim-empresa'],
  // what crawlers and anyone who never answers see
  tudo: [...INDIVIDUAL, 'times', 'fim-individual'],
};

/** The agent named in the examples; only changes the mocks, never what the page claims. */
export type Agent = 'claude' | 'codex' | 'cursor' | 'gemini' | 'outro';
export const AGENTS: Agent[] = ['claude', 'codex', 'cursor', 'gemini', 'outro'];

export interface StoryParams {
  path: StoryPath | null;
  agent: Agent | null;
  team: TeamSize | null;
}

const pick = <T extends string>(value: string | null, allowed: readonly T[]): T | null =>
  value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : null;

/** How each value is spelled in the URL (English); the internal ids keep the spec's names. */
const PATH_URL: Record<StoryPath, string> = { individual: 'individual', empresa: 'company', tudo: 'all' };
const AGENT_URL: Record<Agent, string> = { claude: 'claude', codex: 'codex', cursor: 'cursor', gemini: 'gemini', outro: 'other' };

const PARAM: Record<keyof StoryParams, string> = { path: 'profile', agent: 'agent', team: 'team' };
/** The first release's Portuguese params, read so links already shared keep working. */
const LEGACY_PARAM: Record<keyof StoryParams, string> = { path: 'perfil', agent: 'agente', team: 'time' };

/** A URL value → the internal id: the English spelling, or the legacy one (the id itself). */
function fromUrl<T extends string>(value: string | null, spelled: Record<T, string>): T | null {
  if (value === null) return null;
  const ids = Object.keys(spelled) as T[];
  return ids.find((id) => spelled[id] === value) ?? ids.find((id) => id === value) ?? null;
}

export function parseStoryParams(search: string): StoryParams {
  const q = new URLSearchParams(search);
  const get = (key: keyof StoryParams) => q.get(PARAM[key]) ?? q.get(LEGACY_PARAM[key]);
  return {
    path: fromUrl(get('path'), PATH_URL),
    agent: fromUrl(get('agent'), AGENT_URL),
    team: pick(get('team'), TEAM_SIZES),
  };
}

const toUrl = (key: keyof StoryParams, value: string): string =>
  key === 'path' ? PATH_URL[value as StoryPath] : key === 'agent' ? AGENT_URL[value as Agent] : value;

/**
 * `search` with the given story params set (`null` removes one); every other param is kept. The
 * legacy Portuguese params are always dropped, the values they carried rewritten in English.
 */
export function storySearch(search: string, patch: Partial<StoryParams>): string {
  const current = parseStoryParams(search);
  const q = new URLSearchParams(search);
  for (const key of Object.keys(PARAM) as (keyof StoryParams)[]) {
    q.delete(LEGACY_PARAM[key]);
    const value = key in patch ? patch[key] : current[key];
    if (value) q.set(PARAM[key], toUrl(key, value));
    else q.delete(PARAM[key]);
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** The `?profile=` value of a path, for links built by hand (`/?profile=company`). */
export const profileParam = (path: StoryPath) => PATH_URL[path];
