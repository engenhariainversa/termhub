import type { Project } from '../db/repositories/types.js';
import { ProjectGroupRuleError, type ProjectGroup } from '../db/repositories/project-groups.js';
import { msg } from '../i18n/index.js';
import { ControlError, type ControlContext } from './context.js';

export interface GroupProject {
  id: string;
  key: string;
  name: string;
  status: string;
}

/** One of the person's own sidebar groups, as the concierge sees it. */
export interface GroupView {
  id: string;
  name: string;
  projects: GroupProject[];
}

/**
 * The person's sidebar groups for the concierge (spec 2026-09-30): the custom groups of the context's
 * own user, in sidebar order, each with the projects the scope can see, in the group's order.
 * Favoritos is not a group here: its visible members come apart, as `favorites`. Archived projects are
 * left out unless `archived` is set. A read only: it never creates the Favoritos row. A caller that
 * already listed the scope's projects passes them as `projects`, so they are not read twice.
 *
 * Groups are personal and projects belong to an owner, so the two reads take different ids — the same
 * rule as `routes/project-groups.ts`.
 */
export async function groupsOf(
  ctx: Pick<ControlContext, 'repos' | 'scope'>,
  opts: { archived?: boolean; projects?: readonly Pick<Project, 'id' | 'key' | 'name' | 'status'>[] } = {},
): Promise<{ groups: GroupView[]; favorites: Set<string> }> {
  const [rows, projects] = await Promise.all([ctx.repos.projectGroups.read(ctx.scope.user.id), opts.projects ?? ctx.repos.projects.list({ owner: ctx.scope.ownerId })]);
  const visible = new Map(projects.filter((p) => opts.archived || p.status !== 'archived').map((p) => [p.id, p]));
  const members = (ids: string[]): GroupProject[] =>
    ids.flatMap((id) => {
      const p = visible.get(id);
      return p ? [{ id: p.id, key: p.key, name: p.name, status: p.status }] : [];
    });
  const favorites = new Set(rows.filter((g) => g.kind === 'favorites').flatMap((g) => members(g.project_ids).map((p) => p.id)));
  const groups = rows.filter((g) => g.kind === 'custom').map((g) => ({ id: g.id, name: g.name, projects: members(g.project_ids) }));
  return { groups, favorites };
}

/** `list_project_groups`: the groups in sidebar order, without Favoritos and without "Outros". */
export async function listProjectGroups(ctx: ControlContext): Promise<{ groups: GroupView[] }> {
  return { groups: (await groupsOf(ctx)).groups };
}

/** Accent- and case-insensitive, as `find` matches names. */
const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase();

/**
 * One of the person's own custom groups among `groups`, by id, then by name (accent- and case-insensitive).
 * Favoritos is not a group to put a project in: that is `set_project_favorite`.
 */
export function findCustomGroup(groups: readonly ProjectGroup[], ref: string): ProjectGroup {
  const custom = groups.filter((g) => g.kind === 'custom');
  const found = custom.find((g) => g.id === ref) ?? custom.find((g) => fold(g.name) === fold(ref));
  if (!found) {
    throw new ControlError(
      'GROUP_NOT_FOUND',
      msg('Não encontrei o grupo {{group}} entre os seus grupos; veja os nomes com list_project_groups (um grupo novo se cria na barra lateral)', { group: ref }),
    );
  }
  return found;
}

const projectRef = (p: Pick<Project, 'id' | 'key' | 'name'>) => ({ id: p.id, key: p.key, name: p.name });

/** A rule of the groups repository (a full group) as the tools answer it. */
async function groupRule<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof ProjectGroupRuleError) throw new ControlError(e.code === 'LIMIT' ? 'GROUP_LIMIT' : e.code, e.localized);
    throw e;
  }
}

/**
 * `set_project_favorite` (TER-1317): pins or unpins one project in the person's Favoritos — the same write as
 * the app's star, so a repeat changes nothing (`changed: false`) and a new pin goes last. The person's
 * screens re-read at once (the repository publishes the change).
 */
export async function setProjectFavorite(ctx: ControlContext, input: { project_id: string; favorite: boolean }) {
  const { project } = await ctx.scoped.project(input.project_id);
  const changed = await groupRule(() => ctx.repos.projectGroups.setFavorite(ctx.scope.user.id, project.id, input.favorite));
  return { project: projectRef(project), favorite: input.favorite, changed };
}

export type GroupAction = 'move' | 'add' | 'remove';
export const GROUP_ACTIONS = ['move', 'add', 'remove'] as const;

/**
 * `set_project_group` (TER-1317): where a project sits among the person's own sidebar groups. `move` (default)
 * leaves it in `group` only — appended at its end, or where it already was — and `group: null` takes it out of
 * every group ("Outros"); `add` puts it in one more group; `remove` takes it out of that one. Favoritos is never
 * touched. Every group that changes is written in one transaction, keeping the members the scope cannot see.
 */
export async function setProjectGroup(ctx: ControlContext, input: { project_id: string; group: string | null; action?: GroupAction }) {
  const action = input.action ?? 'move';
  if (input.group === null && action !== 'move') {
    throw new ControlError('GROUP_REQUIRED', msg('Diga o grupo: group null só vale para tirar o projeto de todos os grupos (action move)'));
  }
  const { project } = await ctx.scoped.project(input.project_id);
  const userId = ctx.scope.user.id;
  const [groups, projects] = await Promise.all([ctx.repos.projectGroups.read(userId), ctx.repos.projects.list({ owner: ctx.scope.ownerId })]);
  const target = input.group === null ? null : findCustomGroup(groups, input.group);
  const visible = new Set(projects.map((p) => p.id));
  const changes: { id: string; project_ids: string[] }[] = [];
  for (const g of groups) {
    if (g.kind !== 'custom') continue;
    const members = g.project_ids.filter((id) => visible.has(id));
    const isIn = members.includes(project.id);
    const wanted = g.id === target?.id ? action !== 'remove' : action === 'move' ? false : isIn;
    if (wanted === isIn) continue;
    changes.push({ id: g.id, project_ids: wanted ? [...members, project.id] : members.filter((id) => id !== project.id) });
  }
  const after = changes.length ? await groupRule(() => ctx.repos.projectGroups.setMemberships(userId, changes, (id) => visible.has(id))) : groups;
  return {
    project: projectRef(project),
    groups: after.filter((g) => g.kind === 'custom' && g.project_ids.includes(project.id)).map((g) => ({ id: g.id, name: g.name })),
    favorite: after.some((g) => g.kind === 'favorites' && g.project_ids.includes(project.id)),
    changed: changes.length > 0,
  };
}
