import { describe, expect, it } from 'vitest';
import type { TabState, TaskStatus } from '../../db/repositories/types.js';
import { classifyTab, PRESSURE_MIN_REST_MS, restStart, type GcAction, type GcFacts, type GcPressure, type GcReason } from './classify.js';

const HOUR = 60 * 60_000;
const NOW = Date.parse('2026-11-11T12:00:00Z');
const CFG = { idle_hours: 24, error_hours: 6 };
const ago = (h: number) => NOW - h * HOUR;

const facts = (over: Partial<GcFacts> = {}): GcFacts => ({
  agent: true,
  pinned: false,
  machineReachable: true,
  session: 'alive',
  runActive: false,
  rateLimited: false,
  state: 'finished',
  cardStatus: null,
  stateAt: ago(30),
  lastEventAt: ago(30),
  resetAt: null,
  ...over,
});

type Row = [state: TabState, card: TaskStatus | null, run: boolean, restHours: number, action: GcAction, reason: GcReason];

/* state × card × run × time → action (TER-1171 card, requirement 8) */
const TABLE: Row[] = [
  // finished / idle: X = 24 h, unless the card is in doing or a run is active
  ['finished', null, false, 30, 'candidate', 'idle'],
  ['finished', null, false, 23, 'keep', 'recent'],
  ['finished', 'done', false, 24, 'candidate', 'idle'],
  ['finished', 'done', false, 1, 'keep', 'recent'],
  ['finished', 'todo', false, 30, 'candidate', 'idle'],
  ['finished', 'backlog', false, 30, 'candidate', 'idle'],
  ['finished', 'doing', false, 23, 'keep', 'card_in_progress'],
  ['finished', 'doing', false, 300, 'keep', 'card_stale'],
  ['finished', 'done', true, 300, 'keep', 'run_active'],
  ['idle', null, false, 25, 'candidate', 'idle'],
  ['idle', 'doing', false, 10, 'keep', 'card_in_progress'],
  ['idle', 'doing', false, 300, 'keep', 'card_stale'],
  ['idle', 'done', true, 300, 'keep', 'run_active'],
  // error: Y = 6 h, card or not
  ['error', null, false, 7, 'candidate', 'error'],
  ['error', null, false, 5, 'keep', 'recent'],
  ['error', 'doing', false, 7, 'candidate', 'error'],
  ['error', 'done', true, 7, 'keep', 'run_active'],
  // never: busy or waiting on the person, however long
  ['working', null, false, 300, 'keep', 'busy'],
  ['waiting_background', 'done', false, 300, 'keep', 'busy'],
  ['blocked', 'doing', false, 300, 'keep', 'busy'],
  ['waiting_input', null, false, 300, 'keep', 'needs_you'],
  ['waiting_permission', 'done', false, 300, 'keep', 'needs_you'],
  ['auth_required', null, false, 300, 'keep', 'needs_you'],
  ['trust_prompt', null, false, 300, 'keep', 'needs_you'],
  ['cli_dialog', 'done', false, 300, 'keep', 'needs_you'],
];

describe('classifyTab (TER-1171): state × card × run × time', () => {
  it.each(TABLE)('%s, card %s, run %s, %d h at rest → %s (%s)', (state, card, run, hours, action, reason) => {
    const v = classifyTab(facts({ state, cardStatus: card, runActive: run, stateAt: ago(hours), lastEventAt: ago(hours) }), CFG, NOW);
    expect([v.action, v.reason]).toEqual([action, reason]);
  });
});

describe('classifyTab (TER-1171): edge cases', () => {
  it('never touches a plain shell (no agent ever reported)', () => {
    expect(classifyTab(facts({ agent: false }), CFG, NOW).reason).toBe('not_agent');
    expect(classifyTab(facts({ state: null }), CFG, NOW).reason).toBe('not_agent');
  });

  it('never collects a pinned tab, not even with its session gone', () => {
    expect(classifyTab(facts({ pinned: true, stateAt: ago(500) }), CFG, NOW)).toMatchObject({ action: 'keep', reason: 'pinned' });
    expect(classifyTab(facts({ pinned: true, session: 'gone' }), CFG, NOW).action).toBe('keep');
  });

  it('removes a tab whose tmux session is gone at once, whatever its state or age', () => {
    for (const state of ['working', 'waiting_input', 'finished'] as const) {
      expect(classifyTab(facts({ state, session: 'gone', stateAt: ago(0) }), CFG, NOW)).toMatchObject({ action: 'remove', reason: 'session_gone' });
    }
  });

  it('touches nothing on a machine it cannot ask (offline), nor when the session could not be checked', () => {
    expect(classifyTab(facts({ machineReachable: false, session: 'gone', stateAt: ago(500) }), CFG, NOW).reason).toBe('machine_offline');
    expect(classifyTab(facts({ session: 'unknown', stateAt: ago(500) }), CFG, NOW).reason).toBe('machine_offline');
  });

  it('finished with subagents still in background is waiting_background: kept', () => {
    expect(classifyTab(facts({ state: 'waiting_background', stateAt: ago(48) }), CFG, NOW).reason).toBe('busy');
  });

  it('a monitor event after the last state change restarts the clock (a subagent hook after Stop)', () => {
    expect(classifyTab(facts({ stateAt: ago(30), lastEventAt: ago(1) }), CFG, NOW)).toMatchObject({ action: 'keep', reason: 'recent', rest_ms: HOUR });
  });

  it('"manter" (gc_reset_at) restarts the clock', () => {
    expect(classifyTab(facts({ stateAt: ago(30), lastEventAt: ago(30), resetAt: ago(2) }), CFG, NOW).reason).toBe('recent');
    expect(classifyTab(facts({ stateAt: ago(60), lastEventAt: ago(60), resetAt: ago(25) }), CFG, NOW).reason).toBe('idle');
  });

  it('keeps a tab stopped on a usage limit', () => {
    expect(classifyTab(facts({ rateLimited: true, stateAt: ago(48) }), CFG, NOW).reason).toBe('rate_limited');
  });

  it('follows the configured X and Y', () => {
    expect(classifyTab(facts({ stateAt: ago(3), lastEventAt: ago(3) }), { idle_hours: 2, error_hours: 6 }, NOW).reason).toBe('idle');
    expect(classifyTab(facts({ state: 'error', stateAt: ago(3), lastEventAt: ago(3) }), { idle_hours: 24, error_hours: 2 }, NOW).reason).toBe('error');
  });

  it.each<[GcPressure]>([['over_cap'], ['no_room']])('under %s pressure, collects idle/error tabs from 2 h, never protected ones', (pressure) => {
    const two = PRESSURE_MIN_REST_MS / HOUR;
    expect(classifyTab(facts({ stateAt: ago(two), lastEventAt: ago(two) }), CFG, NOW, pressure)).toMatchObject({ action: 'candidate', reason: pressure });
    expect(classifyTab(facts({ state: 'error', stateAt: ago(3), lastEventAt: ago(3) }), CFG, NOW, pressure).reason).toBe(pressure);
    expect(classifyTab(facts({ stateAt: ago(1), lastEventAt: ago(1) }), CFG, NOW, pressure).reason).toBe('recent');
    expect(classifyTab(facts({ cardStatus: 'doing', stateAt: ago(10) }), CFG, NOW, pressure).reason).toBe('card_in_progress');
    expect(classifyTab(facts({ state: 'waiting_input', stateAt: ago(10) }), CFG, NOW, pressure).reason).toBe('needs_you');
  });

  describe('TER-1232: a tab at rest with its card still in doing', () => {
    const at = (h: number) => ({ stateAt: ago(h), lastEventAt: ago(h) });

    it('is held for stale_card_hours, then flagged as stale but kept', () => {
      const cfg = { ...CFG, stale_card_hours: 48 };
      expect(classifyTab(facts({ cardStatus: 'doing', ...at(47) }), cfg, NOW)).toMatchObject({ action: 'keep', reason: 'card_in_progress', rest_ms: 47 * HOUR });
      expect(classifyTab(facts({ cardStatus: 'doing', ...at(48) }), cfg, NOW)).toMatchObject({ action: 'keep', reason: 'card_stale', rest_ms: 48 * HOUR });
    });

    it('is collected past stale_card_hours when the project opted in (close_stale_card)', () => {
      const cfg = { ...CFG, stale_card_hours: 24, close_stale_card: true };
      expect(classifyTab(facts({ cardStatus: 'doing', ...at(25) }), cfg, NOW)).toMatchObject({ action: 'candidate', reason: 'card_stale' });
      expect(classifyTab(facts({ cardStatus: 'doing', ...at(5) }), cfg, NOW).reason).toBe('card_in_progress');
      // never a tab that works, waits on the person or runs an automatic run
      expect(classifyTab(facts({ cardStatus: 'doing', state: 'waiting_input', ...at(300) }), cfg, NOW).reason).toBe('needs_you');
      expect(classifyTab(facts({ cardStatus: 'doing', runActive: true, ...at(300) }), cfg, NOW).reason).toBe('run_active');
      expect(classifyTab(facts({ cardStatus: 'doing', pinned: true, ...at(300) }), cfg, NOW).reason).toBe('pinned');
    });

    it('a card in an "aguardando" column no longer holds its tab: the idle rule applies', () => {
      expect(classifyTab(facts({ cardStatus: 'doing', cardWaiting: true, ...at(30) }), CFG, NOW)).toMatchObject({ action: 'candidate', reason: 'idle' });
      expect(classifyTab(facts({ cardStatus: 'doing', cardWaiting: true, ...at(3) }), CFG, NOW).reason).toBe('recent');
    });

    it('pressure never collects it before it is stale and opted in', () => {
      expect(classifyTab(facts({ cardStatus: 'doing', ...at(300) }), CFG, NOW, 'no_room').reason).toBe('card_stale');
    });
  });

  it('restStart is the newest mark', () => {
    expect(restStart({ stateAt: 1, lastEventAt: 3, resetAt: 2 })).toBe(3);
    expect(restStart({ stateAt: null, lastEventAt: null, resetAt: null })).toBeNull();
  });
});

describe('classifyTab — a wait that went stale (TER-1332)', () => {
  const wait = (h: number, over: Partial<GcFacts> = {}) => facts({ state: 'waiting_input', stateAt: ago(h), lastEventAt: ago(h), openQuestion: false, ...over });

  it('waiting_input with no card open, past 3× X (72 h for X = 24 h): a candidate, reason stale_wait', () => {
    expect(classifyTab(wait(72), CFG, NOW)).toMatchObject({ action: 'candidate', reason: 'stale_wait' });
    expect(classifyTab(wait(30 * 24), CFG, NOW)).toMatchObject({ action: 'candidate', reason: 'stale_wait' });
  });

  it('before that it still needs the person', () => {
    expect(classifyTab(wait(71), CFG, NOW)).toMatchObject({ action: 'keep', reason: 'needs_you' });
  });

  it('never under three days, even with a short X; three times a long X', () => {
    expect(classifyTab(wait(60), { ...CFG, idle_hours: 2 }, NOW)).toMatchObject({ reason: 'needs_you' });
    expect(classifyTab(wait(100), { ...CFG, idle_hours: 48 }, NOW)).toMatchObject({ reason: 'needs_you' });
    expect(classifyTab(wait(144), { ...CFG, idle_hours: 48 }, NOW)).toMatchObject({ reason: 'stale_wait' });
  });

  it('an open question or permission card holds it, however long; so does a lookup not made', () => {
    expect(classifyTab(wait(300, { openQuestion: true }), CFG, NOW)).toMatchObject({ action: 'keep', reason: 'needs_you' });
    expect(classifyTab(wait(300, { openQuestion: undefined }), CFG, NOW)).toMatchObject({ action: 'keep', reason: 'needs_you' });
  });

  it('only waiting_input: a permission, a login or a dialog keeps waiting on the person', () => {
    for (const state of ['waiting_permission', 'auth_required', 'trust_prompt', 'cli_dialog'] as const) {
      expect(classifyTab(wait(300, { state }), CFG, NOW)).toMatchObject({ action: 'keep', reason: 'needs_you' });
    }
  });

  it('a usage limit, a run, a pin and a card in doing still hold it', () => {
    expect(classifyTab(wait(300, { rateLimited: true }), CFG, NOW)).toMatchObject({ reason: 'needs_you' });
    expect(classifyTab(wait(300, { runActive: true }), CFG, NOW)).toMatchObject({ reason: 'run_active' });
    expect(classifyTab(wait(300, { pinned: true }), CFG, NOW)).toMatchObject({ reason: 'pinned' });
    expect(classifyTab(wait(300, { cardStatus: 'doing' }), CFG, NOW)).toMatchObject({ action: 'keep', reason: 'card_stale' });
    expect(classifyTab(wait(300, { cardStatus: 'doing', cardWaiting: true }), CFG, NOW)).toMatchObject({ action: 'candidate', reason: 'stale_wait' });
  });
});
