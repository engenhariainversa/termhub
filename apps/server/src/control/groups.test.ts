import { describe, expect, it, vi } from 'vitest';
import { ProjectGroupRuleError, type ProjectGroup } from '../db/repositories/project-groups.js';
import type { ControlContext } from './context.js';
import { groupsOf, listProjectGroups, setProjectFavorite, setProjectGroup } from './groups.js';

const project = (id: string, over: { name?: string; status?: string; owner_id?: string } = {}) => ({ id, key: id.toUpperCase(), name: over.name ?? id, status: over.status ?? 'active', owner_id: over.owner_id ?? 'u1' });
const projects = [project('p1', { name: 'notify' }), project('p2', { name: 'painel-triunfo' }), project('p3', { name: 'Velho', status: 'archived' }), project('p4', { name: 'Escreva+' }), project('px', { name: 'alheio', owner_id: 'u2' })];
const group = (id: string, name: string, project_ids: string[], kind: 'favorites' | 'custom' = 'custom', position = 0): ProjectGroup => ({ id, name, kind, position, project_ids });

function ctx(groups: ProjectGroup[], scope: { userId?: string; ownerId?: string } = {}): ControlContext {
  const userId = scope.userId ?? 'u1';
  const ownerId = scope.ownerId ?? userId;
  const read = vi.fn(async (id: string) => (id === 'u1' ? groups : []));
  const list = vi.fn(async (f: { owner?: string | null }) => projects.filter((p) => f.owner == null || p.owner_id === f.owner));
  return { repos: { projectGroups: { read }, projects: { list } }, scope: { user: { id: userId }, viewAs: { kind: 'self' }, ownerId, createAs: ownerId } } as unknown as ControlContext;
}

describe('groupsOf', () => {
  it('answers the custom groups in sidebar order, members in the group order, Favoritos apart', async () => {
    const c = ctx([group('gf', 'Favoritos', ['p4', 'p1'], 'favorites', 0), group('g1', 'Triunfo', ['p2', 'p1'], 'custom', 1), group('g2', 'Faculdade', ['p4'], 'custom', 2)]);
    const { groups, favorites } = await groupsOf(c);
    expect(groups).toEqual([
      { id: 'g1', name: 'Triunfo', projects: [{ id: 'p2', key: 'P2', name: 'painel-triunfo', status: 'active' }, { id: 'p1', key: 'P1', name: 'notify', status: 'active' }] },
      { id: 'g2', name: 'Faculdade', projects: [{ id: 'p4', key: 'P4', name: 'Escreva+', status: 'active' }] },
    ]);
    expect([...favorites].sort()).toEqual(['p1', 'p4']);
  });

  it('leaves out a project outside the scope and an archived one', async () => {
    const { groups, favorites } = await groupsOf(ctx([group('gf', 'Favoritos', ['px', 'p3'], 'favorites'), group('g1', 'Triunfo', ['px', 'p3', 'p1'])]));
    expect(groups[0].projects.map((p) => p.id)).toEqual(['p1']);
    expect(favorites.size).toBe(0);
  });

  it('keeps archived members when asked to', async () => {
    const { groups, favorites } = await groupsOf(ctx([group('gf', 'Favoritos', ['p3'], 'favorites'), group('g1', 'Triunfo', ['p3', 'p1'])]), { archived: true });
    expect(groups[0].projects.map((p) => p.id)).toEqual(['p3', 'p1']);
    expect([...favorites]).toEqual(['p3']);
  });

  it('lists a group with no visible project, empty: it exists in the sidebar', async () => {
    expect((await groupsOf(ctx([group('g1', 'Vazio', []), group('g2', 'Só alheio', ['px'])]))).groups).toEqual([
      { id: 'g1', name: 'Vazio', projects: [] },
      { id: 'g2', name: 'Só alheio', projects: [] },
    ]);
  });

  it('reads the groups of the user and the projects of the scope', async () => {
    const c = ctx([group('g1', 'Triunfo', ['p1'])], { userId: 'u1', ownerId: 'u2' });
    const { groups } = await groupsOf(c);
    expect(c.repos.projectGroups.read).toHaveBeenCalledWith('u1');
    expect(c.repos.projects.list).toHaveBeenCalledWith({ owner: 'u2' });
    // p1 is not a project of u2: the group is there, its member is not.
    expect(groups).toEqual([{ id: 'g1', name: 'Triunfo', projects: [] }]);
  });
});

describe('listProjectGroups', () => {
  it('answers the groups, and nothing about favourites', async () => {
    expect(await listProjectGroups(ctx([group('gf', 'Favoritos', ['p1'], 'favorites'), group('g1', 'Triunfo', ['p1'])]))).toEqual({
      groups: [{ id: 'g1', name: 'Triunfo', projects: [{ id: 'p1', key: 'P1', name: 'notify', status: 'active' }] }],
    });
  });
});

describe('setProjectFavorite / setProjectGroup (TER-1317)', () => {
  /** A context whose groups repository applies `setMemberships` and `setFavorite` to `state`, as the real one does. */
  function writable(initial: ProjectGroup[], scope: { userId?: string; ownerId?: string } = {}) {
    let state = initial.map((g) => ({ ...g, project_ids: [...g.project_ids] }));
    const c = ctx([], scope) as unknown as { repos: Record<string, unknown>; scoped: unknown };
    const visibleOwner = scope.ownerId ?? scope.userId ?? 'u1';
    const read = vi.fn(async () => state.map((g) => ({ ...g, project_ids: [...g.project_ids] })));
    const setMemberships = vi.fn(async (_user: string, changes: { id: string; project_ids: string[] }[], visible: (id: string) => boolean) => {
      state = state.map((g) => {
        const ch = changes.find((x) => x.id === g.id);
        return ch ? { ...g, project_ids: [...ch.project_ids, ...g.project_ids.filter((id) => !visible(id) && !ch.project_ids.includes(id))] } : g;
      });
      return read();
    });
    const setFavorite = vi.fn(async (_user: string, projectId: string, favorite: boolean) => {
      const fav = state.find((g) => g.kind === 'favorites')!;
      const isIn = fav.project_ids.includes(projectId);
      if (isIn === favorite) return false;
      fav.project_ids = favorite ? [...fav.project_ids, projectId] : fav.project_ids.filter((id) => id !== projectId);
      return true;
    });
    c.repos.projectGroups = { read, setMemberships, setFavorite };
    c.scoped = {
      project: vi.fn(async (id: string) => {
        const p = projects.find((x) => x.id === id && x.owner_id === visibleOwner);
        if (!p) throw new Error('NOT_FOUND');
        return { project: p };
      }),
    };
    return { c: c as unknown as ControlContext, state: () => state, setMemberships, setFavorite };
  }
  const base = () => [group('gf', 'Favoritos', ['p4'], 'favorites', 0), group('g1', 'Triunfo', ['p2', 'p1', 'px'], 'custom', 1), group('g2', 'Faculdade', ['p4'], 'custom', 2)];

  it('pins a project in Favoritos for the signed-in user and says it changed; a repeat changes nothing', async () => {
    const w = writable(base());
    expect(await setProjectFavorite(w.c, { project_id: 'p1', favorite: true })).toEqual({ project: { id: 'p1', key: 'P1', name: 'notify' }, favorite: true, changed: true });
    expect(w.setFavorite).toHaveBeenCalledWith('u1', 'p1', true);
    expect((await setProjectFavorite(w.c, { project_id: 'p1', favorite: true })).changed).toBe(false);
    expect((await setProjectFavorite(w.c, { project_id: 'p1', favorite: false })).changed).toBe(true);
  });

  it('refuses a project outside the scope', async () => {
    const w = writable(base());
    await expect(setProjectFavorite(w.c, { project_id: 'px', favorite: true })).rejects.toThrow('NOT_FOUND');
    expect(w.setFavorite).not.toHaveBeenCalled();
  });

  it('answers a full Favoritos as GROUP_LIMIT', async () => {
    const w = writable(base());
    w.setFavorite.mockRejectedValueOnce(new ProjectGroupRuleError('LIMIT', 'Limite de 500 projetos por grupo'));
    await expect(setProjectFavorite(w.c, { project_id: 'p1', favorite: true })).rejects.toMatchObject({ code: 'GROUP_LIMIT' });
  });

  it('moves a project to one group only, by name without accents or case, at its end; Favoritos untouched', async () => {
    const w = writable(base());
    const r = await setProjectGroup(w.c, { project_id: 'p4', group: 'TRIUNFO' });
    expect(r).toEqual({ project: { id: 'p4', key: 'P4', name: 'Escreva+' }, groups: [{ id: 'g1', name: 'Triunfo' }], favorite: true, changed: true });
    expect(w.setMemberships).toHaveBeenCalledTimes(1);
    const [user, changes] = w.setMemberships.mock.calls[0];
    expect(user).toBe('u1');
    // one transaction, both groups; px (another owner's) is never in the client's list but stays in the group
    expect(changes).toEqual([{ id: 'g1', project_ids: ['p2', 'p1', 'p4'] }, { id: 'g2', project_ids: [] }]);
    expect(w.state().find((g) => g.id === 'g1')!.project_ids).toEqual(['p2', 'p1', 'p4', 'px']);
    expect(w.state().find((g) => g.id === 'gf')!.project_ids).toEqual(['p4']);
  });

  it('keeps the place of a project already in the target group, and changes nothing when it is there alone', async () => {
    const w = writable(base());
    const r = await setProjectGroup(w.c, { project_id: 'p2', group: 'g1' });
    expect(r.changed).toBe(false);
    expect(w.setMemberships).not.toHaveBeenCalled();
  });

  it('with group null takes the project out of every group', async () => {
    const w = writable([group('gf', 'Favoritos', [], 'favorites'), group('g1', 'Triunfo', ['p1']), group('g2', 'Faculdade', ['p1', 'p4'])]);
    const r = await setProjectGroup(w.c, { project_id: 'p1', group: null });
    expect(r.groups).toEqual([]);
    expect(w.setMemberships.mock.calls[0][1]).toEqual([{ id: 'g1', project_ids: [] }, { id: 'g2', project_ids: ['p4'] }]);
  });

  it('add keeps the other groups; remove takes it out of that group only', async () => {
    const w = writable(base());
    expect((await setProjectGroup(w.c, { project_id: 'p4', group: 'Triunfo', action: 'add' })).groups).toEqual([{ id: 'g1', name: 'Triunfo' }, { id: 'g2', name: 'Faculdade' }]);
    expect((await setProjectGroup(w.c, { project_id: 'p4', group: 'Faculdade', action: 'remove' })).groups).toEqual([{ id: 'g1', name: 'Triunfo' }]);
    expect((await setProjectGroup(w.c, { project_id: 'p4', group: 'Faculdade', action: 'remove' })).changed).toBe(false);
  });

  it('refuses Favoritos, an unknown group, and group null outside move', async () => {
    const w = writable(base());
    await expect(setProjectGroup(w.c, { project_id: 'p1', group: 'Favoritos' })).rejects.toMatchObject({ code: 'GROUP_NOT_FOUND' });
    await expect(setProjectGroup(w.c, { project_id: 'p1', group: 'Clientes' })).rejects.toMatchObject({ code: 'GROUP_NOT_FOUND' });
    await expect(setProjectGroup(w.c, { project_id: 'p1', group: null, action: 'add' })).rejects.toMatchObject({ code: 'GROUP_REQUIRED' });
    expect(w.setMemberships).not.toHaveBeenCalled();
  });

  it('writes the groups of the signed-in user while viewing as another owner', async () => {
    const w = writable([group('gf', 'Favoritos', [], 'favorites'), group('g1', 'Clientes', [])], { userId: 'admin', ownerId: 'u1' });
    await setProjectGroup(w.c, { project_id: 'p1', group: 'Clientes' });
    expect(w.setMemberships.mock.calls[0][0]).toBe('admin');
    await setProjectFavorite(w.c, { project_id: 'p1', favorite: true });
    expect(w.setFavorite).toHaveBeenCalledWith('admin', 'p1', true);
  });
});
