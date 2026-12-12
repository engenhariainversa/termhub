// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PipelineDetailResponse, PipelineListResponse, PipelinePr, PipelineRun } from '../lib/types';

const listMock = vi.fn();
const prMock = vi.fn();
vi.mock('../lib/api', () => ({ api: { pipeline: (...a: unknown[]) => listMock(...a), pipelinePr: (...a: unknown[]) => prMock(...a) } }));

import { PipelineView } from './PipelineView';
import { filterPrs, formatRunDuration } from '../lib/pipeline';

afterEach(() => {
  cleanup();
  listMock.mockReset();
  prMock.mockReset();
});

const now = new Date().toISOString();
const run = (p: Partial<PipelineRun> = {}): PipelineRun => ({
  id: 1, name: 'check', path: '.github/workflows/check.yml', run_number: 10, attempt: 1, event: 'pull_request', kind: 'ci', phase: 'pr', state: 'success',
  head_sha: 'abcdef1234', head_branch: 'b', created_at: now, started_at: now, duration_ms: 182_000, url: 'https://github.com/o/r/actions/runs/1', ...p,
});
const pr = (p: Partial<PipelinePr> = {}): PipelinePr => ({
  number: 651, title: 'Docs: spike', url: 'https://github.com/o/r/pull/651', author: 'pedro', state: 'open', draft: false, head_ref: 'TER-1331-x', head_sha: 'abcdef1234',
  base_ref: 'main', merge_commit_sha: null, merged_at: null, updated_at: now, refs: ['TER-1331'], state_ci: 'success', running: false, runs: [run()], ...p,
});
const list = (p: Partial<PipelineListResponse> = {}): PipelineListResponse => ({
  repos: [{ repo: 'o/r', error: null, reset_at: null }], repo: 'o/r', prs: [], others: [], fetched_at: now, rate_limit_remaining: 4800, ...p,
});

const renderAt = (url = '/projects/p1/pipeline') => render(<MemoryRouter initialEntries={[url]}><PipelineView projectId="p1" /></MemoryRouter>);

describe('PipelineView (TER-1344)', () => {
  it('lists running PRs first with their runs, and filters them', async () => {
    listMock.mockResolvedValue(list({
      prs: [
        pr({ number: 7, title: 'Rodando agora', running: true, state_ci: 'running', runs: [run({ state: 'queued', name: 'CI e Deploy', duration_ms: 250_000 })] }),
        pr({ number: 6, title: 'Já mesclado', state: 'merged' }),
      ],
      others: [run({ id: 9, name: 'DB backup', event: 'schedule', phase: 'main' })],
    }));
    renderAt();
    expect(await screen.findByText('#7 Rodando agora')).toBeInTheDocument();
    expect(listMock).toHaveBeenCalledWith('p1', { repo: undefined, refresh: false });
    expect(screen.getByText('na fila 4m 10s')).toBeInTheDocument();
    expect(screen.getByText('mesclado')).toBeInTheDocument();
    expect(screen.getByText('DB backup #10')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'TER-1331' })[0]).toHaveAttribute('href', '/project/TER-1331');

    fireEvent.click(screen.getByRole('tab', { name: 'Rodando' }));
    expect(screen.queryByText('#6 Já mesclado')).not.toBeInTheDocument();
    expect(screen.queryByText('DB backup #10')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Recentes' }));
    expect(screen.queryByText('#7 Rodando agora')).not.toBeInTheDocument();
    expect(screen.getByText('#6 Já mesclado')).toBeInTheDocument();
  });

  it('refreshes past the cache on the button', async () => {
    listMock.mockResolvedValue(list());
    renderAt();
    fireEvent.click(await screen.findByRole('button', { name: 'Atualizar' }));
    expect(listMock).toHaveBeenLastCalledWith('p1', { repo: undefined, refresh: true });
  });

  it('explains a project with no repository and a GitHub rate limit', async () => {
    listMock.mockResolvedValueOnce(list({ repos: [], repo: null }));
    renderAt();
    expect(await screen.findByText(/não tem repositório GitHub/)).toBeInTheDocument();
    cleanup();
    listMock.mockResolvedValueOnce(list({ repos: [{ repo: 'o/r', error: 'rate_limited', reset_at: null }] }));
    renderAt();
    expect(await screen.findByText('Limite de requisições do GitHub atingido.')).toBeInTheDocument();
  });

  it('opens a PR: CI and CD runs, jobs, and the steps of the failed job', async () => {
    listMock.mockResolvedValue(list({ prs: [pr({ state: 'merged', merge_commit_sha: 'fedcba9876' })] }));
    const detail: PipelineDetailResponse = {
      repo: 'o/r',
      pr: pr({ state: 'merged', merge_commit_sha: 'fedcba9876', state_ci: 'failure' }),
      fetched_at: now,
      rate_limit_remaining: 4700,
      runs: [
        { ...run(), jobs: [{ id: 1, name: 'check', state: 'success', started_at: now, duration_ms: 61_000, runner_name: 'GitHub Actions 3', url: 'j1', steps: [{ number: 1, name: 'npm ci', state: 'success', duration_ms: 48_000 }] }], jobs_error: null },
        {
          ...run({ id: 2, name: 'CI e Deploy', kind: 'deploy', phase: 'main', state: 'failure', event: 'push', head_sha: 'fedcba9876' }),
          jobs: [{ id: 2, name: 'deploy', state: 'failure', started_at: now, duration_ms: 400_000, runner_name: 'jarvis', url: 'j2', steps: [{ number: 1, name: 'Deploy blue-green', state: 'failure', duration_ms: 390_000 }, { number: 2, name: 'Smoke', state: 'skipped', duration_ms: null }] }],
          jobs_error: null,
        },
      ],
    };
    prMock.mockResolvedValue(detail);
    renderAt();
    fireEvent.click(await screen.findByText('#651 Docs: spike'));
    expect(await screen.findByText('CI (pull request, abcdef1)')).toBeInTheDocument();
    expect(prMock).toHaveBeenCalledWith('p1', 'o/r', 651, false);
    expect(screen.getByText('CD (main, fedcba9)')).toBeInTheDocument();
    expect(screen.getByText('deploy', { selector: 'span.rounded' })).toBeInTheDocument();
    // the failed job opens by itself; the green one stays closed until clicked
    expect(screen.getByText('Deploy blue-green')).toBeInTheDocument();
    expect(screen.getByText('6m 30s')).toBeInTheDocument();
    expect(screen.queryByText('npm ci')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /check$/ }));
    expect(screen.getByText('npm ci')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '← Pipeline' }));
    expect(await screen.findByText('#651 Docs: spike')).toBeInTheDocument();
  });
});

describe('pipeline helpers', () => {
  it('formats durations like GitHub', () => {
    expect(formatRunDuration(null)).toBe('');
    expect(formatRunDuration(45_000)).toBe('45s');
    expect(formatRunDuration(182_000)).toBe('3m 02s');
    expect(formatRunDuration(3_900_000)).toBe('1h 05m');
  });

  it('filters running and recent PRs', () => {
    const prs = [pr({ number: 1, running: true }), pr({ number: 2 })];
    expect(filterPrs(prs, 'running').map((p) => p.number)).toEqual([1]);
    expect(filterPrs(prs, 'recent').map((p) => p.number)).toEqual([2]);
    expect(filterPrs(prs, 'all')).toHaveLength(2);
  });
});
