import { exclusiveError, usableIn } from '../ai/exclusive.js';
import { isLimited, projectChatAccounts } from '../chat/host.js';
import { msg } from '../i18n/index.js';
import { HttpError, notFound } from '../lib/errors.js';
import type { ControlContext } from './context.js';

/**
 * `set_chat_account` (TER-1144): the person asks the concierge to move a project chat to another of the
 * project's Claude accounts ("troca pra conta X"), or back to the project's order (`account_id: null`).
 * The same write as the chat settings' picker: the project conversation's own account, never the
 * account-wide host, never the project's Setup. Only the person's own project chats.
 */
export async function setChatAccount(ctx: ControlContext, args: { project_id?: string | null; account_id: string | null }) {
  if (!args.project_id) return setGeneralChatAccount(ctx, args.account_id);
  const { project } = await ctx.scoped.project(args.project_id);
  const user = ctx.scope.user;
  if (project.owner_id !== user.id) throw notFound(msg('Projeto não encontrado'));
  const machines = await ctx.repos.machines.list(user.id);
  const { accounts, chatMachineId } = await projectChatAccounts(ctx.repos, user.id, project.id, machines);
  const listed = accounts.map(({ account, machine }) => ({ id: account.id, label: account.label, machine: machine.name, limited: isLimited(account.id) }));
  if (args.account_id !== null && !accounts.some((a) => a.account.id === args.account_id)) {
    throw new HttpError(400, msg('Essa conta não está nas contas do Claude do projeto (Setup → Contas de IA e modelo)'), 'CHAT_ACCOUNT_NOT_IN_PROJECT');
  }
  const conversation = await ctx.repos.chat.getOrCreateForProject(user.id, project.id);
  await ctx.repos.chat.setRunAccount(conversation.id, args.account_id);
  const chosen = listed.find((a) => a.id === args.account_id) ?? null;
  return {
    project_id: project.id,
    account: chosen,
    concierge_machine: machines.find((m) => m.id === chatMachineId)?.name ?? null,
    project_accounts: listed,
    instruction: chosen
      ? `The project chat's next message runs on "${chosen.label}" (${chosen.machine})${chosen.limited ? ', once its usage limit is over (until then the next account of the project with room answers)' : ''}. The model's memory of this conversation starts over there; the history stays. Tell the person.`
      : "The project chat's account follows the project again: its concierge machine, else the first account of the Setup's list with room. Tell the person.",
  };
}

/**
 * TER-1229: `set_chat_account` without a project moves the person's general chat (`/chat`, the
 * account-wide conversation) — the same write as the host picker (`POST /api/chat/host`): the account's
 * machine becomes the chat's host and the account its login. `null` keeps the machine and goes back to
 * its own default Claude login. The project chats that run on this host start fresh sessions, as a
 * host change in the picker does.
 */
async function setGeneralChatAccount(ctx: ControlContext, accountId: string | null) {
  const user = ctx.scope.user;
  const [machines, accounts] = await Promise.all([ctx.repos.machines.list(user.id), ctx.repos.aiAccounts.list(user.id)]);
  const agentMachines = machines.filter((m) => m.type === 'agent');
  const usable = accounts.filter((a) => a.provider === 'claude' && usableIn(a, null) && agentMachines.some((m) => m.id === a.machine_id));
  const listed = usable.map((a) => ({ id: a.id, label: a.label, machine: agentMachines.find((m) => m.id === a.machine_id)!.name, limited: isLimited(a.id) }));
  const conversation = await ctx.repos.chat.getOrCreateForUser(user.id);
  let machineId: string;
  if (accountId === null) {
    if (!conversation.machine_id) throw new HttpError(400, msg('O chat geral ainda não tem máquina: escolha uma conta do Claude'), 'CHAT_ACCOUNT_REQUIRED');
    machineId = conversation.machine_id;
  } else {
    const account = accounts.find((a) => a.id === accountId);
    if (!account || account.provider !== 'claude' || !agentMachines.some((m) => m.id === account.machine_id)) {
      throw new HttpError(400, msg('Essa conta não é uma conta do Claude de uma das suas máquinas com o agente do termhub'), 'CHAT_ACCOUNT_NOT_FOUND');
    }
    if (!usableIn(account, null)) throw exclusiveError(account);
    machineId = account.machine_id;
  }
  // what it ran on before, so the concierge can tell the person (and a card can record) what changed
  const before = {
    machine: agentMachines.find((m) => m.id === conversation.machine_id)?.name ?? null,
    account: conversation.ai_account_id === null ? null : (accounts.find((a) => a.id === conversation.ai_account_id)?.label ?? conversation.ai_account_id),
  };
  const { moved } = await ctx.repos.chat.setHost(conversation.id, { machine_id: machineId, ai_account_id: accountId });
  if (moved) await ctx.repos.chat.clearProjectSessions(user.id);
  const chosen = listed.find((a) => a.id === accountId) ?? null;
  const machine = agentMachines.find((m) => m.id === machineId)!;
  return {
    project_id: null,
    account: chosen,
    machine: machine.name,
    previous: before,
    accounts: listed,
    instruction: chosen
      ? `The general chat's next message runs on "${chosen.label}" (${chosen.machine}). The model's memory of this conversation starts over there; the history stays. Tell the person.`
      : `The general chat runs on the default Claude login of ${machine.name}. Tell the person.`,
  };
}
