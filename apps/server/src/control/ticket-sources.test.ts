import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config.js', () => ({ config: { publicUrl: 'https://app.test' } }));
const syncProjectTickets = vi.fn();
const forgetSync = vi.fn();
let last: unknown = null;
vi.mock('../setup/tickets-sync.js', () => ({
  syncProjectTickets: (...args: unknown[]) => syncProjectTickets(...args),
  forgetSync: (...args: unknown[]) => forgetSync(...args),
  lastSync: () => last,
}));
const provider = { validateSource: vi.fn(), listTickets: vi.fn() };
vi.mock('../integrations/index.js', () => ({ getProvider: () => provider }));

import type { Repositories } from '../db/repositories/index.js';
import type { Integration } from '../db/repositories/integrations.js';
import type { Project, Ticket } from '../db/repositories/types.js';
import { Scoped } from '../auth/scope.js';
import { normalizeSetup, SETUP_VERSION, type ProjectSetupData, type TicketSource } from '../setup/schema.js';
import { ControlError, type ControlContext } from './context.js';
import { listTicketSources, setTicketSource } from './ticket-sources.js';

const project = (id: string, owner: string): Project => ({ id, owner_id: owner, key: id.toUpperCase(), next_task_number: 1, name: id, status: 'active', description: null, last_terminal_at: null, created_at: '' });
const integration = (over: Partial<Integration> & { id: string }): Integration => ({
  provider: 'jira', name: `Int ${over.id}`, config: {}, owner_id: 'u1', organization_id: null, created_at: '', updated_at: '', ...over,
});
const source = (over: Partial<TicketSource> = {}): TicketSource => ({ provider: 'jira', integration_id: 'j', scope: 'EI', filter: 'assignee = currentUser()', sync_minutes: 15, ...over });
const ticket = (over: Partial<Ticket> & { id: string }): Ticket => ({
  project_id: 'p1', integration_id: 'j', scope: 'EI', provider: 'jira', sync_key: `jira:${over.id}`, key: over.id, title: 't', description: null, url: 'u', state: 'To Do',
  status: 'backlog', meta: {}, task_id: null, left_source_at: null, synced_at: '', created_at: '', ...over,
});

let setup: ProjectSetupData;
let integrations: Integration[];
let tickets: Ticket[];
let saved: ProjectSetupData[];
let pruned: unknown[];
const log = { info: vi.fn(), warn: vi.fn() };

function ctxFor(user = 'u1', extra: Partial<ControlContext> = {}): ControlContext {
  const projects = [project('p1', 'u1'), project('px', 'u2')];
  const repos = {
    projects: { findById: vi.fn(async (id: string) => projects.find((p) => p.id === id)) },
    projectSetup: {
      get: vi.fn(async () => ({ data: setup })),
      save: vi.fn(async (_id: string, data: ProjectSetupData) => {
        saved.push(data);
        setup = data;
        return { data };
      }),
    },
    integrations: { findById: vi.fn(async (id: string) => integrations.find((i) => i.id === id)), getSecret: vi.fn(async (id: string) => (id === 'nosecret' ? null : 'tok')) },
    tickets: {
      listByProject: vi.fn(async (pid: string) => tickets.filter((t) => t.project_id === pid)),
      pruneSource: vi.fn(async (...args: unknown[]) => void pruned.push(args)),
    },
  } as unknown as Repositories;
  const scope = { user: { id: user } as never, viewAs: { kind: 'self' as const }, ownerId: user, createAs: user };
  return { repos, scope, scoped: new Scoped(repos, scope), can: async () => true, log, ...extra };
}

const page = (n: number, truncated = false) => ({ truncated, tickets: Array.from({ length: n }, (_, i) => ({ key: `EI-${i + 1}`, title: `T${i + 1}` })) });

beforeEach(() => {
  vi.clearAllMocks();
  last = null;
  setup = normalizeSetup({ ticket_sources: [source()] }, SETUP_VERSION);
  integrations = [integration({ id: 'j' }), integration({ id: 'l', provider: 'linear' }), integration({ id: 'other', owner_id: 'u2' }), integration({ id: 'nosecret' })];
  tickets = [ticket({ id: 'EI-1' }), ticket({ id: 'EI-2', task_id: 'k1' }), ticket({ id: 'EI-3', left_source_at: 'x' }), ticket({ id: 'GH-1', integration_id: 'g', scope: 'acme/api' })];
  saved = [];
  pruned = [];
  provider.validateSource.mockResolvedValue(null);
  provider.listTickets.mockResolvedValue(page(7));
  syncProjectTickets.mockImplementation(async (_r: unknown, _p: string, sources: TicketSource[]) => ({
    synced_at: '2026-12-09T20:00:00.000Z',
    sources: sources.map((s) => ({ provider: s.provider, integration_id: s.integration_id, scope: s.scope, fetched: 7, created: 2, updated: 5, removed: 0, left: 0, truncated: false })),
  }));
});

describe('listTicketSources', () => {
  it('names the integration, counts the listed tickets and reads the last sync of the source', async () => {
    last = { synced_at: '2026-12-09T19:00:00.000Z', sources: [{ provider: 'jira', integration_id: 'j', scope: 'EI', fetched: 2, truncated: false }] };
    const r = await listTicketSources(ctxFor(), { project_id: 'p1' });
    expect(r.sources).toEqual([
      {
        provider: 'jira', integration: { id: 'j', name: 'Int j' }, scope: 'EI', filter: 'assignee = currentUser()', sync_minutes: 15,
        tickets: 2, imported: 1, last_sync: { at: '2026-12-09T19:00:00.000Z', fetched: 2, truncated: false, error: null },
      },
    ]);
  });

  it("never reads another owner's project, nor names another owner's integration", async () => {
    await expect(listTicketSources(ctxFor(), { project_id: 'px' })).rejects.toThrow();
    setup = normalizeSetup({ ticket_sources: [source({ integration_id: 'other' })] }, SETUP_VERSION);
    expect((await listTicketSources(ctxFor(), { project_id: 'p1' })).sources[0].integration).toBeNull();
  });
});

describe('setTicketSource', () => {
  it('previews a filter change without saving: before, after and what the provider lists', async () => {
    const r = await setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'j', scope: 'EI', filter: 'labels = mobile' });
    expect(r).toMatchObject({
      confirm_required: true,
      change: 'update',
      before: { filter: 'assignee = currentUser()', sync_minutes: 15 },
      after: { filter: 'labels = mobile', sync_minutes: 15, integration: { id: 'j', name: 'Int j' } },
      preview: { tickets: 7, truncated: false, sample: [{ key: 'EI-1', title: 'T1' }, { key: 'EI-2', title: 'T2' }, { key: 'EI-3', title: 'T3' }, { key: 'EI-4', title: 'T4' }, { key: 'EI-5', title: 'T5' }] },
    });
    expect(provider.validateSource).toHaveBeenCalledWith('tok', {}, expect.objectContaining({ scope: 'EI', filter: 'labels = mobile' }));
    expect(saved).toEqual([]);
    expect(syncProjectTickets).not.toHaveBeenCalled();
  });

  it("refuses a filter the provider rejects, with the provider's words, and saves nothing", async () => {
    provider.validateSource.mockResolvedValue({ kind: 'filter_invalid', errors: ["Error in the JQL Query: Expecting operator but got 'banana'."] });
    const err = await setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'j', scope: 'EI', filter: 'status banana', confirm: true }).catch((e) => e);
    expect(err).toBeInstanceOf(ControlError);
    expect(err.code).toBe('INVALID_FILTER');
    expect(err.message).toContain("Expecting operator but got 'banana'");
    expect(saved).toEqual([]);
    expect(provider.listTickets).not.toHaveBeenCalled();
  });

  it('turns unknown Linear states and a missing team into clear refusals', async () => {
    provider.validateSource.mockResolvedValueOnce({ kind: 'unknown_names', unknown: ['Doing'], available: ['Todo', 'Done'] });
    await expect(setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'l', scope: 'ENG', filter: 'Doing' })).rejects.toMatchObject({
      code: 'UNKNOWN_FILTER_NAMES',
      message: expect.stringContaining('Doing'),
    });
    provider.validateSource.mockResolvedValueOnce({ kind: 'scope_not_found' });
    await expect(setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'l', scope: 'XX' })).rejects.toMatchObject({ code: 'SCOPE_NOT_FOUND' });
  });

  it('a provider failure is a refusal too', async () => {
    provider.listTickets.mockRejectedValue(new Error('Jira 401'));
    await expect(setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'j', scope: 'EI', filter: 'x = 1', confirm: true })).rejects.toMatchObject({ code: 'PROVIDER_ERROR', message: expect.stringContaining('Jira 401') });
    expect(saved).toEqual([]);
  });

  it('with confirm: checks again, saves only the ticket sources, syncs and answers the counts', async () => {
    setup = normalizeSetup({ ticket_sources: [source()], automation: { enabled: true, autonomy: 'merge' }, repo: { full_name: 'acme/api' } }, SETUP_VERSION);
    const r = await setTicketSource(ctxFor('u1', { approval: { actionId: 'act1', approvedAt: new Date() } }), { project_id: 'p1', integration_id: 'j', scope: 'EI', filter: 'labels = mobile', confirm: true });
    expect(provider.validateSource).toHaveBeenCalledTimes(1);
    expect(saved).toHaveLength(1);
    expect(saved[0].ticket_sources).toEqual([source({ filter: 'labels = mobile' })]);
    expect(saved[0].automation).toMatchObject({ enabled: true, autonomy: 'merge' });
    expect(saved[0].repo?.full_name).toBe('acme/api');
    expect(forgetSync).toHaveBeenCalledWith('p1');
    expect(syncProjectTickets).toHaveBeenCalledWith(expect.anything(), 'p1', [source({ filter: 'labels = mobile' })]);
    expect(r).toMatchObject({ saved: true, change: 'update', sync: { fetched: 7, created: 2, updated: 5 } });
    expect(pruned).toEqual([]);
    expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1', change: 'update', actionId: 'act1' }), 'ticket source changed');
    // metadata only: never the filter
    expect(JSON.stringify(log.info.mock.calls)).not.toContain('mobile');
  });

  it('adds a source on another integration with its defaults, the provider from the integration', async () => {
    const r = await setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'l', scope: 'ENG', filter: 'Todo', confirm: true });
    expect(r).toMatchObject({ change: 'add' });
    expect(saved[0].ticket_sources).toEqual([source(), { provider: 'linear', integration_id: 'l', scope: 'ENG', filter: 'Todo', sync_minutes: 0 }]);
  });

  it('renames a scope: the old tickets leave the list, the new scope is saved', async () => {
    await setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'j', scope: 'EI', new_scope: 'APP', confirm: true });
    expect(saved[0].ticket_sources).toEqual([source({ scope: 'APP' })]);
    expect(pruned).toEqual([['p1', { integration_id: 'j', scope: 'EI' }]]);
  });

  it('removes a source without asking the provider, and prunes its tickets', async () => {
    const preview = await setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'j', scope: 'EI', remove: true });
    expect(preview).toMatchObject({ confirm_required: true, change: 'remove', after: null, preview: null });
    const r = await setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'j', scope: 'EI', remove: true, confirm: true });
    expect(provider.validateSource).not.toHaveBeenCalled();
    expect(saved[0].ticket_sources).toEqual([]);
    expect(pruned).toEqual([['p1', { integration_id: 'j', scope: 'EI' }]]);
    expect(syncProjectTickets).not.toHaveBeenCalled();
    expect(r).toMatchObject({ saved: true, change: 'remove', sync: null });
  });

  it('answers unchanged when nothing changes', async () => {
    const r = await setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'j', scope: 'EI', filter: 'assignee = currentUser()', confirm: true });
    expect(r).toMatchObject({ confirm_required: false, unchanged: true });
    expect(saved).toEqual([]);
  });

  it('refuses what it cannot do', async () => {
    await expect(setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'j', scope: 'NOPE', remove: true })).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' });
    await expect(setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'j', scope: 'NOPE', new_scope: 'X' })).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' });
    // another owner's integration reads as not found
    await expect(setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'other', scope: 'EI' })).rejects.toThrow();
    await expect(setTicketSource(ctxFor(), { project_id: 'px', integration_id: 'j', scope: 'EI' })).rejects.toThrow();
    await expect(setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'nosecret', scope: 'EI' })).rejects.toMatchObject({ code: 'NO_SECRET' });
    setup = normalizeSetup({ ticket_sources: [source(), source({ scope: 'APP' })] }, SETUP_VERSION);
    await expect(setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'j', scope: 'EI', new_scope: 'APP' })).rejects.toMatchObject({ code: 'DUPLICATE_SOURCE' });
    setup = normalizeSetup({ ticket_sources: Array.from({ length: 20 }, (_, i) => source({ scope: `S${i}` })) }, SETUP_VERSION);
    await expect(setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'j', scope: 'NEW' })).rejects.toMatchObject({ code: 'TOO_MANY_SOURCES' });
    expect(saved).toEqual([]);
  });

  it("refuses an organization's integration in a project outside it", async () => {
    integrations.push(integration({ id: 'org', organization_id: 'o1' }));
    await expect(setTicketSource(ctxFor(), { project_id: 'p1', integration_id: 'org', scope: 'EI' })).rejects.toMatchObject({ code: 'INTEGRATION_EXCLUSIVE' });
  });
});
