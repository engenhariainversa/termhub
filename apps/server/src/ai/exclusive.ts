import { recordEvent } from '../automation/events.js';
import { ControlError } from '../control/context.js';
import type { Repositories } from '../db/repositories/index.js';
import type { AiAccount, AiProvider } from '../db/repositories/types.js';
import { msg } from '../i18n/index.js';

/**
 * TER-990: an AI account can be exclusive to one project (a client's or a company's login): it runs there
 * and nowhere else, whatever path starts, swaps, resumes or falls back to it. Every path asks `usableIn`;
 * a refused use is written to the exclusive project's automation events (`account_exclusive_blocked`) and
 * to the log, ids only.
 */

/** Which path tried to use the account (the audit's `path`). */
export type ExclusivePath = 'start_agent' | 'project_setup' | 'account_swap' | 'automation' | 'chat' | 'chat_host' | 'restart';

type Log = { warn: (obj: object, msg: string) => void };

/** The project a use is for, as far as exclusivity needs it (TER-1247): its id and its organization. */
export type ProjectRef = { id: string; organization_id: string | null };

type Exclusive = Pick<AiAccount, 'exclusive_project' | 'exclusive_organization'>;

/**
 * Whether the account may run in that project (null: outside any project, like the account-wide chat).
 * Exclusive to a project: only there. Exclusive to an organization (TER-1247): only in a project of that
 * organization, never in a personal one nor outside a project. Otherwise anywhere.
 */
export function usableIn(account: Exclusive, project: ProjectRef | null): boolean {
  if (account.exclusive_project) return account.exclusive_project.id === project?.id;
  if (account.exclusive_organization) return !!project && project.organization_id === account.exclusive_organization.id;
  return true;
}

/** The refusal every path answers with, in the caller's language. */
export function exclusiveError(account: Pick<AiAccount, 'label'> & Exclusive): ControlError {
  if (!account.exclusive_project && account.exclusive_organization) {
    return new ControlError('ACCOUNT_EXCLUSIVE', msg('Conta exclusiva da organização {{organization}}: "{{account}}" só roda em projetos dela', { organization: account.exclusive_organization.name, account: account.label }));
  }
  return new ControlError('ACCOUNT_EXCLUSIVE', msg('Conta exclusiva do projeto {{project}}: "{{account}}" não pode rodar em outro projeto', { project: account.exclusive_project?.name ?? '', account: account.label }));
}

/**
 * A project's ref from its row, or a lookup when only the id is at hand. A project that is gone, or a caller
 * without the projects repository, reads as personal: an account exclusive to an organization is then left out
 * (closed by default), never let through.
 */
export async function projectRef(repos: Partial<Pick<Repositories, 'projects'>>, project: ProjectRef | string | null): Promise<ProjectRef | null> {
  if (project === null || typeof project !== 'string') return project;
  const row = repos.projects ? await repos.projects.findById(project) : undefined;
  return { id: project, organization_id: row?.organization_id ?? null };
}

/**
 * The account a run on `accountId` really uses: that row, or — with no account (`null`, the machine's own
 * login) — the machine's registered default login for the CLI (no config dir), whose exclusivity holds as
 * much as any other account's. Undefined when the default login is not registered.
 */
export function loginOf(accounts: AiAccount[], machineId: string, provider: AiProvider, accountId: string | null): AiAccount | undefined {
  if (accountId !== null) return accounts.find((a) => a.id === accountId);
  return accounts.find((a) => a.machine_id === machineId && a.provider === provider && a.config_dir === null);
}

/**
 * Writes a refused use to the log and, for an account exclusive to a project, to that project's events. An
 * organization has no feed of its own: the log line carries its id. Never throws.
 */
export async function auditBlocked(
  repos: Partial<Pick<Repositories, 'automationEvents' | 'projects'>>,
  log: Log | undefined,
  account: Pick<AiAccount, 'id'> & Exclusive,
  attempt: { project_id: string | null; path: ExclusivePath; machine_id?: string | null; tab_id?: string | null },
): Promise<void> {
  const owner = account.exclusive_project;
  const org = account.exclusive_organization;
  if (!owner && !org) return;
  const ids = {
    accountId: account.id,
    exclusiveProjectId: owner?.id ?? null,
    exclusiveOrganizationId: owner ? null : (org?.id ?? null),
    attemptedProjectId: attempt.project_id,
    path: attempt.path,
    machineId: attempt.machine_id ?? null,
    tabId: attempt.tab_id ?? null,
  };
  (log ?? { warn: (o: object, m: string) => console.warn(m, o) }).warn(ids, 'exclusive account: use refused');
  if (!owner || !repos.automationEvents || !repos.projects) return;
  await recordEvent(repos as Repositories, {
    project_id: owner.id,
    kind: 'account_exclusive_blocked',
    payload: { account_id: account.id, attempted_project_id: attempt.project_id, path: attempt.path, machine_id: attempt.machine_id ?? null, tab_id: attempt.tab_id ?? null },
  }).catch(() => undefined);
}

/** Refuses (after the audit) a use of the account outside its exclusive project or organization; nothing for any other account. */
export async function guardAccount(
  repos: Partial<Pick<Repositories, 'automationEvents' | 'projects'>>,
  log: Log | undefined,
  account: AiAccount,
  attempt: { project: ProjectRef | null; path: ExclusivePath; machine_id?: string | null; tab_id?: string | null },
): Promise<void> {
  if (usableIn(account, attempt.project)) return;
  await auditBlocked(repos, log, account, { project_id: attempt.project?.id ?? null, path: attempt.path, machine_id: attempt.machine_id, tab_id: attempt.tab_id });
  throw exclusiveError(account);
}

/**
 * Writes a change of the account's exclusivity to the log and to the events of the project it left and the
 * one it joined (an organization has no feed: its id goes in the payload and the log). Never throws.
 */
export async function auditExclusiveChange(
  repos: Pick<Repositories, 'automationEvents' | 'projects'>,
  log: { info: (obj: object, msg: string) => void } | undefined,
  account: Pick<AiAccount, 'id'>,
  from: { project: string | null; organization: string | null },
  to: { project: string | null; organization: string | null },
  via: 'web' | 'mcp' | 'chat',
): Promise<void> {
  if (from.project === to.project && from.organization === to.organization) return;
  const payload = { account_id: account.id, from_project_id: from.project, to_project_id: to.project, from_organization_id: from.organization, to_organization_id: to.organization, via };
  (log ?? { info: (o: object, m: string) => console.info(m, o) }).info(payload, 'exclusive account: changed');
  for (const project of new Set([from.project, to.project])) {
    if (project === null) continue;
    await recordEvent(repos as Repositories, { project_id: project, kind: 'account_exclusive_changed', payload }).catch(() => undefined);
  }
}
