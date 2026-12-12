import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import type { Project } from '../db/repositories/types.js';
import { GithubCiError } from '../integrations/github-ci.js';
import type { PipelineGithub } from './github.js';
import { CACHE_TTL_MS, createPipelineService, PipelineNotFound, REFRESH_MIN_MS } from './service.js';

const project = { id: 'p1', key: 'TER', owner_id: 'u1' } as Project;

function fakeRepos(opts: { repo?: boolean; integrationOwner?: string } = {}) {
  const setup = opts.repo === false ? {} : { repo: { integration_id: 'i1', full_name: 'o/r', base_branch: 'main', deploy_workflow: 'deploy.yml' } };
  return {
    projectSetup: { get: vi.fn(async () => ({ data: setup })) },
    integrations: {
      findById: vi.fn(async () => ({ id: 'i1', provider: 'github', owner_id: opts.integrationOwner ?? 'u1', organization_id: null })),
      getSecret: vi.fn(async () => 'tok'),
    },
    projects: { findById: vi.fn(async () => project) },
  } as unknown as Repositories;
}

function fakeGithub(): PipelineGithub & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    pulls: vi.fn(async (_t: string, repo: string) => {
      calls.push(`pulls ${repo}`);
      return { remaining: 4900, value: [{ number: 5, title: 'TER-5 x', html_url: 'u', user: 'a', state: 'open' as const, draft: false, merged_at: null, merge_commit_sha: null, head_ref: 'b', head_sha: 'h5', base_ref: 'main', updated_at: new Date().toISOString(), body: null }] };
    }),
    runs: vi.fn(async (_t: string, repo: string) => {
      calls.push(`runs ${repo}`);
      return { remaining: 4899, value: [{ id: 11, name: 'check', path: '.github/workflows/check.yml', run_number: 3, run_attempt: 1, event: 'pull_request', status: 'in_progress', conclusion: null, head_sha: 'h5', head_branch: 'b', html_url: 'r', created_at: new Date().toISOString(), run_started_at: null, updated_at: new Date().toISOString(), pull_requests: [5] }] };
    }),
    jobs: vi.fn(async (_t: string, _repo: string, id: number) => {
      calls.push(`jobs ${id}`);
      return { remaining: 4898, value: [{ id: 1, name: 'check', status: 'in_progress', conclusion: null, created_at: null, started_at: null, completed_at: null, runner_name: null, html_url: null, steps: [] }] };
    }),
  };
}

describe('pipeline service', () => {
  it('lists the PRs of the setup repository with the token of the project integration', async () => {
    const github = fakeGithub();
    const svc = createPipelineService({ repos: fakeRepos(), github });
    const out = await svc.list(project);
    expect(out.repo).toBe('o/r');
    expect(out.repos).toEqual([{ repo: 'o/r', error: null, reset_at: null }]);
    expect(out.prs.map((p) => [p.number, p.running, p.refs])).toEqual([[5, true, ['TER-5']]]);
    expect(out.rate_limit_remaining).not.toBeNull();
    expect(github.pulls).toHaveBeenCalledWith('tok', 'o/r');
  });

  it('serves every caller from the cache for 30 s, and a refresh skips it at most every 10 s', async () => {
    let t = 1_000_000;
    const github = fakeGithub();
    const svc = createPipelineService({ repos: fakeRepos(), github, now: () => t });
    await svc.list(project);
    await svc.list(project);
    expect(github.calls).toEqual(['pulls o/r', 'runs o/r']);
    t += REFRESH_MIN_MS - 1;
    await svc.list(project, { refresh: true });
    expect(github.calls).toHaveLength(2);
    t += 2;
    await svc.list(project, { refresh: true });
    expect(github.calls).toHaveLength(4);
    t += CACHE_TTL_MS + 1;
    await svc.list(project);
    expect(github.calls).toHaveLength(6);
  });

  it('answers an empty list for a project with no repository, and no_access when the integration is not the owner', async () => {
    expect(await createPipelineService({ repos: fakeRepos({ repo: false }), github: fakeGithub() }).list(project)).toMatchObject({ repos: [], repo: null, prs: [] });
    const github = fakeGithub();
    const out = await createPipelineService({ repos: fakeRepos({ integrationOwner: 'someone' }), github }).list(project);
    expect(out.repos[0]).toMatchObject({ repo: 'o/r', error: 'no_access' });
    expect(github.calls).toEqual([]);
  });

  it('turns a GitHub rate limit into the repository error with its reset time', async () => {
    const github = fakeGithub();
    github.runs = vi.fn(async () => {
      throw new GithubCiError('rate_limited', 403, new Date('2026-12-12T16:00:00Z'));
    });
    const out = await createPipelineService({ repos: fakeRepos(), github }).list(project);
    expect(out.repos[0]).toEqual({ repo: 'o/r', error: 'rate_limited', reset_at: '2026-12-12T16:00:00.000Z' });
    expect(out.prs).toEqual([]);
  });

  it('opens one PR with the jobs of each run, and 404s an unknown repository or PR', async () => {
    const github = fakeGithub();
    const svc = createPipelineService({ repos: fakeRepos(), github });
    const out = await svc.detail(project, { repo: 'o/r', number: 5 });
    expect(out.pr.number).toBe(5);
    expect(out.runs.map((r) => [r.id, r.jobs.map((j) => j.name)])).toEqual([[11, ['check']]]);
    await expect(svc.detail(project, { repo: 'o/r', number: 99 })).rejects.toBeInstanceOf(PipelineNotFound);
    await expect(svc.detail(project, { repo: 'x/y', number: 5 })).rejects.toBeInstanceOf(PipelineNotFound);
    await expect(svc.list(project, { repo: 'x/y' })).rejects.toBeInstanceOf(PipelineNotFound);
  });
});
