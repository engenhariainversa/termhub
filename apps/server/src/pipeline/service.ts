/**
 * TER-1344: reads the project's pipeline from GitHub on demand (spec 2026-12-12-pipeline-monitor-spike §4.1),
 * behind a short in-memory cache per integration and repository: ten people, or ten reloads, cost the same
 * as one. Nothing runs in the background and nothing is stored; a person who never opens the tab costs no
 * GitHub request. Ids, names, states and times only — never a log.
 */
import { githubAccess } from '../automation/merge.js';
import { activeEntries, loadRepoEntries } from '../automation/repo-entry.js';
import type { Repositories } from '../db/repositories/index.js';
import type { Project } from '../db/repositories/types.js';
import { GithubCiError } from '../integrations/github-ci.js';
import type { EffectiveRepo } from '../setup/repos.js';
import { createPipelineGithub, type GhPull, type GhRun, type PipelineGithub, type Read } from './github.js';
import { groupPipeline, overall, isMoving, runsOfPull, refsOf, toJob, RECENT_DAYS, type Delivery, type PipelineJob, type PipelinePr, type PipelineRun } from './group.js';

/** How long a read serves every caller. */
export const CACHE_TTL_MS = 30_000;
/** A refresh skips the cache at most this often per key: mashing the button costs one call. */
export const REFRESH_MIN_MS = 10_000;
/** Runs whose jobs the detail reads, at most. */
export const DETAIL_RUNS_MAX = 12;

export type RepoError = 'no_access' | GithubCiError['kind'];

export interface RepoInfo {
  repo: string;
  error: RepoError | null;
  /** when a rate-limited token can read again (ISO) */
  reset_at: string | null;
}

export interface PipelineListResponse {
  repos: RepoInfo[];
  /** the repository shown; null when the project has none */
  repo: string | null;
  prs: PipelinePr[];
  others: PipelineRun[];
  fetched_at: string | null;
  rate_limit_remaining: number | null;
}

export interface PipelineDetailRun extends PipelineRun {
  jobs: PipelineJob[];
  jobs_error: RepoError | null;
}

export interface PipelineDetailResponse {
  repo: string;
  pr: PipelinePr;
  runs: PipelineDetailRun[];
  fetched_at: string;
  rate_limit_remaining: number | null;
}

interface Entry<T> {
  at: number;
  value: Read<T>;
}

export interface PipelineServiceDeps {
  repos: Repositories;
  github?: PipelineGithub;
  now?: () => number;
}

export class PipelineNotFound extends Error {}

export function createPipelineService(deps: PipelineServiceDeps) {
  const github = deps.github ?? createPipelineGithub();
  const now = deps.now ?? (() => Date.now());
  const cache = new Map<string, Entry<unknown>>();

  async function cached<T>(key: string, refresh: boolean, load: () => Promise<Read<T>>): Promise<Read<T> & { at: number }> {
    const hit = cache.get(key) as Entry<T> | undefined;
    const t = now();
    const fresh = hit && t - hit.at < (refresh ? REFRESH_MIN_MS : CACHE_TTL_MS);
    if (hit && fresh) return { ...hit.value, at: hit.at };
    const value = await load();
    cache.set(key, { at: t, value });
    // keep the map small: drop what no caller would serve any more
    if (cache.size > 500) for (const [k, e] of cache) if (t - e.at > CACHE_TTL_MS) cache.delete(k);
    return { ...value, at: t };
  }

  async function entriesOf(project: Project): Promise<{ setup: Awaited<ReturnType<Repositories['projectSetup']['get']>>['data']; entries: EffectiveRepo[] }> {
    const setup = (await deps.repos.projectSetup.get(project.id)).data;
    const entries = activeEntries(await loadRepoEntries(deps.repos, project.id, setup)).filter((e) => !!(e.integration_id ?? setup.repo?.integration_id));
    return { setup, entries };
  }

  const deliveryOf = (e: EffectiveRepo): Delivery => ({ deploy_workflow: e.deploy_workflow, release_workflows: e.release_workflows });
  const sinceDate = (t: number) => new Date(t - RECENT_DAYS * 24 * 3600_000).toISOString().slice(0, 10);
  const errorOf = (e: unknown): { error: RepoError; reset_at: string | null } => {
    if (e instanceof GithubCiError) return { error: e.kind, reset_at: e.resetAt?.toISOString() ?? null };
    return { error: 'http', reset_at: null };
  };

  async function read(project: Project, repo: string | undefined) {
    const { setup, entries } = await entriesOf(project);
    const entry = repo ? entries.find((e) => e.full_name.toLowerCase() === repo.toLowerCase()) : entries[0];
    if (repo && !entry) throw new PipelineNotFound();
    const access = entry ? await githubAccess(deps.repos, project, setup, entry) : null;
    const integration = entry ? (entry.integration_id ?? setup.repo?.integration_id ?? '') : '';
    return { entries, entry: entry ?? null, access, integration };
  }

  return {
    async list(project: Project, opts: { repo?: string; refresh?: boolean } = {}): Promise<PipelineListResponse> {
      const { entries, entry, access, integration } = await read(project, opts.repo);
      const repos: RepoInfo[] = entries.map((e) => ({ repo: e.full_name, error: null, reset_at: null }));
      const empty: PipelineListResponse = { repos, repo: entry?.full_name ?? null, prs: [], others: [], fetched_at: null, rate_limit_remaining: null };
      if (!entry) return empty;
      const info = repos.find((r) => r.repo === entry.full_name)!;
      if (!access) {
        info.error = 'no_access';
        return empty;
      }
      const base = `${integration}:${access.repo.toLowerCase()}`;
      try {
        const t = now();
        const [pulls, runs] = await Promise.all([
          cached<GhPull[]>(`${base}:pulls`, !!opts.refresh, () => github.pulls(access.token, access.repo)),
          cached<GhRun[]>(`${base}:runs`, !!opts.refresh, () => github.runs(access.token, access.repo, sinceDate(t))),
        ]);
        const { prs, others } = groupPipeline(project.key, pulls.value, runs.value, deliveryOf(entry), t);
        const fetched = Math.min(pulls.at, runs.at);
        const remaining = pulls.at >= runs.at ? pulls.remaining : runs.remaining;
        return { ...empty, prs, others, fetched_at: new Date(fetched).toISOString(), rate_limit_remaining: remaining };
      } catch (e) {
        Object.assign(info, errorOf(e));
        return empty;
      }
    },

    async detail(project: Project, opts: { repo: string; number: number; refresh?: boolean }): Promise<PipelineDetailResponse> {
      const { entry, access, integration } = await read(project, opts.repo);
      if (!entry || !access) throw new PipelineNotFound();
      const base = `${integration}:${access.repo.toLowerCase()}`;
      const t = now();
      const [pulls, runs] = await Promise.all([
        cached<GhPull[]>(`${base}:pulls`, !!opts.refresh, () => github.pulls(access.token, access.repo)),
        cached<GhRun[]>(`${base}:runs`, !!opts.refresh, () => github.runs(access.token, access.repo, sinceDate(t))),
      ]);
      const p = pulls.value.find((x) => x.number === opts.number);
      if (!p) throw new PipelineNotFound();
      const delivery = deliveryOf(entry);
      const own = runsOfPull(p, runs.value, delivery, t);
      let remaining = pulls.remaining;
      const detailed: PipelineDetailRun[] = [];
      for (const r of own.slice(0, DETAIL_RUNS_MAX)) {
        try {
          // a finished run's jobs never change: they are cached like the rest, a moving one is re-read on refresh
          const jobs = await cached(`${base}:jobs:${r.id}:${r.attempt}:${r.state}`, !!opts.refresh && isMoving(r.state), () => github.jobs(access.token, access.repo, r.id));
          if (jobs.remaining !== null) remaining = jobs.remaining;
          detailed.push({ ...r, jobs: jobs.value.map((j) => toJob(j, t)), jobs_error: null });
        } catch (e) {
          detailed.push({ ...r, jobs: [], jobs_error: errorOf(e).error });
        }
      }
      const states = own.map((r) => r.state);
      const pr: PipelinePr = {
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
        refs: refsOf(project.key, [p.head_ref, p.title, p.body]),
        state_ci: overall(states),
        running: states.some(isMoving),
        runs: own,
      };
      return { repo: access.repo, pr, runs: detailed, fetched_at: new Date(Math.min(pulls.at, runs.at)).toISOString(), rate_limit_remaining: remaining };
    },
  };
}

export type PipelineService = ReturnType<typeof createPipelineService>;
