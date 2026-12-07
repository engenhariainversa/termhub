import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import { organizationsFor } from './me.js';

const repos = {
  organizations: { listForUser: vi.fn(async () => [{ organization: { id: 'o1', name: 'Acme', domains: [], created_by: null, created_at: '' }, role: 'approver' }]) },
} as unknown as Pick<Repositories, 'organizations'>;

describe('organizationsFor', () => {
  it('is empty while the flag is off, without reading', async () => {
    expect(await organizationsFor(repos, 'u1', false)).toEqual([]);
    expect(repos.organizations.listForUser).not.toHaveBeenCalled();
  });

  it('lists id, name and role', async () => {
    expect(await organizationsFor(repos, 'u1', true)).toEqual([{ id: 'o1', name: 'Acme', role: 'approver' }]);
  });
});
