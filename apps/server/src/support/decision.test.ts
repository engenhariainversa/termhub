import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import type { SupportTicketRow } from '../db/repositories/support-tickets.js';
import { GithubCiError } from '../integrations/github-ci.js';
import { afterApproval, afterRefusal } from './decision.js';

const log = { info: vi.fn(), warn: vi.fn() };
const ticket = { id: 't1', organization_id: 'o1', project_id: 'p1', task_id: 'card1' } as SupportTicketRow;

function fakeRepos(o: { pulls?: Array<{ repo: string; number: number; url: string; state: string; mention_only?: boolean }>; card?: object | null } = {}) {
  const tasks = {
    findById: vi.fn(async () => (o.card === undefined ? { id: 'card1', project_id: 'p1', parent_id: null, status: 'doing', auto: true, description: 'Quebrou' } : o.card)),
    setAuto: vi.fn(async () => ({ changed: 1 })),
    update: vi.fn(async () => ({})),
    move: vi.fn(async () => ({})),
  };
  const repos = {
    tasks,
    projects: { findById: vi.fn(async () => ({ id: 'p1', owner_id: 'adm', name: 'App', organization_id: 'o1' })) },
    users: { findById: vi.fn(async () => ({ id: 'adm', locale: 'pt-BR' })) },
    taskPullRequests: { listByTasks: vi.fn(async () => o.pulls ?? []) },
    projectSetup: { get: vi.fn(async () => ({ data: { repo: { full_name: 'acme/app', integration_id: 'i1' } } })) },
    integrations: {
      findById: vi.fn(async () => ({ id: 'i1', provider: 'github', owner_id: 'adm', organization_id: null })),
      getSecret: vi.fn(async () => 'tok'),
    },
  } as unknown as Repositories;
  return { repos, tasks };
}

describe('afterRefusal (TER-1250)', () => {
  it('closes the card own open PRs, never one that only cites it, then untags and moves the card to done', async () => {
    const { repos, tasks } = fakeRepos({
      pulls: [
        { repo: 'acme/app', number: 42, url: 'u42', state: 'open' },
        { repo: 'acme/app', number: 43, url: 'u43', state: 'open', mention_only: true },
        { repo: 'acme/app', number: 41, url: 'u41', state: 'closed' },
      ],
    });
    const closePull = vi.fn(async () => {});
    const out = await afterRefusal({ repos, gh: { closePull }, log }, ticket, { reason: 'Não é bug', approverName: 'Ana' });
    expect(out).toEqual({ closed: 1, failed: [] });
    expect(closePull).toHaveBeenCalledWith('tok', 'acme/app', 42);
    expect(tasks.setAuto).toHaveBeenCalledWith('card1', false);
    const [, patch] = tasks.update.mock.calls[0] as unknown as [string, { description: string }];
    expect(patch.description).toBe('Quebrou\n\n---\nChamado recusado por Ana.\nMotivo: Não é bug');
    expect(tasks.move).toHaveBeenCalledWith('card1', { status: 'done' }, 0);
  });

  it('reports the PRs it could not close and still closes the card', async () => {
    const { repos, tasks } = fakeRepos({ pulls: [{ repo: 'acme/app', number: 42, url: 'u42', state: 'open' }] });
    const closePull = vi.fn(async () => {
      throw new GithubCiError('forbidden', 403);
    });
    const out = await afterRefusal({ repos, gh: { closePull }, log }, ticket, { reason: 'x', approverName: 'Ana' });
    expect(out.failed).toEqual([{ repo: 'acme/app', number: 42, url: 'u42' }]);
    expect(tasks.move).toHaveBeenCalled();
    // without a GitHub client the PR is reported too
    const plain = fakeRepos({ pulls: [{ repo: 'acme/app', number: 42, url: 'u42', state: 'open' }] });
    expect((await afterRefusal({ repos: plain.repos, log }, ticket, { reason: 'x', approverName: 'Ana' })).failed).toHaveLength(1);
  });

  it('does nothing once the card is gone', async () => {
    const { repos, tasks } = fakeRepos({ card: null });
    expect(await afterRefusal({ repos, log }, ticket, { reason: 'x', approverName: 'Ana' })).toEqual({ closed: 0, failed: [] });
    expect(tasks.update).not.toHaveBeenCalled();
  });
});

describe('afterApproval (TER-1250)', () => {
  it('runs the merge pass of the ticket project and only logs a failure', async () => {
    const mergeNow = vi.fn(async () => {
      throw new Error('boom');
    });
    afterApproval({ repos: {} as Repositories, mergeNow, log }, ticket);
    await vi.waitFor(() => expect(log.warn).toHaveBeenCalled());
    expect(mergeNow).toHaveBeenCalledWith('p1');
  });
});
