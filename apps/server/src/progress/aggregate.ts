import type { AgentOnCard, AutomationFeedEvent, CardProgress, EpicLifecycle, EpicProgress, ProgressEstimate, ProgressScope, ProgressUsage, PullRequestBadge } from '@termhub/mobile-api';
import type { TabState, TaskType } from '../db/repositories/types.js';
import { epicBranchName } from '../automation/branches.js';
import { epicPhaseOf, epicPullsOf } from '../automation/epic-phase.js';
import type { MergeWait } from '../automation/merge-wait.js';
import type { ProjectSetupData } from '../setup/schema.js';
import type { AutomationEvent } from '../db/repositories/index.js';
import { escalationEventText } from '../automation/escalation-text.js';
import { t, tk, type Locale } from '../i18n/index.js';
import { whyText } from '../automation/why.js';
import { NEEDS_YOU, contractStateOf } from '../monitor/state.js';
import { estimateCard } from './estimate.js';

type TaskStatus = 'backlog' | 'todo' | 'doing' | 'done';
type Range = Extract<ProgressEstimate, { kind: 'range' }>;

export interface ProgressTabRow {
  id: string;
  name: string;
  machine_name: string;
  state: TabState | null;
  state_at: Date | null;
  activity: string | null;
  activity_verb: string | null;
  rate_limited_at: Date | null;
  /** started by an automatic run (any `automation_runs` row names it) */
  automatic: boolean;
}
export interface ProgressSubtaskRow { id: string; ref: string; status: TaskStatus; done_at: Date | null; tab: ProgressTabRow | null }
export interface ProgressCardRow {
  id: string;
  ref: string;
  title: string;
  type: string;
  status: TaskStatus;
  position: number;
  column_name: string | null;
  started_at: Date | null;
  done_at: Date | null;
  active_seconds: number;
  tab: ProgressTabRow | null;
  subtasks: ProgressSubtaskRow[];
  pull_requests: PullRequestBadge[];
  auto: boolean;
  /** multi-repo R8 (TER-1069): the repositories the card touches; [] = the project's single repository */
  repo_keys?: string[];
}
/** One of the epic's own PRs, with what its lifecycle reads (TER-1150). */
export interface ProgressEpicPr extends PullRequestBadge {
  head_ref: string;
  changed_level: string | null;
  mention_only: boolean;
}
export interface ProgressEpicRow {
  id: string;
  ref: string;
  title: string;
  project: { id: string; key: string; name: string };
  cards: ProgressCardRow[];
  /** TER-1150: absent on rows built before the lifecycle (tests); an epic without them has no lifecycle */
  status?: TaskStatus;
  auto?: boolean;
  started_at?: Date | null;
  done_at?: Date | null;
  pull_requests?: ProgressEpicPr[];
}

const STATUS_ORDER: Record<TaskStatus, number> = { doing: 0, todo: 1, done: 2, backlog: 3 };
const iso = (d: Date | null) => d?.toISOString() ?? null;
const percentOf = (u: { done: number; total: number }) => (u.total === 0 ? 0 : Math.round((u.done / u.total) * 100));

/** Each subtask is a unit; a card without subtasks is one; a done card has all its units done (spec D3). */
function unitsOf(card: ProgressCardRow): { done: number; total: number } {
  const total = card.subtasks.length || 1;
  if (card.status === 'done') return { done: total, total };
  if (card.subtasks.length === 0) return { done: 0, total };
  return { done: card.subtasks.filter((s) => s.status === 'done').length, total };
}

function agentOf(tab: ProgressTabRow, subtaskRef: string | null): AgentOnCard {
  return {
    tab_id: tab.id,
    tab_name: tab.name,
    machine_name: tab.machine_name,
    subtask_ref: subtaskRef,
    // the contract's state predates the newer states: each travels as an older one, flagged (contractStateOf)
    ...contractStateOf(tab.state),
    state_at: iso(tab.state_at),
    needs_you: tab.state !== null && NEEDS_YOU.includes(tab.state),
    activity: tab.activity,
    activity_verb: tab.activity_verb,
    rate_limited: tab.rate_limited_at !== null,
    automatic: tab.automatic,
  };
}

/** The card's own tab, then each subtask's, each tab once; the ones waiting for the user first. */
function agentsOf(card: ProgressCardRow): AgentOnCard[] {
  const byTab = new Map<string, AgentOnCard>();
  if (card.tab) byTab.set(card.tab.id, agentOf(card.tab, null));
  for (const s of card.subtasks) if (s.tab && !byTab.has(s.tab.id)) byTab.set(s.tab.id, agentOf(s.tab, s.ref));
  return [...byTab.values()].sort((a, b) => Number(b.needs_you) - Number(a.needs_you));
}

export function aggregateCard(card: ProgressCardRow, includeAgents: boolean): CardProgress {
  const units = unitsOf(card);
  const finished = (card.subtasks.length > 0 ? card.subtasks.map((s) => s.done_at) : [card.done_at]).filter((d): d is Date => d !== null);
  return {
    id: card.id,
    ref: card.ref,
    title: card.title,
    type: card.type,
    status: card.status,
    column_name: card.column_name,
    units,
    percent: percentOf(units),
    started_at: iso(card.started_at),
    done_at: iso(card.done_at),
    active_seconds: card.active_seconds,
    estimate: estimateCard({ status: card.status, units, active_seconds: card.active_seconds, started_at: card.started_at, unit_done_at: finished }),
    agents: includeAgents ? agentsOf(card) : null,
    pull_requests: card.pull_requests,
    auto: card.auto,
    repo_keys: card.repo_keys ?? [],
    usage: null,
  };
}

/** The longest range among the cards in doing: they run in parallel, so never a sum (spec D5). */
function epicEstimate(cards: CardProgress[]): ProgressEstimate {
  if (cards.length > 0 && cards.every((c) => c.status === 'done')) return { kind: 'done' };
  const doing = cards.filter((c) => c.status === 'doing');
  const ranges = doing.map((c) => c.estimate).filter((e): e is Range => e.kind === 'range');
  if (ranges.length === 0) return { kind: 'none', reason: doing.length > 0 ? 'few_samples' : 'not_started' };
  return {
    kind: 'range',
    low_s: Math.max(...ranges.map((r) => r.low_s)),
    high_s: Math.max(...ranges.map((r) => r.high_s)),
    basis: ranges.every((r) => r.basis === 'agent_time') ? 'agent_time' : 'wall_clock',
    samples: Math.min(...ranges.map((r) => r.samples)),
  };
}

function agentCounts(cards: CardProgress[]): { working: number; needs_you: number; idle: number } {
  const byTab = new Map<string, AgentOnCard>();
  for (const c of cards) for (const a of c.agents ?? []) byTab.set(a.tab_id, a);
  const counts = { working: 0, needs_you: 0, idle: 0 };
  for (const a of byTab.values()) {
    if (a.needs_you) counts.needs_you++;
    else if (a.state === 'working') counts.working++;
    else counts.idle++;
  }
  return counts;
}

/** Each PR counted once by number across the epic's cards (spec 2026-09-26 progress-panel §5.2). */
function ciSummary(cards: CardProgress[]): EpicProgress['ci'] {
  const byNumber = new Map<number, PullRequestBadge>();
  for (const c of cards) for (const p of c.pull_requests) byNumber.set(p.number, p);
  if (byNumber.size === 0) return null;
  const ci = { open: 0, failed: 0, running: 0, deployed: 0 };
  for (const p of byNumber.values()) {
    if (p.state === 'open') ci.open++;
    if ((p.state === 'open' && p.ci_state === 'failed') || p.deploy_state === 'failed' || p.release_runs?.some((r) => r.state === 'failed')) ci.failed++;
    if ((p.state === 'open' && p.ci_state === 'running') || p.deploy_state === 'running') ci.running++;
    if (p.deploy_state === 'passed') ci.deployed++;
  }
  return ci;
}

export function aggregateEpic(epic: ProgressEpicRow, includeAgents: boolean): EpicProgress {
  const ordered = [...epic.cards].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.position - b.position);
  const cards = ordered.map((c) => aggregateCard(c, includeAgents));
  const units = { done: 0, total: 0, backlog_total: 0 };
  for (const c of cards) {
    units.done += c.units.done;
    units.total += c.units.total;
    if (c.status === 'backlog') units.backlog_total += c.units.total;
  }
  return {
    id: epic.id,
    ref: epic.ref,
    title: epic.title,
    project: epic.project,
    units,
    percent: percentOf(units),
    estimate: epicEstimate(cards),
    cards_without_estimate: cards.filter((c) => (c.status === 'todo' || c.status === 'doing') && c.estimate.kind === 'none').length,
    agents: includeAgents ? agentCounts(cards) : null,
    cards,
    ci: ciSummary(cards),
    ci_error: null,
    usage: null,
    lifecycle: null,
  };
}

/**
 * The automatic tabs' tokens and cost (spec D23) on each card, and on the epic: its own (the integrator's)
 * plus its cards'. A card or epic with nothing metered keeps `usage: null`. `cost_usd` is the sum of the
 * priced parts, null when nothing was priced (a Codex tab, an unknown model): "—" on screen.
 */
export function withUsage(epic: EpicProgress, totals: Map<string, ProgressUsage>): EpicProgress {
  if (totals.size === 0) return epic;
  let sum: ProgressUsage | null = null;
  const add = (u: ProgressUsage | undefined) => {
    if (!u) return;
    const cost = sum?.cost_usd ?? null;
    sum = { tokens: (sum?.tokens ?? 0) + u.tokens, cost_usd: u.cost_usd === null ? cost : (cost ?? 0) + u.cost_usd };
  };
  add(totals.get(epic.id));
  const cards = epic.cards.map((c) => {
    const u = totals.get(c.id);
    add(u);
    return u ? { ...c, usage: u } : c;
  });
  return { ...epic, cards, usage: sum };
}

/**
 * TER-1150: where an automatic epic is in its life, for the panel; null for a manual one. `wait`: the merge
 * executor's hold on the epic PR (its fix caps say the CI or the conflict outlasted the fixes).
 */
export function lifecycleOf(epic: ProgressEpicRow, setup: ProjectSetupData, wait: MergeWait | null = null): EpicLifecycle | null {
  if (!epic.auto || !epic.status) return null;
  let branch: string | null = null;
  try {
    branch = epicBranchName(setup.automation.epic_branch_pattern, epic);
  } catch {
    // a pattern that gives no valid name: every PR of the epic counts as its own
  }
  const prs = epicPullsOf(
    (epic.pull_requests ?? []).map((p) => ({ ...p, release_runs: (p.release_runs ?? []).map((r) => ({ ...r, version: r.version ?? null })) })),
    branch,
  );
  const { phase, failure, pr } = epicPhaseOf({ status: epic.status, cards: epic.cards.map((c) => ({ type: c.type as TaskType, status: c.status })), epicPrs: prs, setup, wait });
  let pull_request: PullRequestBadge | null = null;
  if (pr) {
    const { head_ref: _h, changed_level: _c, mention_only: _m, ...badge } = pr;
    pull_request = badge;
  }
  return { phase, branch, started_at: iso(epic.started_at ?? null), done_at: iso(epic.done_at ?? null), pull_request, failure };
}

/** Phases in which an epic stays on the active panel even with no card in doing: it is not in the code yet (TER-1150). */
const STILL_ACTIVE: ReadonlyArray<EpicLifecycle['phase']> = ['integrating', 'delivering', 'failed'];

/** active: epics with a card in doing; all: every epic with cards, finished last. Needs-you first, then working agents, then ref. */
export function selectEpics(epics: EpicProgress[], scope: ProgressScope): EpicProgress[] {
  // TER-1150: an automatic epic integrating or delivering stays on the active panel; it leaves only once done
  const active = (e: EpicProgress) => e.cards.some((c) => c.status === 'doing') || (!!e.lifecycle && STILL_ACTIVE.includes(e.lifecycle.phase));
  const kept = epics.filter((e) => e.cards.length > 0 && (scope === 'all' || active(e)));
  const finished = (e: EpicProgress) => Number(e.lifecycle ? e.lifecycle.phase === 'done' : e.estimate.kind === 'done');
  return kept.sort(
    (a, b) =>
      finished(a) - finished(b) ||
      (b.agents?.needs_you ?? 0) - (a.agents?.needs_you ?? 0) ||
      (b.agents?.working ?? 0) - (a.agents?.working ?? 0) ||
      a.ref.localeCompare(b.ref, undefined, { numeric: true }),
  );
}

/** The kinds the clients have a line for: the feed's 50 count only these (an event the clients would skip must not use a slot). */
export const FEED_KINDS = [
  'run_started', 'run_resumed', 'run_done', 'run_blocked', 'question_answered', 'escalated', 'pr_opened', 'merged', 'merge_needs_approval', 'deploy_ok', 'deploy_failed',
  'release_ok', 'release_failed', 'quota_hit', 'quota_reset', 'paused', 'resumed', 'budget_hit', 'budget_warning', 'ci_fix_requested', 'worktree_cleanup',
  'automation_on', 'automation_off', 'setup_changed', 'tagged', 'untagged', 'machine_opt_in', 'machine_opt_out',
  // TER-974: a cancelled run, and the TER-993 lines both clients already write; TER-1011: every
  // automatic answer is in the feed with its why, permissions included
  'run_cancelled', 'permission_auto_approved', 'guard_blocked',
  // TER-1025
  'deploy_retried', 'github_wait', 'trust_auto_accepted',
  // TER-1120: a base workflow cancelled without a runner (the app's feed skips it until it has a line)
  'workflow_no_runner',
  // TER-1137: a memory write over its hourly quota queued, or dropped (the app's feed skips them until it has a line)
  'memory_queued', 'memory_dropped',
  // TER-1138: an idle tab closed by itself (the app's feed skips it until it has a line)
  'tab_auto_closed',
  // TER-1171: the tab GC (the app's feed skips them until it has a line)
  'tab_gc_warned', 'tab_gc_kept', 'tab_collected',
  // TER-1150: an automatic epic's birth and death
  'epic_started', 'epic_done',
  // TER-1071: repositories found in, or gone from, the project's folder (the app's feed skips them until it has a line)
  'repo_discovered', 'repo_missing',
  // TER-1230: the finished-worktree collector (the app's feed skips them until it has a line)
  'worktree_collected', 'worktree_gc_kept',
  // TER-1333: a card back in progress whose worktree was removed (the app's feed skips it until it has a line)
  'worktree_gc_reopened',
] as const satisfies readonly AutomationEvent['kind'][];

/** Why a run was cancelled (`run_cancelled.reason`, follower's UNTAGGED / TAB_CLOSED), as the feed says it. */
const CANCEL_TEXT: Record<string, string> = {
  untagged: tk('o card saiu do automático'),
  tab_closed: tk('a aba foi fechada'),
};

/** A queued or dropped memory write (TER-1137): what, how many, and why it was dropped. */
function memoryTextOf(e: AutomationEvent, p: Record<string, unknown>, locale: Locale): string {
  const n = num(p.count) ?? 1;
  const lesson = p.what === 'lesson';
  if (e.kind === 'memory_queued') return lesson ? t(locale, 'Memória: lições na fila ({{n}})', { n }) : t(locale, 'Memória: anotações na fila ({{n}})', { n });
  if (p.reason === 'note_full') return t(locale, 'Memória: lição descartada, a anotação do projeto está cheia');
  return lesson ? t(locale, 'Memória: lições descartadas, fila cheia ({{n}})', { n }) : t(locale, 'Memória: anotações descartadas, fila cheia ({{n}})', { n });
}

/**
 * TER-1138: an idle tab closed by itself — which, where, after how long or because the machine had no room —
 * and that its session is resumed in the same folder. Names and counts only.
 */
function tabClosedTextOf(p: Record<string, unknown>, locale: Locale): string {
  const vars = { tab: str(p.tab) ?? '—', machine: str(p.machine) ?? '—', hours: num(p.hours) ?? 0 };
  const head =
    p.reason === 'no_room'
      ? t(locale, 'Aba {{tab}} fechada sozinha: {{machine}} sem folga, parada há {{hours}} h', vars)
      : t(locale, 'Aba {{tab}} fechada sozinha em {{machine}}: parada há {{hours}} h', vars);
  return `${head}. ${t(locale, 'A sessão pode ser retomada na mesma pasta (--continue)')}`;
}

/** TER-1171: why the tab GC collects a tab, as the feed says it. */
const GC_WHY: Record<string, string> = {
  idle: tk('parada'),
  error: tk('com erro'),
  over_cap: tk('acima do limite de abas da máquina'),
  no_room: tk('máquina sem folga'),
  card_stale: tk('parada com o card em andamento'),
  stale_wait: tk('esperando resposta sem pergunta aberta'),
};

/** TER-1171: the tab GC's lines. A dry run says nothing was closed. Names, reasons and counts only. */
function tabGcTextOf(e: AutomationEvent, p: Record<string, unknown>, locale: Locale): string {
  const why = str(p.reason) && GC_WHY[str(p.reason)!] ? t(locale, GC_WHY[str(p.reason)!]!) : '—';
  const vars = { tab: str(p.tab) ?? '—', machine: str(p.machine) ?? '—', hours: num(p.hours) ?? 0, minutes: num(p.minutes) ?? 0, why };
  let line: string;
  if (e.kind === 'tab_gc_kept') line = p.why === 'activity' ? t(locale, 'Aba {{tab}} mantida: voltou a ter atividade', vars) : t(locale, 'Aba {{tab}} mantida', vars);
  else if (e.kind === 'tab_gc_warned') line = t(locale, 'Aba {{tab}} em {{machine}} será fechada em {{minutes}} min: {{why}} há {{hours}} h', vars);
  else if (p.reason === 'session_gone') line = t(locale, 'Aba {{tab}} removida: a sessão do terminal em {{machine}} não existe mais', vars);
  else line = `${t(locale, 'Aba {{tab}} fechada pelo coletor em {{machine}}: {{why}} há {{hours}} h', vars)}. ${t(locale, 'A sessão pode ser retomada na mesma pasta (--continue)')}`;
  return p.dry_run === true ? t(locale, 'Teste do coletor de abas, nada foi fechado: {{line}}', { line }) : line;
}

/** TER-1230: why the worktree collector kept a done card's worktree, as the feed says it. */
const WT_KEPT_WHY: Record<string, string> = {
  pr_open: tk('o PR ainda está aberto'),
  no_pr: tk('o card não tem PR mesclado nem fechado'),
  tab_open: tk('há uma aba aberta nela'),
  dirty: tk('tem mudanças não commitadas'),
  unpushed: tk('tem commits que não estão no remoto'),
  unknown: tk('não deu para conferir o estado dela'),
  locked: tk('está travada (git worktree lock)'),
};

/** KiB as MB or GB, in the reader's locale. */
export function sizeText(kb: number, locale: Locale): string {
  const mb = kb / 1024;
  const fmt = (n: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(n);
  return mb >= 1024 ? `${fmt(mb / 1024)} GB` : `${fmt(Math.max(mb, 0.1))} MB`;
}

/** TER-1230: the worktree collector's lines: which worktree, where, the space it freed or why it stays. */
function worktreeGcTextOf(e: AutomationEvent, p: Record<string, unknown>, locale: Locale): string {
  const full = str(p.path) ?? '—';
  const vars = { name: full.slice(full.lastIndexOf('/') + 1) || full, machine: str(p.machine) ?? '—' };
  const branch = str(p.branch);
  if (e.kind === 'worktree_gc_reopened') {
    return branch
      ? t(locale, 'O card voltou a andar, mas a worktree {{name}} em {{machine}} foi removida pelo coletor: recrie a partir do branch {{branch}} no remoto (uma execução automática recria sozinha)', { ...vars, branch })
      : t(locale, 'O card voltou a andar, mas a worktree {{name}} em {{machine}} foi removida pelo coletor', vars);
  }
  if (e.kind === 'worktree_gc_kept') {
    const why = str(p.reason) && WT_KEPT_WHY[str(p.reason)!] ? t(locale, WT_KEPT_WHY[str(p.reason)!]!) : '—';
    return t(locale, 'Worktree {{name}} mantida em {{machine}}: {{why}}', { ...vars, why });
  }
  const kb = num(p.size_kb);
  if (p.mode === 'dry') {
    return kb === null
      ? t(locale, 'Teste do coletor de worktrees, nada foi removido: a worktree {{name}} em {{machine}} seria removida', vars)
      : t(locale, 'Teste do coletor de worktrees, nada foi removido: a worktree {{name}} em {{machine}} seria removida ({{size}})', { ...vars, size: sizeText(kb, locale) });
  }
  const removed =
    kb === null
      ? t(locale, 'Worktree {{name}} removida em {{machine}}', vars)
      : t(locale, 'Worktree {{name}} removida em {{machine}}: liberou {{size}}', { ...vars, size: sizeText(kb, locale) });
  // TER-1333: whether the local branch went too (absent or null: an older agent, which keeps it)
  if (p.branch_deleted === true && branch) return `${removed}. ${t(locale, 'Branch local {{branch}} apagado', { branch })}`;
  if (p.branch_deleted === false && branch) return `${removed}. ${t(locale, 'Branch local {{branch}} mantido: tem commits que não estão no remoto ou está em uso', { branch })}`;
  return removed;
}

/** TER-1071: discovery's lines. Names and counts only. */
function repoTextOf(e: AutomationEvent, p: Record<string, unknown>, locale: Locale): string {
  const machine = str(p.machine) ?? '—';
  if (e.kind === 'repo_missing') return t(locale, 'Repositório {{repo}} sumiu da pasta do projeto em {{machine}}', { repo: str(p.full_name) ?? '—', machine });
  if (p.first_scan === true) return t(locale, '{{n}} repositórios encontrados na pasta do projeto em {{machine}}: {{names}}', { n: num(p.count) ?? 0, machine, names: str(p.names) ?? '—' });
  const repo = str(p.full_name) ?? '—';
  if (p.status === 'unsupported') return t(locale, 'Novo repositório na pasta do projeto: {{repo}} (fora do GitHub, fica de fora do automático).', { repo });
  return t(locale, 'Novo repositório na pasta do projeto: {{repo}} (nível {{level}}).', { repo, level: str(p.autonomy) ?? 'pr' });
}

/** The `reason_text` of a line: an escalation's reason, a failed start's (TER-987), a blocked run a PR took
 *  over (TER-1049), a cancel's (TER-974) or a card untagged because its ticket already had work (TER-1110). */
function reasonTextOf(e: AutomationEvent, p: Record<string, unknown>, locale: Locale): string | null {
  if (e.kind === 'escalated') return escalationEventText(p, locale);
  if (e.kind === 'run_blocked') return startFailureOf(p, locale);
  if (e.kind === 'memory_queued' || e.kind === 'memory_dropped') return memoryTextOf(e, p, locale);
  if (e.kind === 'run_done') return adoptedOf(p, locale);
  if (e.kind === 'tab_auto_closed') return tabClosedTextOf(p, locale);
  if (e.kind === 'tab_gc_warned' || e.kind === 'tab_gc_kept' || e.kind === 'tab_collected') return tabGcTextOf(e, p, locale);
  if (e.kind === 'repo_discovered' || e.kind === 'repo_missing') return repoTextOf(e, p, locale);
  if (e.kind === 'worktree_collected' || e.kind === 'worktree_gc_kept' || e.kind === 'worktree_gc_reopened') return worktreeGcTextOf(e, p, locale);
  if (e.kind === 'untagged' && p.via === 'existing_work') return (locale === 'pt-BR' ? null : str(p[`message_${locale}`])) ?? str(p.message);
  // TER-1117: the dialog answered in the project's own folder, outside any run: the line names the tab
  if (e.kind === 'trust_auto_accepted' && p.folder === 'project') return t(locale, 'Aba {{tab}}: pasta do projeto confiada sozinha', { tab: str(p.tab_name) ?? '—' });
  // TER-1148: the same in the worktree of the tab's run (after an account swap, say)
  if (e.kind === 'trust_auto_accepted' && p.folder === 'worktree') return t(locale, 'Aba {{tab}}: worktree do card confiada sozinha', { tab: str(p.tab_name) ?? '—' });
  if (e.kind === 'run_cancelled') {
    const reason = str(p.reason);
    return reason && CANCEL_TEXT[reason] ? t(locale, CANCEL_TEXT[reason]) : null;
  }
  return null;
}

/** An event with what its sentence names, looked up by the repository. */
export interface FeedRow {
  event: AutomationEvent;
  ref: string | null;
  epic: string | null;
  machine: string | null;
  account: string | null;
  tab_id: string | null;
  branch: string | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);

/** Why a start failed (TER-987), in the reader's language when the event has it: null for any other block. */
function startFailureOf(p: Record<string, unknown>, locale: Locale): string | null {
  if (p.stage !== 'start') return null;
  return (locale === 'pt-BR' ? null : str(p[`message_${locale}`])) ?? str(p.message);
}

/** A blocked run a PR from its branch took over (TER-1049, follower's ADOPTED_VIA): what its `run_done` line says. */
function adoptedOf(p: Record<string, unknown>, locale: Locale): string | null {
  return p.via === 'pull_request_after_blocked' ? t(locale, 'PR aberto depois do bloqueio; o automático acompanha até o merge') : null;
}

/**
 * The feed lines (newest first, as read): the facts of each event, the escalation reason in the reader's language.
 * Without `includeAgents` (no terminals:read) the machine, the tab and the branch stay out, like the agents' chips.
 */
export function feedOf(rows: FeedRow[], locale: Locale, includeAgents = true): AutomationFeedEvent[] {
  return rows.map(({ event: e, ref, epic, machine, account, tab_id, branch }) => {
    const p = e.payload;
    return {
      id: e.id,
      kind: e.kind,
      created_at: e.created_at,
      project_id: e.project_id,
      task_id: e.task_id,
      run_id: e.run_id,
      tab_id: includeAgents ? (str(p.tab_id) ?? tab_id) : null,
      ref,
      epic,
      machine: includeAgents ? machine : null,
      account,
      // a merge names the branch it landed on; every other line, the run's own
      branch: e.kind === 'merged' ? str(p.base) : includeAgents ? (str(p.branch) ?? branch) : null,
      workflow: str(p.workflow),
      version: str(p.version),
      pr: num(p.pr) ?? num(p.number),
      url: str(p.url) ?? str(p.pr_url),
      until: str(p.until),
      paused: typeof p.paused === 'boolean' ? p.paused : null,
      reason_text: reasonTextOf(e, p, locale),
      // the tool a permission_auto_approved / guard_blocked line names (TER-993)
      tool: str(p.tool),
      // TER-1011: why an automatic answer or an escalation happened, the rule or precedent, its similarity
      why_text: whyText(str(p.why), locale),
      rule_ref: str(p.rule_ref),
      score: num(p.score),
      // the decision a decided_by_recommendation line names (TER-1043)
      summary: str(p.summary),
    };
  });
}
