import { TEAM_SIZES, type TeamSize } from '../enterprise/copy';

/**
 * The story of the home page (TER-1334): which chapters a reader sees, in which order, after answering
 * "Como você vai usar o termhub?". Spec: docs/superpowers/specs/2026-12-12-landing-storytelling-design.md.
 * The answer lives in the URL (`?perfil=`, `?agente=`, `?time=`) so a path can be linked directly.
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

export function parseStoryParams(search: string): StoryParams {
  const q = new URLSearchParams(search);
  return {
    path: pick(q.get('perfil'), STORY_PATHS),
    agent: pick(q.get('agente'), AGENTS),
    team: pick(q.get('time'), TEAM_SIZES),
  };
}

const PARAM: Record<keyof StoryParams, string> = { path: 'perfil', agent: 'agente', team: 'time' };

/** `search` with the given story params set (`null` removes one); every other param is kept. */
export function storySearch(search: string, patch: Partial<StoryParams>): string {
  const q = new URLSearchParams(search);
  for (const key of Object.keys(patch) as (keyof StoryParams)[]) {
    const value = patch[key];
    if (value) q.set(PARAM[key], value);
    else q.delete(PARAM[key]);
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}
