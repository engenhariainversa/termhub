/**
 * TER-1344: the GitHub reads of the project's Pipeline tab (spec 2026-12-12-pipeline-monitor-spike §4.1).
 * Separate from the CI sync's client (`integrations/github-ci.ts`) so the sync's fakes stay as they are; the
 * errors are the same `GithubCiError`. The token is only ever a header. No log is ever read.
 */
import { failure } from '../integrations/github-ci.js';

const API = 'https://api.github.com';

/** A workflow run as the tab reads it. */
export interface GhRun {
  id: number;
  name: string;
  path: string;
  run_number: number;
  run_attempt: number;
  event: string;
  status: string;
  conclusion: string | null;
  head_sha: string;
  head_branch: string | null;
  html_url: string;
  created_at: string;
  run_started_at: string | null;
  updated_at: string;
  /** The PRs of the same repository whose head is this run's (empty for a fork's PR and for a push). */
  pull_requests: number[];
}

export interface GhPull {
  number: number;
  title: string;
  html_url: string;
  user: string | null;
  state: 'open' | 'closed';
  draft: boolean;
  merged_at: string | null;
  merge_commit_sha: string | null;
  head_ref: string;
  head_sha: string;
  base_ref: string;
  updated_at: string;
  body: string | null;
}

export interface GhStep {
  number: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
}

export interface GhJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  created_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  runner_name: string | null;
  html_url: string | null;
  steps: GhStep[];
}

/** A read and what GitHub said about the token's budget (`x-ratelimit-remaining`; null when absent). */
export interface Read<T> {
  value: T;
  remaining: number | null;
}

export interface PipelineGithub {
  /** The latest 50 PRs by update (open, merged and closed). */
  pulls(token: string, repo: string): Promise<Read<GhPull[]>>;
  /** The repository's runs created on or after `since` (YYYY-MM-DD), newest first, at most 100. */
  runs(token: string, repo: string, since: string): Promise<Read<GhRun[]>>;
  /** The jobs of a run's latest attempt, with their steps and times (at most 100). */
  jobs(token: string, repo: string, runId: number): Promise<Read<GhJob[]>>;
}

const remainingOf = (res: Response): number | null => {
  const v = res.headers.get('x-ratelimit-remaining');
  const n = v === null ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
};

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export function createPipelineGithub(fetchImpl: typeof fetch = fetch): PipelineGithub {
  const get = async (token: string, path: string): Promise<{ body: unknown; remaining: number | null }> => {
    const res = await fetchImpl(`${API}${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'termhub', 'x-github-api-version': '2022-11-28' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw failure(res);
    return { body: await res.json(), remaining: remainingOf(res) };
  };

  return {
    async pulls(token, repo) {
      const { body, remaining } = await get(token, `/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=50`);
      const rows = Array.isArray(body) ? (body as Array<Record<string, any>>) : [];
      return {
        remaining,
        value: rows.map((p) => ({
          number: p.number,
          title: String(p.title ?? ''),
          html_url: String(p.html_url ?? ''),
          user: str(p.user?.login),
          state: p.state === 'open' ? 'open' : 'closed',
          draft: !!p.draft,
          merged_at: str(p.merged_at),
          merge_commit_sha: p.merged_at ? str(p.merge_commit_sha) : null,
          head_ref: String(p.head?.ref ?? ''),
          head_sha: String(p.head?.sha ?? ''),
          base_ref: String(p.base?.ref ?? ''),
          updated_at: String(p.updated_at ?? ''),
          body: str(p.body),
        })),
      };
    },
    async runs(token, repo, since) {
      const { body, remaining } = await get(token, `/repos/${repo}/actions/runs?per_page=100&created=${encodeURIComponent(`>=${since}`)}`);
      const rows = ((body as { workflow_runs?: Array<Record<string, any>> }).workflow_runs ?? []);
      return {
        remaining,
        value: rows.map((r) => ({
          id: r.id,
          name: String(r.name ?? r.path ?? ''),
          path: String(r.path ?? ''),
          run_number: Number(r.run_number ?? 0),
          run_attempt: Number(r.run_attempt ?? 1),
          event: String(r.event ?? ''),
          status: String(r.status ?? ''),
          conclusion: str(r.conclusion),
          head_sha: String(r.head_sha ?? ''),
          head_branch: str(r.head_branch),
          html_url: String(r.html_url ?? ''),
          created_at: String(r.created_at ?? ''),
          run_started_at: str(r.run_started_at),
          updated_at: String(r.updated_at ?? ''),
          pull_requests: Array.isArray(r.pull_requests) ? r.pull_requests.map((p: { number?: unknown }) => Number(p.number)).filter(Number.isFinite) : [],
        })),
      };
    },
    async jobs(token, repo, runId) {
      const { body, remaining } = await get(token, `/repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100`);
      const rows = ((body as { jobs?: Array<Record<string, any>> }).jobs ?? []);
      return {
        remaining,
        value: rows.map((j) => ({
          id: j.id,
          name: String(j.name ?? ''),
          status: String(j.status ?? ''),
          conclusion: str(j.conclusion),
          created_at: str(j.created_at),
          started_at: str(j.started_at),
          completed_at: str(j.completed_at),
          runner_name: str(j.runner_name) || null,
          html_url: str(j.html_url),
          steps: (Array.isArray(j.steps) ? j.steps : []).map((s: Record<string, any>) => ({
            number: Number(s.number ?? 0),
            name: String(s.name ?? ''),
            status: String(s.status ?? ''),
            conclusion: str(s.conclusion),
            started_at: str(s.started_at),
            completed_at: str(s.completed_at),
          })),
        })),
      };
    },
  };
}
