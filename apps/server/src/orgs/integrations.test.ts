import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import { integrationServes, integrationUsableIn, setIntegrationOrganization } from './integrations.js';

const orgIntegration = { id: 'i1', name: 'gh-acme', organization_id: 'oA' };

describe('integrationUsableIn', () => {
  it('lets a plain integration serve any project, an organization one only that organization', () => {
    expect(integrationUsableIn({ organization_id: null }, { id: 'p', organization_id: null })).toBe(true);
    expect(integrationUsableIn(orgIntegration, { id: 'p', organization_id: 'oA' })).toBe(true);
    expect(integrationUsableIn(orgIntegration, { id: 'p', organization_id: 'oB' })).toBe(false);
    expect(integrationUsableIn(orgIntegration, { id: 'p', organization_id: null })).toBe(false);
    expect(integrationUsableIn(orgIntegration, null)).toBe(false);
  });
});

describe('integrationServes', () => {
  it('looks the project up and logs a refusal, ids only', async () => {
    const repos = { projects: { findById: vi.fn(async (id: string) => ({ id, organization_id: id === 'pA' ? 'oA' : null })) } } as unknown as Pick<Repositories, 'projects'>;
    const log = { warn: vi.fn() };
    expect(await integrationServes(repos, orgIntegration, 'pA', log)).toBe(true);
    expect(await integrationServes(repos, orgIntegration, 'mine', log)).toBe(false);
    expect(log.warn).toHaveBeenCalledWith({ integrationId: 'i1', organizationId: 'oA', projectId: 'mine' }, 'org integration: use refused');
    expect(await integrationServes(repos, { id: 'i2', organization_id: null }, 'mine')).toBe(true);
  });
});

describe('setIntegrationOrganization', () => {
  function repos(role: string | null, flag = true, hasAdmin = true) {
    return {
      featureFlags: { overrideFor: vi.fn(async () => null), instanceValue: vi.fn(async () => flag) },
      organizations: { membership: vi.fn(async () => role), findById: vi.fn(async (id: string) => ({ id, name: 'Acme', domains: [] })), hasAdmin: vi.fn(async () => hasAdmin) },
      integrations: { update: vi.fn(async (_id: string, patch: object) => ({ ...orgIntegration, ...patch })) },
    } as unknown as Repositories;
  }
  const mine = { id: 'i1', name: 'gh', provider: 'github', config: {}, owner_id: 'u1', organization_id: null, created_at: '', updated_at: '' } as const;
  const me = { id: 'u1' } as never;

  it('lets the owner who is an admin of the organization set it', async () => {
    const r = repos('admin');
    await setIntegrationOrganization(r, me, { ...mine }, 'oA');
    expect(r.integrations.update).toHaveBeenCalledWith('i1', { organization_id: 'oA' });
  });

  it('refuses the flag off (404), a non-member (404), a collaborator (403) and someone else integration (403)', async () => {
    await expect(setIntegrationOrganization(repos('admin', false), me, { ...mine }, 'oA')).rejects.toMatchObject({ statusCode: 404 });
    await expect(setIntegrationOrganization(repos(null), me, { ...mine }, 'oA')).rejects.toMatchObject({ statusCode: 404 });
    await expect(setIntegrationOrganization(repos('collaborator'), me, { ...mine }, 'oA')).rejects.toMatchObject({ statusCode: 403 });
    await expect(setIntegrationOrganization(repos('admin'), me, { ...mine, owner_id: 'u2' }, 'oA')).rejects.toMatchObject({ statusCode: 403 });
  });

  it('frees it only as an admin of the organization it belonged to', async () => {
    await expect(setIntegrationOrganization(repos('approver'), me, { ...mine, organization_id: 'oA' }, null)).rejects.toMatchObject({ statusCode: 403 });
    const r = repos('admin');
    await setIntegrationOrganization(r, me, { ...mine, organization_id: 'oA' }, null);
    expect(r.integrations.update).toHaveBeenCalledWith('i1', { organization_id: null });
  });

  it('lets the owner alone free it from an organization left without an admin (TER-1265)', async () => {
    const r = repos(null, true, false);
    await setIntegrationOrganization(r, me, { ...mine, organization_id: 'oA' }, null);
    expect(r.integrations.update).toHaveBeenCalledWith('i1', { organization_id: null });
    await expect(setIntegrationOrganization(repos(null, true, false), me, { ...mine, owner_id: 'u2', organization_id: 'oA' }, null)).rejects.toMatchObject({ statusCode: 403 });
  });
});
