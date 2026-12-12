import type { Repositories } from '../db/repositories/index.js';
import { ProjectRuleError } from '../db/repositories/projects.js';
import { MAX_ITEMS as GROUP_MAX_PROJECTS, type ProjectGroup } from '../db/repositories/project-groups.js';
import type { Machine, Project, ProjectMachine, ProjectStatus } from '../db/repositories/types.js';
import { config } from '../config.js';
import { isValidProjectKey, suggestProjectKey } from '../lib/project-key.js';
import { msg } from '../i18n/index.js';
import { ControlError, type ControlContext } from './context.js';
import { checkedDir, toLinkResult, type LinkResult } from './project-links.js';
import { defaultInheritSource, inheritRules } from '../memory/inherit-rules.js';

export interface NewProject {
  name: string;
  key: string;
  description?: string | null;
  status?: ProjectStatus;
}

/**
 * The one way a project is born (TER-1163): the Projetos screen (`POST /api/projects`) and the MCP
 * `create_project` both call it, so the key rules (format, unique) and the first machine link are the
 * same wherever it is asked. The caller has already resolved the machine within its scope and checked
 * the folder on it; a rule broken here is thrown as the repository's `ProjectRuleError`, for each caller
 * to answer in its own shape (HTTP status, ControlError).
 */
export async function createProjectRecord(
  repos: Repositories,
  ownerId: string,
  input: NewProject,
  link?: { machine: Machine; cwd: string },
  inheritFrom?: Project,
): Promise<{ project: Project; link: ProjectMachine | null; inherited_rules: number }> {
  const project = await repos.projects.create({ owner_id: ownerId, key: input.key, name: input.name, description: input.description, status: input.status });
  const linked = link ? await repos.projectMachines.link({ project_id: project.id, machine_id: link.machine.id, cwd: link.cwd }) : null;
  // "Herdar regras de" (TER-1169): only from a project of the same owner — rules never cross people.
  const inherited = inheritFrom && inheritFrom.owner_id === ownerId ? await inheritRules(repos, ownerId, inheritFrom, project) : 0;
  return { project, link: linked, inherited_rules: inherited };
}

/** The project's page in the web app. */
export function projectUrl(projectId: string): string {
  return `${config.publicUrl}/projects/${projectId}`;
}

/** Accent- and case-insensitive, as `find` matches names. */
const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase();

/** One of the person's own custom groups, by id or by name. Favoritos is not a group to put a project in here. */
async function resolveGroup(ctx: ControlContext, ref: string): Promise<ProjectGroup> {
  const groups = (await ctx.repos.projectGroups.read(ctx.scope.user.id)).filter((g) => g.kind === 'custom');
  const found = groups.find((g) => g.id === ref) ?? groups.find((g) => fold(g.name) === fold(ref));
  if (!found) {
    throw new ControlError(
      'GROUP_NOT_FOUND',
      msg('Não encontrei o grupo {{group}} entre os seus grupos; veja os nomes com list_project_groups ou deixe group de fora', { group: ref }),
    );
  }
  if (found.project_ids.length >= GROUP_MAX_PROJECTS) {
    throw new ControlError('GROUP_LIMIT', msg('Limite de {{max}} projetos por grupo', { max: GROUP_MAX_PROJECTS }));
  }
  return found;
}

export interface CreateProjectInput {
  name: string;
  key?: string;
  description?: string;
  group?: string;
  machine_id?: string;
  cwd?: string;
  create_dir?: boolean;
  /** TER-1169: the id of one of the person's projects whose current rules the new one starts with. null =
   *  none (TER-1319: the MCP fills the default in `prepareCreateProject` when it is left out). */
  inherit_rules_from?: string | null;
}

export interface CreateProjectResult {
  project: { id: string; key: string; name: string; url: string; board_url: string };
  key_suggested: boolean;
  group: { id: string; name: string } | null;
  machine: LinkResult | null;
  /** TER-1169: where the rules came from and how many, when inherit_rules_from was given. */
  inherited_rules?: { from: { id: string; name: string }; count: number };
}

/**
 * TER-1319: `create_project` inherits rules by default. Before the gate and the confirmation card see the
 * call, a left-out `inherit_rules_from` becomes the default source (`defaultInheritSource`: the chat's own
 * project when it is one of the person's personal projects, else their personal project used most
 * recently), so the card names the project it will copy from and the person can say no. `null` keeps
 * "no rules". Best effort: a failed read leaves the call as it was (no rules), never fails it.
 */
export async function prepareCreateProject(ctx: ControlContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (args.inherit_rules_from !== undefined) return args;
  try {
    const conversationId = ctx.token?.chat_conversation_id;
    const conversation = conversationId ? await ctx.repos.chat.findByIdForUser(conversationId, ctx.scope.user.id) : null;
    const projects = await ctx.repos.projects.list({ owner: ctx.scope.ownerId });
    const from = defaultInheritSource(projects, ctx.scope.createAs, conversation?.project_id ?? null);
    return from ? { ...args, inherit_rules_from: from.id } : args;
  } catch {
    return args;
  }
}

/**
 * `create_project` (TER-1163): what the Projetos screen does, through `createProjectRecord`, plus the two
 * things the screen does in separate steps — putting the project in one of the person's groups and linking
 * the first machine, and (TER-1169) copying the current rules of another project. Everything that can fail
 * on its own (the group, the project to inherit from, the machine, the folder) is checked
 * before the project exists, so a refusal never leaves half a project behind. `key` omitted is the name's
 * suggestion (the same `suggestProjectKey` the screen pre-fills), which the confirmation card shows.
 */
export async function createProject(ctx: ControlContext, input: CreateProjectInput): Promise<CreateProjectResult> {
  if ((input.machine_id === undefined) !== (input.cwd === undefined)) {
    throw new ControlError('MACHINE_AND_CWD', msg('machine_id e cwd vêm juntos: passe os dois para já ligar uma máquina, ou nenhum'));
  }
  const key = input.key ?? suggestProjectKey(input.name);
  if (!isValidProjectKey(key)) throw new ControlError('KEY_INVALID', msg('Chave inválida: 2 a 10 letras maiúsculas ou dígitos, começando com letra'));
  const group = input.group !== undefined ? await resolveGroup(ctx, input.group) : null;
  const inheritFrom = typeof input.inherit_rules_from === 'string' ? (await ctx.scoped.project(input.inherit_rules_from)).project : undefined;
  let link: { machine: Machine; cwd: string; created: boolean } | undefined;
  if (input.machine_id !== undefined && input.cwd !== undefined) {
    const machine = await ctx.scoped.machine(input.machine_id);
    const dir = await checkedDir(machine, input.cwd, input.create_dir);
    link = { machine, cwd: dir.path, created: dir.created };
  }

  let created: Awaited<ReturnType<typeof createProjectRecord>>;
  try {
    created = await createProjectRecord(ctx.repos, ctx.scope.createAs, { name: input.name, key, description: input.description }, link, inheritFrom);
  } catch (e) {
    if (e instanceof ProjectRuleError) {
      if (e.code === 'KEY_TAKEN' && input.key === undefined) {
        throw new ControlError('KEY_TAKEN', msg('A chave sugerida {{key}} já está em uso; repita com outra chave em key', { key }));
      }
      throw new ControlError(e.code, e.localized);
    }
    throw e;
  }
  const { project } = created;

  if (group) {
    // Appended at the end of the group, the other members kept in their order (hidden ones included).
    const visible = new Set((await ctx.repos.projects.list({ owner: ctx.scope.ownerId })).map((p) => p.id));
    await ctx.repos.projectGroups.setMemberships(ctx.scope.user.id, [{ id: group.id, project_ids: [...group.project_ids.filter((id) => visible.has(id)), project.id] }], (id) => visible.has(id));
  }

  return {
    project: { id: project.id, key: project.key, name: project.name, url: projectUrl(project.id), board_url: `${projectUrl(project.id)}/tasks` },
    key_suggested: input.key === undefined,
    group: group ? { id: group.id, name: group.name } : null,
    machine: link ? await toLinkResult(project, link.machine, link.cwd, link.created) : null,
    ...(inheritFrom ? { inherited_rules: { from: { id: inheritFrom.id, name: inheritFrom.name }, count: created.inherited_rules } } : {}),
  };
}
