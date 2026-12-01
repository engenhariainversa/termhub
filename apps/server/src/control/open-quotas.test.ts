import { describe, expect, it, vi } from 'vitest';
import type { ControlContext } from './context.js';
import { listOpenQuotasTool, openQuotaCallIsBrake, openQuotaProblem, setOpenQuota } from './open-quotas.js';
import { BLOCK_KINDS, OPEN_BUDGETS, OPEN_QUOTA_MAX, openQuotaOf, type BlockKind } from '../chat/open-permissions.js';

function ctxWith(on: boolean, own: [BlockKind, number][] = []) {
  const quotas = new Map<BlockKind, number>(own);
  const repos = {
    featureFlags: { overrideFor: vi.fn(async () => (on ? true : null)), instanceValue: vi.fn(async () => null) },
    chatOpenQuotas: {
      listForUser: vi.fn(async () => new Map(quotas)),
      set: vi.fn(async (_u: string, kind: BlockKind, perHour: number | null) => { if (perHour === null) quotas.delete(kind); else quotas.set(kind, perHour); }),
    },
  };
  const ctx = { repos, scope: { user: { id: 'u1' } }, token: { gated: true, chat_conversation_id: 'c1' } } as unknown as ControlContext;
  return { ctx, repos, quotas };
}

describe('open model quotas (TER-1215)', () => {
  it('the ceilings sit above every default, with room for 80 agents an hour', () => {
    for (const kind of BLOCK_KINDS) expect(OPEN_QUOTA_MAX[kind], kind).toBeGreaterThan(OPEN_BUDGETS[kind]);
    expect(OPEN_QUOTA_MAX.start_agent).toBeGreaterThanOrEqual(80);
  });

  it('the person\'s value wins over the default, and never past the ceiling', () => {
    expect(openQuotaOf(new Map(), 'start_agent')).toBe(10);
    expect(openQuotaOf(new Map([['start_agent', 80]]), 'start_agent')).toBe(80);
    expect(openQuotaOf(new Map([['start_agent', 0]]), 'start_agent')).toBe(0);
    expect(openQuotaOf(new Map([['start_agent', 99_999]]), 'start_agent')).toBe(OPEN_QUOTA_MAX.start_agent);
  });

  it('refuses a value past the ceiling, a negative one and a fraction', () => {
    expect(openQuotaProblem('start_agent', 80)).toBeNull();
    expect(openQuotaProblem('start_agent', null)).toBeNull();
    expect(openQuotaProblem('start_agent', OPEN_QUOTA_MAX.start_agent + 1)).not.toBeNull();
    expect(openQuotaProblem('board', -1)).not.toBeNull();
    expect(openQuotaProblem('board', 1.5)).not.toBeNull();
  });

  it('the tools refuse while the open model is off, and list says on: false', async () => {
    const { ctx, repos } = ctxWith(false);
    expect(await listOpenQuotasTool(ctx)).toEqual({ on: false, quotas: [] });
    await expect(setOpenQuota(ctx, { kind: 'start_agent', per_hour: 80 })).rejects.toMatchObject({ code: 'OPEN_PERMISSIONS_OFF' });
    expect(repos.chatOpenQuotas.set).not.toHaveBeenCalled();
  });

  it('list_open_quotas shows every kind with its default and ceiling', async () => {
    const { ctx } = ctxWith(true, [['start_agent', 80]]);
    const { quotas } = await listOpenQuotasTool(ctx);
    expect(quotas.map((q) => q.kind)).toEqual([...BLOCK_KINDS]);
    expect(quotas.find((q) => q.kind === 'start_agent')).toEqual({ kind: 'start_agent', label: 'iniciar agentes', per_hour: 80, default_per_hour: 10, max_per_hour: OPEN_QUOTA_MAX.start_agent, custom: true });
    expect(quotas.find((q) => q.kind === 'board')).toMatchObject({ per_hour: 200, custom: false });
  });

  it('set_open_quota sets and resets, saying the value before', async () => {
    const { ctx, quotas } = ctxWith(true);
    expect(await setOpenQuota(ctx, { kind: 'start_agent', per_hour: 80 })).toMatchObject({ previous_per_hour: 10, quota: { per_hour: 80, custom: true } });
    expect(quotas.get('start_agent')).toBe(80);
    expect(await setOpenQuota(ctx, { kind: 'start_agent', per_hour: null })).toMatchObject({ previous_per_hour: 80, quota: { per_hour: 10, custom: false } });
    await expect(setOpenQuota(ctx, { kind: 'start_agent', per_hour: OPEN_QUOTA_MAX.start_agent + 1 })).rejects.toMatchObject({ code: 'QUOTA_INVALID' });
  });

  it.each([
    [[], { kind: 'start_agent', per_hour: 5 }, true],
    [[], { kind: 'start_agent', per_hour: 10 }, true],
    [[], { kind: 'start_agent', per_hour: 80 }, false],
    [[['start_agent', 80]], { kind: 'start_agent', per_hour: null }, true],
    [[['start_agent', 2]], { kind: 'start_agent', per_hour: null }, false],
    [[], { kind: 'start_agent', per_hour: 100_000 }, true],
    [[], { kind: 'delete_task', per_hour: 1 }, true],
  ] as [[BlockKind, number][], Record<string, unknown>, boolean][])('with %j, %j is a brake: %s', async (own, args, brake) => {
    const { ctx } = ctxWith(true, own);
    expect(await openQuotaCallIsBrake(ctx, args)).toBe(brake);
  });
});
