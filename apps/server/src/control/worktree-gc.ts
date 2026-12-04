import { tk } from '../i18n/index.js';
import { isEnabled } from '../features/flags.js';
import { runWorktreeGc, type WtGcItem } from '../monitor/worktree-gc/sweep.js';
import { ControlError, type ControlContext } from './context.js';

/*
 * TER-1230: the finished-worktree collector on demand, for the chat and MCP clients — what it would remove and
 * why (`list_worktree_gc_candidates`), and one pass now (`run_worktree_gc`, dry run by default). Behind the
 * `worktree_gc` flag; a real pass also needs `worktree_gc_live`. Paths, ids, sizes and reasons only.
 */

export const WT_GC_OFF = tk('O coletor de worktrees está desligado para você (recurso em teste worktree_gc)');
export const WT_GC_NOT_LIVE = tk('O coletor de worktrees está em teste: só roda com dry_run (recurso worktree_gc_live desligado)');

/** On demand the answer is the report; every real removal is recorded as an automation event anyway. */
const SILENT = { info: () => {}, warn: () => {} };

async function scopeOf(ctx: ControlContext, input: { project_id?: string; machine_id?: string }) {
  const userId = ctx.scope.user.id;
  if (!(await isEnabled('worktree_gc', { repos: ctx.repos, userId }))) throw new ControlError('WORKTREE_GC_OFF', WT_GC_OFF);
  if (input.project_id) await ctx.scoped.project(input.project_id);
  if (input.machine_id) await ctx.scoped.machine(input.machine_id);
  return { ownerId: ctx.scope.ownerId ?? userId, projectId: input.project_id, machineId: input.machine_id };
}

const view = (i: WtGcItem) => ({
  path: i.path,
  branch: i.branch,
  project_id: i.project_id,
  machine: i.machine,
  card: i.ref,
  task_id: i.task_id,
  action: i.step,
  reason: i.reason,
  size_kb: i.size_kb,
});

/** Every worktree in scope with what the collector would do now; `keep` rows only with `all`. Writes nothing. */
export async function listWorktreeGcCandidates(ctx: ControlContext, input: { project_id?: string; machine_id?: string; all?: boolean }) {
  const scope = await scopeOf(ctx, input);
  const r = await runWorktreeGc(ctx.repos, SILENT, { mode: 'plan', trigger: 'manual', scope });
  const live = await isEnabled('worktree_gc_live', { repos: ctx.repos, userId: ctx.scope.user.id });
  return {
    live,
    candidates: r.items.filter((i) => input.all || i.step !== 'keep').map(view),
    kept: r.kept,
    freed_kb: r.freed_kb,
    skipped_machines: r.skipped,
  };
}

/** One pass now over the scope. `dry_run` (default true) answers what the pass would do and writes nothing. */
export async function runWorktreeGcNow(ctx: ControlContext, input: { project_id?: string; machine_id?: string; dry_run?: boolean }) {
  const scope = await scopeOf(ctx, input);
  const dry = input.dry_run !== false;
  if (!dry && !(await isEnabled('worktree_gc_live', { repos: ctx.repos, userId: ctx.scope.user.id }))) throw new ControlError('WORKTREE_GC_NOT_LIVE', WT_GC_NOT_LIVE);
  const r = await runWorktreeGc(ctx.repos, SILENT, { mode: dry ? 'plan' : 'live', trigger: 'manual', scope });
  return {
    dry_run: dry,
    collected: r.collected,
    kept: r.kept,
    freed_kb: r.freed_kb,
    acted: r.items.filter((i) => i.step !== 'keep').map(view),
    skipped_machines: r.skipped,
  };
}
