import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import type { TabQuestion } from '../db/repositories/tab-questions.js';
import { STATE_TEXT_MAX } from '../monitor/state.js';
import { chatBus, type ChatEvent } from './bus.js';
import * as tabSuggestions from './tab-suggestions.js';

const { openCodexReply } = tabSuggestions;

const CONTEXT = 'Criei o notes.txt.\n\nQuer que eu faça o commit?';
const tab = { id: 't1', project_id: 'p1', machine_id: 'm1', name: 'api', kind: 'terminal', tmux_session: 'th-t1', state: 'waiting_input', state_tool: 'codex', state_text: CONTEXT };
const opened = (over: Partial<TabQuestion> = {}): TabQuestion => ({
  id: 's1', tab_id: 't1', project_id: 'p1', conversation_id: 'c1', user_id: 'u1', kind: 'suggestion', payload: { text: '', context: CONTEXT, agent: 'codex' }, tool_use_id: null,
  status: 'open', answer: null, error_code: null, answered_by: null, answered_at: null, closed_at: null, injected_at: null, created_at: '2026-09-25T12:00:00.000Z', suggestion: null, ...over,
});

function fakeRepos(opts: { tab?: object | undefined; conversation?: object | null; codexReplies?: boolean } = {}) {
  const t = 'tab' in opts ? opts.tab : tab;
  const conversation = opts.conversation === undefined ? { id: 'c1', user_id: 'u1' } : (opts.conversation ?? undefined);
  return {
    tabs: { findById: vi.fn(async () => t), findByIdsForOwner: vi.fn(async () => [tab]) },
    projects: { findById: vi.fn(async () => ({ id: 'p1', owner_id: 'u1' })) },
    chat: { findLatestActiveForProject: vi.fn(async () => conversation) },
    tabQuestions: { open: vi.fn(async () => ({ question: opened(), closed: [] as TabQuestion[] })) },
    users: { chatCodexReplies: vi.fn(async () => opts.codexReplies ?? true) },
  };
}
const asRepos = (r: ReturnType<typeof fakeRepos>) => r as unknown as Repositories;
const log = () => ({ info: vi.fn(), warn: vi.fn() });

let events: ChatEvent[];
let unsubscribe: () => void;
beforeEach(() => {
  events = [];
  unsubscribe = chatBus.subscribe((e) => events.push(e));
});
afterEach(() => {
  unsubscribe();
  vi.restoreAllMocks();
});

describe("Claude Code's next-prompt suggestion (TER-1222)", () => {
  it('is no longer read nor scheduled: only the Codex reply card opens from here', () => {
    expect(Object.keys(tabSuggestions).sort()).toEqual(['SUGGESTION_CAPTURE_LINES', 'openCodexReply', 'tailOf']);
  });
});

describe('openCodexReply', () => {
  const codexTab = { ...tab, state_tool: 'codex' };
  const ask = 'Criei o notes.txt.\n\nQuer que eu faça o commit?';

  it('opens a suggestion row with an empty text, the cleaned context and agent codex, and publishes it', async () => {
    const r = fakeRepos({ tab: codexTab });
    const l = log();
    await openCodexReply(asRepos(r), l, 't1', ask);
    expect(r.tabQuestions.open).toHaveBeenCalledWith({ tab_id: 't1', project_id: 'p1', conversation_id: 'c1', kind: 'suggestion', payload: { text: '', context: ask, agent: 'codex' }, tool_use_id: null, agent_id: null });
    expect(events).toEqual([expect.objectContaining({ type: 'tab_suggestion', conversation_id: 'c1' })]);
    expect(l.info).toHaveBeenCalledWith(expect.objectContaining({ tabId: 't1', kind: 'suggestion' }), 'codex reply card opened');
    expect(JSON.stringify(l.info.mock.calls)).not.toContain('commit');
  });

  it.each([
    ['ends in a statement', 'Pronto, criei o arquivo.'],
    ['asks in the middle only', 'Quer que eu rode?\n\nDepois eu aviso.'],
    ['is blank', '   '],
  ])('opens nothing when the message %s', async (_l, text) => {
    const r = fakeRepos({ tab: codexTab });
    await openCodexReply(asRepos(r), log(), 't1', text);
    expect(r.tabQuestions.open).not.toHaveBeenCalled();
  });

  it('accepts a fullwidth question mark and trailing whitespace', async () => {
    const r = fakeRepos({ tab: codexTab });
    await openCodexReply(asRepos(r), log(), 't1', '実行しますか？  \n');
    expect(r.tabQuestions.open).toHaveBeenCalledTimes(1);
  });

  it('opens nothing without a conversation, or when the tab no longer waits', async () => {
    const none = fakeRepos({ tab: codexTab, conversation: null });
    await openCodexReply(asRepos(none), log(), 't1', ask);
    expect(none.tabQuestions.open).not.toHaveBeenCalled();
    const moved = fakeRepos({ tab: { ...codexTab, state: 'working' } });
    await openCodexReply(asRepos(moved), log(), 't1', ask);
    expect(moved.tabQuestions.open).not.toHaveBeenCalled();
  });

  it('opens nothing while the owner has the Codex reply switch off (the default)', async () => {
    const r = fakeRepos({ tab: codexTab, codexReplies: false });
    await openCodexReply(asRepos(r), log(), 't1', ask);
    expect(r.users.chatCodexReplies).toHaveBeenCalledWith('u1');
    expect(r.tabQuestions.open).not.toHaveBeenCalled();
  });

  describe('a message longer than STATE_TEXT_MAX', () => {
    const opened = (r: ReturnType<typeof fakeRepos>) => (r.tabQuestions.open.mock.calls[0]![0] as { payload: { context: string } }).payload.context;

    it('opens on the question of its last paragraph and keeps its tail, cut on a paragraph boundary', async () => {
      const paragraphs = Array.from({ length: 40 }, (_, i) => `Parágrafo ${i}: ${'x'.repeat(80)}`);
      const message = `${paragraphs.join('\n\n')}\n\nQuer que eu faça o commit?`;
      expect(message.length).toBeGreaterThan(STATE_TEXT_MAX);
      const r = fakeRepos({ tab: codexTab });
      await openCodexReply(asRepos(r), log(), 't1', message);
      expect(r.tabQuestions.open).toHaveBeenCalledTimes(1);
      const context = opened(r);
      expect(context.length).toBeLessThanOrEqual(STATE_TEXT_MAX);
      expect(context.endsWith('Quer que eu faça o commit?')).toBe(true);
      expect(context).not.toContain('Parágrafo 0:');
      // starts on a whole paragraph: the one after the boundary the cut found
      expect(context).toMatch(/^Parágrafo \d+: x/);
      expect(message.endsWith(context)).toBe(true);
    });

    it('cuts inside a paragraph with no boundary without splitting a surrogate pair, marking the cut', async () => {
      const message = `${'😀'.repeat(STATE_TEXT_MAX)} Posso seguir?`;
      const r = fakeRepos({ tab: codexTab });
      await openCodexReply(asRepos(r), log(), 't1', message);
      const context = opened(r);
      expect(context.length).toBeLessThanOrEqual(STATE_TEXT_MAX);
      expect(context.startsWith('…')).toBe(true);
      expect(context.endsWith('Posso seguir?')).toBe(true);
      expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(context)).toBe(false);
    });

    it('opens nothing when only its start asks', async () => {
      const r = fakeRepos({ tab: codexTab });
      await openCodexReply(asRepos(r), log(), 't1', `Rodo os testes?\n\n${'y'.repeat(STATE_TEXT_MAX * 2)}`);
      expect(r.tabQuestions.open).not.toHaveBeenCalled();
    });
  });

  it('never throws; logs the code only', async () => {
    const r = fakeRepos({ tab: codexTab });
    r.tabQuestions.open.mockRejectedValue(new Error('boom Quer que eu'));
    const l = log();
    await expect(openCodexReply(asRepos(r), l, 't1', ask)).resolves.toBeUndefined();
    expect(l.warn).toHaveBeenCalledWith(expect.objectContaining({ tabId: 't1' }), 'codex reply card failed');
    expect(JSON.stringify(l.warn.mock.calls)).not.toContain('Quer que');
  });
});
