import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import { auditBlocked, exclusiveError, projectRef, usableIn } from './exclusive.js';

const free = { exclusive_project: null, exclusive_organization: null };
const toProject = { exclusive_project: { id: 'p1', name: 'DRH' }, exclusive_organization: null };
const toOrg = { exclusive_project: null, exclusive_organization: { id: 'oA', name: 'Acme' } };
const inA = { id: 'p2', organization_id: 'oA' };
const inB = { id: 'p3', organization_id: 'oB' };
const personal = { id: 'p4', organization_id: null };

describe('usableIn', () => {
  it('lets a free account run anywhere, the account-wide chat included', () => {
    for (const p of [inA, inB, personal, null]) expect(usableIn(free, p)).toBe(true);
  });

  it('keeps a project account in its project', () => {
    expect(usableIn(toProject, { id: 'p1', organization_id: null })).toBe(true);
    expect(usableIn(toProject, inA)).toBe(false);
    expect(usableIn(toProject, null)).toBe(false);
  });

  it('keeps an organization account in that organization projects only (TER-1247)', () => {
    expect(usableIn(toOrg, inA)).toBe(true);
    expect(usableIn(toOrg, inB)).toBe(false);
    expect(usableIn(toOrg, personal)).toBe(false);
    expect(usableIn(toOrg, null)).toBe(false);
  });
});

describe('exclusiveError', () => {
  it('names the organization for an organization account', () => {
    expect(exclusiveError({ label: 'acme-claude', ...toOrg }).message).toBe('Conta exclusiva da organização Acme: "acme-claude" só roda em projetos dela');
    expect(exclusiveError({ label: 'drh', ...toProject }).message).toBe('Conta exclusiva do projeto DRH: "drh" não pode rodar em outro projeto');
  });
});

describe('projectRef', () => {
  it('reads the project organization, and a gone project or no repository as personal', async () => {
    const repos = { projects: { findById: vi.fn(async (id: string) => (id === 'p2' ? { id, organization_id: 'oA' } : undefined)) } } as unknown as Pick<Repositories, 'projects'>;
    expect(await projectRef(repos, 'p2')).toEqual(inA);
    expect(await projectRef(repos, 'gone')).toEqual({ id: 'gone', organization_id: null });
    expect(await projectRef({}, 'p2')).toEqual({ id: 'p2', organization_id: null });
    expect(await projectRef(repos, inB)).toBe(inB);
    expect(await projectRef(repos, null)).toBeNull();
  });
});

describe('auditBlocked', () => {
  it('logs an organization account refusal with ids only, and writes no project event', async () => {
    const log = { warn: vi.fn() };
    const insert = vi.fn();
    await auditBlocked({ automationEvents: { insert } as never, projects: {} as never }, log, { id: 'a1', ...toOrg }, { project_id: 'p3', path: 'start_agent' });
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'a1', exclusiveOrganizationId: 'oA', attemptedProjectId: 'p3' }), 'exclusive account: use refused');
    expect(insert).not.toHaveBeenCalled();
  });
});
