import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import { sameOrgGroup } from './memory.js';

const orgs: Record<string, string | null> = { mine: null, mine2: null, a1: 'oA', a2: 'oA', b: 'oB' };
const repos = { projects: { findById: vi.fn(async (id: string) => (id in orgs ? { id, organization_id: orgs[id] } : undefined)) } } as unknown as Pick<Repositories, 'projects'>;
const rows = (...ids: (string | null)[]) => ids.map((project_id) => ({ project_id }));

describe('sameOrgGroup', () => {
  it('passes rows of the same group and rows with no project', async () => {
    expect(await sameOrgGroup(repos, 'a1', rows('a2', 'a1', null))).toBe(true);
    expect(await sameOrgGroup(repos, 'mine', rows('mine2', null))).toBe(true);
  });

  it('refuses a row of another group, personal and organization alike', async () => {
    expect(await sameOrgGroup(repos, 'a1', rows('b'))).toBe(false);
    expect(await sameOrgGroup(repos, 'a1', rows('mine'))).toBe(false);
    expect(await sameOrgGroup(repos, 'mine', rows('a1'))).toBe(false);
  });

  it('holds nothing with no anchor; fails closed on a project it cannot read', async () => {
    expect(await sameOrgGroup(repos, null, rows('b', 'a1'))).toBe(true);
    expect(await sameOrgGroup(repos, 'a1', rows('gone'))).toBe(false);
    expect(await sameOrgGroup(repos, 'gone', rows('a1'))).toBe(false);
    expect(await sameOrgGroup({}, 'a1', rows('a2'))).toBe(false);
    expect(await sameOrgGroup({}, 'a1', rows('a1', null))).toBe(true);
  });
});
