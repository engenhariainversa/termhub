import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../../db/repositories/index.js';
import type { Machine } from '../../db/repositories/types.js';

const recordEvent = vi.fn(async (..._a: unknown[]) => {});
vi.mock('../../automation/events.js', () => ({ recordEvent: (...a: unknown[]) => recordEvent(...a) }));
vi.mock('../../chat/agent-exited.js', () => ({ AGENT_EXITED_TEXT: 'Agente encerrado sem terminar o turno' }));

const { runWorktreeGc } = await import('./sweep.js');
type Deps = Parameters<typeof runWorktreeGc>[3];

const ROOT = '/home/u/.termhub/worktrees';
const wt = (name: string, over: Record<string, unknown> = {}) => ({
  path: `${ROOT}/p1/${name}`,
  branch: `${name}-x`,
  head: 'a'.repeat(40),
  locked: false,
  dirty: false,
  unpushed: 0,
  size_kb: 2048,
  ...over,
});
const card = (n: number, over: Record<string, unknown> = {}) => ({ id: `c${n}`, project_id: 'p1', ref: `TER-${n}`, status: 'done', tab_id: null, parent_id: null, subtasks: [], ...over });

interface Opts {
  worktrees?: ReturnType<typeof wt>[];
  cards?: ReturnType<typeof card>[];
  prs?: Array<{ task_id: string; state: string; mention_only?: boolean }>;
  runs?: Array<Record<string, unknown>>;
  tabs?: Array<{ id: string; cwd: string | null }>;
  flags?: { on: boolean; live: boolean };
  online?: boolean;
  caps?: string[];
  removeResult?: { removed: boolean; dirty: boolean; unpushed?: boolean };
  told?: number;
}

function setup(o: Opts = {}) {
  recordEvent.mockClear();
  const repos = {
    projects: { list: vi.fn(async () => [{ id: 'p1', key: 'TER', owner_id: 'u1' }]), findById: vi.fn(async () => ({ id: 'p1', key: 'TER', owner_id: 'u1' })) },
    projectMachines: { listByProject: vi.fn(async () => [{ project_id: 'p1', machine_id: 'm1', cwd: '/home/u/termhub' }]) },
    projectRepositories: { listByProject: vi.fn(async () => []) },
    projectSetup: { get: vi.fn(async () => ({ data: { automation: { worktrees_dir: ROOT } } })) },
    machines: { findById: vi.fn(async () => ({ id: 'm1', name: 'jarvis', type: 'agent' }) as Machine) },
    tasks: {
      listByProject: vi.fn(async () => o.cards ?? [card(1)]),
      findByIds: vi.fn(async (ids: string[]) => (o.cards ?? [card(1)]).filter((c) => ids.includes(c.id))),
    },
    taskPullRequests: { listByTasks: vi.fn(async () => (o.prs ?? [{ task_id: 'c1', state: 'merged' }]).map((p) => ({ mention_only: false, ...p }))) },
    automationRuns: {
      listWithWorktree: vi.fn(async () => o.runs ?? []),
      listByTask: vi.fn(async (id: string) => (o.runs ?? []).filter((r) => r.task_id === id)),
    },
    tabs: { listByMachine: vi.fn(async () => o.tabs ?? []) },
    automationEvents: { countForTask: vi.fn(async () => o.told ?? 0) },
  } as unknown as Repositories;
  const deps: Deps = {
    isOnline: () => o.online ?? true,
    capabilities: () => o.caps ?? ['worktree', 'worktree_gc'],
    inspect: vi.fn(async () => ({ worktrees: o.worktrees ?? [wt('TER-1')], truncated: false })),
    remove: vi.fn(async () => o.removeResult ?? { removed: true, dirty: false }),
    flags: vi.fn(async () => o.flags ?? { on: true, live: true }),
  };
  return { repos, deps };
}

const log = { info: () => {}, warn: () => {} };

describe('runWorktreeGc (TER-1230)', () => {
  it('live: removes a finished worktree with the agent re-checking it, and records it on the card with the space freed', async () => {
    const { repos, deps } = setup();
    const r = await runWorktreeGc(repos, log, { mode: 'live', trigger: 'daily' }, deps);
    expect(deps.remove).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }), { repo_dir: '/home/u/termhub', root: ROOT, path: `${ROOT}/p1/TER-1` });
    expect(r).toMatchObject({ collected: 1, kept: 0, freed_kb: 2048 });
    expect(recordEvent).toHaveBeenCalledWith(repos, expect.objectContaining({ task_id: 'c1', kind: 'worktree_collected', payload: expect.objectContaining({ mode: 'live', size_kb: 2048, trigger: 'daily', machine: 'jarvis' }) }));
  });

  it('dry (flag on, live off): removes nothing, records the would-be removal once', async () => {
    const { repos, deps } = setup({ flags: { on: true, live: false } });
    const r = await runWorktreeGc(repos, log, { mode: 'live', trigger: 'daily' }, deps);
    expect(r.mode).toBe('live');
    expect(deps.remove).not.toHaveBeenCalled();
    expect(recordEvent).toHaveBeenCalledWith(repos, expect.objectContaining({ kind: 'worktree_collected', payload: expect.objectContaining({ mode: 'dry' }) }));
    const again = setup({ flags: { on: true, live: false }, told: 1 });
    await runWorktreeGc(again.repos, log, { mode: 'live', trigger: 'daily' }, again.deps);
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it('skips owners with the flag off; plan reports for everyone and writes nothing', async () => {
    const off = setup({ flags: { on: false, live: false } });
    expect((await runWorktreeGc(off.repos, log, { mode: 'live', trigger: 'daily' }, off.deps)).items).toEqual([]);
    expect(off.deps.inspect).not.toHaveBeenCalled();
    const plan = setup({ flags: { on: false, live: false } });
    const r = await runWorktreeGc(plan.repos, log, { mode: 'plan', trigger: 'manual' }, plan.deps);
    expect(r.items).toEqual([expect.objectContaining({ step: 'collect', ref: 'TER-1', size_kb: 2048 })]);
    expect(plan.deps.remove).not.toHaveBeenCalled();
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it('keeps what is not safe, with the reason', async () => {
    const { repos, deps } = setup({
      cards: [card(1), card(2, { status: 'doing' }), card(3), card(4, { tab_id: 'tab4' }), card(5), card(6)],
      prs: [
        { task_id: 'c1', state: 'merged' },
        { task_id: 'c3', state: 'open' },
        { task_id: 'c4', state: 'merged' },
        { task_id: 'c5', state: 'closed' },
        { task_id: 'c6', state: 'merged', mention_only: true },
      ],
      tabs: [{ id: 'tab4', cwd: null }, { id: 'other', cwd: `${ROOT}/p1/TER-1/apps/web` }],
      worktrees: [wt('TER-1'), wt('TER-2'), wt('TER-3'), wt('TER-4'), wt('TER-5', { unpushed: 3 }), wt('TER-6'), wt('notes', { branch: 'main' }), wt('TER-7', { dirty: null })],
    });
    const r = await runWorktreeGc(repos, log, { mode: 'plan', trigger: 'manual' }, deps);
    const why = Object.fromEntries(r.items.map((i) => [i.path.slice(i.path.lastIndexOf('/') + 1), i.reason]));
    expect(why).toEqual({ 'TER-1': 'tab_open', 'TER-2': 'card_not_done', 'TER-3': 'pr_open', 'TER-4': 'tab_open', 'TER-5': 'unpushed', 'TER-6': 'no_pr', notes: 'no_card', 'TER-7': 'no_card' });
    expect(r.collected).toBe(0);
  });

  it('a run of the card still active, or its own cleanup due, holds the worktree; the run maps a worktree with no ref in it', async () => {
    const { repos, deps } = setup({ worktrees: [wt('x', { path: `${ROOT}/p1/auto-1`, branch: 'feature/apps-9' })], runs: [{ task_id: 'c1', worktree_path: `${ROOT}/p1/auto-1`, status: 'done', cleanup_state: 'due', tab_id: null }] });
    const r = await runWorktreeGc(repos, log, { mode: 'plan', trigger: 'manual' }, deps);
    expect(r.items).toEqual([expect.objectContaining({ task_id: 'c1', step: 'keep', reason: 'run_active' })]);
  });

  it('an agent answering dirty or unpushed at removal keeps it', async () => {
    const { repos, deps } = setup({ removeResult: { removed: false, dirty: false, unpushed: true } });
    const r = await runWorktreeGc(repos, log, { mode: 'live', trigger: 'daily' }, deps);
    expect(r).toMatchObject({ collected: 0, kept: 1, freed_kb: 0 });
    expect(r.items[0]).toMatchObject({ reason: 'unpushed' });
    expect(recordEvent).not.toHaveBeenCalled(); // daily: kept lines only on the card pass
  });

  it('card pass: only the listed cards, and a done card kept says why once', async () => {
    const { repos, deps } = setup({ cards: [card(1, { tab_id: 'tab1' }), card(2)], prs: [{ task_id: 'c1', state: 'merged' }, { task_id: 'c2', state: 'merged' }], tabs: [{ id: 'tab1', cwd: null }], worktrees: [wt('TER-1'), wt('TER-2')] });
    const r = await runWorktreeGc(repos, log, { mode: 'live', trigger: 'card_done', onlyTasks: new Set(['c1']) }, deps);
    expect(r.items).toEqual([expect.objectContaining({ ref: 'TER-1', step: 'keep', reason: 'tab_open' })]);
    expect(recordEvent).toHaveBeenCalledWith(repos, expect.objectContaining({ task_id: 'c1', kind: 'worktree_gc_kept', payload: expect.objectContaining({ reason: 'tab_open', trigger: 'card_done' }) }));
    expect(deps.remove).not.toHaveBeenCalled();
  });

  it('skips a machine offline, or with an agent before 0.40.0', async () => {
    const offline = setup({ online: false });
    expect((await runWorktreeGc(offline.repos, log, { mode: 'plan', trigger: 'manual' }, offline.deps)).skipped).toEqual([expect.objectContaining({ machine_id: 'm1', why: 'offline' })]);
    const old = setup({ caps: ['worktree'] });
    expect((await runWorktreeGc(old.repos, log, { mode: 'plan', trigger: 'manual' }, old.deps)).skipped).toEqual([expect.objectContaining({ why: 'outdated' })]);
    expect(old.deps.inspect).not.toHaveBeenCalled();
  });

  it('an empty card list does nothing', async () => {
    const { repos, deps } = setup();
    expect((await runWorktreeGc(repos, log, { mode: 'live', trigger: 'card_done', onlyTasks: new Set() }, deps)).items).toEqual([]);
    expect(deps.inspect).not.toHaveBeenCalled();
  });
});
