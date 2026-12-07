import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import type { AiAccount } from '../db/repositories/types.js';
import { Scoped } from '../auth/scope.js';
import { setAccountExclusive } from './account-exclusive.js';
import type { ControlContext, ControlToken } from './context.js';
import { listAiAccounts } from './inventory.js';

const DRH = { id: 'p9', name: 'DR Horton' };

const ACME = { id: 'o1', name: 'Acme' };

function world(exclusive: { id: string; name: string } | null = null, token?: ControlToken, org: { role?: string | null; flag?: boolean; exclusive?: { id: string; name: string } | null; machineOwner?: string } = {}) {
  let account: AiAccount = { id: 'a1', provider: 'claude', label: 'drhorton', machine_id: 'm1', config_dir: '~/.claude-drh', exclusive_project: exclusive, exclusive_organization: org.exclusive ?? null, created_at: '' };
  const projects = [{ id: 'p9', name: 'DR Horton', owner_id: 'u1' }, { id: 'p1', name: 'termhub', owner_id: 'u1' }, { id: 'px', name: 'other', owner_id: 'u2' }];
  const insert = vi.fn(async (e: object) => ({ ...e, id: 'e1', created_at: '' }));
  const repos = {
    aiAccounts: {
      findById: vi.fn(async (id: string) => (id === account.id ? account : undefined)),
      list: vi.fn(async () => [account]),
      update: vi.fn(async (_id: string, patch: { exclusive_project_id?: string | null; exclusive_organization_id?: string | null }) => {
        const p = projects.find((x) => x.id === patch.exclusive_project_id);
        account = { ...account, exclusive_project: p ? { id: p.id, name: p.name } : null, exclusive_organization: patch.exclusive_organization_id === ACME.id ? ACME : null };
        return account;
      }),
    },
    machines: {
      findById: vi.fn(async (id: string) => (id === 'm1' ? { id, name: 'jarvis', owner_id: org.machineOwner ?? 'u1' } : undefined)),
      list: vi.fn(async () => [{ id: 'm1', name: 'jarvis', owner_id: 'u1' }]),
    },
    organizations: {
      membership: vi.fn(async (id: string) => (id === ACME.id ? (org.role === undefined ? 'admin' : org.role) : null)),
      findById: vi.fn(async (id: string) => (id === ACME.id ? { ...ACME, domains: [], created_by: 'u1', created_at: '' } : undefined)),
    },
    featureFlags: { overrideFor: vi.fn(async () => null), instanceValue: vi.fn(async () => org.flag ?? true) },
    projects: { findById: vi.fn(async (id: string) => projects.find((p) => p.id === id)) },
    automationEvents: { insert },
    users: { aiLoginWarnDays: vi.fn(async () => null) },
  };
  const scope = { user: { id: 'u1' } as never, viewAs: { kind: 'self' } as const, ownerId: org.machineOwner ?? 'u1', createAs: 'u1' };
  const log = { info: vi.fn(), warn: vi.fn() };
  const ctx: ControlContext = { repos: repos as unknown as Repositories, scope, scoped: new Scoped(repos as unknown as Repositories, scope), can: async () => true, token, log };
  return { ctx, repos, insert, log, current: () => account };
}

describe('setAccountExclusive (TER-990)', () => {
  it('over MCP, says what would change and changes nothing without confirm', async () => {
    const w = world(null, { id: 't', scopes: ['terminals'] });
    await expect(setAccountExclusive(w.ctx, { account_id: 'a1', project_id: 'p9' }, 'mcp')).rejects.toMatchObject({
      code: 'CONFIRM_REQUIRED',
      message: 'Isso deixa a conta "drhorton" exclusiva do projeto DR Horton: nenhum outro projeto poderá usá-la; repita com confirm: true para confirmar',
    });
    expect(w.repos.aiAccounts.update).not.toHaveBeenCalled();
  });

  it('with confirm, marks it and audits the change on the project', async () => {
    const w = world(null, { id: 't', scopes: ['terminals'] });
    const r = await setAccountExclusive(w.ctx, { account_id: 'a1', project_id: 'p9', confirm: true }, 'mcp');
    expect(r).toEqual({ changed: true, account: { id: 'a1', label: 'drhorton', provider: 'claude', machine_id: 'm1', exclusive_project: DRH, exclusive_organization: null } });
    const payload = { account_id: 'a1', from_project_id: null, to_project_id: 'p9', from_organization_id: null, to_organization_id: null, via: 'mcp' };
    expect(w.insert).toHaveBeenCalledWith(expect.objectContaining({ project_id: 'p9', kind: 'account_exclusive_changed', payload }));
    expect(w.log.info).toHaveBeenCalledWith(payload, 'exclusive account: changed');
  });

  it('freeing it audits on the project it left; moving it audits on both', async () => {
    const w = world(DRH);
    await setAccountExclusive(w.ctx, { account_id: 'a1', project_id: 'p1' }, 'web');
    expect(w.insert.mock.calls.map(([e]) => (e as { project_id: string }).project_id)).toEqual(['p9', 'p1']);
    w.insert.mockClear();
    await setAccountExclusive(w.ctx, { account_id: 'a1', project_id: null }, 'web');
    expect(w.insert).toHaveBeenCalledTimes(1);
    expect(w.insert).toHaveBeenCalledWith(expect.objectContaining({ project_id: 'p1', payload: expect.objectContaining({ from_project_id: 'p1', to_project_id: null }) }));
    expect(w.current().exclusive_project).toBeNull();
  });

  it('no change is no write and no event', async () => {
    const w = world(DRH);
    expect((await setAccountExclusive(w.ctx, { account_id: 'a1', project_id: 'p9' }, 'web')).changed).toBe(false);
    expect(w.repos.aiAccounts.update).not.toHaveBeenCalled();
    expect(w.insert).not.toHaveBeenCalled();
  });

  it('refuses an agent tab, even confirmed: it could hand the account to its own project', async () => {
    const w = world(DRH, { id: 't', scopes: ['terminals'], tab: { id: 'tab1', project_id: 'p1' } });
    await expect(setAccountExclusive(w.ctx, { account_id: 'a1', project_id: 'p1', confirm: true }, 'mcp')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(w.repos.aiAccounts.update).not.toHaveBeenCalled();
  });

  it('a project outside the scope is not found', async () => {
    const w = world();
    await expect(setAccountExclusive(w.ctx, { account_id: 'a1', project_id: 'px' }, 'web')).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('setAccountExclusive to an organization (TER-1247)', () => {
  it('over MCP, names the organization and changes nothing without confirm', async () => {
    const w = world(null, { id: 't', scopes: ['terminals'] });
    await expect(setAccountExclusive(w.ctx, { account_id: 'a1', organization_id: 'o1' }, 'mcp')).rejects.toMatchObject({
      code: 'CONFIRM_REQUIRED',
      message: 'Isso deixa a conta "drhorton" exclusiva da organização Acme: só os projetos dela poderão usá-la; repita com confirm: true para confirmar',
    });
    expect(w.repos.aiAccounts.update).not.toHaveBeenCalled();
  });

  it('an admin of the organization marks it, clearing a project exclusivity, and the log names both', async () => {
    const w = world(DRH);
    const r = await setAccountExclusive(w.ctx, { account_id: 'a1', organization_id: 'o1' }, 'web');
    expect(r.account).toMatchObject({ exclusive_project: null, exclusive_organization: ACME });
    expect(w.repos.aiAccounts.update).toHaveBeenCalledWith('a1', { exclusive_project_id: null, exclusive_organization_id: 'o1' });
    expect(w.log.info).toHaveBeenCalledWith(expect.objectContaining({ from_project_id: 'p9', to_organization_id: 'o1' }), 'exclusive account: changed');
    expect(w.insert).toHaveBeenCalledWith(expect.objectContaining({ project_id: 'p9' }));
  });

  it('refuses both at once, a non-member, a collaborator, the flag off, and an account of someone else', async () => {
    await expect(setAccountExclusive(world().ctx, { account_id: 'a1', project_id: 'p9', organization_id: 'o1' }, 'web')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(setAccountExclusive(world(null, undefined, { role: null }).ctx, { account_id: 'a1', organization_id: 'o1' }, 'web')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(setAccountExclusive(world(null, undefined, { role: 'collaborator' }).ctx, { account_id: 'a1', organization_id: 'o1' }, 'web')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(setAccountExclusive(world(null, undefined, { flag: false }).ctx, { account_id: 'a1', organization_id: 'o1' }, 'web')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    // an admin "viewing as" the account's owner never hands that person's account to an organization
    await expect(setAccountExclusive(world(null, undefined, { machineOwner: 'u2' }).ctx, { account_id: 'a1', organization_id: 'o1' }, 'web')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('freeing an organization account says so', async () => {
    const w = world(null, { id: 't', scopes: ['terminals'] }, { exclusive: ACME });
    await expect(setAccountExclusive(w.ctx, { account_id: 'a1', organization_id: null }, 'mcp')).rejects.toMatchObject({
      message: 'Isso libera a conta "drhorton", hoje exclusiva da organização Acme, para qualquer projeto; repita com confirm: true para confirmar',
    });
  });
});

describe('list_ai_accounts shows the exclusive project (TER-990)', () => {
  it('as exclusive_project, null for a free account', async () => {
    const w = world(DRH);
    const { accounts } = await listAiAccounts(w.ctx, {});
    expect(accounts).toEqual([expect.objectContaining({ id: 'a1', exclusive_project: DRH })]);
    const free = world();
    expect((await listAiAccounts(free.ctx, {})).accounts[0].exclusive_project).toBeNull();
  });
});
