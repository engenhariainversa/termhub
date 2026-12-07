import { auditExclusiveChange } from '../ai/exclusive.js';
import type { AiAccount } from '../db/repositories/types.js';
import type { Organization } from '../db/repositories/organizations.js';
import { isEnabled } from '../features/flags.js';
import { msg } from '../i18n/index.js';
import { HttpError } from '../lib/errors.js';
import { orgFor } from '../orgs/scope.js';
import { ControlError, type ControlContext } from './context.js';

export interface ExclusiveView {
  id: string;
  label: string;
  provider: AiAccount['provider'];
  machine_id: string;
  exclusive_project: { id: string; name: string } | null;
  exclusive_organization: { id: string; name: string } | null;
}

const view = (a: AiAccount): ExclusiveView => ({
  id: a.id,
  label: a.label,
  provider: a.provider,
  machine_id: a.machine_id,
  exclusive_project: a.exclusive_project,
  exclusive_organization: a.exclusive_organization,
});

/**
 * The organization an account may be made exclusive to (TER-1247): the `organizations` flag on, the person an
 * admin of it (`manage_accounts`), and the account on one of their own machines (never through "view as").
 */
async function organizationFor(ctx: ControlContext, account: AiAccount, machineOwner: string | null, organizationId: string): Promise<Organization> {
  const notFound = () => new ControlError('NOT_FOUND', 'Organização não encontrada');
  if (!(await isEnabled('organizations', { repos: ctx.repos, userId: ctx.scope.user.id }))) throw notFound();
  const { org } = await orgFor(ctx.repos, ctx.scope.user, organizationId, 'manage_accounts').catch((e: unknown) => {
    if (e instanceof HttpError) throw e.statusCode === 403 ? new ControlError('FORBIDDEN', e.localized) : notFound();
    throw e;
  });
  if (machineOwner !== ctx.scope.user.id) throw new ControlError('FORBIDDEN', msg('Só quem é dono da conta "{{account}}" a deixa exclusiva de uma organização', { account: account.label }));
  return org;
}

/**
 * Makes the account exclusive to a project (TER-990) or to an organization (TER-1247), or clears it (both
 * null). Exclusive to one or the other, never both: setting one clears the other. The account and the
 * project go through the scope (404 outside it). Only the person changes it: an agent tab's token is refused
 * (it could hand a client's account to its own project), and an MCP call needs `confirm: true`, without which
 * the answer says what would change and nothing does. Every change is audited.
 */
export async function setAccountExclusive(
  ctx: ControlContext,
  input: { account_id: string; project_id?: string | null; organization_id?: string | null; confirm?: boolean },
  via: 'web' | 'mcp' | 'chat',
): Promise<{ account: ExclusiveView; changed: boolean }> {
  if (ctx.token?.tab) throw new ControlError('FORBIDDEN', 'Só a pessoa muda a exclusividade de uma conta de IA, nunca um agente numa aba');
  if (input.project_id && input.organization_id) throw new ControlError('BAD_REQUEST', 'Escolha um projeto ou uma organização, não os dois');
  const { account, machine } = await ctx.scoped.aiAccount(input.account_id);
  const project = input.project_id ? (await ctx.scoped.project(input.project_id)).project : null;
  const org = input.organization_id ? await organizationFor(ctx, account, machine.owner_id, input.organization_id) : null;
  const from = { project: account.exclusive_project?.id ?? null, organization: account.exclusive_organization?.id ?? null };
  const to = { project: project?.id ?? null, organization: org?.id ?? null };
  if (from.project === to.project && from.organization === to.organization) return { account: view(account), changed: false };
  if (via !== 'web' && !input.confirm) throw new ControlError('CONFIRM_REQUIRED', confirmText(account, project, org));
  const updated = await ctx.repos.aiAccounts.update(account.id, { exclusive_project_id: to.project, exclusive_organization_id: to.organization });
  if (!updated) throw new ControlError('NOT_FOUND', 'Conta não encontrada');
  await auditExclusiveChange(ctx.repos, ctx.log, account, from, to, via);
  return { account: view(updated), changed: true };
}

function confirmText(account: AiAccount, project: { name: string } | null, org: Organization | null) {
  if (project) {
    return msg('Isso deixa a conta "{{account}}" exclusiva do projeto {{project}}: nenhum outro projeto poderá usá-la; repita com confirm: true para confirmar', { account: account.label, project: project.name });
  }
  if (org) {
    return msg('Isso deixa a conta "{{account}}" exclusiva da organização {{organization}}: só os projetos dela poderão usá-la; repita com confirm: true para confirmar', { account: account.label, organization: org.name });
  }
  if (account.exclusive_organization && !account.exclusive_project) {
    return msg('Isso libera a conta "{{account}}", hoje exclusiva da organização {{organization}}, para qualquer projeto; repita com confirm: true para confirmar', { account: account.label, organization: account.exclusive_organization.name });
  }
  return msg('Isso libera a conta "{{account}}", hoje exclusiva do projeto {{project}}, para qualquer projeto; repita com confirm: true para confirmar', { account: account.label, project: account.exclusive_project?.name ?? '' });
}
