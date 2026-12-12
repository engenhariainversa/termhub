/**
 * TER-1344: the Pipeline tab's model (spec 2026-12-12-pipeline-monitor-spike §4.1–4.2). Pure: groups a
 * repository's recent workflow runs by pull request — a PR's CI is the runs of its current head (by
 * `pull_requests`, or by head sha for a fork's PR), its CD the `push` runs of its merge commit on the base
 * branch (deploy, OTA, releases) — and keeps the runs that belong to no PR apart, so nothing running is hidden.
 */
import { latestPerWorkflow, matchesWorkflow } from '../ci/rules.js';
import type { GhJob, GhPull, GhRun } from './github.js';

/** "Recentes": PRs updated in the last 7 days, at most 30 (Pedro, 2026-12-12). */
export const RECENT_DAYS = 7;
export const RECENT_MAX = 30;
/** Runs of no PR shown under "Outras execuções". */
export const OTHERS_MAX = 15;

export type PipelineState = 'queued' | 'running' | 'success' | 'failure' | 'cancelled' | 'skipped' | 'neutral';
export type RunKind = 'ci' | 'deploy' | 'release';

export interface PipelineRun {
  id: number;
  name: string;
  path: string;
  run_number: number;
  attempt: number;
  event: string;
  kind: RunKind;
  /** pr: a run of the PR's head; main: a run of its merge commit on the base branch */
  phase: 'pr' | 'main';
  state: PipelineState;
  head_sha: string;
  head_branch: string | null;
  created_at: string;
  started_at: string | null;
  /** queued: time in queue so far; running: so far; finished: start to last update */
  duration_ms: number | null;
  url: string;
}

export interface PipelinePr {
  number: number;
  title: string;
  url: string;
  author: string | null;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  head_ref: string;
  head_sha: string;
  base_ref: string;
  merge_commit_sha: string | null;
  merged_at: string | null;
  updated_at: string;
  /** card refs (TER-12) named in the branch, title or body */
  refs: string[];
  /** the PR's overall state: the worst of its runs (running beats everything) */
  state_ci: PipelineState | null;
  running: boolean;
  runs: PipelineRun[];
}

export interface PipelineStep {
  number: number;
  name: string;
  state: PipelineState;
  duration_ms: number | null;
}

export interface PipelineJob {
  id: number;
  name: string;
  state: PipelineState;
  started_at: string | null;
  duration_ms: number | null;
  runner_name: string | null;
  url: string | null;
  steps: PipelineStep[];
}

export interface Delivery {
  deploy_workflow: string | null;
  release_workflows: string[];
}

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/** GitHub's status and conclusion as one state. */
export function stateOf(status: string, conclusion: string | null): PipelineState {
  if (status === 'queued' || status === 'waiting' || status === 'requested' || status === 'pending') return 'queued';
  if (status !== 'completed') return 'running';
  switch (conclusion) {
    case 'success':
      return 'success';
    case 'cancelled':
      return 'cancelled';
    case 'skipped':
      return 'skipped';
    case 'neutral':
      return 'neutral';
    case null:
      return 'neutral';
    default:
      return 'failure'; // failure, timed_out, action_required, startup_failure, stale
  }
}

/** queued: since it was created; running: since it started; finished: start to end. */
export function durationOf(state: PipelineState, created: string | null, started: string | null, ended: string | null, now: number): number | null {
  const c = ms(created);
  const s = ms(started);
  if (state === 'queued') return c === null ? null : Math.max(0, now - c);
  if (state === 'running') return s === null ? (c === null ? null : Math.max(0, now - c)) : Math.max(0, now - s);
  const e = ms(ended);
  const from = s ?? c;
  return from === null || e === null ? null : Math.max(0, e - from);
}

export function kindOf(r: Pick<GhRun, 'name' | 'path'>, d: Delivery): RunKind {
  const run = { ...r, id: 0, status: '', conclusion: null, html_url: '', created_at: '' };
  if (d.deploy_workflow && matchesWorkflow(run, d.deploy_workflow)) return 'deploy';
  if (d.release_workflows.some((w) => matchesWorkflow(run, w))) return 'release';
  return 'ci';
}

function toRun(r: GhRun, phase: PipelineRun['phase'], d: Delivery, now: number): PipelineRun {
  const state = stateOf(r.status, r.conclusion);
  return {
    id: r.id,
    name: r.name,
    path: r.path,
    run_number: r.run_number,
    attempt: r.run_attempt,
    event: r.event,
    kind: kindOf(r, d),
    phase,
    state,
    head_sha: r.head_sha,
    head_branch: r.head_branch,
    created_at: r.created_at,
    started_at: r.run_started_at,
    duration_ms: durationOf(state, r.created_at, r.run_started_at, r.updated_at, now),
    url: r.html_url,
  };
}

/** Latest run per workflow file (a re-run or a newer push replaces the older one). */
function latest(runs: GhRun[]): GhRun[] {
  const asRules = runs.map((r) => ({ ...r, name: r.name, path: r.path || r.name }));
  const keep = new Set(latestPerWorkflow(asRules).map((r) => r.id));
  return runs.filter((r) => keep.has(r.id)).sort((a, b) => a.name.localeCompare(b.name));
}

const RANK: Record<PipelineState, number> = { running: 6, queued: 5, failure: 4, cancelled: 3, success: 2, neutral: 1, skipped: 0 };

/** The worst state of a set of runs; running and queued come first (it is still moving). */
export function overall(states: PipelineState[]): PipelineState | null {
  if (states.length === 0) return null;
  return states.reduce((a, b) => (RANK[b] > RANK[a] ? b : a));
}

export const isMoving = (s: PipelineState): boolean => s === 'queued' || s === 'running';

/** A PR's runs: CI on its head, CD on its merge commit. */
export function runsOfPull(p: GhPull, runs: GhRun[], d: Delivery, now: number): PipelineRun[] {
  const ci = runs.filter((r) => r.head_sha === p.head_sha && (r.pull_requests.includes(p.number) || r.event.startsWith('pull_request')));
  const cd = p.merge_commit_sha ? runs.filter((r) => r.head_sha === p.merge_commit_sha && r.event !== 'pull_request' && r.event !== 'pull_request_target') : [];
  return [...latest(ci).map((r) => toRun(r, 'pr', d, now)), ...latest(cd).map((r) => toRun(r, 'main', d, now))];
}

/** Card numbers of `key` refs in a PR's texts, as refs ("TER-12"). */
export function refsOf(key: string, texts: Array<string | null>): string[] {
  const re = new RegExp(`(?<![A-Za-z0-9])${key.replace(/[^A-Za-z0-9]/g, '')}-(\\d+)(?!\\d)`, 'gi');
  const found = new Set<string>();
  for (const text of texts) for (const m of (text ?? '').matchAll(re)) found.add(`${key.toUpperCase()}-${Number(m[1])}`);
  return [...found];
}

export interface PipelineList {
  prs: PipelinePr[];
  others: PipelineRun[];
}

/**
 * The list: every PR with a run still moving, then the PRs updated in the last `RECENT_DAYS` (open ones
 * whatever their age), newest first, at most `RECENT_MAX` in all; and the runs of no PR (newest first).
 */
export function groupPipeline(key: string, pulls: GhPull[], runs: GhRun[], d: Delivery, now: number): PipelineList {
  const since = now - RECENT_DAYS * 24 * 3600_000;
  const claimed = new Set<number>();
  const rows: PipelinePr[] = [];
  for (const p of pulls) {
    const own = runsOfPull(p, runs, d, now);
    // a PR also claims the older runs of its earlier heads, so they never show as "others"
    for (const r of runs) if (r.pull_requests.includes(p.number) || r.head_sha === p.head_sha || (p.merge_commit_sha && r.head_sha === p.merge_commit_sha)) claimed.add(r.id);
    const states = own.map((r) => r.state);
    const running = states.some(isMoving);
    const updated = ms(p.updated_at) ?? 0;
    if (!running && p.state !== 'open' && updated < since) continue;
    rows.push({
      number: p.number,
      title: p.title,
      url: p.html_url,
      author: p.user,
      state: p.merged_at ? 'merged' : p.state,
      draft: p.draft,
      head_ref: p.head_ref,
      head_sha: p.head_sha,
      base_ref: p.base_ref,
      merge_commit_sha: p.merge_commit_sha,
      merged_at: p.merged_at,
      updated_at: p.updated_at,
      refs: refsOf(key, [p.head_ref, p.title, p.body]),
      state_ci: overall(states),
      running,
      runs: own,
    });
  }
  const moving = rows.filter((r) => r.running);
  const rest = rows.filter((r) => !r.running).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const prs = [...moving, ...rest].slice(0, Math.max(RECENT_MAX, moving.length));
  const others = runs
    .filter((r) => !claimed.has(r.id))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, OTHERS_MAX)
    .map((r) => toRun(r, 'main', d, now));
  return { prs, others };
}

/** A job and its steps as the detail shows them. */
export function toJob(j: GhJob, now: number): PipelineJob {
  const state = stateOf(j.status, j.conclusion);
  return {
    id: j.id,
    name: j.name,
    state,
    started_at: j.started_at,
    duration_ms: durationOf(state, j.created_at, j.started_at, j.completed_at, now),
    runner_name: j.runner_name,
    url: j.html_url,
    steps: j.steps.map((s) => {
      const st = stateOf(s.status, s.conclusion);
      return { number: s.number, name: s.name, state: st, duration_ms: st === 'queued' ? null : durationOf(st, null, s.started_at, s.completed_at, now) };
    }),
  };
}
