/**
 * TER-1121: what the health watcher reads of one project, from the database and from this process's own view
 * (agents online, the merge executor's waits and base reading, the dispatcher's waiting reasons through the
 * queue). Ids, names, states and reason codes only — never terminal content.
 */
import { agents } from '../agent/registry.js';
import { MIN_AGENT_VERSION } from '../agent/min-version.js';
import { baseReadingOf, mergeWaitEntryOf } from '../automation/merge-wait.js';
import { isPaused } from '../automation/pause.js';
import { automationQueue } from '../automation/queue.js';
import { controlContextFor } from '../control/context.js';
import type { Repositories } from '../db/repositories/index.js';
import type { Project, Tab, Task, User } from '../db/repositories/types.js';
import { agentGone, eventNameOf } from '../monitor/agent-gone.js';
import { localeOf } from '../i18n/index.js';
import type { ProjectSetupData } from '../setup/schema.js';
import { entryFor, loadRepoEntries, runEntry } from '../automation/repo-entry.js';
import { deliveryOf } from '../automation/epic-phase.js';
import { WATCH_MERGED_FOR_MS } from '../db/repositories/task-pull-requests.js';
import { describeActions } from '../db/repositories/chat-actions-view.js';
import type { HealthSnapshot, SnapshotCard, SnapshotDoneUnmerged, SnapshotEpic, SnapshotMachine, SnapshotPendingCard, SnapshotPr, SnapshotRun, SnapshotTab } from './signals.js';

/** Merged PRs older than this no longer count for a failed deploy or release. */
export const DELIVERY_LOOKBACK_MS = 3 * 24 * 3600_000;

const date = (v: string | Date | null | undefined): Date | null => (v ? new Date(v) : null);
const later = (a: Date | null, b: Date | null) => (a && b ? (a > b ? a : b) : (a ?? b));

/**
 * TER-1168: the tabs whose agent is gone (`agentGone`) that someone counts on — a card in Fazendo points at it,
 * or an open watch follows it. Only idle terminal tabs are looked at, one event read each: a project has few.
 */
async function goneAgents(repos: Repositories, tabs: Tab[], tasks: Task[]): Promise<Map<string, Pick<SnapshotTab, 'agent_gone' | 'card_ref' | 'watched'>>> {
  const out = new Map<string, Pick<SnapshotTab, 'agent_gone' | 'card_ref' | 'watched'>>();
  const cardOf = new Map<string, string>();
  for (const t of tasks) if (t.tab_id && t.status === 'doing' && t.parent_id === null && t.type !== 'epic') cardOf.set(t.tab_id, t.ref);
  for (const tab of tabs) {
    if (tab.kind !== 'terminal' || tab.state !== 'idle') continue;
    const [last] = await repos.tabs.listEvents(tab.id, 1);
    if (!agentGone(tab.state, eventNameOf(last?.meta))) continue;
    const watched = (await repos.chatWatches.listAllOpen({ kind: 'tab', targetId: tab.id }, 1)).length > 0;
    const card = cardOf.get(tab.id) ?? null;
    if (card || watched) out.set(tab.id, { agent_gone: true, card_ref: card, watched });
  }
  return out;
}

/**
 * TER-1168: the chat's confirmation cards of the project still waiting on its owner past the `approval_stalled`
 * minutes, with the sentence the chat shows. Off when the sign is off: nothing is read.
 */
async function pendingCards(repos: Repositories, project: Project, setup: ProjectSetupData, now: Date): Promise<SnapshotPendingCard[]> {
  const sign = setup.health.signals.approval_stalled;
  if (!sign.enabled || !project.owner_id) return [];
  const rows = await repos.chatActions.listPendingForHealth(project.id, project.owner_id, new Date(now.getTime() - sign.minutes * 60_000));
  if (!rows.length) return [];
  const cards = await describeActions(repos, rows, project.owner_id);
  return rows.map((r, i) => ({ action_id: r.id, conversation_id: r.conversation_id, tool: r.tool, summary: cards[i]?.summary ?? r.tool, created_at: new Date(r.created_at) }));
}

export async function buildSnapshot(repos: Repositories, project: Project, owner: User, setup: ProjectSetupData, now = new Date()): Promise<HealthSnapshot> {
  const automationOn = setup.automation.enabled && !(await isPaused(repos, project.owner_id, project.id));
  const [tasks, columns, tabs, active, links, prRows, lastRunAt] = await Promise.all([
    repos.tasks.listByProject(project.id),
    repos.taskColumns.list(project.id),
    repos.tabs.listByProject(project.id),
    repos.automationRuns.activeByProject(project.id),
    repos.projectMachines.listByProject(project.id),
    automationOn ? repos.taskPullRequests.listForHealth(project.id, new Date(now.getTime() - DELIVERY_LOOKBACK_MS)) : Promise.resolve([]),
    automationOn ? repos.automationRuns.lastStartedAt(project.id) : Promise.resolve(null),
  ]);
  const refOf = new Map(tasks.map((t) => [t.id, t.ref]));
  const runTabs = new Set(active.flatMap((r) => (r.tab_id ? [r.tab_id] : [])));
  const tabIds = new Set(tabs.map((t) => t.id));
  // TER-1134: a card in a waiting column waits on a person or a third party; it is in "esperando você", never an orphan
  const waitingColumns = new Set(columns.filter((c) => c.waiting).map((c) => c.id));

  // a PR naming several cards has one row per card: one entry per URL
  const prs = new Map<string, SnapshotPr>();
  const auto = new Set(tasks.filter((t) => t.auto).map((t) => t.id));
  for (const r of prRows) {
    // termhub merges only the PRs of cards tagged automático: a manual card's PR is the person's to merge
    if (!auto.has(r.task_id)) continue;
    // the executor notes its wait on the PR's own card, which may not be the first automatic row of the PR
    const wait = mergeWaitEntryOf(r.task_id, now);
    const seen = prs.get(r.url);
    if (seen) {
      if (!seen.wait && wait) Object.assign(seen, { task_ref: refOf.get(r.task_id) ?? seen.task_ref, wait: wait.wait, wait_detail: wait.detail ?? null });
      continue;
    }
    prs.set(r.url, {
      url: r.url, repo: r.repo, number: r.number, title: r.title, task_ref: refOf.get(r.task_id) ?? '', state: r.state, draft: r.draft,
      ci_state: r.ci_state, base_ref: r.base_ref, merged_at: r.merged_at, deploy_state: r.deploy_state, deploy_url: r.deploy_url,
      release_runs: r.release_runs.map((x) => ({ workflow: x.workflow, state: x.state, url: x.url })), wait: wait?.wait ?? null, wait_detail: wait?.detail ?? null,
    });
  }
  const openPrTasks = new Set(prRows.filter((r) => r.state === 'open').map((r) => r.task_id));

  const runs: SnapshotRun[] = [];
  const doing: SnapshotCard[] = [];
  if (automationOn) {
    const activeTasks = new Set(active.map((r) => r.task_id));
    for (const r of active) runs.push({ id: r.id, task_id: r.task_id, ref: r.task_id ? (refOf.get(r.task_id) ?? null) : null, status: r.status, waiting_reason: r.waiting_reason, ended_at: r.ended_at });
    for (const t of tasks) {
      if (t.status !== 'doing' || t.parent_id !== null || t.type === 'epic' || (t.column_id && waitingColumns.has(t.column_id))) continue;
      const latest = await repos.automationRuns.latestOfTask(t.id);
      if (latest?.status === 'blocked') runs.push({ id: latest.id, task_id: t.id, ref: t.ref, status: latest.status, waiting_reason: latest.waiting_reason, ended_at: latest.ended_at });
      doing.push({
        task_id: t.id, ref: t.ref, title: t.title, since: later(date(t.updated_at), latest?.ended_at ?? null) ?? now,
        tab_alive: !!t.tab_id && tabIds.has(t.tab_id), active_run: activeTasks.has(t.id), latest_run: latest?.status ?? null, open_pr: openPrTasks.has(t.id),
      });
    }
  }

  // TER-1150: automatic epics in Fazendo with nothing alive under them, and cards in Feito whose PR is still open
  const epics: SnapshotEpic[] = [];
  const doneUnmerged: SnapshotDoneUnmerged[] = [];
  if (automationOn) {
    const activeTasks = new Set(active.map((r) => r.task_id));
    const linked = prRows.filter((r) => !r.mention_only);
    for (const e of tasks) {
      if (e.type !== 'epic' || !e.auto || e.status !== 'doing' || (e.column_id && waitingColumns.has(e.column_id))) continue;
      const cards = tasks.filter((t) => t.epic_id === e.id && t.parent_id === null);
      const ids = new Set([e.id, ...cards.map((c) => c.id)]);
      const prs = linked.filter((r) => ids.has(r.task_id));
      epics.push({
        task_id: e.id, ref: e.ref, title: e.title,
        since: [e, ...cards].reduce<Date>((a, t) => later(a, date(t.updated_at)) ?? a, date(e.updated_at) ?? now),
        active_card: activeTasks.has(e.id) || cards.some((c) => c.status === 'doing' || activeTasks.has(c.id)),
        // a delivery the CI sync stopped following (past its watch window) keeps nothing alive: the zombie says so
        open_pr: prs.some((r) => r.state === 'open' || (r.task_id === e.id && r.state === 'merged' && deliveryOf(setup, r).state !== 'ok' && !!r.merged_at && now.getTime() - r.merged_at.getTime() < WATCH_MERGED_FOR_MS)),
      });
    }
    const done = new Map(tasks.filter((t) => t.status === 'done' && t.parent_id === null).map((t) => [t.id, t]));
    for (const r of linked) {
      const t = done.get(r.task_id);
      if (!t || r.state !== 'open') continue;
      doneUnmerged.push({ task_id: t.id, ref: t.ref, url: r.url, number: r.number, ci_state: r.ci_state, since: date(t.updated_at) ?? now });
    }
  }

  const changedAt = new Map(tasks.map((t) => [t.id, date(t.updated_at)]));
  const queued = automationOn
    ? (await automationQueue(controlContextFor(repos, owner), project.id, localeOf(owner.locale)))
        .filter((q) => q.reason !== 'not_in_todo')
        .map((q) => ({ task_id: q.task_id, ref: q.ref, reason: q.reason, reason_text: q.reason_text, since: changedAt.get(q.task_id) ?? now }))
    : [];

  const machines: SnapshotMachine[] = [];
  for (const l of links) {
    const m = await repos.machines.findById(l.machine_id);
    if (!m) continue;
    const online = agents.isOnline(m.id);
    machines.push({
      id: m.id, name: m.name, agent: m.type === 'agent', online, last_seen_at: date(m.agent_last_seen_at),
      agent_version: (online ? agents.info(m.id)?.agent_version : null) ?? m.agent_version,
      active_run: active.some((r) => r.machine_id === m.id),
    });
  }

  const gone = await goneAgents(repos, tabs, tasks);
  // TER-1232: the card in Fazendo (not waiting) each tab holds; a project whose tab collector closes such tabs
  // by itself (close_stale_card) needs no alert for them
  const staleCardOf = new Map<string, string>();
  if (setup.tab_gc?.close_stale_card !== true) {
    for (const t of tasks) {
      if (t.tab_id && t.status === 'doing' && t.parent_id === null && t.type !== 'epic' && !(t.column_id && waitingColumns.has(t.column_id))) staleCardOf.set(t.tab_id, t.ref);
    }
  }
  const pending = await pendingCards(repos, project, setup, now);
  const base = automationOn ? baseReadingOf(project.id, now) : null;
  // multi-repo §8: the base of the repository whose reading is the worst, else the one the runs work on
  const entries = await loadRepoEntries(repos, project.id, setup);
  const baseEntry = (base?.repo ? entryFor(entries, base.repo) : null) ?? runEntry(entries, setup);
  return {
    now,
    automation: automationOn,
    autonomy: setup.automation.autonomy,
    base_branch: baseEntry?.base_branch ?? setup.repo?.base_branch ?? 'main',
    prs: [...prs.values()],
    base: base ? { state: base.state, sha: base.sha, failing: base.failing } : null,
    queued,
    active_runs: active.length,
    last_run_at: lastRunAt,
    tabs: tabs.filter((t) => t.kind === 'terminal').map((t) => ({ id: t.id, name: t.name, state: t.state, state_at: date(t.state_at), machine_id: t.machine_id, run: runTabs.has(t.id), ...(gone.get(t.id) ?? {}), ...(staleCardOf.has(t.id) ? { stale_card_ref: staleCardOf.get(t.id) } : {}) })),
    doing,
    runs,
    machines,
    min_agent_version: MIN_AGENT_VERSION,
    epics,
    done_unmerged: doneUnmerged,
    pending_cards: pending,
  };
}
