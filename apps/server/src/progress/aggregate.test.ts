import { describe, expect, it } from 'vitest';
import { agentOnCard, progressResponse, type EpicProgress, type PullRequestBadge } from '@termhub/mobile-api';
import { setupSchema } from '../setup/schema.js';
import { aggregateCard, aggregateEpic, FEED_KINDS, feedOf, lifecycleOf, selectEpics, withUsage, type FeedRow, type ProgressCardRow, type ProgressEpicPr, type ProgressEpicRow, type ProgressTabRow } from './aggregate.js';

const at = (min: number) => new Date(Date.UTC(2026, 8, 27, 12, 0) + min * 60_000);
const tab = (id: string, state: ProgressTabRow['state']): ProgressTabRow => ({ id, name: `aba ${id}`, machine_name: 'jarvis', state, state_at: at(0), activity: null, activity_verb: null, rate_limited_at: null, automatic: false });
const card = (over: Partial<ProgressCardRow> & { id: string }): ProgressCardRow => ({
  ref: `TER-${over.id}`, title: over.id, type: 'story', status: 'doing', position: 0, column_name: 'Fazendo',
  started_at: null, done_at: null, active_seconds: 0, tab: null, subtasks: [], pull_requests: [], auto: false, ...over,
});
const sub = (id: string, status: 'todo' | 'done', extra: { done_at?: Date; tab?: ProgressTabRow } = {}) => ({ id, ref: `TER-${id}`, status, done_at: extra.done_at ?? null, tab: extra.tab ?? null });
const epic = (cards: ProgressCardRow[], id = 'e1'): ProgressEpicRow => ({ id, ref: `TER-${id}`, title: `Épico ${id}`, project: { id: 'p1', key: 'TER', name: 'termhub' }, cards });

describe('aggregateCard', () => {
  it('counts subtasks as units', () => {
    const c = aggregateCard(card({ id: '2', subtasks: [sub('3', 'done'), sub('4', 'todo'), sub('5', 'todo')] }), true);
    expect(c.units).toEqual({ done: 1, total: 3 });
    expect(c.percent).toBe(33);
  });
  // TER-1069: the app shows them as chips
  it('carries the repositories the card touches, [] when the row has none', () => {
    expect(aggregateCard(card({ id: '2', repo_keys: ['api', 'web'] }), true).repo_keys).toEqual(['api', 'web']);
    expect(aggregateCard(card({ id: '2' }), true).repo_keys).toEqual([]);
  });
  it('counts a card without subtasks as one unit', () => {
    expect(aggregateCard(card({ id: '2' }), true).units).toEqual({ done: 0, total: 1 });
    expect(aggregateCard(card({ id: '2', status: 'done' }), true).percent).toBe(100);
  });
  it('reads a done card with unfinished subtasks as 100 % and done', () => {
    const c = aggregateCard(card({ id: '2', status: 'done', subtasks: [sub('3', 'done'), sub('4', 'todo')] }), true);
    expect(c.units).toEqual({ done: 2, total: 2 });
    expect(c.percent).toBe(100);
    expect(c.estimate).toEqual({ kind: 'done' });
  });
  it('lists the tabs of the card and of its subtasks once, needs-you first', () => {
    const t1 = tab('t1', 'working');
    const t2 = tab('t2', 'waiting_permission');
    const c = aggregateCard(card({ id: '2', tab: t1, subtasks: [sub('3', 'todo', { tab: t2 }), sub('4', 'todo', { tab: t1 })] }), true);
    expect(c.agents?.map((a) => [a.tab_id, a.subtask_ref, a.needs_you])).toEqual([
      ['t2', 'TER-3', true],
      ['t1', null, false],
    ]);
  });
  it('hides agents when the caller cannot read terminals', () => {
    expect(aggregateCard(card({ id: '2', tab: tab('t1', 'working') }), false).agents).toBeNull();
  });
  it('estimates from the subtasks finish times', () => {
    const c = aggregateCard(card({ id: '2', started_at: at(0), subtasks: [sub('3', 'done', { done_at: at(10) }), sub('4', 'done', { done_at: at(20) }), sub('5', 'todo')] }), true);
    expect(c.estimate).toMatchObject({ kind: 'range', basis: 'wall_clock', samples: 2 });
  });
});

describe('aggregateEpic', () => {
  const ranged = (id: string, active: number) => card({ id, active_seconds: active, subtasks: [sub(`${id}a`, 'done'), sub(`${id}b`, 'done'), sub(`${id}c`, 'todo')] });

  it('sums units across cards, backlog included and reported apart', () => {
    const e = aggregateEpic(epic([card({ id: '2', subtasks: [sub('3', 'done'), sub('4', 'todo')] }), card({ id: '5', status: 'backlog', column_name: null })]), true);
    expect(e.units).toEqual({ done: 1, total: 3, backlog_total: 1 });
    expect(e.percent).toBe(33);
  });
  it('orders cards doing, todo, done, backlog, then by position', () => {
    const e = aggregateEpic(epic([card({ id: 'b', status: 'backlog' }), card({ id: 'd', status: 'done' }), card({ id: 't', status: 'todo' }), card({ id: 'x', position: 1 }), card({ id: 'y', position: 0 })]), true);
    expect(e.cards.map((c) => c.id)).toEqual(['y', 'x', 't', 'd', 'b']);
  });
  it('takes the longest range among doing cards, never the sum', () => {
    const e = aggregateEpic(epic([ranged('2', 1200), ranged('6', 2400)]), true);
    // card 6: 1200 s per unit, 1 left → [600, 2400]; card 2: [300, 1200]
    expect(e.estimate).toEqual({ kind: 'range', low_s: 600, high_s: 2400, basis: 'agent_time', samples: 2 });
  });
  it('counts open cards without an estimate', () => {
    const e = aggregateEpic(epic([ranged('2', 1200), card({ id: '7', status: 'todo' }), card({ id: '8' }), card({ id: '9', status: 'backlog' })]), true);
    expect(e.cards_without_estimate).toBe(2);
  });
  it('is done when every card is done', () => {
    expect(aggregateEpic(epic([card({ id: '2', status: 'done' })]), true).estimate).toEqual({ kind: 'done' });
  });
  it('counts distinct agents by state', () => {
    const t1 = tab('t1', 'working');
    const e = aggregateEpic(epic([card({ id: '2', tab: t1 }), card({ id: '3', tab: tab('t2', 'waiting_input'), subtasks: [sub('4', 'todo', { tab: t1 })] }), card({ id: '5', tab: tab('t3', null) })]), true);
    expect(e.agents).toEqual({ working: 1, needs_you: 1, idle: 1 });
  });
});

describe('CI summary', () => {
  const badge = (over: Partial<PullRequestBadge>): PullRequestBadge => ({
    number: 1, url: 'u', title: 't', state: 'open', draft: false, ci_state: 'passed',
    ci_summary: { total: 1, passed: 1, failed: 0, running: 0, failing: [] }, deploy_state: 'none', deploy_url: null, ...over,
  });
  it('is null when no card has a PR', () => {
    expect(aggregateEpic(epic([card({ id: '2' })]), true).ci).toBeNull();
  });
  it('counts PRs once per number across cards', () => {
    const shared = badge({ number: 7, ci_state: 'failed' });
    const e = aggregateEpic(epic([
      card({ id: '2', pull_requests: [shared, badge({ number: 8, ci_state: 'running' })] }),
      card({ id: '3', pull_requests: [shared, badge({ number: 9, state: 'merged', deploy_state: 'passed' }), badge({ number: 10, state: 'merged', deploy_state: 'failed' })] }),
    ]), true);
    expect(e.ci).toEqual({ open: 2, failed: 2, running: 1, deployed: 1 });
    expect(e.cards[0].pull_requests.map((p) => p.number)).toEqual([7, 8]);
  });
});

describe('selectEpics', () => {
  const doing = aggregateEpic(epic([card({ id: '2' })], 'a'), true);
  const todoOnly = aggregateEpic(epic([card({ id: '3', status: 'todo' })], 'b'), true);
  const empty = aggregateEpic(epic([], 'c'), true);
  const finished = aggregateEpic(epic([card({ id: '4', status: 'done' })], 'd'), true);
  const waiting = aggregateEpic(epic([card({ id: '5', tab: tab('t9', 'waiting_input') })], 'e'), true);

  it('active keeps epics with a card in doing, needs-you first', () => {
    expect(selectEpics([doing, todoOnly, empty, finished, waiting], 'active').map((e) => e.id)).toEqual(['e', 'a']);
  });
  it('all keeps every epic with cards, finished ones last', () => {
    expect(selectEpics([finished, todoOnly, doing, empty], 'all').map((e) => e.id)).toEqual(['a', 'b', 'd']);
  });
});

// TER-1150: Pedro's E2 vanished from the panel with its four stories in Feito while the integrator still took the
// epic branch to main: an automatic epic stays on the active panel until it is in the code and delivered
describe('the automatic epic lifecycle (TER-1150)', () => {
  const setup = setupSchema.parse({ repo: { integration_id: 'i1', full_name: 'o/r', base_branch: 'main', deploy_workflow: 'deploy.yml' }, automation: { enabled: true, autonomy: 'release' } });
  const BRANCH = 'epic/TER-e1-epico-e1';
  const epicPr = (over: Partial<ProgressEpicPr> = {}): ProgressEpicPr => ({
    number: 80, url: 'https://github.com/o/r/pull/80', title: 'TER-e1: integrate', state: 'open', draft: false, ci_state: 'running',
    ci_summary: { total: 0, passed: 0, failed: 0, running: 0, failing: [] }, deploy_state: 'none', deploy_url: null, release_runs: [], head_ref: BRANCH, changed_level: null, mention_only: false, ...over,
  });
  const auto = (cards: ProgressCardRow[], over: Partial<ProgressEpicRow> = {}): ProgressEpicRow => ({ ...epic(cards), status: 'doing', auto: true, started_at: at(0), done_at: null, pull_requests: [], ...over });
  const withLife = (row: ProgressEpicRow) => ({ ...aggregateEpic(row, true), lifecycle: lifecycleOf(row, setup) });
  const allDone = [card({ id: '2', status: 'done' }), card({ id: '3', status: 'done' })];

  it('every story done and the epic PR open: integrating, with the PR, and still on the active panel', () => {
    const e = withLife(auto(allDone, { pull_requests: [epicPr()] }));
    expect(e.lifecycle).toMatchObject({ phase: 'integrating', branch: BRANCH, started_at: at(0).toISOString(), pull_request: { number: 80 }, failure: null });
    expect(e.lifecycle!.pull_request).not.toHaveProperty('head_ref');
    expect(selectEpics([e], 'active').map((x) => x.id)).toEqual(['e1']);
    expect(() => progressResponse.parse({ epics: [e], generated_at: at(0).toISOString() })).not.toThrow();
  });

  it('merged and deploying stays; a failed deploy stays and says why; done leaves the active panel and sorts last in all', () => {
    const delivering = withLife(auto(allDone, { pull_requests: [epicPr({ state: 'merged', deploy_state: 'running' })] }));
    expect(delivering.lifecycle!.phase).toBe('delivering');
    const failed = withLife(auto(allDone, { id: 'e2', ref: 'TER-e2', pull_requests: [epicPr({ state: 'merged', deploy_state: 'failed', head_ref: 'epic/TER-e2-epico-e1' })] }));
    expect(failed.lifecycle).toMatchObject({ phase: 'failed', failure: 'deploy' });
    const done = withLife(auto(allDone, { id: 'e3', ref: 'TER-e3', status: 'done', done_at: at(90) }));
    expect(done.lifecycle).toMatchObject({ phase: 'done', done_at: at(90).toISOString() });
    expect(selectEpics([done, delivering, failed], 'active').map((x) => x.id)).toEqual(['e1', 'e2']);
    expect(selectEpics([done, delivering], 'all').map((x) => x.id)).toEqual(['e1', 'e3']);
  });

  it('a manual epic has no lifecycle and keeps the old rule', () => {
    const row = { ...epic(allDone), status: 'doing' as const, auto: false, pull_requests: [] };
    expect(lifecycleOf(row, setup)).toBeNull();
    expect(selectEpics([withLife(row)], 'active')).toEqual([]);
  });
});

describe('an agent waiting on its own background work (TER-644)', () => {
  it('is sent as working with background: true, so an app that predates the state still parses it, and counts as working', () => {
    const e = aggregateEpic(epic([card({ id: '2', tab: tab('t1', 'waiting_background') }), card({ id: '3', tab: tab('t2', 'working') })]), true);
    expect(e.cards[0]!.agents![0]).toMatchObject({ state: 'working', background: true, needs_you: false });
    expect(e.cards[1]!.agents![0]).toMatchObject({ state: 'working', background: false });
    expect(e.agents).toEqual({ working: 2, needs_you: 0, idle: 0 });
    // the shared contract accepts it, and an older payload without the flag reads as false
    expect(() => progressResponse.parse({ epics: [e], generated_at: at(0).toISOString() })).not.toThrow();
    const { background: _b, ...older } = e.cards[0]!.agents![0]!;
    expect(agentOnCard.parse(older).background).toBe(false);
  });
});

describe('an agent that ended its turn with a report (TER-972)', () => {
  it('is sent as idle with finished: true, so an app that predates the state shows it stopped, and counts as idle', () => {
    const e = aggregateEpic(epic([card({ id: '2', tab: tab('t1', 'finished') }), card({ id: '3', tab: tab('t2', 'idle') })]), true);
    expect(e.cards[0]!.agents![0]).toMatchObject({ state: 'idle', finished: true, background: false, needs_you: false });
    expect(e.cards[1]!.agents![0]).toMatchObject({ state: 'idle', finished: false });
    expect(e.agents).toEqual({ working: 0, needs_you: 0, idle: 2 });
    // the shared contract accepts it, and an older payload without the flag reads as false
    expect(() => progressResponse.parse({ epics: [e], generated_at: at(0).toISOString() })).not.toThrow();
    const { finished: _f, ...older } = e.cards[0]!.agents![0]!;
    expect(agentOnCard.parse(older).finished).toBe(false);
  });
});

describe('automatic tabs and the feed', () => {
  it('flags the agent of a tab an automatic run started', () => {
    const c = aggregateCard(card({ id: '2', tab: { ...tab('t1', 'working'), automatic: true }, subtasks: [sub('3', 'todo', { tab: tab('t2', 'working') })] }), true);
    expect(c.agents?.map((a) => [a.tab_id, a.automatic])).toEqual([['t1', true], ['t2', false]]);
    expect(agentOnCard.parse(c.agents![0]).automatic).toBe(true);
  });

  const row = (id: string, kind: FeedRow['event']['kind'], payload: FeedRow['event']['payload'] = {}, over: Partial<FeedRow> = {}): FeedRow => ({
    event: { id, project_id: 'p1', task_id: 't1', run_id: 'r1', kind, payload, created_at: at(Number(id)).toISOString() },
    ref: 'TER-9', epic: 'Épico', machine: 'jarvis', account: 'pessoal', tab_id: 'tab1', branch: 'auto/ter-9',
    ...over,
  });

  it('keeps the order it is given (newest first) and carries the facts of each line', () => {
    const feed = feedOf([row('3', 'merged', { pr: 7, url: 'https://x/pr/7' }), row('2', 'run_started', { branch: 'auto/other' }), row('1', 'release_ok', { workflow: 'npm', version: '1.2.3' })], 'pt-BR');
    expect(feed.map((e) => e.id)).toEqual(['3', '2', '1']);
    expect(feed[0]).toMatchObject({ kind: 'merged', ref: 'TER-9', pr: 7, url: 'https://x/pr/7', reason_text: null });
    expect(feed[1]).toMatchObject({ machine: 'jarvis', account: 'pessoal', branch: 'auto/other', tab_id: 'tab1' });
    expect(feed[2]).toMatchObject({ workflow: 'npm', version: '1.2.3' });
  });

  it("TER-1117: the trust dialog answered in the project's own folder names the tab, in the reader's language", () => {
    const own = (locale: 'pt-BR' | 'en') => feedOf([row('1', 'trust_auto_accepted', { tab_id: 'tab2', tab_name: 'api', folder: 'project' }, { ref: null })], locale)[0];
    expect(own('pt-BR')).toMatchObject({ tab_id: 'tab2', reason_text: 'Aba api: pasta do projeto confiada sozinha' });
    expect(own('en').reason_text).toBe('Tab api: project folder trusted automatically');
    // a run's worktree keeps its card line
    expect(feedOf([row('1', 'trust_auto_accepted', { tab_id: 'tab1' })], 'pt-BR')[0].reason_text).toBeNull();
  });

  it('TER-1230: the worktree collector lines name the worktree, the machine, the space freed or why it stays', () => {
    const line = (kind: 'worktree_collected' | 'worktree_gc_kept', p: Record<string, string | number | null>, locale: 'pt-BR' | 'en' = 'pt-BR') =>
      feedOf([row('1', kind, { path: '/home/u/.termhub/worktrees/p1/TER-12', machine: 'jarvis', ...p })], locale)[0].reason_text;
    expect(line('worktree_collected', { mode: 'live', size_kb: 1536 })).toBe('Worktree TER-12 removida em jarvis: liberou 1,5 MB');
    expect(line('worktree_collected', { mode: 'live', size_kb: 3 * 1024 * 1024 }, 'en')).toBe('Worktree TER-12 removed on jarvis: freed 3 GB');
    expect(line('worktree_collected', { mode: 'dry', size_kb: null })).toBe('Teste do coletor de worktrees, nada foi removido: a worktree TER-12 em jarvis seria removida');
    expect(line('worktree_gc_kept', { reason: 'unpushed' })).toBe('Worktree TER-12 mantida em jarvis: tem commits que não estão no remoto');
  });

  it('TER-1333: a live removal says whether the local branch went, and a card back in progress is told where to recreate it', () => {
    const line = (kind: 'worktree_collected' | 'worktree_gc_reopened', p: Record<string, string | number | boolean | null>, locale: 'pt-BR' | 'en' = 'pt-BR') =>
      feedOf([row('1', kind, { path: '/home/u/.termhub/worktrees/p1/TER-12', machine: 'jarvis', branch: 'TER-12-x', ...p })], locale)[0].reason_text;
    expect(line('worktree_collected', { mode: 'live', size_kb: 1536, branch_deleted: true })).toBe('Worktree TER-12 removida em jarvis: liberou 1,5 MB. Branch local TER-12-x apagado');
    expect(line('worktree_collected', { mode: 'live', size_kb: 1536, branch_deleted: true }, 'en')).toBe('Worktree TER-12 removed on jarvis: freed 1.5 MB. Local branch TER-12-x deleted');
    expect(line('worktree_collected', { mode: 'live', size_kb: 1536, branch_deleted: false })).toContain('Branch local TER-12-x mantido');
    expect(line('worktree_collected', { mode: 'live', size_kb: 1536, branch_deleted: null })).toBe('Worktree TER-12 removida em jarvis: liberou 1,5 MB');
    expect(line('worktree_gc_reopened', {})).toContain('recrie a partir do branch TER-12-x');
    expect(line('worktree_gc_reopened', {}, 'en')).not.toContain('recrie');
  });

  it('writes the escalation reason in the reader language, with a fallback for an unknown one', () => {
    const [pt, en, unknown] = [feedOf([row('1', 'escalated', { reason: 'trust_prompt' })], 'pt-BR')[0], feedOf([row('1', 'escalated', { reason: 'trust_prompt' })], 'en')[0], feedOf([row('1', 'escalated', { reason: 'novo' })], 'pt-BR')[0]];
    expect(pt.reason_text).toContain('confiança');
    expect(en.reason_text).not.toBe(pt.reason_text);
    expect(unknown.reason_text).toBe('O trabalho automático parou e espera você.');
  });

  it('TER-1011: an automatic answer or an escalation carries why, its rule or precedent and the score', () => {
    const [answered, escalated, en, plain] = [
      feedOf([row('1', 'question_answered', { via: 'repeat', why: 'precedent', rule_ref: 'decision:d1', score: 0.99 })], 'pt-BR')[0],
      feedOf([row('1', 'escalated', { reason: 'question_unanswered', why: 'weak_precedent', rule_ref: 'decision:d2', score: 0.91 })], 'pt-BR')[0],
      feedOf([row('1', 'permission_auto_approved', { tool: 'WebFetch', why: 'allow_rule', rule_ref: 'WebFetch' })], 'en')[0],
      feedOf([row('1', 'merged', {})], 'pt-BR')[0],
    ];
    expect(answered).toMatchObject({ why_text: 'respondida com uma decisão sua de antes', rule_ref: 'decision:d1', score: 0.99 });
    expect(escalated).toMatchObject({ why_text: expect.stringContaining('não era próxima'), rule_ref: 'decision:d2', score: 0.91 });
    expect(en).toMatchObject({ why_text: 'allowed by a project rule', rule_ref: 'WebFetch', score: null });
    expect(plain).toMatchObject({ why_text: null, rule_ref: null, score: null });
  });

  it('names the PR head a conflict escalation is about, and why it was sent (TER-1016)', () => {
    const sha = 'a058efd2f842aecb5ba60bcf8f56ff51eb80ae6f';
    const text = (payload: Record<string, unknown>, locale: 'pt-BR' | 'en' = 'pt-BR') => feedOf([row('1', 'escalated', { reason: 'conflict_cap', pr: 397, ...payload })], locale)[0].reason_text;
    expect(text({ sha, attempts: 3 })).toBe('O PR continua com conflito em a058efd depois das tentativas de correção; resolva o conflito e o termhub mescla quando o CI ficar verde.');
    expect(text({ sha, cause: 'fixer_no_push' })).toContain('A correção do conflito em a058efd terminou sem push');
    expect(text({ sha, cause: 'run_done_no_push' })).toContain('A execução terminou, mas o PR continua com conflito em a058efd');
    expect(text({ sha, cause: 'run_done_no_push' }, 'en')).toContain('still in conflict at a058efd');
    // an older event without a head keeps the reason's own text
    expect(text({})).toBe('O PR continua com conflito depois das tentativas de correção; resolva o conflito e o termhub mescla quando o CI ficar verde.');
  });

  it('gives a failed start its reason in the reader language, and no reason to any other block (TER-987)', () => {
    const start = { code: 'LAUNCH_FAILED', stage: 'start', message: 'A máquina não respondeu', message_en: 'The machine did not answer' };
    expect(feedOf([row('1', 'run_blocked', start)], 'pt-BR')[0].reason_text).toBe('A máquina não respondeu');
    expect(feedOf([row('1', 'run_blocked', start)], 'en')[0].reason_text).toBe('The machine did not answer');
    expect(feedOf([row('1', 'run_blocked', { code: 'LAUNCH_FAILED', stage: 'start', message: 'só pt' })], 'en')[0].reason_text).toBe('só pt');
    expect(feedOf([row('1', 'run_blocked', { code: 'X', reason: 'agent_exited' })], 'pt-BR')[0].reason_text).toBeNull();
  });

  it('says why a card was untagged when its ticket already had work going on, and nothing for a person untagging it (TER-1110)', () => {
    const found = { via: 'existing_work', message: 'Já há trabalho em andamento neste ticket: a aba x', message_en: 'This ticket already has work in progress: the tab x' };
    expect(feedOf([row('1', 'untagged', found)], 'pt-BR')[0].reason_text).toBe('Já há trabalho em andamento neste ticket: a aba x');
    expect(feedOf([row('1', 'untagged', found)], 'en')[0].reason_text).toBe('This ticket already has work in progress: the tab x');
    expect(feedOf([row('1', 'untagged', { via: 'web', cards: 1 })], 'pt-BR')[0].reason_text).toBeNull();
  });

  it('says why a run was cancelled, in the reader language, and nothing for a reason it does not know (TER-974)', () => {
    expect(feedOf([row('1', 'run_cancelled', { reason: 'tab_closed' })], 'pt-BR')[0].reason_text).toBe('a aba foi fechada');
    expect(feedOf([row('1', 'run_cancelled', { reason: 'untagged' })], 'en')[0].reason_text).toBe('the card left automatic work');
    expect(feedOf([row('1', 'run_cancelled', { reason: 'novo' })], 'pt-BR')[0].reason_text).toBeNull();
    expect(FEED_KINDS).toEqual(expect.arrayContaining(['run_cancelled', 'permission_auto_approved', 'guard_blocked']));
  });

  it('says a run_done took over a blocked run, in the reader language; any other run_done has no reason (TER-1049)', () => {
    const adopted = { via: 'pull_request_after_blocked', pr_url: 'https://x/pr/9' };
    expect(feedOf([row('1', 'run_done', adopted)], 'pt-BR')[0].reason_text).toBe('PR aberto depois do bloqueio; o automático acompanha até o merge');
    expect(feedOf([row('1', 'run_done', adopted)], 'en')[0].reason_text).toBe('PR opened after the block; automatic work follows it until the merge');
    expect(feedOf([row('1', 'run_done', { via: 'pull_request' })], 'pt-BR')[0].reason_text).toBeNull();  });

  it('names the branch a merge landed on', () => {
    expect(feedOf([row('1', 'merged', { base: 'main', branch: 'zzz' })], 'pt-BR')[0].branch).toBe('main');
  });
});

describe('withUsage', () => {
  const epic = (cards: string[]) => ({ id: 'e1', cards: cards.map((id) => ({ id, usage: null })), usage: null }) as unknown as EpicProgress;

  it('puts each card its totals and the epic its own plus its cards\'; nothing priced stays null', () => {
    const out = withUsage(epic(['c1', 'c2', 'c3']), new Map([['c1', { tokens: 10, cost_usd: null }], ['c2', { tokens: 5, cost_usd: 0.25 }], ['e1', { tokens: 1, cost_usd: 0.5 }]]));
    expect(out.cards.map((c) => c.usage)).toEqual([{ tokens: 10, cost_usd: null }, { tokens: 5, cost_usd: 0.25 }, null]);
    expect(out.usage).toEqual({ tokens: 16, cost_usd: 0.75 });
    expect(withUsage(epic(['c1']), new Map([['c1', { tokens: 0, cost_usd: null }]])).usage).toEqual({ tokens: 0, cost_usd: null });
    expect(withUsage(epic(['c9']), new Map([['c1', { tokens: 1, cost_usd: 1 }]])).usage).toBeNull();
  });
});
