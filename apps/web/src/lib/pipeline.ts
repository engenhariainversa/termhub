import { i18n, tk } from '../i18n';
import type { PipelinePr, PipelineRepoError, PipelineState } from './types';

/** TER-1344: the Pipeline tab's labels, colours and filters. */

export const STATE_LABEL: Record<PipelineState, string> = {
  queued: tk('na fila'),
  running: tk('rodando'),
  success: tk('sucesso'),
  failure: tk('falhou'),
  cancelled: tk('cancelado'),
  skipped: tk('pulado'),
  neutral: tk('neutro'),
};

/** One glyph per state, as GitHub shows them; the label goes in `title`/`aria-label`. */
export const STATE_ICON: Record<PipelineState, string> = {
  queued: '◷',
  running: '◌',
  success: '✓',
  failure: '✕',
  cancelled: '⊘',
  skipped: '⤼',
  neutral: '–',
};

export const STATE_COLOR: Record<PipelineState, string> = {
  queued: 'text-amber-600 dark:text-amber-400',
  running: 'text-amber-500 animate-pulse',
  success: 'text-emerald-600 dark:text-emerald-400',
  failure: 'text-red-600 dark:text-red-400',
  cancelled: 'text-zinc-500',
  skipped: 'text-zinc-400',
  neutral: 'text-zinc-400',
};

export const REPO_ERROR: Record<PipelineRepoError, string> = {
  no_access: tk('A integração GitHub do projeto não é do dono do projeto, ou não tem token.'),
  auth: tk('O token da integração GitHub não tem acesso a este repositório.'),
  forbidden: tk('O token da integração GitHub não tem acesso a este repositório.'),
  not_found: tk('Repositório não encontrado no GitHub.'),
  rate_limited: tk('Limite de requisições do GitHub atingido.'),
  not_mergeable: tk('Falha ao consultar o GitHub.'),
  http: tk('Falha ao consultar o GitHub.'),
};

export type PipelineFilter = 'running' | 'recent' | 'all';
export const FILTERS: { key: PipelineFilter; label: string }[] = [
  { key: 'running', label: tk('Rodando') },
  { key: 'recent', label: tk('Recentes') },
  { key: 'all', label: tk('Todos') },
];

/** Rodando: something still moving; Recentes: the rest; Todos: both. */
export function filterPrs(prs: PipelinePr[], filter: PipelineFilter): PipelinePr[] {
  if (filter === 'running') return prs.filter((p) => p.running);
  if (filter === 'recent') return prs.filter((p) => !p.running);
  return prs;
}

/** GitHub-style duration: 45s, 3m 02s, 1h 05m. */
export function formatRunDuration(ms: number | null): string {
  if (ms === null) return '';
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  if (m < 60) return `${m}m ${String(total % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** "na fila 4m 10s" / "3m 02s": a queued run's duration is its time in queue. */
export function durationLine(state: PipelineState, ms: number | null): string {
  const d = formatRunDuration(ms);
  if (!d) return '';
  return state === 'queued' ? i18n.t('na fila {{d}}', { d }) : d;
}

export const shortSha = (sha: string | null | undefined): string => (sha ?? '').slice(0, 7);
