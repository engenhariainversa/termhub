import type { FastifyBaseLogger } from 'fastify';
import { CAPABILITY_WORKTREE_GC, CAPABILITY_WORKTREE_GC_BRANCH, type RpcResult } from '@termhub/agent-protocol';
import { agentRpc } from '../../agent/errors.js';
import { agents } from '../../agent/registry.js';
import { recordEvent } from '../../automation/events.js';
import { repoDirOf } from '../../automation/run-repo.js';
import { failureLabel } from '../../chat/service.js';
import type { Repositories } from '../../db/repositories/index.js';
import type { AutomationRun } from '../../db/repositories/automation-runs.js';
import type { Machine, Project, ProjectMachine, Tab, Task } from '../../db/repositories/types.js';
import { isEnabled } from '../../features/flags.js';
import { cardFinished, cardOfWorktree, classifyWorktree, within, type WtKeepReason } from './classify.js';

/*
 * TER-1230: one pass of the finished-worktree collector (spec docs/superpowers/specs/2026-12-04-worktree-gc-design.md).
 * Per project and linked machine, asks the agent for the worktrees under the project's `worktrees_dir`, maps each
 * to a card, classifies it (classify.ts) and — by mode — only reports (`plan`), records what it would remove
 * (`dry`), or removes for real (`live`, the agent re-checking that it is clean and pushed, then deleting the local
 * branch when every commit of it is on the remote, TER-1333). Logs ids, counts and reasons only.
 */

type Log = Pick<FastifyBaseLogger, 'info' | 'warn'>;

export type WtGcMode = 'plan' | 'dry' | 'live';
/**
 * `card_done`: right after a card went to done or to an "aguardando" column (only that card's worktrees, TER-1333);
 * `daily`: every worktree; `manual`: MCP.
 */
export type WtGcTrigger = 'card_done' | 'daily' | 'manual';

/** How often the job looks for cards that just finished (done, or an "aguardando" column) or came back to work. */
export const WORKTREE_GC_TICK_MS = 60_000;
/** How often it retries every card finished in the window (a tab still open, an offline machine). */
export const WORKTREE_GC_RETRY_MS = 10 * 60_000;
/** How long after a card finished the card pass keeps retrying it. */
export const CARD_DONE_WINDOW_MS = 48 * 60 * 60_000;
/** The UTC hour of the daily pass. */
export const DAILY_HOUR_UTC = 7;

type Inspected = RpcResult<'git.worktree.inspect'>['worktrees'][number];

export interface WorktreeGcDeps {
  isOnline: (machineId: string) => boolean;
  capabilities: (machineId: string) => string[] | null;
  inspect: (machine: Machine, i: { repo_dir: string; root: string }) => Promise<RpcResult<'git.worktree.inspect'>>;
  /** `delete_branch` only goes to agents with `worktree_gc_branch` (TER-1333) */
  remove: (
    machine: Machine,
    i: { repo_dir: string; root: string; path: string; delete_branch?: boolean },
  ) => Promise<{ removed: boolean; dirty: boolean; unpushed?: boolean; branch?: string | null; branch_deleted?: boolean }>;
  /** the owner's flags: `worktree_gc` (the collector runs for them) and `worktree_gc_live` (it removes for real) */
  flags: (repos: Repositories, ownerId: string) => Promise<{ on: boolean; live: boolean }>;
}

export const defaultWorktreeGcDeps: WorktreeGcDeps = {
  isOnline: (id) => agents.isOnline(id),
  capabilities: (id) => agents.capabilities(id),
  inspect: (machine, i) => agentRpc(machine, 'git.worktree.inspect', i),
  remove: (machine, i) => agentRpc(machine, 'git.worktree.remove', { ...i, require_pushed: true }),
  flags: async (repos, userId) => {
    const [on, live] = await Promise.all([isEnabled('worktree_gc', { repos, userId }), isEnabled('worktree_gc_live', { repos, userId })]);
    return { on, live };
  },
};

export interface WtGcItem {
  project_id: string;
  machine_id: string;
  machine: string;
  path: string;
  branch: string | null;
  task_id: string | null;
  ref: string | null;
  /** `collect`: removed (live) or would be (plan, dry) */
  step: 'collect' | 'keep';
  reason: WtKeepReason | null;
  size_kb: number | null;
  /** live only: the local branch went too (TER-1333); null when not asked (an older agent, plan, dry) */
  branch_deleted?: boolean | null;
}

export interface WtGcSkipped {
  project_id: string;
  machine_id: string;
  machine: string | null;
  why: 'offline' | 'outdated' | 'not_agent' | 'error';
}

export interface WtGcResult {
  mode: WtGcMode;
  items: WtGcItem[];
  collected: number;
  kept: number;
  /** KiB removed (live) or that would be (plan, dry) */
  freed_kb: number;
  skipped: WtGcSkipped[];
}

export interface WtGcRunOptions {
  mode: WtGcMode;
  trigger: WtGcTrigger;
  now?: Date;
  scope?: { ownerId?: string; projectId?: string; machineId?: string };
  /** card_done: only these cards' worktrees are looked at */
  onlyTasks?: ReadonlySet<string>;
}

const ACTIVE = new Set(['queued', 'starting', 'running', 'waiting']);

/** A card in done whose worktree stays for one of these gets a line saying why (card pass only). */
const TOLD: ReadonlySet<WtKeepReason> = new Set(['pr_open', 'no_pr', 'tab_open', 'dirty', 'unpushed', 'unknown', 'locked']);

async function projectsInScope(repos: Repositories, scope: WtGcRunOptions['scope'], only?: ReadonlySet<string>): Promise<Project[]> {
  if (scope?.projectId) {
    const p = await repos.projects.findById(scope.projectId);
    return p ? [p] : [];
  }
  const all = scope?.ownerId ? await repos.projects.list({ owner: scope.ownerId }) : await repos.projects.list();
  if (!only) return all;
  const ids = new Set((await repos.tasks.findByIds([...only])).map((t) => t.project_id));
  return all.filter((p) => ids.has(p.id));
}

/**
 * One pass. Never throws for one project, machine or worktree. In `dry` and `live`, owners with `worktree_gc`
 * off are skipped and `dry` is forced for owners without `worktree_gc_live`; `plan` reports for every owner in
 * scope and writes nothing.
 */
export async function runWorktreeGc(repos: Repositories, log: Log, opts: WtGcRunOptions, deps: WorktreeGcDeps = defaultWorktreeGcDeps): Promise<WtGcResult> {
  const result: WtGcResult = { mode: opts.mode, items: [], collected: 0, kept: 0, freed_kb: 0, skipped: [] };
  if (opts.onlyTasks && opts.onlyTasks.size === 0) return result;
  const ownerModes = new Map<string, WtGcMode | null>();
  for (const project of await projectsInScope(repos, opts.scope, opts.onlyTasks)) {
    if (!project.owner_id) continue;
    if (!ownerModes.has(project.owner_id)) {
      if (opts.mode === 'plan') ownerModes.set(project.owner_id, 'plan');
      else {
        const f = await deps.flags(repos, project.owner_id).catch(() => ({ on: false, live: false }));
        ownerModes.set(project.owner_id, !f.on ? null : opts.mode === 'live' && f.live ? 'live' : 'dry');
      }
    }
    const mode = ownerModes.get(project.owner_id);
    if (!mode) continue;
    try {
      await sweepProject(repos, log, deps, project, mode, opts, result);
    } catch (err) {
      log.warn({ projectId: project.id, code: failureLabel(err) }, 'worktree gc: project check failed');
    }
  }
  result.collected = result.items.filter((i) => i.step === 'collect').length;
  result.kept = result.items.filter((i) => i.step === 'keep').length;
  result.freed_kb = result.items.reduce((n, i) => n + (i.step === 'collect' ? (i.size_kb ?? 0) : 0), 0);
  if (opts.mode !== 'plan' && result.collected) log.info({ mode: opts.mode, trigger: opts.trigger, collected: result.collected, freedKb: result.freed_kb }, 'worktree gc: pass');
  return result;
}

/** The folders whose worktrees a machine holds for the project: the link's folder and each discovered checkout on it. */
async function repoDirsOn(repos: Repositories, projectId: string, link: ProjectMachine): Promise<string[]> {
  const dirs = new Set([link.cwd]);
  const discovered = repos.projectRepositories ? await repos.projectRepositories.listByProject(projectId).catch(() => []) : [];
  for (const r of discovered) for (const c of r.checkouts) if (c.machine_id === link.machine_id && c.missing_at === null) dirs.add(repoDirOf(link.cwd, c.dir));
  return [...dirs];
}

async function sweepProject(repos: Repositories, log: Log, deps: WorktreeGcDeps, project: Project, mode: WtGcMode, opts: WtGcRunOptions, result: WtGcResult): Promise<void> {
  const links = (await repos.projectMachines.listByProject(project.id)).filter((l) => !opts.scope?.machineId || l.machine_id === opts.scope.machineId);
  if (links.length === 0) return;
  const setup = await repos.projectSetup.get(project.id);
  const root = setup.data.automation.worktrees_dir;
  const tasks: Task[] = (await repos.tasks.listByProject(project.id)).flatMap((t) => [t, ...((t as { subtasks?: Task[] }).subtasks ?? [])]);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  // a subtask's ref names its parent's worktree
  const idByRef = new Map(tasks.map((t) => [t.ref.toUpperCase(), t.parent_id ?? t.id]));
  const runs: AutomationRun[] = await repos.automationRuns.listWithWorktree(project.id);
  // TER-1333: a card in an "aguardando" column (Esperando validação) counts as finished, like one in done
  const waitingCols = new Set((await repos.taskColumns.list(project.id)).filter((c) => c.waiting).map((c) => c.id));
  const factsOf = (t: Task) => ({ status: t.status, waiting: !!t.column_id && waitingCols.has(t.column_id) });

  for (const link of links) {
    const machine = await repos.machines.findById(link.machine_id);
    const skip = (why: WtGcSkipped['why']) => result.skipped.push({ project_id: project.id, machine_id: link.machine_id, machine: machine?.name ?? null, why });
    if (!machine) continue;
    if (machine.type !== 'agent') {
      skip('not_agent');
      continue;
    }
    if (!deps.isOnline(machine.id)) {
      skip('offline');
      continue;
    }
    const caps = deps.capabilities(machine.id) ?? [];
    if (!caps.includes(CAPABILITY_WORKTREE_GC)) {
      skip('outdated');
      continue;
    }
    const deleteBranch = caps.includes(CAPABILITY_WORKTREE_GC_BRANCH);
    const found = new Map<string, { wt: Inspected; repoDir: string }>();
    let failed = 0;
    const dirs = await repoDirsOn(repos, project.id, link);
    for (const repoDir of dirs) {
      try {
        for (const wt of (await deps.inspect(machine, { repo_dir: repoDir, root })).worktrees) if (!found.has(wt.path)) found.set(wt.path, { wt, repoDir });
      } catch (err) {
        // a folder that is not a checkout (the link's folder of a multi-repo project) answers `failed`: not a problem
        failed++;
        log.info({ projectId: project.id, machineId: machine.id, code: failureLabel(err) }, 'worktree gc: folder not inspected');
      }
    }
    if (failed === dirs.length) {
      skip('error');
      continue;
    }
    let tabs: Tab[] | null = null;
    const tabsHere = async () => (tabs ??= await repos.tabs.listByMachine(machine.id));
    const owned = [...found.values()].map((f) => ({ ...f, taskId: cardOfWorktree(f.wt, { key: project.key, runs, idByRef }) }));
    const relevant = opts.onlyTasks ? owned.filter((o) => o.taskId && opts.onlyTasks!.has(o.taskId)) : owned;
    const prs = await repos.taskPullRequests.listByTasks([...new Set(relevant.map((o) => o.taskId).filter((id): id is string => !!id))]);

    for (const { wt, repoDir, taskId } of relevant) {
      try {
        const card = taskId ? byId.get(taskId) ?? null : null;
        const own = card ? prs.filter((p) => p.task_id === card.id && !p.mention_only) : [];
        let runActive = false;
        let tabOpen = false;
        const facts = card ? factsOf(card) : null;
        if (card && facts && cardFinished(facts)) {
          const cardRuns = await repos.automationRuns.listByTask(card.id);
          runActive = cardRuns.some((r) => ACTIVE.has(r.status) || r.cleanup_state === 'due');
          const here = await tabsHere();
          const ids = new Set([card.tab_id, ...cardRuns.map((r) => r.tab_id)].filter((id): id is string => !!id));
          tabOpen = here.some((t) => ids.has(t.id) || (t.cwd !== null && within(wt.path, t.cwd)));
        }
        const verdict = classifyWorktree({ locked: wt.locked, card: facts, prs: own, runActive, tabOpen, dirty: wt.dirty, unpushed: wt.unpushed });
        const item: WtGcItem = {
          project_id: project.id,
          machine_id: machine.id,
          machine: machine.name,
          path: wt.path,
          branch: wt.branch,
          task_id: card?.id ?? null,
          ref: card?.ref ?? null,
          step: verdict.action === 'collect' ? 'collect' : 'keep',
          reason: verdict.action === 'keep' ? verdict.reason : null,
          size_kb: wt.size_kb,
        };
        if (verdict.action === 'collect' && mode === 'live') {
          const r = await deps.remove(machine, { repo_dir: repoDir, root, path: wt.path, ...(deleteBranch ? { delete_branch: true } : {}) });
          if (r.dirty || r.unpushed) {
            item.step = 'keep';
            item.reason = r.dirty ? 'dirty' : 'unpushed';
          } else if (!r.removed) item.size_kb = 0; // gone already
          else {
            item.branch_deleted = deleteBranch ? r.branch_deleted === true : null;
            log.info({ projectId: project.id, machineId: machine.id, taskId: card?.id, sizeKb: wt.size_kb, branchDeleted: item.branch_deleted }, 'worktree gc: worktree removed');
          }
        }
        result.items.push(item);
        if (mode === 'plan' || !card) continue;
        if (item.step === 'collect' && (mode === 'dry' || item.size_kb !== 0)) await tell(repos, log, card, machine, item, 'worktree_collected', mode, opts.trigger);
        else if (item.step === 'keep' && opts.trigger === 'card_done' && facts && cardFinished(facts) && TOLD.has(item.reason!)) await tell(repos, log, card, machine, item, 'worktree_gc_kept', mode, opts.trigger);
      } catch (err) {
        log.warn({ projectId: project.id, machineId: machine.id, taskId, code: failureLabel(err) }, 'worktree gc: worktree check failed');
        result.items.push({ project_id: project.id, machine_id: machine.id, machine: machine.name, path: wt.path, branch: wt.branch, task_id: taskId, ref: taskId ? byId.get(taskId)?.ref ?? null : null, step: 'keep', reason: 'unknown', size_kb: wt.size_kb });
      }
    }
  }
}

/** The card's line, once per worktree and outcome (a dry run's line never repeats; a kept one once per reason). */
async function tell(repos: Repositories, log: Log, card: Task, machine: Machine, item: WtGcItem, kind: 'worktree_collected' | 'worktree_gc_kept', mode: WtGcMode, trigger: WtGcTrigger): Promise<void> {
  const once: Record<string, string> = kind === 'worktree_collected' ? { path: item.path, mode } : { path: item.path, mode, reason: item.reason! };
  try {
    if ((kind === 'worktree_gc_kept' || mode === 'dry') && (await repos.automationEvents.countForTask(card.id, kind, once)) > 0) return;
    await recordEvent(repos, {
      project_id: card.project_id,
      task_id: card.id,
      kind,
      payload: {
        path: item.path,
        machine_id: machine.id,
        machine: machine.name,
        branch: item.branch,
        size_kb: item.size_kb,
        reason: item.reason,
        trigger,
        mode,
        ...(kind === 'worktree_collected' && mode === 'live' ? { branch_deleted: item.branch_deleted ?? null } : {}),
      },
    });
  } catch (e) {
    log.warn({ taskId: card.id, kind, code: failureLabel(e) }, 'worktree gc: event not recorded');
  }
}

/**
 * TER-1333: cards back in a todo or doing column whose worktree the collector removed get one line saying so, with
 * the branch to recreate it from (an automatic run recreates it by itself, from the remote branch). Once per
 * removal.
 */
export async function tellReopened(repos: Repositories, log: Log, cards: ReadonlyArray<{ id: string; project_id: string }>): Promise<number> {
  let told = 0;
  for (const c of cards) {
    try {
      const last = await repos.automationEvents.findOnce(c.id, 'worktree_collected', { mode: 'live' });
      const p = last?.payload ?? {};
      if (!last || typeof p.path !== 'string') continue;
      if ((await repos.automationEvents.countForTask(c.id, 'worktree_gc_reopened', { collected_id: last.id })) > 0) continue;
      await recordEvent(repos, {
        project_id: c.project_id,
        task_id: c.id,
        kind: 'worktree_gc_reopened',
        payload: { collected_id: last.id, path: p.path, machine_id: p.machine_id ?? null, machine: p.machine ?? null, branch: p.branch ?? null, branch_deleted: p.branch_deleted ?? null },
      });
      told++;
    } catch (err) {
      log.warn({ taskId: c.id, code: failureLabel(err) }, 'worktree gc: reopened card not told');
    }
  }
  return told;
}

/**
 * Every WORKTREE_GC_TICK_MS: the cards that finished since the last tick (went to done or to an "aguardando"
 * column: their worktree goes as a step of the card, within a minute or two), and those back in progress (a line
 * on the card); every WORKTREE_GC_RETRY_MS, every card finished in the last CARD_DONE_WINDOW_MS again (a tab
 * still open, an offline machine); and once a day, at the first tick from DAILY_HOUR_UTC, every worktree. One pass
 * at a time.
 */
export function startWorktreeGc(repos: Repositories, log: Log, active: () => boolean = () => true): () => void {
  let running = false;
  let lastDaily: string | null = null;
  let lastRetry = Date.now();
  // the first tick also covers the minutes the server was down (a deploy)
  let seen = Date.now() - WORKTREE_GC_RETRY_MS;
  const tick = async () => {
    const now = new Date();
    const since = new Date(seen);
    seen = now.getTime();
    const day = now.toISOString().slice(0, 10);
    if (now.getUTCHours() >= DAILY_HOUR_UTC && lastDaily !== day) {
      lastDaily = day;
      await runWorktreeGc(repos, log, { mode: 'live', trigger: 'daily', now });
    } else {
      const retry = now.getTime() - lastRetry >= WORKTREE_GC_RETRY_MS;
      if (retry) lastRetry = now.getTime();
      const finished = await repos.tasks.listFinishedSince(retry ? new Date(now.getTime() - CARD_DONE_WINDOW_MS) : since);
      if (finished.length > 0) await runWorktreeGc(repos, log, { mode: 'live', trigger: 'card_done', now, onlyTasks: new Set(finished.map((d) => d.id)) });
    }
    await tellReopened(repos, log, await repos.tasks.listReopenedSince(since));
  };
  const timer = setInterval(() => {
    if (running || !active()) return;
    running = true;
    void tick()
      .catch((err) => log.warn({ code: failureLabel(err) }, 'worktree gc: pass failed'))
      .finally(() => (running = false));
  }, WORKTREE_GC_TICK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
