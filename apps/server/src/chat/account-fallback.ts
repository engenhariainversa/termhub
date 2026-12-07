import { linkClaudeSession } from '../ai/claude-session.js';
import { getAccountUsage, type AiAccountUsage } from '../ai/index.js';
import { peakUtilization, rankCandidates, SWAP_MAX_UTILIZATION } from '../control/account-swap.js';
import { isLimited, isUnusable, markUnusable, projectChatAccounts } from './host.js';
import { projectAccountsOn } from '../ai/project-accounts.js';
import { projectRef, usableIn } from '../ai/exclusive.js';
import type { Repositories } from '../db/repositories/index.js';
import type { AiAccount, Machine } from '../db/repositories/types.js';

/**
 * When the account a chat runs on hits its usage limit, the turn is re-run on another Claude account of
 * the same machine (TER-588, spec 2026-09-30 chat usage limit §3). Nothing here is written to the
 * conversation: every run starts on the account it is configured for, and moves only when that one
 * answers with the limit.
 */

/** The machine's Claude accounts besides the one the run used (null: the machine's default login). */
async function otherAccounts(repos: Pick<Repositories, 'aiAccounts'>, machine: Machine, currentAccountId: string | null): Promise<AiAccount[]> {
  // Owner-scoped like the tab account swap: only accounts the machine's owner registered on it.
  const owned = await repos.aiAccounts.list(machine.owner_id);
  return owned.filter((a) => a.machine_id === machine.id && a.provider === 'claude' && a.id !== currentAccountId);
}

/**
 * The accounts to fall back to, best first: the machine's other Claude accounts not tried yet in this
 * run, with room left (under SWAP_MAX_UTILIZATION on a fresh reading; an unknown reading goes last).
 * `model`: what the run is on — a window that caps another model does not count (TER-837).
 * `projectId` is for TER-589, which orders a configured project's chat by the project's own priority.
 */
export async function fallbackCandidates(
  repos: Pick<Repositories, 'aiAccounts'> & Partial<Pick<Repositories, 'projectSetup' | 'projectMachines' | 'projects'>>,
  machine: Machine,
  currentAccountId: string | null,
  tried: ReadonlySet<string>,
  projectId: string | null,
  model: string | null = null,
): Promise<AiAccount[]> {
  // TER-990: an account exclusive to another project (or to any project, for the account-wide chat) never takes over
  const project = await projectRef(repos, projectId);
  const pool = (await otherAccounts(repos, machine, currentAccountId)).filter((a) => !tried.has(a.id) && usableIn(a, project));
  // A project that lists Claude accounts on this machine keeps its chat on them, in its order
  // (TER-589, spec 2026-09-30 project AI accounts §7.1); any other chat ranks by room, as before.
  let priority: string[] | undefined;
  if (projectId !== null && repos.projectSetup && repos.projectMachines) {
    const { listed } = await projectAccountsOn({ ...repos, projectSetup: repos.projectSetup, projectMachines: repos.projectMachines }, project ?? projectId, machine.owner_id, machine.id, 'claude');
    if (listed.length > 0) priority = listed.map((a) => a.id);
  }
  const usage = new Map<string, AiAccountUsage>();
  // getAccountUsage never rejects: a failed reading comes back as `ok: false` and ranks last
  await Promise.all(pool.map(async (a) => usage.set(a.id, await getAccountUsage(a, machine, true))));
  return rankCandidates(pool, usage, { explicit: false, priority, model });
}

/** Why no account could take over: there is none besides this one, or none has room left. */
export async function fallbackShortfall(repos: Pick<Repositories, 'aiAccounts'>, machine: Machine, currentAccountId: string | null): Promise<'no_other_account' | 'none_free'> {
  return (await otherAccounts(repos, machine, currentAccountId)).length === 0 ? 'no_other_account' : 'none_free';
}

/**
 * Makes the chat's CLI session resumable under `toConfigDir` (`claude.linkSession`, the same symlink the
 * tab swap makes). `sessionDir` is the run's `<config dir>/projects/<cwd slug>`, read from its `init`
 * frame: the server knows neither the machine's $HOME nor the runner's cwd. `resume`: linked (or the
 * link could not be attempted — a missing session then comes back as `missing_session` and is retried
 * fresh); `fresh`: nothing to move, start a new session there; `skip`: that account cannot take it.
 */
export async function linkChatSession(machine: Machine, input: { sessionDir: string; sessionId: string; toConfigDir: string | null }): Promise<'resume' | 'fresh' | 'skip'> {
  let status;
  try {
    status = await linkClaudeSession(machine, { transcriptPath: `${input.sessionDir}/${input.sessionId}.jsonl`, sessionId: input.sessionId, configDir: input.toConfigDir });
  } catch {
    return 'resume';
  }
  if (status === 'linked') return 'resume';
  // the same account under another name is as limited as the one that failed; a missing dir cannot run
  if (status === 'same_account' || status === 'no_config_dir') return 'skip';
  return 'fresh';
}

export interface FallbackPick {
  account: AiAccount;
  /** Resume the conversation's session there (false: a fresh session). */
  resume: boolean;
  /** Set when the account is on another machine than the run's (TER-1144): the turn goes there, fresh. */
  machine?: Machine;
}

/**
 * A project chat whose machine has no account left (TER-1144): the next of the project's accounts, in
 * the project's order, on another of its machines that is ready (`ready`), not tried in this run, not
 * known to be at its limit and with room on a fresh reading (an unknown reading is tried). The session
 * cannot follow it to another machine, so the turn starts a fresh one there.
 */
export async function pickProjectElsewhere(
  repos: Pick<Repositories, 'aiAccounts' | 'machines' | 'projectSetup' | 'projectMachines'>,
  input: { userId: string; projectId: string; machineId: string; tried: Set<string>; model: string | null; ready: (machine: Machine) => boolean },
): Promise<FallbackPick | null> {
  const machines = await repos.machines.list(input.userId);
  const { accounts } = await projectChatAccounts(repos, input.userId, input.projectId, machines);
  for (const { account, machine } of accounts) {
    if (machine.id === input.machineId || input.tried.has(account.id) || isLimited(account.id) || !input.ready(machine)) continue;
    input.tried.add(account.id);
    const peak = peakUtilization(await getAccountUsage(account, machine, true), input.model);
    if (peak !== null && peak >= SWAP_MAX_UTILIZATION) continue;
    return { account, resume: false, machine };
  }
  return null;
}

/**
 * The account the turn is re-run on, with its session moved there, or null when none is left. Every
 * account looked at is added to `tried`, so a run never tries one twice (no ping-pong between two
 * exhausted accounts).
 */
export async function pickFallback(
  repos: Pick<Repositories, 'aiAccounts'> & Partial<Pick<Repositories, 'projectSetup' | 'projectMachines' | 'projects'>>,
  input: { machine: Machine; currentAccountId: string | null; tried: Set<string>; projectId: string | null; sessionDir: string | null; sessionId: string | null; model?: string | null },
): Promise<FallbackPick | null> {
  const candidates = await fallbackCandidates(repos, input.machine, input.currentAccountId, input.tried, input.projectId, input.model ?? null);
  for (const account of candidates) {
    input.tried.add(account.id);
    if (!input.sessionId) return { account, resume: false };
    if (!input.sessionDir) return { account, resume: true };
    const moved = await linkChatSession(input.machine, { sessionDir: input.sessionDir, sessionId: input.sessionId, toConfigDir: account.config_dir });
    if (moved === 'skip') continue;
    return { account, resume: moved === 'resume' };
  }
  return null;
}

/**
 * TER-1229: the account the run is on cannot run at all — its CLI is not signed in, or Anthropic refused
 * its subscription — so the turn goes to the next usable account instead of failing. Marks the failing
 * login (`markUnusable`; the machine's registered default login when the run had no account) and looks,
 * in order, at:
 * - a project chat whose project lists Claude accounts: those, in the project's order;
 * - any other chat (the general chat, or a project that lists none): the person's own Claude accounts
 *   that may run outside a project, those of the run's machine first.
 * Skips accounts tried in this run, marked unusable or at their limit, and machines that cannot run the
 * chat now (`ready`). On the run's machine the session moves along when it can; on another one the turn
 * starts a fresh session. Every account is the person's own (owner-scoped list), so no opt-in is
 * needed: the failing login was spending nobody's quota.
 */
export async function pickUsable(
  repos: Pick<Repositories, 'aiAccounts' | 'machines'> & Partial<Pick<Repositories, 'projectSetup' | 'projectMachines' | 'projects'>>,
  input: { userId: string; projectId: string | null; machine: Machine; currentAccountId: string | null; tried: Set<string>; ready: (machine: Machine) => boolean; sessionDir: string | null; sessionId: string | null },
): Promise<FallbackPick | null> {
  const [machines, owned] = await Promise.all([repos.machines.list(input.userId), repos.aiAccounts.list(input.userId)]);
  const failing = input.currentAccountId ?? owned.find((a) => a.machine_id === input.machine.id && a.provider === 'claude' && a.config_dir === null)?.id ?? null;
  if (failing) {
    markUnusable(failing);
    input.tried.add(failing);
  }
  let pool: { account: AiAccount; machine: Machine }[] = [];
  if (input.projectId !== null && repos.projectSetup && repos.projectMachines) {
    pool = (await projectChatAccounts({ ...repos, projectSetup: repos.projectSetup, projectMachines: repos.projectMachines }, input.userId, input.projectId, machines)).accounts;
  }
  if (pool.length === 0) {
    const agents = machines.filter((m) => m.type === 'agent');
    const project = await projectRef(repos, input.projectId);
    for (const account of owned) {
      const machine = agents.find((m) => m.id === account.machine_id);
      if (machine && account.provider === 'claude' && usableIn(account, project)) pool.push({ account, machine });
    }
    pool.sort((a, b) => Number(b.machine.id === input.machine.id) - Number(a.machine.id === input.machine.id));
  }
  for (const { account, machine } of pool) {
    if (input.tried.has(account.id) || isUnusable(account.id) || isLimited(account.id) || !input.ready(machine)) continue;
    input.tried.add(account.id);
    if (machine.id !== input.machine.id) return { account, resume: false, machine };
    if (!input.sessionId) return { account, resume: false };
    if (!input.sessionDir) return { account, resume: true };
    const moved = await linkChatSession(machine, { sessionDir: input.sessionDir, sessionId: input.sessionId, toConfigDir: account.config_dir });
    if (moved === 'skip') continue;
    return { account, resume: moved === 'resume' };
  }
  return null;
}
