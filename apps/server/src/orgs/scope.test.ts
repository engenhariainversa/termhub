import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import { orgFor } from './scope.js';

const org = { id: 'o1', name: 'Acme', domains: ['acme.com'], created_by: 'ana', created_at: '' };
function repos(role: string | null) {
  return { organizations: { membership: vi.fn(async () => role), findById: vi.fn(async () => org) } } as unknown as Pick<Repositories, 'organizations'>;
}

describe('orgFor', () => {
  it('answers 404 to a non-member', async () => {
    await expect(orgFor(repos(null), { id: 'x' }, 'o1')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('answers 403 to a member whose role lacks the action', async () => {
    await expect(orgFor(repos('collaborator'), { id: 'x' }, 'o1', 'manage_members')).rejects.toMatchObject({ statusCode: 403 });
    await expect(orgFor(repos('approver'), { id: 'x' }, 'o1', 'manage_projects')).rejects.toMatchObject({ statusCode: 403 });
  });

  it('returns the organization and the role', async () => {
    expect(await orgFor(repos('admin'), { id: 'x' }, 'o1', 'manage_members')).toEqual({ org, role: 'admin' });
    expect(await orgFor(repos('collaborator'), { id: 'x' }, 'o1')).toEqual({ org, role: 'collaborator' });
  });
});
