import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decisionStatusResponse, lessonForgetSchema, lessonItemSchema, lessonListSchema, memoryReplacementsResponse, memoryRuleDecisionResponse, memoryRulesResponse, noteStatusResponse } from '@termhub/mobile-api';
import { config } from '../config.js';
import { applyErrorHandler } from '../lib/errors.js';

vi.mock('../chat/tab-questions.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../chat/tab-questions.js')>()), publishTabQuestions: vi.fn(async () => []) }));
vi.mock('../memory/note.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../memory/note.js')>()), indexProjectNote: vi.fn(async () => ({ sections: 0, lessons: 0 })) }));
const { publishTabQuestions } = await import('../chat/tab-questions.js');
const { indexProjectNote } = await import('../memory/note.js');
const { chatRoutes } = await import('./chat.js');
const { mobileChatRoutes } = await import('./m-chat.js');

function fakeRepos() {
  return {
    chatDecisions: {
      listForUser: vi.fn(async () => ({ items: [], next_cursor: null })),
      deleteForUser: vi.fn(async () => true),
      countForUser: vi.fn(async () => 0),
      replayDataset: vi.fn(async () => ({ decisions: [] as unknown[], older: [] as unknown[], replay: [] as unknown[], scope: [] as unknown[], unembedded: 0 })),
      findManyForUser: vi.fn(async () => [] as unknown[]),
      promoteToUser: vi.fn(async (_ids: string[], _userId: string) => 0),
    },
    memoryStatus: {
      setStatus: vi.fn(async () => 'ok' as string),
      supersedersOf: vi.fn(async () => new Map<string, { ref: string; title: string }>()),
    },
    memoryItems: {
      listNotes: vi.fn(async () => ({ items: [], next_cursor: null })),
      deleteNote: vi.fn(async () => true),
      countNotesSince: vi.fn(async () => 0),
      listLessons: vi.fn(async () => ({ items: [], next_cursor: null })),
      findLessonForOwner: vi.fn(async () => null as unknown),
      setVerified: vi.fn(async () => true),
      clearVerified: vi.fn(async () => true),
      hideSource: vi.fn(async () => true),
      deleteBySource: vi.fn(async () => 0),
      findManyForOwner: vi.fn(async () => [] as unknown[]),
      setNoteScope: vi.fn(async (_id: string, _owner: string, _scope: string) => true),
      setNoteDecision: vi.fn(async (_id: string, _owner: string, _decision: string) => true),
    },
    notes: {
      removeBlock: vi.fn(async () => ({ id: 'n1', project_id: 'p1', content: '', updated_at: '2026-09-27T00:00:00.000Z' }) as unknown),
    },
    projects: {
      findById: vi.fn(async (id: string) => (id === 'p1' ? { id: 'p1', owner_id: 'u1', name: 'Proj', key: 'PJ' } : null) as unknown),
    },
    users: {
      chatSuggestions: vi.fn(async () => true),
      setChatSuggestions: vi.fn(async () => undefined),
      chatAutodecide: vi.fn(async () => false),
      setChatAutodecide: vi.fn(async () => undefined),
      chatCodexReplies: vi.fn(async () => false),
      chatClientContext: vi.fn(async () => true),
      setChatClientContext: vi.fn(async () => undefined),
      chatCrossProjectMemory: vi.fn(async () => true),
      setChatCrossProjectMemory: vi.fn(async () => undefined),
      setChatCodexReplies: vi.fn(async () => undefined),
      chatContextLimit: vi.fn(async (): Promise<number | null> => null),
      setChatContextLimit: vi.fn(async () => undefined),
      chatBlockedModels: vi.fn(async (): Promise<string[]> => []),
      setChatBlockedModels: vi.fn(async () => undefined),
      chatAutoThresholds: vi.fn(async (): Promise<{ high: number | null; low: number | null; calibration: { high: number; low: number; samples: number; computed_at: string } | null }> => ({ high: null, low: null, calibration: null })),
      setChatAutoThresholds: vi.fn(async () => undefined),
    },
    tabQuestions: {
      findByIdForUser: vi.fn(async (_id: string, _userId: string) => undefined as unknown),
      cancelScheduledForUser: vi.fn(async (_userId: string) => [] as { id: string }[]),
      listFocusCountdowns: vi.fn(async (_userId?: string) => [] as { id: string }[]),
    },
    chatAuto: {
      touchFocus: vi.fn(async () => undefined),
      clearFocus: vi.fn(async () => undefined),
      focusedUsers: vi.fn(async () => new Set<string>()),
    },
  };
}

/** What `GET /memory` says about automatic answers for someone with no history and nothing pinned (TER-642). */
const AUTO_DEFAULTS = {
  auto_thresholds: { high: 0.95, low: 0.85, source: 'default', defaults: { high: 0.95, low: 0.85 }, samples: 0, min_samples: 30, calibrated_at: null },
  auto_delay_seconds: 60,
  focus_beat_seconds: 15,
};

/** A `lesson` memory item (chunk 0), as `findLessonForOwner`/`listLessons` return it. */
function lessonItem(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'l1',
    owner_id: 'u1',
    project_id: 'p1',
    project_name: 'Proj',
    kind: 'lesson',
    source_id: 'p1machine:docs/lessons/2026-09-27-x.md',
    chunk_index: 0,
    title: 'P3009: migrate found failed migrations',
    text: 'Causa: ...\nCorreção: ...',
    trust: 'derived',
    content_hash: 'h1',
    source_hash: 'sh1',
    embed_model: null,
    meta: { evidence: 'fixed', card: 'TER-57', pr: 'https://github.com/x/y/pull/169', tags: [], agent: 'claude', tab_id: null, origin: 'file', path: 'docs/lessons/2026-09-27-x.md' },
    verified: false,
    verified_at: null,
    source_at: '2026-09-27T00:00:00.000Z',
    created_at: '2026-09-27T00:00:00.000Z',
    updated_at: '2026-09-27T00:00:00.000Z',
    ...overrides,
  };
}

function build(kind: 'web' | 'mobile', repos: ReturnType<typeof fakeRepos>) {
  const app = Fastify();
  applyErrorHandler(app);
  app.decorateRequest('scope', null);
  app.addHook('preHandler', async (req) => {
    (req as unknown as { scope: unknown }).scope = { user: { id: 'u1' }, viewAs: { kind: 'self' }, ownerId: 'u1', createAs: 'u1' };
  });
  if (kind === 'web') app.register((a) => chatRoutes(a, repos as never, { service: {} as never }), { prefix: '/chat' });
  else app.register((a) => mobileChatRoutes(a, repos as never, { chat: {} as never, agents: {} as never, session: {} as never }), { prefix: '/chat' });
  return app;
}

beforeEach(() => vi.clearAllMocks());

describe.each(['web', 'mobile'] as const)('%s chat memory routes', (kind) => {
  it('GET /memory/report measures only the requester, at the server threshold unless given one', async () => {
    const repos = fakeRepos();
    const row = (id: string, created_at: string) => ({
      id,
      user_id: 'u1',
      project_id: 'p1',
      project_name: 'Proj',
      conversation_id: 'c1',
      tab_question_id: `t-${id}`,
      question_index: 0,
      header: 'H',
      question: 'Fazer merge?',
      options: [{ label: 'Sim', description: '' }, { label: 'Não', description: '' }],
      multi_select: false,
      answer: { labels: ['Sim'] },
      embed_model: 'm#q1',
      suggested_count: 0,
      accepted_count: 0,
      created_at,
    });
    repos.chatDecisions.replayDataset.mockResolvedValueOnce({
      decisions: [row('d1', '2026-09-01T00:00:00.000Z'), row('d2', '2026-09-02T00:00:00.000Z')],
      older: [],
      replay: [{ id: 'd2', neighbour_id: 'd1', similarity: 0.995 }],
      scope: [{ id: 'd2', neighbour_id: 'd1', similarity: 0.995 }],
      unembedded: 3,
    });
    const res = await build(kind, repos).inject({ method: 'GET', url: '/chat/memory/report' });
    expect(res.statusCode).toBe(200);
    expect(repos.chatDecisions.replayDataset).toHaveBeenCalledWith('u1', '#q1', 5, 2000);
    const body = res.json();
    expect(body).toMatchObject({ threshold: config.autoAnswerLow, period: 'month', dataset: { decisions: 2, unembedded: 3 } });
    expect(body.replay).toMatchObject({ total: 2, hit: 1, no_precedent: 1 });
    expect(body.repeats).toMatchObject({ answers: 2, repeated: 1, same_answer: 1, questions: 1 });

    const custom = await build(kind, repos).inject({ method: 'GET', url: '/chat/memory/report?threshold=0.9&period=week' });
    expect(custom.json()).toMatchObject({ threshold: 0.9, period: 'week' });
    expect((await build(kind, repos).inject({ method: 'GET', url: '/chat/memory/report?threshold=2' })).statusCode).toBe(400);
  });

  it('GET /decisions passes the user, q, cursor and the fixed page size, and never leaks embedding', async () => {
    const repos = fakeRepos();
    repos.chatDecisions.listForUser.mockResolvedValueOnce({
      items: [
        {
          id: 'd1',
          user_id: 'u1',
          project_id: 'p1',
          project_name: 'Proj',
          conversation_id: 'c1',
          tab_question_id: 'q1',
          question_index: 0,
          header: 'Header',
          question: 'Question?',
          options: [{ label: 'a', description: 'da' }],
          multi_select: false,
          answer: { labels: ['a'] },
          embed_model: 'm',
          suggested_count: 2,
          accepted_count: 1,
          status: 'current',
          expires_at: null,
          supersedes: null,
          created_at: '2026-09-26T00:00:00.000Z',
        },
      ],
      next_cursor: 'CURSOR',
    });
    const res = await build(kind, repos).inject({ method: 'GET', url: '/chat/decisions?q=abc&cursor=xyz' });
    expect(res.statusCode).toBe(200);
    expect(repos.chatDecisions.listForUser).toHaveBeenCalledWith('u1', { q: 'abc', cursor: 'xyz', limit: 50 });
    const body = res.json();
    expect(body.next_cursor).toBe('CURSOR');
    expect(body.decisions).toHaveLength(1);
    const decision = body.decisions[0];
    expect(decision).toEqual({
      id: 'd1',
      project_id: 'p1',
      project_name: 'Proj',
      header: 'Header',
      question: 'Question?',
      options: [{ label: 'a', description: 'da' }],
      multi_select: false,
      answer: { labels: ['a'] },
      suggested_count: 2,
      accepted_count: 1,
      created_at: '2026-09-26T00:00:00.000Z',
      status: 'current',
      expires_at: null,
      superseded_by: null,
    });
    expect(decision).not.toHaveProperty('embedding');
    expect(decision).not.toHaveProperty('user_id');
    expect(decision).not.toHaveProperty('conversation_id');
    expect(decision).not.toHaveProperty('tab_question_id');
    expect(decision).not.toHaveProperty('question_index');
    expect(decision).not.toHaveProperty('embed_model');
  });

  it('GET /decisions refuses a q over 200 chars', async () => {
    const repos = fakeRepos();
    const res = await build(kind, repos).inject({ method: 'GET', url: `/chat/decisions?q=${'a'.repeat(201)}` });
    expect(res.statusCode).toBe(400);
    expect(repos.chatDecisions.listForUser).not.toHaveBeenCalled();
  });

  it('DELETE /decisions/:id calls deleteForUser and answers 204 whether or not it existed', async () => {
    const repos = fakeRepos();
    repos.chatDecisions.deleteForUser.mockResolvedValueOnce(true);
    const res1 = await build(kind, repos).inject({ method: 'DELETE', url: '/chat/decisions/d1' });
    expect(res1.statusCode).toBe(204);
    expect(repos.chatDecisions.deleteForUser).toHaveBeenCalledWith('d1', 'u1');

    const repos2 = fakeRepos();
    repos2.chatDecisions.deleteForUser.mockResolvedValueOnce(false);
    const res2 = await build(kind, repos2).inject({ method: 'DELETE', url: '/chat/decisions/missing' });
    expect(res2.statusCode).toBe(204);
  });

  it('GET /memory answers the suggestion switch, autodecide, availability, decisions count and notes count (no EMBED_URL in tests)', async () => {
    const repos = fakeRepos();
    repos.users.chatSuggestions.mockResolvedValueOnce(true);
    repos.users.chatAutodecide.mockResolvedValueOnce(true);
    repos.chatDecisions.countForUser.mockResolvedValueOnce(7);
    repos.memoryItems.countNotesSince.mockResolvedValueOnce(2);
    const res = await build(kind, repos).inject({ method: 'GET', url: '/chat/memory' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ enabled: true, autodecide: true, codex_replies: false, client_context: true, cross_project: true, context_limit: null, blocked_models: [], available: false, count: 7, notes: 2, ...AUTO_DEFAULTS });
    expect(repos.memoryItems.countNotesSince).toHaveBeenCalledWith('u1', new Date(0));
  });

  it('PATCH /memory sets the suggestion switch and leaves autodecide alone', async () => {
    const repos = fakeRepos();
    repos.users.chatSuggestions.mockResolvedValueOnce(false);
    repos.chatDecisions.countForUser.mockResolvedValueOnce(3);
    const res = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { enabled: false } });
    expect(res.statusCode).toBe(200);
    expect(repos.users.setChatSuggestions).toHaveBeenCalledWith('u1', false);
    expect(repos.users.setChatAutodecide).not.toHaveBeenCalled();
    expect(res.json()).toEqual({ enabled: false, autodecide: false, codex_replies: false, client_context: true, cross_project: true, context_limit: null, blocked_models: [], available: false, count: 3, notes: 0, ...AUTO_DEFAULTS });
  });

  it('PATCH /memory sets autodecide and leaves the suggestion switch alone', async () => {
    const repos = fakeRepos();
    repos.users.chatAutodecide.mockResolvedValueOnce(true);
    const res = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { autodecide: true } });
    expect(res.statusCode).toBe(200);
    expect(repos.users.setChatAutodecide).toHaveBeenCalledWith('u1', true);
    expect(repos.users.setChatSuggestions).not.toHaveBeenCalled();
    expect(res.json()).toMatchObject({ autodecide: true });
  });

  it('PATCH /memory sets the Codex reply switch and leaves the others alone', async () => {
    const repos = fakeRepos();
    repos.users.chatCodexReplies.mockResolvedValueOnce(true);
    const res = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { codex_replies: true } });
    expect(res.statusCode).toBe(200);
    expect(repos.users.setChatCodexReplies).toHaveBeenCalledWith('u1', true);
    expect(repos.users.setChatSuggestions).not.toHaveBeenCalled();
    expect(repos.users.setChatAutodecide).not.toHaveBeenCalled();
    expect(res.json()).toMatchObject({ codex_replies: true });
  });

  it('PATCH /memory turns "Usar o que já decidi em outros projetos" off and leaves the others alone (TER-1169)', async () => {
    const repos = fakeRepos();
    repos.users.chatCrossProjectMemory.mockResolvedValueOnce(false);
    const res = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { cross_project: false } });
    expect(res.statusCode).toBe(200);
    expect(repos.users.setChatCrossProjectMemory).toHaveBeenCalledWith('u1', false);
    expect(repos.users.setChatClientContext).not.toHaveBeenCalled();
    expect(res.json()).toMatchObject({ cross_project: false });
  });

  it('PATCH /memory sets the context meter limit, clears it with null, and refuses one out of bounds (TER-1038)', async () => {
    const repos = fakeRepos();
    repos.users.chatContextLimit.mockResolvedValueOnce(200_000);
    const res = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { context_limit: 200_000 } });
    expect(res.statusCode).toBe(200);
    expect(repos.users.setChatContextLimit).toHaveBeenCalledWith('u1', 200_000);
    expect(repos.users.setChatCodexReplies).not.toHaveBeenCalled();
    expect(res.json()).toMatchObject({ context_limit: 200_000 });
    const cleared = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { context_limit: null } });
    expect(cleared.statusCode).toBe(200);
    expect(repos.users.setChatContextLimit).toHaveBeenLastCalledWith('u1', null);
    for (const bad of [500, 20_000_000, 150_000.5]) {
      const r = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { context_limit: bad } });
      expect(r.statusCode).toBe(400);
    }
    expect(repos.users.setChatContextLimit).toHaveBeenCalledTimes(2);
  });

  it('PATCH /memory keeps the concierge off the models picked, never off all of them (TER-1145)', async () => {
    const repos = fakeRepos();
    repos.users.chatBlockedModels.mockResolvedValueOnce(['fable']);
    const res = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { blocked_models: ['fable', 'fable'] } });
    expect(res.statusCode).toBe(200);
    expect(repos.users.setChatBlockedModels).toHaveBeenCalledWith('u1', ['fable']);
    expect(res.json()).toMatchObject({ blocked_models: ['fable'] });
    for (const bad of [['fable', 'opus', 'sonnet', 'haiku'], ['gpt-5'], 'fable']) {
      const r = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { blocked_models: bad } });
      expect(r.statusCode).toBe(400);
    }
    expect(repos.users.setChatBlockedModels).toHaveBeenCalledTimes(1);
  });

  describe('automatic-answer thresholds (TER-642)', () => {
    it('GET /memory says where the thresholds in force come from: pinned by hand, calibrated, or the defaults', async () => {
      const repos = fakeRepos();
      const calibration = { high: 0.93, low: 0.8, samples: 42, computed_at: '2026-10-10T00:00:00.000Z' };
      repos.users.chatAutoThresholds.mockResolvedValueOnce({ high: null, low: null, calibration });
      const calibrated = await build(kind, repos).inject({ method: 'GET', url: '/chat/memory' });
      expect(calibrated.json().auto_thresholds).toEqual({ high: 0.93, low: 0.8, source: 'calibrated', defaults: { high: 0.95, low: 0.85 }, samples: 42, min_samples: 30, calibrated_at: '2026-10-10T00:00:00.000Z' });
      repos.users.chatAutoThresholds.mockResolvedValueOnce({ high: 0.99, low: 0.9, calibration });
      const pinned = await build(kind, repos).inject({ method: 'GET', url: '/chat/memory' });
      expect(pinned.json().auto_thresholds).toMatchObject({ high: 0.99, low: 0.9, source: 'manual', samples: 42 });
      // too little history: the calibration is not in force yet
      repos.users.chatAutoThresholds.mockResolvedValueOnce({ high: null, low: null, calibration: { ...calibration, samples: 12 } });
      const young = await build(kind, repos).inject({ method: 'GET', url: '/chat/memory' });
      expect(young.json().auto_thresholds).toMatchObject({ high: 0.95, low: 0.85, source: 'default', samples: 12 });
    });

    it('PATCH /memory pins the thresholds, hands them back with null, and refuses a pair out of order or out of range', async () => {
      const repos = fakeRepos();
      const res = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { auto_thresholds: { high: 0.97, low: 0.9 } } });
      expect(res.statusCode).toBe(200);
      expect(repos.users.setChatAutoThresholds).toHaveBeenCalledWith('u1', { high: 0.97, low: 0.9 });
      expect(repos.users.setChatAutodecide).not.toHaveBeenCalled();
      const back = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { auto_thresholds: null } });
      expect(back.statusCode).toBe(200);
      expect(repos.users.setChatAutoThresholds).toHaveBeenLastCalledWith('u1', null);
      for (const bad of [{ high: 0.8, low: 0.9 }, { high: 1.2, low: 0.9 }, { high: 0.9, low: 0.2 }, { high: 0.9 }]) {
        const r = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { auto_thresholds: bad } });
        expect(r.statusCode).toBe(400);
      }
      expect(repos.users.setChatAutoThresholds).toHaveBeenCalledTimes(2);
    });

    it("POST /focus stores this screen's heartbeat (or takes it out) for the requester only, and syncs their countdowns", async () => {
      const repos = fakeRepos();
      const on = await build(kind, repos).inject({ method: 'POST', url: '/chat/focus', payload: { client_id: 'screen-abcdef', focused: true } });
      expect(on.statusCode).toBe(204);
      expect(repos.chatAuto.touchFocus).toHaveBeenCalledWith('u1', 'screen-abcdef');
      expect(repos.tabQuestions.listFocusCountdowns).toHaveBeenCalledWith('u1');
      const off = await build(kind, repos).inject({ method: 'POST', url: '/chat/focus', payload: { client_id: 'screen-abcdef', focused: false } });
      expect(off.statusCode).toBe(204);
      expect(repos.chatAuto.clearFocus).toHaveBeenCalledWith('u1', 'screen-abcdef');
      for (const bad of [{ client_id: 'x', focused: true }, { client_id: 'has spaces in it', focused: true }, { client_id: 'screen-abcdef' }]) {
        const r = await build(kind, repos).inject({ method: 'POST', url: '/chat/focus', payload: bad });
        expect(r.statusCode).toBe(400);
      }
      expect(repos.chatAuto.touchFocus).toHaveBeenCalledTimes(1);
    });
  });

  it('PATCH /memory with autodecide: false cancels the user\'s running countdowns and republishes those cards', async () => {
    const repos = fakeRepos();
    const cancelled = [{ id: 'q1', user_id: 'u1' }, { id: 'q2', user_id: 'u1' }];
    repos.tabQuestions.cancelScheduledForUser.mockResolvedValueOnce(cancelled);
    const res = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { autodecide: false } });
    expect(res.statusCode).toBe(200);
    expect(repos.users.setChatAutodecide).toHaveBeenCalledWith('u1', false);
    expect(repos.tabQuestions.cancelScheduledForUser).toHaveBeenCalledWith('u1');
    // The switch is stored first, so the repeat path cannot schedule a new one behind the cancel.
    expect(repos.users.setChatAutodecide.mock.invocationCallOrder[0]!).toBeLessThan(repos.tabQuestions.cancelScheduledForUser.mock.invocationCallOrder[0]!);
    expect(publishTabQuestions).toHaveBeenCalledWith(repos, 'tab_question', cancelled, { update: true });
  });

  it('PATCH /memory with autodecide: true (or only enabled) cancels nothing', async () => {
    const repos = fakeRepos();
    await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { autodecide: true } });
    await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { enabled: false } });
    expect(repos.tabQuestions.cancelScheduledForUser).not.toHaveBeenCalled();
    expect(publishTabQuestions).not.toHaveBeenCalled();
  });

  it('PATCH /memory with autodecide: false and nothing counting down publishes nothing', async () => {
    const repos = fakeRepos();
    await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { autodecide: false } });
    expect(repos.tabQuestions.cancelScheduledForUser).toHaveBeenCalledWith('u1');
    expect(publishTabQuestions).not.toHaveBeenCalled();
  });

  it('PATCH /memory refuses an empty body (neither key)', async () => {
    const repos = fakeRepos();
    const res = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: {} });
    expect(res.statusCode).toBe(400);
    expect(repos.users.setChatSuggestions).not.toHaveBeenCalled();
    expect(repos.users.setChatAutodecide).not.toHaveBeenCalled();
  });

  it('GET and PATCH /memory answer available: true when embeddings are configured', async () => {
    const saved = config.embeddings;
    config.embeddings = { url: 'http://embed:8000', secret: 's' };
    try {
      const repos = fakeRepos();
      const app = build(kind, repos);
      const got = await app.inject({ method: 'GET', url: '/chat/memory' });
      expect(got.json()).toMatchObject({ available: true });
      const patched = await app.inject({ method: 'PATCH', url: '/chat/memory', payload: { enabled: true } });
      expect(patched.statusCode).toBe(200);
      expect(patched.json()).toMatchObject({ available: true });
    } finally {
      config.embeddings = saved;
    }
  });

  it('PATCH /memory refuses a non-boolean enabled', async () => {
    const repos = fakeRepos();
    const res = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/memory', payload: { enabled: 'no' } });
    expect(res.statusCode).toBe(400);
    expect(repos.users.setChatSuggestions).not.toHaveBeenCalled();
  });

  it('GET /notes passes the user and cursor, maps question/decision/reason from the stored text', async () => {
    const repos = fakeRepos();
    repos.memoryItems.listNotes.mockResolvedValueOnce({
      items: [
        {
          id: 'n1',
          owner_id: 'u1',
          project_id: 'p1',
          project_name: 'Proj',
          kind: 'note',
          source_id: 'n1',
          chunk_index: 0,
          title: 'Qual gerenciador de pacotes devo usar?',
          text: 'Decisão: npm\nMotivo: é o padrão do Node\nFontes: spec.md',
          trust: 'derived',
          content_hash: 'h',
          source_hash: null,
          embed_model: null,
          status: 'superseded',
          expires_at: null,
          supersedes: null,
          source_at: '2026-09-26T00:00:00.000Z',
          created_at: '2026-09-26T00:00:00.000Z',
          updated_at: '2026-09-26T00:00:00.000Z',
        },
      ],
      next_cursor: 'CURSOR',
    });
    repos.memoryStatus.supersedersOf.mockResolvedValueOnce(new Map([['note:n1', { ref: 'decision:d9', title: 'Qual gerenciador?' }]]));
    const res = await build(kind, repos).inject({ method: 'GET', url: '/chat/notes?cursor=xyz' });
    expect(res.statusCode).toBe(200);
    expect(repos.memoryItems.listNotes).toHaveBeenCalledWith('u1', { cursor: 'xyz', limit: 50 });
    expect(repos.memoryStatus.supersedersOf).toHaveBeenCalledWith('u1', ['note:n1']);
    expect(res.json()).toEqual({
      notes: [
        {
          id: 'n1',
          project_id: 'p1',
          project_name: 'Proj',
          question: 'Qual gerenciador de pacotes devo usar?',
          decision: 'npm',
          reason: 'é o padrão do Node',
          created_at: '2026-09-26T00:00:00.000Z',
          status: 'superseded',
          expires_at: null,
          superseded_by: { ref: 'decision:d9', title: 'Qual gerenciador?' },
        },
      ],
      next_cursor: 'CURSOR',
    });
  });

  it('GET /notes answers empty decision/reason for a note missing those lines, never throwing', async () => {
    const repos = fakeRepos();
    repos.memoryItems.listNotes.mockResolvedValueOnce({
      items: [
        {
          id: 'n1',
          owner_id: 'u1',
          project_id: null,
          project_name: null,
          kind: 'note',
          source_id: 'n1',
          chunk_index: 0,
          title: 'Q',
          text: 'nada aqui',
          trust: 'derived',
          content_hash: 'h',
          source_hash: null,
          embed_model: null,
          status: 'current',
          expires_at: null,
          supersedes: null,
          source_at: '2026-09-26T00:00:00.000Z',
          created_at: '2026-09-26T00:00:00.000Z',
          updated_at: '2026-09-26T00:00:00.000Z',
        },
      ],
      next_cursor: null,
    });
    const res = await build(kind, repos).inject({ method: 'GET', url: '/chat/notes' });
    expect(res.statusCode).toBe(200);
    expect(res.json().notes[0]).toEqual({
      id: 'n1',
      project_id: null,
      project_name: null,
      question: 'Q',
      decision: '',
      reason: '',
      created_at: '2026-09-26T00:00:00.000Z',
      status: 'current',
      expires_at: null,
      superseded_by: null,
    });
  });

  const noteRow = (over: Record<string, unknown> = {}) => ({
    id: 'n1', owner_id: 'u1', project_id: 'p1', project_name: 'Proj', kind: 'note', source_id: 'n1', chunk_index: 0, title: 'Qual o formato do PR?',
    text: 'Decisão: em inglês\nMotivo: padrão\nFontes: ', trust: 'person', scope: 'project', status: 'current', expires_at: null, supersedes: null,
    created_at: '2026-12-01T00:00:00.000Z', ...over,
  });

  it('GET /notes?scope=user lists only the owner profile, each note with its scope (TER-1319)', async () => {
    const repos = fakeRepos();
    repos.memoryItems.listNotes.mockResolvedValueOnce({ items: [noteRow({ scope: 'user' })] as never, next_cursor: null });
    const res = await build(kind, repos).inject({ method: 'GET', url: '/chat/notes?scope=user' });
    expect(res.statusCode).toBe(200);
    expect(repos.memoryItems.listNotes).toHaveBeenCalledWith('u1', { cursor: undefined, limit: 50, scope: 'user' });
    expect(res.json().notes[0]).toMatchObject({ id: 'n1', scope: 'user', decision: 'em inglês' });
    expect((await build(kind, repos).inject({ method: 'GET', url: '/chat/notes?scope=project' })).statusCode).toBe(400);
  });

  it('PATCH /notes/:id moves a note to every project and rewrites its decision (TER-1319)', async () => {
    const repos = fakeRepos();
    repos.memoryItems.findManyForOwner.mockResolvedValueOnce([noteRow()]).mockResolvedValueOnce([noteRow({ scope: 'user', text: 'Decisão: em português\nMotivo: padrão' })]);
    const res = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/notes/n1', payload: { scope: 'user', decision: 'em português' } });
    expect(res.statusCode).toBe(200);
    expect(repos.memoryItems.setNoteScope).toHaveBeenCalledWith('n1', 'u1', 'user');
    expect(repos.memoryItems.setNoteDecision).toHaveBeenCalledWith('n1', 'u1', 'em português');
    expect(noteStatusResponse.parse(res.json()).note).toMatchObject({ id: 'n1', scope: 'user', decision: 'em português' });
  });

  it("PATCH /notes/:id: another owner's note is a 404, a scope the note cannot take a 409, an empty body a 400", async () => {
    const repos = fakeRepos();
    expect((await build(kind, repos).inject({ method: 'PATCH', url: '/chat/notes/other', payload: { scope: 'user' } })).statusCode).toBe(404);
    repos.memoryItems.findManyForOwner.mockResolvedValueOnce([noteRow({ project_id: null, scope: 'user' })]);
    repos.memoryItems.setNoteScope.mockResolvedValueOnce(false);
    const refused = await build(kind, repos).inject({ method: 'PATCH', url: '/chat/notes/n1', payload: { scope: 'project' } });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('NOTE_SCOPE_REFUSED');
    expect((await build(kind, repos).inject({ method: 'PATCH', url: '/chat/notes/n1', payload: {} })).statusCode).toBe(400);
    expect(repos.memoryItems.setNoteDecision).not.toHaveBeenCalled();
  });

  it('POST /tab-questions/:id/everywhere promotes the other project\'s precedents the person kept (TER-1319)', async () => {
    const repos = fakeRepos();
    const source = { question: 'Q', project_name: 'EI', answered_at: '2026-12-01T00:00:00.000Z' };
    repos.tabQuestions.findByIdForUser.mockResolvedValueOnce({
      id: 'q1', kind: 'choice', user_id: 'u1', answer: { answers: [{ selected: [1] }, { selected: [0] }, { selected: [0] }] },
      suggestion: {
        items: [
          { question_index: 0, decision_id: '', similarity: 0.9, selected: [1], sources: ['note:n-ei'], source, other_project: true },
          { question_index: 1, decision_id: 'd-ei', similarity: 0.9, selected: [1], source, other_project: true },
          { question_index: 2, decision_id: 'd-own', similarity: 0.9, selected: [0], source },
        ],
      },
    });
    repos.chatDecisions.promoteToUser.mockResolvedValueOnce(0);
    const res = await build(kind, repos).inject({ method: 'POST', url: '/chat/tab-questions/q1/everywhere' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ promoted: 1 });
    expect(repos.tabQuestions.findByIdForUser).toHaveBeenCalledWith('q1', 'u1');
    // question 1 was answered otherwise and question 2's precedent already holds here: only the note moves
    expect(repos.chatDecisions.promoteToUser).toHaveBeenCalledWith([], 'u1');
    expect(repos.memoryItems.setNoteScope).toHaveBeenCalledTimes(1);
    expect(repos.memoryItems.setNoteScope).toHaveBeenCalledWith('n-ei', 'u1', 'user');
  });

  it("POST /tab-questions/:id/everywhere is a 404 for another user's card or a permission card", async () => {
    const repos = fakeRepos();
    expect((await build(kind, repos).inject({ method: 'POST', url: '/chat/tab-questions/q1/everywhere' })).statusCode).toBe(404);
    repos.tabQuestions.findByIdForUser.mockResolvedValueOnce({ id: 'q1', kind: 'permission', answer: null, suggestion: null });
    expect((await build(kind, repos).inject({ method: 'POST', url: '/chat/tab-questions/q1/everywhere' })).statusCode).toBe(404);
    expect(repos.memoryItems.setNoteScope).not.toHaveBeenCalled();
  });

  const decisionRow = (over: Record<string, unknown> = {}) => ({
    id: 'd1', user_id: 'u1', project_id: 'p1', project_name: 'Proj', conversation_id: null, tab_question_id: null, question_index: 0,
    header: 'H', question: 'Q?', options: [{ label: 'a', description: '' }], multi_select: false, answer: { labels: ['a'] },
    embed_model: null, suggested_count: 0, accepted_count: 0, auto_count: 0, status: 'current', expires_at: null, supersedes: null,
    created_at: '2026-09-26T00:00:00.000Z', ...over,
  });

  it('PUT /decisions/:id/status marks the requester\'s decision and answers it as the list shows it (TER-1013)', async () => {
    const repos = fakeRepos();
    repos.chatDecisions.findManyForUser.mockResolvedValueOnce([decisionRow({ status: 'wrong' })]);
    const res = await build(kind, repos).inject({ method: 'PUT', url: '/chat/decisions/d1/status', payload: { status: 'wrong' } });
    expect(res.statusCode).toBe(200);
    expect(repos.memoryStatus.setStatus).toHaveBeenCalledWith('u1', { kind: 'decision', id: 'd1' }, 'wrong', undefined);
    expect(repos.chatDecisions.findManyForUser).toHaveBeenCalledWith(['d1'], 'u1');
    expect(decisionStatusResponse.parse(res.json()).decision).toMatchObject({ id: 'd1', status: 'wrong', superseded_by: null });
  });

  it('PUT /notes/:id/status superseded passes the replacement and shows it', async () => {
    const repos = fakeRepos();
    repos.memoryStatus.supersedersOf.mockResolvedValueOnce(new Map([['note:n1', { ref: 'decision:d2', title: 'Nova?' }]]));
    repos.memoryItems.findManyForOwner.mockResolvedValueOnce([
      { id: 'n1', owner_id: 'u1', project_id: null, project_name: null, kind: 'note', source_id: 'n1', chunk_index: 0, title: 'T', text: 'Decisão: x', trust: 'derived', status: 'superseded', expires_at: null, supersedes: null, created_at: '2026-09-26T00:00:00.000Z' },
    ]);
    const res = await build(kind, repos).inject({ method: 'PUT', url: '/chat/notes/n1/status', payload: { status: 'superseded', superseded_by: 'decision:d2' } });
    expect(res.statusCode).toBe(200);
    expect(repos.memoryStatus.setStatus).toHaveBeenCalledWith('u1', { kind: 'note', id: 'n1' }, 'superseded', { kind: 'decision', id: 'd2' });
    expect(noteStatusResponse.parse(res.json()).note).toMatchObject({ id: 'n1', status: 'superseded', superseded_by: { ref: 'decision:d2', title: 'Nova?' } });
  });

  it('PUT .../status refuses superseded without a replacement, a bad ref, and an unknown status', async () => {
    const repos = fakeRepos();
    const app = build(kind, repos);
    for (const payload of [{ status: 'superseded' }, { status: 'superseded', superseded_by: 'task:x' }, { status: 'gone' }]) {
      expect((await app.inject({ method: 'PUT', url: '/chat/decisions/d1/status', payload })).statusCode).toBe(400);
    }
    expect(repos.memoryStatus.setStatus).not.toHaveBeenCalled();
  });

  it('PUT .../status answers 404 for someone else\'s item and maps the replacement refusals', async () => {
    const repos = fakeRepos();
    const app = build(kind, repos);
    repos.memoryStatus.setStatus.mockResolvedValueOnce('not_found');
    expect((await app.inject({ method: 'PUT', url: '/chat/decisions/d1/status', payload: { status: 'outdated' } })).statusCode).toBe(404);
    repos.memoryStatus.setStatus.mockResolvedValueOnce('self');
    expect((await app.inject({ method: 'PUT', url: '/chat/decisions/d1/status', payload: { status: 'superseded', superseded_by: 'decision:d1' } })).statusCode).toBe(400);
    repos.memoryStatus.setStatus.mockResolvedValueOnce('replacement_taken');
    const taken = await app.inject({ method: 'PUT', url: '/chat/decisions/d1/status', payload: { status: 'superseded', superseded_by: 'note:n2' } });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().code).toBe('REPLACEMENT_TAKEN');
  });

  it('GET /memory/replacements offers current items only, never the one being marked', async () => {
    const repos = fakeRepos();
    repos.chatDecisions.listForUser.mockResolvedValueOnce({
      items: [decisionRow({ id: 'd1' }), decisionRow({ id: 'd2', status: 'wrong' }), decisionRow({ id: 'd3', created_at: '2026-09-28T00:00:00.000Z' })],
      next_cursor: null,
    });
    repos.memoryItems.listNotes.mockResolvedValueOnce({
      items: [{ id: 'n1', project_id: null, project_name: null, kind: 'note', title: 'Nota', text: 'Decisão: y', status: 'current', created_at: '2026-09-27T00:00:00.000Z' }],
      next_cursor: null,
    });
    const res = await build(kind, repos).inject({ method: 'GET', url: '/chat/memory/replacements?q=abc&exclude=decision:d1' });
    expect(res.statusCode).toBe(200);
    expect(repos.chatDecisions.listForUser).toHaveBeenCalledWith('u1', expect.objectContaining({ q: 'abc' }));
    const body = memoryReplacementsResponse.parse(res.json());
    expect(body.items.map((i) => i.ref)).toEqual(['decision:d3', 'note:n1']);
    expect(body.items[1]).toMatchObject({ kind: 'note', title: 'Nota', detail: 'y' });
  });

  it('DELETE /notes/:id calls deleteNote scoped to this user and answers 204 whether or not it existed (another user\'s note, or a non-note item, survive)', async () => {
    const repos = fakeRepos();
    repos.memoryItems.deleteNote.mockResolvedValueOnce(true);
    const res1 = await build(kind, repos).inject({ method: 'DELETE', url: '/chat/notes/n1' });
    expect(res1.statusCode).toBe(204);
    expect(repos.memoryItems.deleteNote).toHaveBeenCalledWith('n1', 'u1');

    const repos2 = fakeRepos();
    repos2.memoryItems.deleteNote.mockResolvedValueOnce(false);
    const res2 = await build(kind, repos2).inject({ method: 'DELETE', url: '/chat/notes/other' });
    expect(res2.statusCode).toBe(204);
  });

  it('GET /lessons passes the user, q, cursor and the fixed page size, and maps a file lesson (spec §6/§8)', async () => {
    const repos = fakeRepos();
    repos.memoryItems.listLessons.mockResolvedValueOnce({ items: [lessonItem()], next_cursor: 'CURSOR' });
    const res = await build(kind, repos).inject({ method: 'GET', url: '/chat/lessons?q=migrate&cursor=xyz' });
    expect(res.statusCode).toBe(200);
    expect(repos.memoryItems.listLessons).toHaveBeenCalledWith('u1', { q: 'migrate', projectId: undefined, cursor: 'xyz', limit: 50 });
    expect(res.json()).toEqual({
      lessons: [
        {
          id: 'l1',
          project: { id: 'p1', name: 'Proj' },
          title: 'P3009: migrate found failed migrations',
          excerpt: 'Causa: ...\nCorreção: ...',
          origin: 'file',
          path: 'docs/lessons/2026-09-27-x.md',
          ai_memory: null,
          tab_id: null,
          card: 'TER-57',
          pr: 'https://github.com/x/y/pull/169',
          evidence: 'fixed',
          verified: false,
          verified_at: null,
          created_at: '2026-09-27T00:00:00.000Z',
        },
      ],
      next_cursor: 'CURSOR',
    });
    // What the phone parses (`@termhub/mobile-api`).
    if (kind === 'mobile') {
      const parsed = lessonListSchema.safeParse(res.json());
      expect(parsed.success, JSON.stringify(!parsed.success && parsed.error.issues)).toBe(true);
    }
  });

  it('GET /lessons defaults evidence to observed and path/tab_id/card/pr to null when meta is missing', async () => {
    const repos = fakeRepos();
    repos.memoryItems.listLessons.mockResolvedValueOnce({ items: [lessonItem({ meta: null, project_id: null, project_name: null })], next_cursor: null });
    const res = await build(kind, repos).inject({ method: 'GET', url: '/chat/lessons' });
    expect(res.statusCode).toBe(200);
    const lesson = res.json().lessons[0];
    expect(lesson.project).toBeNull();
    expect(lesson.evidence).toBe('observed');
    expect(lesson.path).toBeNull();
    expect(lesson.tab_id).toBeNull();
    expect(lesson.card).toBeNull();
    expect(lesson.pr).toBeNull();
  });

  it('GET /lessons?project_id checks ownership through scoped(...).project, and passes it through', async () => {
    const repos = fakeRepos();
    const res = await build(kind, repos).inject({ method: 'GET', url: '/chat/lessons?project_id=p1' });
    expect(res.statusCode).toBe(200);
    expect(repos.projects.findById).toHaveBeenCalledWith('p1');
    expect(repos.memoryItems.listLessons).toHaveBeenCalledWith('u1', { q: undefined, projectId: 'p1', cursor: undefined, limit: 50 });
  });

  it('GET /lessons?project_id of another owner is a 404, never an empty list silently', async () => {
    const repos = fakeRepos();
    const res = await build(kind, repos).inject({ method: 'GET', url: '/chat/lessons?project_id=other' });
    expect(res.statusCode).toBe(404);
    expect(repos.memoryItems.listLessons).not.toHaveBeenCalled();
  });

  it('POST /lessons/:id/verify verifies this user\'s own lesson and returns it verified', async () => {
    const repos = fakeRepos();
    repos.memoryItems.findLessonForOwner.mockResolvedValueOnce(lessonItem());
    repos.memoryItems.findLessonForOwner.mockResolvedValueOnce(lessonItem({ verified: true, verified_at: '2026-09-27T01:00:00.000Z' }));
    const res = await build(kind, repos).inject({ method: 'POST', url: '/chat/lessons/l1/verify' });
    expect(res.statusCode).toBe(200);
    expect(repos.memoryItems.setVerified).toHaveBeenCalledWith('l1', 'u1', 'u1');
    expect(res.json()).toMatchObject({ verified: true, verified_at: '2026-09-27T01:00:00.000Z' });
    // What the phone parses (`@termhub/mobile-api`).
    if (kind === 'mobile') {
      const parsed = lessonItemSchema.safeParse(res.json());
      expect(parsed.success, JSON.stringify(!parsed.success && parsed.error.issues)).toBe(true);
    }
  });

  it('POST /lessons/:id/verify on someone else\'s id (or a non-lesson) is a 404, never a 403', async () => {
    const repos = fakeRepos();
    repos.memoryItems.findLessonForOwner.mockResolvedValueOnce(null);
    const res = await build(kind, repos).inject({ method: 'POST', url: '/chat/lessons/other/verify' });
    expect(res.statusCode).toBe(404);
    expect(repos.memoryItems.setVerified).not.toHaveBeenCalled();
  });

  it('DELETE /lessons/:id/verify unverifies this user\'s own lesson and returns it unverified', async () => {
    const repos = fakeRepos();
    repos.memoryItems.findLessonForOwner.mockResolvedValueOnce(lessonItem({ verified: true, verified_at: '2026-09-27T01:00:00.000Z' }));
    repos.memoryItems.findLessonForOwner.mockResolvedValueOnce(lessonItem());
    const res = await build(kind, repos).inject({ method: 'DELETE', url: '/chat/lessons/l1/verify' });
    expect(res.statusCode).toBe(200);
    expect(repos.memoryItems.clearVerified).toHaveBeenCalledWith('l1', 'u1');
    expect(res.json()).toMatchObject({ verified: false, verified_at: null });
    // What the phone parses (`@termhub/mobile-api`).
    if (kind === 'mobile') {
      const parsed = lessonItemSchema.safeParse(res.json());
      expect(parsed.success, JSON.stringify(!parsed.success && parsed.error.issues)).toBe(true);
    }
  });

  it('DELETE /lessons/:id/verify on someone else\'s id (or a non-lesson) is a 404, never a 403', async () => {
    const repos = fakeRepos();
    repos.memoryItems.findLessonForOwner.mockResolvedValueOnce(null);
    const res = await build(kind, repos).inject({ method: 'DELETE', url: '/chat/lessons/other/verify' });
    expect(res.statusCode).toBe(404);
    expect(repos.memoryItems.clearVerified).not.toHaveBeenCalled();
  });

  it('DELETE /lessons/:id on a note lesson removes the block, deletes the items and re-indexes the note', async () => {
    const repos = fakeRepos();
    const item = lessonItem({ source_id: 'note:p1:l2', meta: { evidence: 'observed', card: null, pr: null, tags: [], agent: null, tab_id: 't1', origin: 'note', path: null } });
    repos.memoryItems.findLessonForOwner.mockResolvedValueOnce(item);
    const res = await build(kind, repos).inject({ method: 'DELETE', url: '/chat/lessons/l1' });
    expect(res.statusCode).toBe(200);
    expect(repos.notes.removeBlock).toHaveBeenCalledWith('p1', 'l2');
    expect(repos.memoryItems.deleteBySource).toHaveBeenCalledWith('lesson', ['note:p1:l2']);
    expect(repos.memoryItems.hideSource).not.toHaveBeenCalled();
    expect(res.json()).toEqual({ ok: true });
    await vi.waitFor(() => expect(indexProjectNote).toHaveBeenCalledWith(repos, 'p1', expect.anything()));
    // What the phone parses (`@termhub/mobile-api`).
    if (kind === 'mobile') {
      const parsed = lessonForgetSchema.safeParse(res.json());
      expect(parsed.success, JSON.stringify(!parsed.success && parsed.error.issues)).toBe(true);
    }
  });

  it('DELETE /lessons/:id on a note lesson whose block is already gone from the note still deletes the items and succeeds', async () => {
    const repos = fakeRepos();
    repos.notes.removeBlock.mockResolvedValueOnce(null);
    const item = lessonItem({ source_id: 'note:p1:l2', meta: { evidence: 'observed', card: null, pr: null, tags: [], agent: null, tab_id: 't1', origin: 'note', path: null } });
    repos.memoryItems.findLessonForOwner.mockResolvedValueOnce(item);
    const res = await build(kind, repos).inject({ method: 'DELETE', url: '/chat/lessons/l1' });
    expect(res.statusCode).toBe(200);
    expect(repos.memoryItems.deleteBySource).toHaveBeenCalledWith('lesson', ['note:p1:l2']);
    expect(res.json()).toEqual({ ok: true });
  });

  it('DELETE /lessons/:id on a file lesson hides it and warns the file stays in the repository', async () => {
    const repos = fakeRepos();
    repos.memoryItems.findLessonForOwner.mockResolvedValueOnce(lessonItem());
    const res = await build(kind, repos).inject({ method: 'DELETE', url: '/chat/lessons/l1' });
    expect(res.statusCode).toBe(200);
    expect(repos.memoryItems.hideSource).toHaveBeenCalledWith('l1', 'u1');
    expect(repos.notes.removeBlock).not.toHaveBeenCalled();
    expect(repos.memoryItems.deleteBySource).not.toHaveBeenCalled();
    expect(res.json()).toEqual({ ok: true, note: 'O arquivo continua no repositório; apague-o por um PR para sumir de vez' });
    // What the phone parses (`@termhub/mobile-api`).
    if (kind === 'mobile') {
      const parsed = lessonForgetSchema.safeParse(res.json());
      expect(parsed.success, JSON.stringify(!parsed.success && parsed.error.issues)).toBe(true);
    }
  });

  it('GET /lessons shows an ai-memory lesson (TER-1021) as file to older apps, with its machine and kind in ai_memory', async () => {
    const repos = fakeRepos();
    const meta = { evidence: 'observed', card: null, pr: null, tags: ['rule'], agent: null, tab_id: null, origin: 'ai-memory', path: 'termhub/_rules/a.md', machine_id: 'm1', machine_name: 'hulk', ai_memory_kind: 'rule' };
    repos.memoryItems.listLessons.mockResolvedValueOnce({ items: [lessonItem({ meta, source_id: 'L1:ai-memory/termhub/_rules/a.md' })], next_cursor: null });
    const res = await build(kind, repos).inject({ method: 'GET', url: '/chat/lessons' });
    expect(res.json().lessons[0]).toMatchObject({ origin: 'file', path: 'termhub/_rules/a.md', ai_memory: { machine_name: 'hulk', kind: 'rule' }, verified: false });
    if (kind === 'mobile') {
      const parsed = lessonListSchema.safeParse(res.json());
      expect(parsed.success, JSON.stringify(!parsed.success && parsed.error.issues)).toBe(true);
    }
  });

  it('DELETE /lessons/:id on an ai-memory lesson hides it and says the page stays on the machine', async () => {
    const repos = fakeRepos();
    repos.memoryItems.findLessonForOwner.mockResolvedValueOnce(lessonItem({ meta: { evidence: 'observed', card: null, pr: null, tags: [], agent: null, tab_id: null, origin: 'ai-memory', path: 'p/gotchas/a.md' } }));
    const res = await build(kind, repos).inject({ method: 'DELETE', url: '/chat/lessons/l1' });
    expect(res.statusCode).toBe(200);
    expect(repos.memoryItems.hideSource).toHaveBeenCalledWith('l1', 'u1');
    expect(repos.memoryItems.deleteBySource).not.toHaveBeenCalled();
    expect(res.json()).toEqual({ ok: true, note: 'A página continua no ai-memory da máquina; se ela mudar, volta como lição não verificada' });
  });

  it('DELETE /lessons/:id on someone else\'s id (or a non-lesson) is a 404, never a 403', async () => {
    const repos = fakeRepos();
    repos.memoryItems.findLessonForOwner.mockResolvedValueOnce(null);
    const res = await build(kind, repos).inject({ method: 'DELETE', url: '/chat/lessons/other' });
    expect(res.statusCode).toBe(404);
    expect(repos.memoryItems.hideSource).not.toHaveBeenCalled();
    expect(repos.notes.removeBlock).not.toHaveBeenCalled();
  });
});

describe.each(['web', 'mobile'] as const)('%s current rules routes (TER-1010)', (kind) => {
  /** The 4-project case: the same permission noted in 4 projects, and the rules repository kept in memory. */
  function rulesRepos() {
    const repos = fakeRepos();
    let rows: Record<string, unknown>[] = [];
    const memoryRules = {
      listForOwner: vi.fn(async () => rows),
      // The same note in a fifth project was marked wrong (TER-1013): it is not a source.
      listSources: vi.fn(async () =>
        ['p1', 'p2', 'p3', 'p4', 'p5'].map((p, i) => ({ ref: `note:n${i}`, project_id: p, project_name: p, title: 'Testes?', text: 'Decisão: Pode rodar os testes de banco sem perguntar\nMotivo: x\nFontes: ', answer: null, current: p !== 'p5', created_at: `2026-10-0${i + 1}T00:00:00.000Z` })),
      ),
      similarPairs: vi.fn(async () => []),
      syncProposals: vi.fn(async (_owner: string, candidates: { kind: string; project_id: string | null; text: string; policy: unknown; source_refs: string[]; fingerprint: string }[]) => {
        rows = candidates.map((c, i) => ({ id: `r${i}`, owner_id: 'u1', project_name: null, status: 'proposed', note_id: null, decided_at: null, decided_by: null, created_at: '2026-10-07T00:00:00.000Z', ...c }));
      }),
      findForOwner: vi.fn(async (id: string) => rows.find((r) => r.id === id) ?? null),
      decide: vi.fn(async (id: string, _o: string, from: string[], to: string) => {
        const row = rows.find((r) => r.id === id);
        if (!row || !from.includes(row.status as string)) return null;
        row.status = to;
        row.decided_at = '2026-10-07T01:00:00.000Z';
        return row;
      }),
    };
    const projectSetup = { get: vi.fn(async () => ({ data: { automation: { autonomy: 'pr', max_parallel: 1 } } })) };
    projectsOwned(repos);
    return { repos: { ...repos, memoryRules, projectSetup }, memoryRules };
  }
  const projectsOwned = (repos: ReturnType<typeof fakeRepos>) => repos.projects.findById.mockImplementation(async (id: string) => ({ id, owner_id: 'u1', name: id, key: 'K' }));

  it('GET /rules consolidates the same permission in 4 projects into one user-level proposal', async () => {
    const { repos } = rulesRepos();
    const res = await build(kind, repos as never).inject({ method: 'GET', url: '/chat/rules' });
    expect(res.statusCode).toBe(200);
    const body = memoryRulesResponse.parse(res.json());
    expect(body.rules).toEqual([]);
    expect(body.proposals).toHaveLength(1);
    expect(body.proposals[0]).toMatchObject({ kind: 'rule', project: null, text: 'Pode rodar os testes de banco sem perguntar' });
    expect(body.proposals[0]!.sources.map((s) => s.ref)).toEqual(['note:n0', 'note:n1', 'note:n2', 'note:n3']);
  });

  it('POST /rules/:id/reject stores the rejection; a second decision is a 409', async () => {
    const { repos, memoryRules } = rulesRepos();
    const app = build(kind, repos as never);
    await app.inject({ method: 'GET', url: '/chat/rules' });
    const res = await app.inject({ method: 'POST', url: '/chat/rules/r0/reject', payload: {} });
    expect(res.statusCode).toBe(200);
    expect(memoryRuleDecisionResponse.parse(res.json()).rule.status).toBe('rejected');
    expect(memoryRules.decide).toHaveBeenCalledWith('r0', 'u1', ['proposed'], 'rejected', 'u1');
    const again = await app.inject({ method: 'POST', url: '/chat/rules/r0/approve', payload: {} });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('RULE_DECIDED');
  });

  it('POST /rules/:id/approve validates the body, and 404s an unknown id', async () => {
    const { repos } = rulesRepos();
    const app = build(kind, repos as never);
    expect((await app.inject({ method: 'POST', url: '/chat/rules/r0/approve', payload: { text: 'x'.repeat(1001) } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/chat/rules/nope/approve', payload: {} })).statusCode).toBe(404);
  });
});
