// Ported verbatim from apps/web/src/lib/chat-timeline.test.ts (design spec §6): only the vitest
// import (jest supplies the same globals) and the `message()` fixture (`usage` is a required field
// of the contract's `ChatMessage`, unlike the web's own) were adapted.
import type { ChatAction, ChatMessage, TabLimit, TabQuestion, TabSuggestion } from './types';
import { chatTimeline, groupPendingActions, groupSettledActions, groupSettledQuestions } from './timeline';

const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:01:00.000Z';
const T2 = '2026-01-01T00:02:00.000Z';

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'm1',
    conversation_id: 'c1',
    role: 'assistant',
    text: 'oi',
    usage: null,
    error_code: null,
    created_at: T0,
    ...overrides,
  };
}

function action(overrides: Partial<ChatAction> = {}): ChatAction {
  return {
    id: 'a1',
    tool: 'Bash',
    args: {},
    class: 'write',
    status: 'pending',
    machine_id: null,
    project_id: null,
    tab_id: null,
    summary: 'digitar `npm test` na aba Terminal 2',
    created_at: T0,
    ...overrides,
  };
}

describe('chatTimeline', () => {
  it('interleaves messages and actions by created_at', () => {
    const messages = [message({ id: 'm1', created_at: T0 }), message({ id: 'm2', created_at: T2 })];
    const actions = [action({ id: 'a1', created_at: T1 })];

    const result = chatTimeline(messages, actions);

    expect(result.map((e) => (e.kind === 'message' ? e.message.id : e.kind === 'action' ? e.action.id : e.kind === 'tab_question' ? e.question.id : e.kind === 'tab_suggestion' ? e.suggestion.id : e.kind === 'tab_limit' ? e.limit.id : e.kind === 'question_trail' ? e.questions.map((q) => q.id).join(',') : e.actions.map((a) => a.id).join(',')))).toEqual(['m1', 'a1', 'm2']);
  });

  it('breaks a tie by putting the message before the action, regardless of the arrays\' own order', () => {
    const tiedMessage = message({ id: 'm1', created_at: T0 });
    const tiedAction = action({ id: 'a1', created_at: T0 });

    // Baseline: the tied pair alone.
    expect(chatTimeline([tiedMessage], [tiedAction]).map((e) => e.kind)).toEqual(['message', 'action']);

    // A stable sort with no explicit tiebreak just preserves concatenation order, so the tie's
    // outcome would flip depending on how the implementation concatenates the two inputs. Padding
    // each array with an earlier and a later entry — so the tied element sits at a different index
    // in each array — must not change which side of the tie wins.
    const paddedMessages = [message({ id: 'm0', created_at: '2025-12-31T00:00:00.000Z' }), tiedMessage, message({ id: 'm2', created_at: T2 })];
    const paddedActions = [action({ id: 'a0', created_at: '2025-12-31T00:00:00.000Z' }), tiedAction, action({ id: 'a2', created_at: T2 })];

    const result = chatTimeline(paddedMessages, paddedActions);
    const tiedPair = result.filter((e) => e.at === T0);
    expect(tiedPair.map((e) => e.kind)).toEqual(['message', 'action']);
  });

  it('does not depend on input order: shuffled inputs produce the same result, including a tied pair', () => {
    const messages = [message({ id: 'm1', created_at: T0 }), message({ id: 'm2', created_at: T2 })];
    // a2 ties with m2 at T2, so shuffling must not disturb the message-before-action tiebreak either.
    const actions = [action({ id: 'a1', created_at: T1 }), action({ id: 'a2', created_at: T2 })];

    const forward = chatTimeline(messages, actions);
    const shuffledMessages = [messages[1]!, messages[0]!];
    const shuffledActions = [actions[1]!, actions[0]!];
    const backward = chatTimeline(shuffledMessages, shuffledActions);

    const idsOf = (entries: typeof forward) => entries.map((e) => (e.kind === 'message' ? e.message.id : e.kind === 'action' ? e.action.id : e.kind === 'tab_question' ? e.question.id : e.kind === 'tab_suggestion' ? e.suggestion.id : e.kind === 'tab_limit' ? e.limit.id : e.kind === 'question_trail' ? e.questions.map((q) => q.id).join(',') : e.actions.map((a) => a.id).join(',')));
    expect(idsOf(backward)).toEqual(idsOf(forward));
    expect(idsOf(forward)).toEqual(['m1', 'a1', 'm2', 'a2']);
  });

  it('does not mutate its inputs', () => {
    const messages = [message({ id: 'm2', created_at: T2 }), message({ id: 'm1', created_at: T0 })];
    const actions = [action({ id: 'a2', created_at: T2 }), action({ id: 'a1', created_at: T0 })];

    chatTimeline(messages, actions);

    expect(messages.map((m) => m.id)).toEqual(['m2', 'm1']);
    expect(actions.map((a) => a.id)).toEqual(['a2', 'a1']);
  });

  it('returns an empty array for an empty conversation', () => {
    expect(chatTimeline([], [])).toEqual([]);
  });

  it('drops an action older than the oldest message, which the two windows let through', () => {
    // The message window is capped at 200 rows, the action window at 200 gated writes: past 200
    // messages the message window starts mid-history while the action window still reaches the
    // beginning of the conversation, so this card has no answer on screen to sit next to.
    const messages = [message({ id: 'm1', created_at: T1 })];
    const actions = [action({ id: 'a-old', created_at: T0 })];

    const result = chatTimeline(messages, actions);

    expect(result.map((e) => (e.kind === 'message' ? e.message.id : e.kind === 'action' ? e.action.id : e.kind === 'tab_question' ? e.question.id : e.kind === 'tab_suggestion' ? e.suggestion.id : e.kind === 'tab_limit' ? e.limit.id : e.kind === 'question_trail' ? e.questions.map((q) => q.id).join(',') : e.actions.map((a) => a.id).join(',')))).toEqual(['m1']);
  });

  it('keeps an action newer than the oldest message, including one tied with it', () => {
    const messages = [message({ id: 'm1', created_at: T1 }), message({ id: 'm2', created_at: T2 })];
    const actions = [action({ id: 'a-tied', created_at: T1 }), action({ id: 'a-newer', created_at: T2 })];

    const result = chatTimeline(messages, actions);

    expect(result.map((e) => (e.kind === 'message' ? e.message.id : e.kind === 'action' ? e.action.id : e.kind === 'tab_question' ? e.question.id : e.kind === 'tab_suggestion' ? e.suggestion.id : e.kind === 'tab_limit' ? e.limit.id : e.kind === 'question_trail' ? e.questions.map((q) => q.id).join(',') : e.actions.map((a) => a.id).join(',')))).toEqual(['m1', 'a-tied', 'm2', 'a-newer']);
  });

  it('measures the cutoff from the oldest message, not from the array\'s first element', () => {
    // `messages` is whatever the fetch and the live events left in state; nothing guarantees it is
    // sorted, so reading `messages[0]` as the cutoff would drop a card that belongs on screen.
    const messages = [message({ id: 'm2', created_at: T2 }), message({ id: 'm1', created_at: T0 })];
    const actions = [action({ id: 'a1', created_at: T1 })];

    const result = chatTimeline(messages, actions);

    expect(result.map((e) => (e.kind === 'message' ? e.message.id : e.kind === 'action' ? e.action.id : e.kind === 'tab_question' ? e.question.id : e.kind === 'tab_suggestion' ? e.suggestion.id : e.kind === 'tab_limit' ? e.limit.id : e.kind === 'question_trail' ? e.questions.map((q) => q.id).join(',') : e.actions.map((a) => a.id).join(',')))).toEqual(['m1', 'a1', 'm2']);
  });

  it('keeps every action when there are no messages at all: there is nothing to compare against', () => {
    const actions = [action({ id: 'a1', created_at: T0 }), action({ id: 'a2', created_at: T2 })];

    const result = chatTimeline([], actions);

    expect(result.map((e) => (e.kind === 'message' ? e.message.id : e.kind === 'action' ? e.action.id : e.kind === 'tab_question' ? e.question.id : e.kind === 'tab_suggestion' ? e.suggestion.id : e.kind === 'tab_limit' ? e.limit.id : e.kind === 'question_trail' ? e.questions.map((q) => q.id).join(',') : e.actions.map((a) => a.id).join(',')))).toEqual(['a1', 'a2']);
  });

  it('carries the row\'s own created_at as the entry\'s at', () => {
    const messages = [message({ id: 'm1', created_at: T0 })];
    const actions = [action({ id: 'a1', created_at: T1 })];

    const result = chatTimeline(messages, actions);

    expect(result[0]!.at).toBe(T0);
    expect(result[1]!.at).toBe(T1);
  });

  it('places a tab question by its time, after a message of the same instant, inside the message window', () => {
    const q = { id: 'q1', tab_id: 't1', tab_name: 'api', kind: 'permission', payload: { tool_name: 'Bash' }, answer: null, status: 'open', error_code: null, created_at: T1, answered_at: null, closed_at: null } as TabQuestion;
    const entries = chatTimeline([message({ id: 'm1', created_at: T0 }), message({ id: 'm2', created_at: T1 })], [], [q, { ...q, id: 'q0', created_at: '2025-12-31T23:59:00.000Z' } as TabQuestion]);
    expect(entries.map((e) => (e.kind === 'message' ? e.message.id : e.kind === 'action' ? e.action.id : e.kind === 'tab_question' ? e.question.id : e.kind === 'tab_suggestion' ? e.suggestion.id : e.kind === 'tab_limit' ? e.limit.id : e.kind === 'question_trail' ? e.questions.map((q) => q.id).join(',') : e.actions.map((a) => a.id).join(',')))).toEqual(['m1', 'm2', 'q1']);
  });

  it('places a tab suggestion by created_at, after the message of the same instant, inside the message window', () => {
    const s = { id: 's1', tab_id: 't1', tab_name: 'api', kind: 'suggestion', payload: { text: '', context: 'Quer que eu faça o deploy?', agent: 'codex' }, status: 'open', answer: null, error_code: null, created_at: T1, answered_at: null, closed_at: null } as TabSuggestion;
    const entries = chatTimeline([message({ id: 'm1', created_at: T0 }), message({ id: 'm2', created_at: T1 })], [], [], [s, { ...s, id: 's0', created_at: '2025-12-31T23:59:00.000Z' } as TabSuggestion]);
    expect(entries.map((e) => (e.kind === 'tab_suggestion' ? e.suggestion.id : e.kind))).toEqual(['message', 'message', 's1']);
  });

  it('leaves out a Claude Code next-prompt suggestion: only a Codex reply or a resume card shows (TER-1222)', () => {
    const base = { tab_id: 't1', tab_name: 'api', kind: 'suggestion', status: 'open', answer: null, error_code: null, created_at: T1, answered_at: null, closed_at: null };
    const claude = { ...base, id: 's-claude', payload: { text: 'commit it' } } as TabSuggestion;
    const codex = { ...base, id: 's-codex', payload: { text: '', agent: 'codex' } } as TabSuggestion;
    const resume = { ...base, id: 's-resume', payload: { text: 'claude --resume abc', exited: true } } as TabSuggestion;
    const entries = chatTimeline([message({ id: 'm1', created_at: T0 })], [], [], [claude, codex, resume]);
    expect(entries.map((e) => (e.kind === 'tab_suggestion' ? e.suggestion.id : e.kind))).toEqual(['message', 's-codex', 's-resume']);
  });

  it('places a usage-limit card by created_at, after the message of the same instant, inside the message window (TER-589)', () => {
    const l: TabLimit = {
      id: 'l1',
      tab_id: 't1',
      tab_name: 'api',
      payload: { account: null, machine: { id: 'm1', name: 'jarvis' }, resets_at: null, candidates: [] },
      status: 'open',
      result: null,
      created_at: T1,
      closed_at: null,
    };
    const entries = chatTimeline([message({ id: 'm1', created_at: T0 }), message({ id: 'm2', created_at: T1 })], [], [], [], [l, { ...l, id: 'l0', created_at: '2025-12-31T23:59:00.000Z' }]);
    expect(entries.map((e) => (e.kind === 'tab_limit' ? e.limit.id : e.kind))).toEqual(['message', 'message', 'l1']);
    // With no messages there is no window: every card shows.
    expect(chatTimeline([], [], [], [], [l]).map((e) => e.kind)).toEqual(['tab_limit']);
  });
});

// Pending cards at hand (spec 2026-09-30 §2.2): a card brought back to the end of the thread sorts,
// and is windowed, by `surfaced_at ?? created_at`.
describe('chatTimeline: surfaced_at', () => {
  const T3 = '2026-01-01T00:03:00.000Z';
  const ids = (entries: ReturnType<typeof chatTimeline>) => entries.map((e) => (e.kind === 'message' ? e.message.id : e.kind === 'action' ? e.action.id : e.kind === 'tab_question' ? e.question.id : e.kind === 'tab_suggestion' ? e.suggestion.id : e.kind));
  const q = { id: 'q1', tab_id: 't1', tab_name: 'api', kind: 'permission', payload: { tool_name: 'Bash' }, answer: null, status: 'open', error_code: null, created_at: T1, answered_at: null, closed_at: null } as TabQuestion;
  const s = { id: 's1', tab_id: 't1', tab_name: 'api', kind: 'suggestion', payload: { text: '', context: 'Quer que eu faça o deploy?', agent: 'codex' }, status: 'open', answer: null, error_code: null, created_at: T1, answered_at: null, closed_at: null } as TabSuggestion;

  it('orders a card by surfaced_at when set, and carries it as the entry\'s at', () => {
    const messages = [message({ id: 'm1', created_at: T0 }), message({ id: 'm2', created_at: T2 })];
    const entries = chatTimeline(messages, [action({ id: 'a1', created_at: T1, surfaced_at: T3 })], [{ ...q, surfaced_at: T3 } as TabQuestion], [{ ...s, surfaced_at: T3 } as TabSuggestion]);
    expect(ids(entries)).toEqual(['m1', 'm2', 'a1', 'q1', 's1']);
    expect(entries[2]!.at).toBe(T3);
  });

  it('a null surfaced_at falls back to created_at', () => {
    const entries = chatTimeline([message({ id: 'm1', created_at: T0 }), message({ id: 'm2', created_at: T2 })], [action({ id: 'a1', created_at: T1, surfaced_at: null })]);
    expect(ids(entries)).toEqual(['m1', 'a1', 'm2']);
  });

  it('keeps a card created before the window when it was surfaced inside it', () => {
    const before = '2025-12-31T23:59:00.000Z';
    const messages = [message({ id: 'm1', created_at: T1 })];
    const entries = chatTimeline(messages, [action({ id: 'a1', created_at: before, surfaced_at: T2 }), action({ id: 'a0', created_at: before })], [{ ...q, created_at: before, surfaced_at: T2 } as TabQuestion]);
    expect(ids(entries)).toEqual(['m1', 'a1', 'q1']);
  });

  it('two pending cards brought back together group at the end of the thread', () => {
    const entries = chatTimeline([message({ id: 'm1', created_at: T0 }), message({ id: 'm2', created_at: T2 })], [action({ id: 'a1', created_at: T1, surfaced_at: T3 }), action({ id: 'a2', created_at: T1, surfaced_at: T3 })]);
    expect(groupPendingActions(entries).map((e) => e.kind)).toEqual(['message', 'message', 'action_group']);
  });
});

describe('chatTimeline — actions that ran without asking (TER-984)', () => {
  const T3 = '2026-01-01T00:03:00.000Z';
  const ids = (entries: ReturnType<typeof chatTimeline>) => entries.map((e) => (e.kind === 'message' ? e.message.id : e.kind === 'action' ? e.action.id : e.kind));

  it('puts a granted action before the answer of the turn it ran in, so the answer reads last', () => {
    // The answer's row is created empty when the turn starts (T0) and filled in later; the granted send ran mid-turn (T1).
    const messages = [message({ id: 'u1', role: 'user', created_at: '2025-12-31T23:59:00.000Z' }), message({ id: 'm1', created_at: T0 })];
    const actions = [action({ id: 'a1', status: 'executed', grant_id: 'g1', created_at: T1 })];

    expect(ids(chatTimeline(messages, actions))).toEqual(['u1', 'a1', 'm1']);
  });

  it('keeps several granted actions of one turn in the order they ran, all above the answer', () => {
    const messages = [message({ id: 'm1', created_at: T0 })];
    const actions = [action({ id: 'a2', status: 'executed', grant_id: 'g1', created_at: T2 }), action({ id: 'a1', status: 'failed', grant_id: 'g1', created_at: T1 })];

    expect(ids(chatTimeline(messages, actions))).toEqual(['a1', 'a2', 'm1']);
  });

  it('anchors a granted action to its own turn, not to a later answer', () => {
    const messages = [message({ id: 'm1', created_at: T0 }), message({ id: 'u2', role: 'user', created_at: T2 }), message({ id: 'm2', created_at: T3 })];
    const actions = [action({ id: 'a1', status: 'executed', grant_id: 'g1', created_at: T1 })];

    expect(ids(chatTimeline(messages, actions))).toEqual(['a1', 'm1', 'u2', 'm2']);
  });

  it('leaves a granted action after a user message it followed: there is no answer of that turn to anchor to', () => {
    const messages = [message({ id: 'm1', created_at: T0 }), message({ id: 'u2', role: 'user', created_at: T1 })];
    const actions = [action({ id: 'a1', status: 'executed', grant_id: 'g1', created_at: T2 })];

    expect(ids(chatTimeline(messages, actions))).toEqual(['m1', 'u2', 'a1']);
  });

  it('moves a decided card above its turn\'s answer, and keeps a pending one below it (TER-1024)', () => {
    const messages = [message({ id: 'm1', created_at: T0 })];
    const actions = [action({ id: 'p1', status: 'pending', created_at: T1 }), action({ id: 'd1', status: 'executed', created_at: T2 })];

    expect(ids(chatTimeline(messages, actions))).toEqual(['d1', 'm1', 'p1']);
  });

  it('every settled status moves, refused, expired and failed included (TER-1024)', () => {
    const messages = [message({ id: 'm1', created_at: T0 })];
    const actions = (['denied', 'expired', 'failed', 'approved'] as const).map((status, i) => action({ id: status, status, created_at: `2026-01-01T00:0${i + 1}:00.000Z` }));
    expect(ids(chatTimeline(messages, actions))).toEqual(['denied', 'expired', 'failed', 'approved', 'm1']);
  });

  it('keeps the entry\'s own at: only the order changes', () => {
    const entries = chatTimeline([message({ id: 'm1', created_at: T0 })], [action({ id: 'a1', status: 'executed', grant_id: 'g1', created_at: T1 })]);
    expect(entries[0]).toMatchObject({ kind: 'action', at: T1 });
  });
});

describe('groupPendingActions', () => {
  it('leaves a single pending card alone', () => {
    const entries = chatTimeline([message({ id: 'm1', created_at: T0 })], [action({ id: 'a1', created_at: T1 }), action({ id: 'a2', created_at: T2, status: 'approved' })]);
    expect(groupPendingActions(entries)).toEqual(entries);
  });

  it('replaces two or more pending cards with one group at the oldest one\'s place, keeping decided cards', () => {
    const T3 = '2026-01-01T00:03:00.000Z';
    const T4 = '2026-01-01T00:04:00.000Z';
    const entries = chatTimeline(
      [message({ id: 'm1', created_at: T0 }), message({ id: 'm2', created_at: T3 })],
      [action({ id: 'a1', created_at: T1 }), action({ id: 'a2', created_at: T2, status: 'denied' }), action({ id: 'a3', created_at: T4 })],
    );

    const result = groupPendingActions(entries);

    // The decided card sits above m1, the answer of its turn (TER-1024); the pending ones group below it.
    expect(result.map((e) => e.kind)).toEqual(['action', 'message', 'action_group', 'message']);
    const group = result[2]!;
    expect(group.kind === 'action_group' && group.actions.map((a) => a.id)).toEqual(['a1', 'a3']);
    expect(group.at).toBe(T1);
    const decided = result[0]!;
    expect(decided.kind === 'action' && decided.action.id).toBe('a2');
  });
});

describe('groupSettledActions (TER-1024)', () => {
  const at = (n: number) => `2026-01-01T00:0${n}:00.000Z`;
  const user = (id: string, n: number) => message({ id, role: 'user', created_at: at(n) });
  const answer = (id: string, n: number) => message({ id, created_at: at(n) });

  it('folds a turn\'s settled cards into one trail just above its answer', () => {
    const entries = chatTimeline(
      [user('u1', 0), answer('m1', 1)],
      [action({ id: 'a1', status: 'executed', grant_id: 'g', created_at: at(2) }), action({ id: 'a2', status: 'executed', created_at: at(3) }), action({ id: 'a3', status: 'denied', created_at: at(4) })],
    );
    const result = groupSettledActions(entries);
    expect(result.map((e) => e.kind)).toEqual(['message', 'action_trail', 'message']);
    const trail = result[1]!;
    expect(trail.kind === 'action_trail' && trail.actions.map((a) => a.id)).toEqual(['a1', 'a2', 'a3']);
    expect(trail.at).toBe(at(2));
  });

  it('never folds a pending card, and a lone settled card stays a card', () => {
    const entries = chatTimeline([user('u1', 0), answer('m1', 1)], [action({ id: 'd1', status: 'executed', created_at: at(2) }), action({ id: 'p1', created_at: at(3) }), action({ id: 'p2', created_at: at(4) })]);
    const result = groupSettledActions(groupPendingActions(entries));
    expect(result.map((e) => e.kind)).toEqual(['message', 'action', 'message', 'action_group']);
  });

  it('keeps two turns\' trails apart', () => {
    const entries = chatTimeline(
      [user('u1', 0), answer('m1', 1), user('u2', 4), answer('m2', 5)],
      [action({ id: 'a1', status: 'executed', created_at: at(2) }), action({ id: 'a2', status: 'executed', created_at: at(3) }), action({ id: 'b1', status: 'executed', created_at: at(6) }), action({ id: 'b2', status: 'failed', created_at: at(7) })],
    );
    const result = groupSettledActions(entries);
    expect(result.map((e) => (e.kind === 'message' ? e.message.id : e.kind === 'action_trail' ? e.actions.map((a) => a.id).join('+') : e.kind))).toEqual(['u1', 'a1+a2', 'm1', 'u2', 'b1+b2', 'm2']);
  });

  it('reads the same from the persisted rows alone: a reload keeps the order', () => {
    const messages = [user('u1', 0), answer('m1', 1)];
    const actions = [action({ id: 'a1', status: 'executed', created_at: at(2) }), action({ id: 'a2', status: 'executed', created_at: at(3) })];
    const first = groupSettledActions(chatTimeline(messages, actions));
    const reloaded = groupSettledActions(chatTimeline([...messages].reverse(), [...actions].reverse()));
    expect(reloaded).toEqual(first);
  });
});

describe('groupSettledQuestions (TER-1108)', () => {
  const at = (n: number) => `2026-01-01T00:0${n}:00.000Z`;
  const user = (id: string, n: number) => message({ id, role: 'user', created_at: at(n) });
  const answer = (id: string, n: number) => message({ id, created_at: at(n) });
  const permission = (id: string, n: number, status: TabQuestion['status'] = 'answered_in_tab') =>
    ({ id, tab_id: 't1', tab_name: 'codex', kind: 'permission', status, answer: null, payload: { tool_name: 'Bash', agent: 'codex' }, error_code: null, created_at: at(n), answered_at: null, closed_at: null }) as TabQuestion;
  const shape = (entries: ReturnType<typeof chatTimeline>) =>
    entries.map((e) => (e.kind === 'message' ? e.message.id : e.kind === 'question_trail' ? e.questions.map((q) => q.id).join('+') : e.kind === 'tab_question' ? e.question.id : e.kind));

  it('folds consecutive settled tab cards into one trail where the first one sat', () => {
    const entries = chatTimeline([user('u1', 0), answer('m1', 1)], [], [permission('q1', 2), permission('q2', 3, 'answered'), permission('q3', 4, 'expired')]);
    const result = groupSettledQuestions(entries);
    expect(shape(result)).toEqual(['u1', 'm1', 'q1+q2+q3']);
    expect(result[2]!.at).toBe(at(2));
  });

  it('never folds an open card, and a lone settled card stays a card', () => {
    const entries = chatTimeline([user('u1', 0), answer('m1', 1)], [], [permission('q1', 2), permission('p1', 3, 'open'), permission('q2', 4)]);
    expect(shape(groupSettledQuestions(entries))).toEqual(['u1', 'm1', 'q1', 'p1', 'q2']);
  });

  it('a message, a gate card or a pending card between two runs keeps them apart', () => {
    const entries = chatTimeline([user('u1', 0), answer('m1', 1), user('u2', 4)], [action({ id: 'a1', created_at: at(6) })], [permission('q1', 2), permission('q2', 3), permission('q3', 5), permission('q4', 7), permission('q5', 8)]);
    expect(shape(groupSettledQuestions(groupSettledActions(entries)))).toEqual(['u1', 'm1', 'q1+q2', 'u2', 'q3', 'action', 'q4+q5']);
  });

  it('leaves a turn\'s action trail alone', () => {
    const entries = chatTimeline([user('u1', 0), answer('m1', 1)], [action({ id: 'a1', status: 'executed', created_at: at(2) }), action({ id: 'a2', status: 'executed', created_at: at(3) })], [permission('q1', 4), permission('q2', 5)]);
    const result = groupSettledQuestions(groupSettledActions(entries));
    expect(result.map((e) => e.kind)).toEqual(['message', 'action_trail', 'message', 'question_trail']);
  });
});
