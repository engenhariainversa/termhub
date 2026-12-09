import { z } from 'zod';
import { AGENT_EXITED_TEXT } from '../chat/agent-exited.js';
import { chatBus } from '../chat/bus.js';
import { isAccountSwapState } from '../control/account-swap.js';
import { controlContextFor, type ControlContext } from '../control/context.js';
import { askForAutomation } from '../chat/gate-runtime.js';
import { FAILED, latestPerWorkflow, matchesWorkflow, type WorkflowRun } from '../ci/rules.js';
import { setCiError } from '../ci/status.js';
import type { AutomationEvent, Repositories } from '../db/repositories/index.js';
import { ACTIVE_RUN_STATUSES } from '../db/repositories/automation-runs.js';
import type { ChatAction } from '../db/repositories/chat-actions.js';
import type { TaskPullRequest } from '../db/repositories/task-pull-requests.js';
import type { Project, Tab, Task } from '../db/repositories/types.js';
import { t } from '../i18n/index.js';
import { GithubCiError, type GithubCiClient } from '../integrations/github-ci.js';
import { writesDegraded, type GithubHealthReader } from '../integrations/github-status.js';
import type { GithubWriteClient } from '../integrations/github-write.js';
import { currentRulesBlock } from '../memory/current-rules.js';
import { RATE_LIMIT_TEXT } from '../monitor/state.js';
import type { ProjectSetupData } from '../setup/schema.js';
import { epicBranchName, namingRule, targetOf } from './branches.js';
import type { TriggeredRun, TriggeredStart } from './dispatcher.js';
import { REASON_TEXT } from './eligibility.js';
import { cleanupRuns, type CleanupDeps } from './cleanup.js';
import { baseRedText, CI_CAP, CONFLICT_CAP, FIXER_NO_PUSH, MERGE_BASE_RED, MERGE_NO_CI, MERGE_PERSON_CARD, MERGED_NO_CI, RUN_DONE_NO_PUSH, type NoCiVerdict } from './escalation-text.js';
import { postAutomationLine } from './chat-line.js';
import { claimEvent, publishEvent, recordEvent, settleEvent } from './events.js';
import { defaultType, endRunsOfMergedCard, escalateDelivery, postEscalationLine } from './follower.js';
import { clearMergeWait, noteBaseReading, noteMergeWait, type MergeWait } from './merge-wait.js';
import { isPaused } from './pause.js';
import { allows, requiredLevel, type NeededLevel } from './policy.js';
import { fixerPrompt, serverMessage, type PromptRepo } from './prompts.js';
import { repoPrCi } from './pr-ci.js';
import { deliveryPending, runBranchOf } from './release.js';
import { epicDied } from './epic-lifecycle.js';
import { activeEntries, entryFor, loadRepoEntries, type RepoEntry } from './repo-entry.js';
import { integrationServes } from '../orgs/integrations.js';
import { ticketMergeHold } from '../support/hold.js';
import { notePushOnlyWorkflows, pushOnlyKnown, pushOnlyOf } from './unlisted-workflows.js';

/** The chat card's tool: a merge above the project's level waits for the person (spec D7). */
export const MERGE_TOOL = 'automation_merge';

type Log = { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };
const noopLog: Log = { info: () => {}, warn: () => {} };

export interface MergeDeps {
  repos: Repositories;
  gh: GithubWriteClient;
  /** `runJobs` (TER-1120) tells a run cancelled before any job got a runner; left out, every cancel counts. */
  ci: Pick<GithubCiClient, 'listRuns'> & Partial<Pick<GithubCiClient, 'runJobs' | 'hasRunsFor'>>;
  lifecycle: { readonly draining: boolean };
  /** This process's instance id: the cap marker run is written under it. */
  instance: string;
  /** githubstatus.com (TER-1025): a red-CI fix that ended without a push while GitHub reports trouble is
   *  held, then asked once more when GitHub works again. Left out: escalated at once, as before. */
  githubHealth?: GithubHealthReader;
  /** Starts a fixer (a conflict or a red CI): the dispatcher's `startTriggered`. */
  startFixer(i: TriggeredRun): Promise<TriggeredStart>;
  /** Types a line into the tab of the run that owns a red PR, as the project's owner. Default: the follower's `defaultType`. */
  type?: (ctx: ControlContext, tabId: string, text: string) => Promise<void>;
  /** Worktree removal and tab closing after a merge (spec §7); defaults: the real ones. */
  removeWorkspace?: CleanupDeps['removeWorkspace'];
  closeTab?: CleanupDeps['closeTab'];
  now?: () => Date;
  log?: Log;
  /** Green readings per PR (`<project>:<repo>#<n>` → head sha): with no `required_checks`, a merge needs two
   *  in a row (spike R1). Per process; a restart costs one more sync. */
  seen?: Map<string, string>;
  /** TER-1120: wakes the project's chat once a red base escalated. Left out: the event, the push and the line only. */
  wakeBaseRed?: (i: BaseRedWake) => Promise<boolean>;
  /** TER-1136: wakes the project's chat once a green PR is held by a person's card (once per PR head). */
  wakeHeld?: (i: HeldWake) => Promise<boolean>;
  /** Since when each project's base head holds a ready PR red (`<project>` → head and ms). Per process. */
  redSince?: Map<string, RedBase>;
  /** Runs read as cancelled before any job got a runner (`<repo>#<run id>` → whether it never started). Per process. */
  neverStarted?: Map<string, boolean>;
  /** TER-1114: when each PR head was first read with no CI run at all (`<project>:<repo>#<n>` → head and ms).
   *  Per process, like `seen`; a restart only delays the notice. */
  noCiSince?: Map<string, { sha: string; at: number }>;
  /** TER-1188: the last no-CI reading of each PR head (`<project>:<repo>#<n>`), kept `NO_CI_VERDICT_TTL_MS`. Per process. */
  noCiVerdicts?: Map<string, { sha: string; verdict: NoCiVerdict; at: number }>;
}

/** What the chat is told when a red base escalates (TER-1120): ids, names and URLs, never a log line. */
export interface BaseRedWake {
  ownerId: string;
  projectId: string;
  cardRef: string;
  pr: number;
  prUrl: string;
  baseBranch: string;
  baseSha: string;
  workflow: string | null;
  runUrl: string | null;
}

/** What the chat is told when a green PR waits on a person's card (TER-1136): ids, refs, the cards' titles and URLs. */
export interface HeldWake {
  ownerId: string;
  projectId: string;
  cardRef: string;
  pr: number;
  prUrl: string;
  /** the manual cards, not done, the PR depends on */
  cards: { id: string; ref: string; title: string }[];
}

const defaultSeen = new Map<string, string>();
const defaultNoCiSince = new Map<string, { sha: string; at: number }>();
const defaultNoCiVerdicts = new Map<string, { sha: string; verdict: NoCiVerdict; at: number }>();
/** A red base head this process saw hold a ready PR: since when, and whether its escalation is settled. */
interface RedBase {
  sha: string;
  since: number;
  told?: boolean;
}
const defaultRedSince = new Map<string, RedBase>();
const defaultNeverStarted = new Map<string, boolean>();

/** TER-1120: a red base that holds a ready PR this long is told to the person, once per base head. */
export const BASE_RED_ESCALATE_MS = 15 * 60_000;

/** A head with no CI run for this long is told to the person: right after a push GitHub may not have queued its runs yet. */
export const NO_CI_GRACE_MS = 5 * 60_000;

/** TER-1188: a head with no CI is merged (`no_ci_merge: merge`) only this long after it was first read, so a
 *  CI that is slow to show up gets its chance. */
export const NO_CI_MERGE_WINDOW_MS = 2 * 60_000;
/** How long a no-CI reading (the repository's CI, the head's checks, the base's rules) is reused for a head. */
export const NO_CI_VERDICT_TTL_MS = 10 * 60_000;

/** One card per PR head and base (spec §10.1): a push or a retarget makes a new question. */
export const mergeKey = (repo: string, n: number, sha: string, base: string) => `${MERGE_TOOL}:${repo}#${n}@${sha}->${base}`;

/** How much a merge may do, to tell whether a fresh reading needs more than what the person approved. */
const NEED_RANK: Record<string, number> = { pr: 0, merge: 1, deploy: 2, release: 3, store: 4, files_incomplete: 4, other_base: 5 };
const needRank = (needed: string) => NEED_RANK[needed] ?? Number.MAX_SAFE_INTEGER;

/** What the approval card carries: ids, the PR and why it asks — never file names or content. */
const mergeArgs = z.object({
  project_id: z.string().min(1),
  repo: z.string().min(1),
  number: z.number().int().positive(),
  head_sha: z.string().min(1),
  title: z.string(),
  url: z.string(),
  base: z.string(),
  needed: z.string(),
  /** TER-1188: asked for a PR with no CI; approving it merges without a green CI */
  no_ci: z.boolean().optional(),
});
type MergeArgs = z.infer<typeof mergeArgs>;

/** GitHub write paths, normalized before the globs: `./apps/x` and `apps/x` are the same file. */
export const normalizePath = (p: string): string => p.trim().replace(/^(\.\/)+/, '');

const codeOf = (e: unknown): string => {
  const o = e as { code?: unknown; kind?: unknown };
  const code = typeof o?.code === 'string' ? o.code : typeof o?.kind === 'string' ? `GITHUB_${o.kind.toUpperCase()}` : 'INTERNAL';
  return code.slice(0, 64);
};

/**
 * A repository's GitHub token, under the CI sync's rule: a GitHub integration of the project's owner. The
 * integration is the repository entry's (spec 2026-10-07 multi-repo R7), else the project's `setup.repo`
 * one (TER-1071: discovered repositories of the same owner read with it).
 */
export async function githubAccess(
  repos: Repositories,
  project: Project,
  setup: ProjectSetupData,
  entry: Pick<RepoEntry, 'full_name' | 'integration_id'> | null,
): Promise<{ token: string; repo: string } | null> {
  const integrationId = entry?.integration_id ?? setup.repo?.integration_id ?? null;
  if (!entry?.full_name || !integrationId) return null;
  const integration = await repos.integrations.findById(integrationId);
  if (!integration || integration.provider !== 'github' || project.owner_id === null || integration.owner_id !== project.owner_id) return null;
  // TER-1247: an organization's integration serves only that organization's projects
  if (!(await integrationServes(repos, integration, project))) return null;
  const token = await repos.integrations.getSecret(integration.id);
  return token ? { token, repo: entry.full_name } : null;
}

interface PullCtx {
  deps: MergeDeps;
  project: Project & { owner_id: string };
  setup: ProjectSetupData;
  /** the PR's repository in the project's list: its base, deploy, level, checks and globs (multi-repo R7) */
  entry: RepoEntry;
  token: string;
  repo: string;
  /** the PR's rows (one per card it cites) */
  rows: TaskPullRequest[];
  /** the cards the merge acts on: the primary alone (TER-1004: a card the PR only cites is not part of it) */
  tasks: Task[];
  /** the card whose automatic run worked on the PR's head branch */
  primary: Task;
  /** the primary card's epic branch, when its epic is automatic */
  epicBranch: string | null;
  baseBranch: string;
}

const now = (deps: MergeDeps) => deps.now?.() ?? new Date();
/** A red base is one repository's (multi-repo §8): it holds and escalates that repository's PRs only. */
const redKey = (c: Pick<PullCtx, 'project' | 'repo'>) => `${c.project.id}:${c.repo.toLowerCase()}`;
const waitOn = (c: PullCtx, wait: MergeWait, sha: string | null = null, detail: string | null = null) => noteMergeWait(c.tasks.map((t) => t.id), wait, now(c.deps), sha, detail);

/** A PR of an automatic card that termhub leaves to a person (TER-1004): it also cites a person's card that is not done. */
interface HeldPull {
  held: { primary: Task; people: Task[]; row: TaskPullRequest };
}

/**
 * Whether termhub may merge this PR at all, from its rows (one per card it cites). The PR is the automatic
 * card whose run worked on its head branch (the primary); its base is that card's epic branch or the
 * project's base branch. A PR anyone else opened that only cites a card, or one into another branch, is
 * ignored: no merge and no card. The epic PR, linked to its automatic epic alone, is the one PR whose head
 * may be an epic branch (`epicCandidate`). Null when it is not a candidate.
 *
 * The other cards the PR cites are references, not part of it (TER-1004): they are not moved to done or
 * told of the merge. A person's card that is not done yet still holds the merge for a person (`held`); one
 * already done, or a card that no longer exists, does not.
 */
async function candidateOf(
  deps: MergeDeps,
  base: Omit<PullCtx, 'rows' | 'tasks' | 'primary' | 'epicBranch' | 'baseBranch'>,
  rows: TaskPullRequest[],
): Promise<PullCtx | HeldPull | null> {
  const { repos } = deps;
  const row = rows[0];
  if (!row?.base_ref) return null;
  const tasks = (await Promise.all(rows.map((r) => repos.tasks.findById(r.task_id)))).filter((t): t is Task => !!t);
  let primary: Task | undefined;
  for (const task of tasks) {
    // by repository and branch (spec 2026-10-07 multi-repo R14)
    if (task.auto && (await runBranchOf(repos, base.setup, task.id, row))) {
      primary = task;
      break;
    }
  }
  if (!primary) return null;
  const baseBranch = base.entry.base_branch;
  if (primary.type === 'epic') return epicCandidate(deps, base, rows, tasks, primary, baseBranch);
  const epic = primary.epic_id ? await repos.tasks.findById(primary.epic_id) : undefined;
  const { epicBranch } = targetOf({ epic: epic ? { auto: epic.auto, ref: epic.ref, title: epic.title } : null }, base.setup);
  if (row.base_ref !== baseBranch && row.base_ref !== epicBranch) return null;
  // a head named like the base or the epic branch is never a card's own branch
  if (row.head_ref === baseBranch || row.head_ref === epicBranch) return null;
  // a PR linked to a card a person still works on is merged by a person; one that only cites it in passing
  // ("o visual final vem do PST-3") is not held (TER-1136)
  const mentionOnly = new Set(rows.filter((r) => r.mention_only).map((r) => r.task_id));
  const people = tasks.filter((t) => !t.auto && t.status !== 'done' && !mentionOnly.has(t.id));
  if (people.length > 0) return { held: { primary, people, row } };
  return { ...base, rows, tasks: [primary], primary, epicBranch, baseBranch };
}

/**
 * Tells why an automatic card's PR is not merged (TER-1004): the queue shows it on every pass, and once the
 * PR is green the feed (with a push and a chat line) says it once per PR head.
 */
async function onHeld(deps: MergeDeps, project: Project & { owner_id: string }, { primary, people, row }: HeldPull['held']): Promise<void> {
  const { repos } = deps;
  const log = deps.log ?? noopLog;
  const cards = people.map((t) => t.ref).join(', ');
  noteMergeWait([primary.id], 'merge_person_card', now(deps), row.head_sha, cards);
  if (row.ci_state !== 'passed') return;
  if (await repos.automationEvents.findOnce(primary.id, 'escalated', { reason: MERGE_PERSON_CARD, pr: row.number, sha: row.head_sha })) return;
  await escalateDelivery(repos, { project_id: project.id, task_id: primary.id }, MERGE_PERSON_CARD, log, { pr: row.number, url: row.url, sha: row.head_sha, cards });
  // TER-1136: the push and the line alone went unseen; the chat tells the person what they can do
  if (!deps.wakeHeld) return;
  const woke = await deps
    .wakeHeld({ ownerId: project.owner_id, projectId: project.id, cardRef: primary.ref, pr: row.number, prUrl: row.url, cards: people.map((t) => ({ id: t.id, ref: t.ref, title: t.title })) })
    .catch(() => false);
  log.info({ projectId: project.id, pr: row.number, woke }, 'automation: chat woken for a PR held by a person\'s card');
}

const isHeld = (c: PullCtx | HeldPull | null): c is HeldPull => !!c && 'held' in c;

/**
 * The epic PR (spec §10.2, D20): the epic's own branch, which its integrator run worked on, into the project's
 * base branch, and naming the epic alone. Only the epic card may have its epic branch as a PR head; a card's
 * PR from that branch is still refused by `candidateOf`. The server merges (or updates) it only after the
 * integrator finished (D20: the integrator merges the base in and pushes, then the server merges): an
 * integrator run ended `done` and none is active. Until then it is not a candidate — no update-branch, no merge.
 */
async function epicCandidate(
  deps: MergeDeps,
  base: Omit<PullCtx, 'rows' | 'tasks' | 'primary' | 'epicBranch' | 'baseBranch'>,
  rows: TaskPullRequest[],
  tasks: Task[],
  epic: Task,
  baseBranch: string,
): Promise<PullCtx | null> {
  const row = rows[0]!;
  if (tasks.length !== 1) return null;
  let own: string;
  try {
    own = epicBranchName(base.setup.automation.epic_branch_pattern, epic);
  } catch {
    return null;
  }
  if (own === baseBranch || row.head_ref !== own || row.base_ref !== baseBranch) return null;
  const integrators = await deps.repos.automationRuns.triggeredStatuses(epic.id, 'integrator');
  if (!integrators.includes('done') || integrators.some((s) => (ACTIVE_RUN_STATUSES as readonly string[]).includes(s))) return null;
  return { ...base, rows, tasks, primary: epic, epicBranch: own, baseBranch };
}

/** GitHub's own view of the PR still matches the candidate: same head branch, from this repository (no fork), same base. */
const sameTarget = (c: PullCtx, row: TaskPullRequest, pull: { head_ref: string; head_repo: string | null; base_ref: string }) =>
  pull.head_repo === c.repo && pull.head_ref === row.head_ref && pull.base_ref === row.base_ref;

/**
 * The merge executor (spec §10.1, D5–D7, spike R1/R2), run after each CI sync of a project with automation on.
 * For each open PR of an automatic card's own branch (`candidateOf`) whose CI is green: merges it (squash,
 * the PR's own title) when the project's level allows what its files need, or asks the owner once per PR head
 * with an irreversible card. Store paths, and a file list GitHub could not give whole, always ask. A PR in
 * conflict gets one fixer run per head, whatever its CI, and a red CI one fix request per head (`onRedCi`),
 * both up to `fix_attempts` together; a head with no CI at all is told to the person once (`onNoCi`).
 * Nothing happens while the instance drains, the project is paused, or its automation is off.
 */
export async function runMergeExecutor(deps: MergeDeps, projectId: string): Promise<void> {
  const { repos } = deps;
  const log = deps.log ?? noopLog;
  if (deps.lifecycle.draining) return;
  const setup = (await repos.projectSetup.get(projectId)).data;
  if (!setup.automation.enabled) return;
  const project = await repos.projects.findById(projectId);
  if (!project?.owner_id) return;
  const owned = project as Project & { owner_id: string };
  if (await isPaused(repos, owned.owner_id, projectId)) return;

  // one pass per repository (spec 2026-10-07 multi-repo §8): each one's token, PRs, base and level
  const entries = activeEntries(await loadRepoEntries(repos, projectId, setup));
  for (const entry of entries) {
    if (deps.lifecycle.draining) return;
    // a single repository fails the pass as before; with several, one that fails never holds the others
    if (entries.length === 1) await mergeRepo(deps, owned, setup, entry);
    else await mergeRepo(deps, owned, setup, entry).catch((e: unknown) => log.warn({ projectId, code: codeOf(e) }, 'automation: merge pass failed for a repository'));
  }
}

async function mergeRepo(deps: MergeDeps, owned: Project & { owner_id: string }, setup: ProjectSetupData, entry: RepoEntry): Promise<void> {
  const { repos } = deps;
  const log = deps.log ?? noopLog;
  const projectId = owned.id;
  const access = await githubAccess(repos, owned, setup, entry);
  if (!access) return;

  const watched = await repos.taskPullRequests.listWatched(projectId, { repo: access.repo, includeMerged: false }, now(deps));
  const byNumber = new Map<number, TaskPullRequest[]>();
  for (const r of watched) if (r.state === 'open' && !r.draft) byNumber.set(r.number, [...(byNumber.get(r.number) ?? []), r]);

  for (const rows of byNumber.values()) {
    if (deps.lifecycle.draining) return;
    const c = await candidateOf(deps, { deps, project: owned, setup, entry, ...access }, rows);
    if (!c) continue;
    if (isHeld(c)) {
      await onHeld(deps, owned, c.held).catch((e: unknown) => log.warn({ projectId, pr: rows[0]!.number, code: codeOf(e) }, 'automation: held PR not reported'));
      continue;
    }
    try {
      await handlePull(c);
    } catch (e) {
      if (e instanceof GithubCiError && e.kind === 'forbidden') {
        noWrite(c);
        continue;
      }
      log.warn({ projectId, pr: rows[0]!.number, code: codeOf(e) }, 'automation: merge pass failed for a PR');
    }
  }
}

/** Draining, paused, or automation turned off since the pass began: read fresh, right before a merge (D24). */
async function stopped(c: PullCtx): Promise<boolean> {
  const { repos } = c.deps;
  if (c.deps.lifecycle.draining) return true;
  if (!(await repos.projectSetup.get(c.project.id)).data.automation.enabled) return true;
  return isPaused(repos, c.project.owner_id, c.project.id);
}

/**
 * TER-1249: the card came from a support ticket whose rules hold its PR until the ticket is approved
 * (`support/hold.ts`): the queue says so, and nothing is merged nor asked in the chat — approving a ticket is the
 * organization's approvers' (TER-1250), not the project owner's merge card. Conflicts and red CI are still fixed.
 */
async function heldForTicket(c: PullCtx): Promise<boolean> {
  if (!(await ticketMergeHold(c.deps.repos, c.primary.id))) return false;
  waitOn(c, 'merge_ticket_approval');
  return true;
}

/** A write the token may not do (F-26): the card says so, and the CI panel too. */
function noWrite(c: PullCtx): void {
  waitOn(c, 'merge_no_write');
  setCiError(c.project.id, REASON_TEXT.merge_no_write);
}

async function handlePull(c: PullCtx): Promise<void> {
  const { deps, token, repo } = c;
  const { repos } = deps;
  const row = c.rows[0]!;
  const seen = deps.seen ?? defaultSeen;
  const seenKey = `${c.project.id}:${repo}#${row.number}`;
  if (row.ci_state === 'failed' || row.ci_state === 'none') seen.delete(seenKey);
  if (row.ci_state !== 'none') {
    (deps.noCiSince ?? defaultNoCiSince).delete(seenKey);
    (deps.noCiVerdicts ?? defaultNoCiVerdicts).delete(seenKey);
  }

  // a card already asked for this head: act on an approval a missed hook left behind, else wait for the person
  // (a conflict that appears while the card waits is left to the person, who sees it on GitHub)
  const asked = await repos.chatActions.findLatestByKeyInProject(c.project.owner_id, c.project.id, mergeKey(repo, row.number, row.head_sha, row.base_ref!));

  // TER-1114: the conflict comes before the CI gate. GitHub runs no pull_request workflow on a PR in conflict,
  // so its CI is often `none`, and a red CI on a conflicting head waits for the conflict's fix anyway.
  const pull = asked ? null : await deps.gh.pull(token, repo, row.number);
  if (pull) {
    if (pull.head_sha !== row.head_sha) return; // the head moved since CI: the next sync reads the new one
    if (!sameTarget(c, row, pull)) return;
    if (pull.mergeable === false || pull.mergeable_state === 'dirty') return void (await onConflict(c, row, pull.base_ref));
  }

  // `none` is never green
  if (row.ci_state === 'failed') return void (await onRedCi(c, row));
  if (row.ci_state === 'none') return void (await onNoCi(c, row, seenKey, pull, asked));
  if (!(await checksGreen(c, row, seen, seenKey))) return;

  if (asked || !pull) {
    if (asked?.status === 'approved') await mergeApproved(deps, asked.id);
    else if (asked?.status === 'pending') waitOn(c, (asked.args as { needed?: unknown })?.needed === 'store' ? 'merge_store' : 'merge_needs_approval');
    return;
  }

  if (pull.mergeable === null) return; // GitHub is still computing it
  // TER-1249: before the base is compared or the branch updated, so a held PR is left as the agent pushed it
  if (await heldForTicket(c)) return;

  const { wait: delivery, detail } = await deliveryGate(c, row, pull);
  if (delivery !== 'ok') {
    if (delivery === 'merge_updating') seen.delete(seenKey);
    return waitOn(c, delivery, null, detail);
  }

  const { needed, complete } = await readNeeded(c, row, pull.base_ref);

  if (complete && allows(c.entry.autonomy, needed)) {
    // D24 / Review Focus 4: the last check before the merge
    if (await stopped(c)) return;
    const outcome = await mergePull(c, row, needed, 'policy');
    if (outcome === 'no_write') noWrite(c);
    return;
  }
  await askApproval(c, row, pull.base_ref, complete ? needed : 'files_incomplete');
}

/** The level the PR's files need now (D6), stored on its rows. An empty or cut list cannot prove the PR stays
 *  within any level: `complete` false, stored as `files_incomplete`, and a person decides. */
async function readNeeded(c: PullCtx, row: TaskPullRequest, base: string): Promise<{ needed: NeededLevel; complete: boolean }> {
  const files = await c.deps.gh.files(c.token, c.repo, row.number);
  const paths = files.paths.map(normalizePath).filter((p) => p.length > 0);
  const complete = files.complete && paths.length > 0;
  const needed = requiredLevel({
    base,
    epicBranch: c.epicBranch,
    baseBranch: c.baseBranch,
    deployWorkflow: c.entry.deploy_workflow,
    files: paths,
    releasePaths: c.entry.release_paths,
    storePaths: c.entry.store_paths,
  });
  await c.deps.repos.taskPullRequests.setChangedLevel(c.project.id, c.repo, row.number, complete ? needed : 'files_incomplete');
  return { needed, complete };
}

/**
 * R1 for a PR into the base branch, on both paths: the head contains the base's current head (compared
 * explicitly: GitHub's `behind` state only shows under strict branch protection), else the branch is updated
 * and the PR waits for CI on the new head; and the base head is green with nothing being delivered.
 * `ok` for a PR into the epic branch (epic branches deploy nothing).
 */
async function deliveryGate(c: PullCtx, row: TaskPullRequest, pull: { head_sha: string; base_ref: string; mergeable_state: string }, noCi = false): Promise<{ wait: 'ok' | MergeWait; detail: string | null }> {
  if (pull.base_ref !== c.baseBranch) return { wait: 'ok', detail: null };
  const { behind_by } = await c.deps.gh.compare(c.token, c.repo, c.baseBranch, pull.head_sha);
  if (behind_by > 0 || pull.mergeable_state === 'behind') {
    const updated = await c.deps.gh.updateBranch(c.token, c.repo, row.number, pull.head_sha);
    if (!updated) (c.deps.log ?? noopLog).warn({ projectId: c.project.id, pr: row.number }, 'automation: update-branch refused (head moved or nothing to do)');
    return { wait: 'merge_updating', detail: null };
  }
  const base = await baseState(c, c.baseBranch, pull.head_sha, noCi);
  if (base.state !== 'red') {
    (c.deps.redSince ?? defaultRedSince).delete(redKey(c));
    return { wait: base.state === 'green' ? 'ok' : 'merge_base_pending', detail: null };
  }
  await onBaseRed(c, row, base).catch((e: unknown) => (c.deps.log ?? noopLog).warn({ projectId: c.project.id, pr: row.number, code: codeOf(e) }, 'automation: red base not escalated'));
  return { wait: 'merge_base_red', detail: base.red?.name ?? null };
}

/**
 * Whether the PR's checks are green enough to merge (spike R1). With `required_checks`, every listed
 * workflow has a successful run on the head. Without, every run passed (`ci_state`, which needs at least one)
 * on two consecutive passes, so a workflow GitHub had not queued yet on the first one gets its chance.
 * `seen` null: one reading is enough (an approved card, whose head was already read green when it was asked).
 */
async function checksGreen(c: PullCtx, row: TaskPullRequest, seen: Map<string, string> | null, seenKey: string): Promise<boolean> {
  if (row.ci_state === 'failed' || row.ci_state === 'none') return false;
  const required = c.entry.required_checks;
  if (required.length > 0) {
    const runs = latestPerWorkflow(await c.deps.ci.listRuns(c.token, c.repo, row.head_sha));
    const ok = required.every((w) => runs.some((r) => matchesWorkflow(r, w) && r.status === 'completed' && r.conclusion === 'success'));
    if (!ok) waitOn(c, 'merge_checks_pending');
    return ok;
  }
  if (row.ci_state !== 'passed') {
    seen?.delete(seenKey);
    return false;
  }
  if (!seen || seen.get(seenKey) === row.head_sha) return true;
  seen.set(seenKey, row.head_sha);
  waitOn(c, 'merge_checks_pending');
  return false;
}

/** The base head as `baseState` read it: its state, its SHA, and the run that left it red. */
interface BaseReading {
  state: 'green' | 'red' | 'pending';
  sha: string | null;
  red: WorkflowRun | null;
}

/**
 * The base branch's head (spike R1): `green` when it has runs and all of them passed; `pending` while any
 * of them — its CI, the previous merge's deploy or a release workflow — is queued or running, or none was
 * queued yet (one delivery at a time); `red` otherwise. A cancelled deploy or release was superseded, not
 * failed; and any workflow cancelled before a job got a runner (TER-1120: a self-hosted runner that is not
 * there, the job cancelled after 24 h in the queue) delivered nothing, so it does not hold the queue either.
 * `headSha` is the PR's head, read once per base head to learn which workflows only a push runs (the Setup's warning).
 */
async function baseState(c: PullCtx, baseBranch: string, headSha: string, noCi = false): Promise<BaseReading> {
  const sha = await c.deps.gh.branchSha(c.token, c.repo, baseBranch);
  // TER-1121: every reading is kept for the health watcher, with the workflows behind it
  const noted = (b: BaseReading, behind: WorkflowRun[] = []): BaseReading => {
    noteBaseReading(c.project.id, { state: b.state, sha: b.sha, failing: behind.map((r) => r.name), repo: c.repo });
    return b;
  };
  if (!sha) return noted({ state: 'red', sha: null, red: null });
  const runs = latestPerWorkflow(await c.deps.ci.listRuns(c.token, c.repo, sha));
  await readPushOnly(c, sha, runs, headSha);
  const delivery = [c.entry.deploy_workflow, ...c.entry.release_workflows].filter((w): w is string => !!w);
  const isDelivery = (r: WorkflowRun) => delivery.some((w) => matchesWorkflow(r, w));
  // TER-1188: a repository with no CI has no run on its base head either; with no deploy or release to wait
  // for, that base is not "pending", it simply has nothing that could be red
  if (runs.length === 0 && noCi && delivery.length === 0) return noted({ state: 'green', sha, red: null });
  if (runs.length === 0 || runs.some((r) => r.status !== 'completed')) return noted({ state: 'pending', sha, red: null }, runs.filter((r) => r.status !== 'completed'));
  for (const r of runs) {
    if (!FAILED.has(r.conclusion ?? '') || (isDelivery(r) && r.conclusion === 'cancelled')) continue;
    if (r.conclusion === 'cancelled' && (await neverStarted(c, r, sha))) continue;
    return noted({ state: 'red', sha, red: r }, [r]);
  }
  return noted({ state: 'green', sha, red: null });
}

/**
 * Whether a cancelled run never had a job on a runner (TER-1120): every job without a runner and without a
 * step. Read once per run (a finished run does not change); a failed read counts as started, as before. The
 * first time, the feed and the chat hear that the workflow was left without a runner — once per run.
 */
async function neverStarted(c: PullCtx, r: WorkflowRun, sha: string): Promise<boolean> {
  const cache = c.deps.neverStarted ?? defaultNeverStarted;
  const key = `${c.repo}#${r.id}`;
  const known = cache.get(key);
  if (known !== undefined) return known;
  if (!c.deps.ci.runJobs) return false;
  const jobs = await c.deps.ci.runJobs(c.token, c.repo, r.id).catch(() => null);
  if (!jobs) return false;
  const never = jobs.every((j) => !j.runner_name && j.steps.length === 0);
  if (cache.size > 10_000) cache.clear();
  cache.set(key, never);
  if (never) await noteNoRunner(c, r, sha).catch((e: unknown) => (c.deps.log ?? noopLog).warn({ projectId: c.project.id, runId: r.id, code: codeOf(e) }, 'automation: no-runner warning not recorded'));
  return never;
}

/** The `workflow_no_runner` warning (TER-1120): once per run, across colours (a unique index), with its chat line. */
async function noteNoRunner(c: PullCtx, r: WorkflowRun, sha: string): Promise<void> {
  const { repos } = c.deps;
  const row = await repos.automationEvents.insertOnce({ project_id: c.project.id, task_id: null, run_id: null, kind: 'workflow_no_runner', payload: { run_id: String(r.id), workflow: r.name, url: r.html_url, sha } });
  if (!row) return;
  await publishEvent(repos, row);
  (c.deps.log ?? noopLog).info({ projectId: c.project.id, runId: r.id }, 'automation: a base workflow was cancelled without a runner');
  await postAutomationLine(
    repos,
    c.project.id,
    (locale) => t(locale, 'O workflow «{{workflow}}» foi cancelado sem rodar em {{sha}} (ficou sem runner); nada foi entregue e a fila de merge segue: {{url}}', { workflow: r.name, sha: sha.slice(0, 7), url: r.html_url }),
    c.deps.log,
  );
}

/** The workflows only a push to the base runs, read once per base head for the Setup's warning (TER-1120). */
async function readPushOnly(c: PullCtx, sha: string, baseRuns: WorkflowRun[], headSha: string): Promise<void> {
  if (pushOnlyKnown(c.project.id, sha)) return;
  try {
    const headRuns = await c.deps.ci.listRuns(c.token, c.repo, headSha);
    notePushOnlyWorkflows(c.project.id, sha, pushOnlyOf(baseRuns, headRuns));
  } catch (e) {
    (c.deps.log ?? noopLog).warn({ projectId: c.project.id, code: codeOf(e) }, 'automation: push-only workflows not read');
  }
}

/**
 * A red base that holds this ready PR (TER-1120): past BASE_RED_ESCALATE_MS since this process first saw it
 * hold one, the person is told once per base head — the `escalated` event (a unique index on the project and
 * the base head picks one colour), its push and chat line, and the chat is woken to look at the run.
 */
async function onBaseRed(c: PullCtx, row: TaskPullRequest, base: BaseReading): Promise<void> {
  if (!base.sha) return;
  const { repos } = c.deps;
  const log = c.deps.log ?? noopLog;
  const redSince = c.deps.redSince ?? defaultRedSince;
  const at = now(c.deps).getTime();
  const held = redSince.get(redKey(c));
  if (held?.sha !== base.sha) return void redSince.set(redKey(c), { sha: base.sha, since: at });
  if (held.told || at - held.since < BASE_RED_ESCALATE_MS) return;
  const payload = { reason: MERGE_BASE_RED, base: c.baseBranch, base_sha: base.sha, workflow: base.red?.name ?? null, run_url: base.red?.html_url ?? null, pr: row.number, url: row.url };
  const ev = await repos.automationEvents.insertOnce({ project_id: c.project.id, task_id: c.primary.id, run_id: null, kind: 'escalated', payload });
  // written here or by the other colour: this head is told either way
  held.told = true;
  if (!ev) return;
  await publishEvent(repos, ev);
  log.info({ projectId: c.project.id, taskId: c.primary.id, pr: row.number }, 'automation: red base escalated');
  await postEscalationLine(repos, { id: '', project_id: c.project.id, task_id: c.primary.id, tab_id: null }, MERGE_BASE_RED, (locale) => baseRedText(payload, locale), log);
  if (!c.deps.wakeBaseRed) return;
  const woke = await c.deps
    .wakeBaseRed({ ownerId: c.project.owner_id, projectId: c.project.id, cardRef: c.primary.ref, pr: row.number, prUrl: row.url, baseBranch: c.baseBranch, baseSha: base.sha, workflow: payload.workflow, runUrl: payload.run_url })
    .catch(() => false);
  log.info({ projectId: c.project.id, woke }, 'automation: chat woken for a red base');
}

/**
 * A PR head with no CI run at all (TER-1114, TER-1188). Without a green CI termhub merges it by itself only
 * when the project chose so (`no_ci_merge: merge`) and `noCiVerdict` finds nothing that asks for a check or
 * a review: `NO_CI_MERGE_WINDOW_MS` after the head was first read, through the same delivery gate and level
 * as a green PR, and recorded as `merged` with reason `no_ci_no_rules`. Otherwise, past `NO_CI_GRACE_MS` on
 * the same head, the queue says why, the feed (with a push and a chat line) says it once per PR head, and
 * when only the project's choice holds it (`ok`), an approval card asks the person — approving merges it.
 */
async function onNoCi(c: PullCtx, row: TaskPullRequest, key: string, pull: PullState | null, asked: ChatAction | undefined): Promise<void> {
  const { repos } = c.deps;
  const since = c.deps.noCiSince ?? defaultNoCiSince;
  const at = now(c.deps).getTime();
  const first = since.get(key);
  if (first?.sha !== row.head_sha) return void since.set(key, { sha: row.head_sha, at });
  const waited = at - first.at;
  if (waited < NO_CI_MERGE_WINDOW_MS) return;
  // a card already asked for this head (TER-1188): act on an approval a missed hook left behind, else wait
  if (asked) {
    if (asked.status === 'approved') await mergeApproved(c.deps, asked.id);
    else if (asked.status === 'pending') waitOn(c, (asked.args as { needed?: unknown })?.needed === 'store' ? 'merge_store' : 'merge_needs_approval');
    return;
  }
  if (!pull || pull.mergeable === null) return;
  // TER-1249: neither merged without CI nor asked in the chat while the ticket waits for its approval
  if (await heldForTicket(c)) return;
  const merging = c.setup.automation.no_ci_merge === 'merge';
  if (!merging && waited < NO_CI_GRACE_MS) return;
  const verdict = await noCiVerdict(c, row, key);
  if (verdict === 'ok' && merging) return void (await mergeWithoutCi(c, row, pull));
  if (waited < NO_CI_GRACE_MS) return;
  waitOn(c, 'merge_no_ci', row.head_sha, verdict);
  if (!(await repos.automationEvents.findOnce(c.primary.id, 'escalated', { reason: MERGE_NO_CI, pr: row.number, sha: row.head_sha }))) {
    await escalateDelivery(repos, { project_id: c.project.id, task_id: c.primary.id }, MERGE_NO_CI, c.deps.log ?? noopLog, { pr: row.number, url: row.url, sha: row.head_sha, why: verdict });
  }
  // only the project's choice holds it: the person merges it with one click on the usual card (asked once
  // per head; the next pass finds it in `asked`)
  if (verdict !== 'ok') return;
  const { needed, complete } = await readNeeded(c, row, pull.base_ref);
  await askApproval(c, row, pull.base_ref, complete ? needed : 'files_incomplete', true);
}

/** What `gh.pull` answers. */
type PullState = Awaited<ReturnType<GithubWriteClient['pull']>>;

/**
 * TER-1188: whether a PR with no CI may merge without one. `ok` only when the repository runs no workflow on
 * pull requests, the head has no check run nor commit status (from Actions or any other app), and the base
 * branch has no protection nor ruleset that asks for checks, reviews or approvals. A reading that fails is
 * never `ok` (an unreadable protection may be a rule). Kept per head for `NO_CI_VERDICT_TTL_MS`.
 */
async function noCiVerdict(c: PullCtx, row: TaskPullRequest, key: string): Promise<NoCiVerdict> {
  const cache = c.deps.noCiVerdicts ?? defaultNoCiVerdicts;
  const at = now(c.deps).getTime();
  const hit = cache.get(key);
  if (hit && hit.sha === row.head_sha && at - hit.at < NO_CI_VERDICT_TTL_MS) return hit.verdict;
  const verdict = await readNoCiVerdict(c, row);  if (cache.size > 10_000) cache.clear();
  cache.set(key, { sha: row.head_sha, verdict, at });
  return verdict;
}

async function readNoCiVerdict(c: PullCtx, row: TaskPullRequest): Promise<NoCiVerdict> {
  const { gh, ci } = c.deps;
  if (!ci.hasRunsFor) return 'pr_ci_unknown';
  const prCi = await repoPrCi(c.token, c.repo, { hasRunsFor: ci.hasRunsFor.bind(ci) }, now(c.deps).getTime());
  if (prCi !== 'absent') return prCi === 'present' ? 'pr_ci_present' : 'pr_ci_unknown';
  if (!gh.headChecks) return 'checks_unknown';
  try {
    if ((await gh.headChecks(c.token, c.repo, row.head_sha)) > 0) return 'checks_on_head';
  } catch {
    return 'checks_unknown';
  }
  if (!gh.mergeRules || !row.base_ref) return 'rules_unknown';
  try {
    return (await gh.mergeRules(c.token, c.repo, row.base_ref)) === 'none' ? 'ok' : 'base_rules';
  } catch {
    return 'rules_unknown';
  }
}

/** TER-1188: a PR with no CI and nothing that asks for one, in a project that merges them: the rest of the
 *  green path (delivery gate, level, the last stop check), merged with reason `no_ci_no_rules`. */
async function mergeWithoutCi(c: PullCtx, row: TaskPullRequest, pull: PullState): Promise<void> {
  const { wait, detail } = await deliveryGate(c, row, pull, true);
  if (wait !== 'ok') return waitOn(c, wait, null, detail);
  const { needed, complete } = await readNeeded(c, row, pull.base_ref);
  if (complete && allows(c.entry.autonomy, needed)) {
    if (await stopped(c)) return;
    const outcome = await mergePull(c, row, needed, 'policy', MERGED_NO_CI);
    if (outcome === 'no_write') noWrite(c);
    return;
  }
  await askApproval(c, row, pull.base_ref, complete ? needed : 'files_incomplete', true);
}

/** A PR GitHub cannot merge cleanly: one fixer run per head (R2), up to `fix_attempts`, then the person. A
 *  fixer for this very head that ended while the head stayed the same (it never pushed) is not left to stall:
 *  the person is told once (final review I3). */
async function onConflict(c: PullCtx, row: TaskPullRequest, base: string): Promise<void> {
  const { deps } = c;
  const { repos } = deps;
  const log = deps.log ?? noopLog;
  const task = c.primary;
  const used = await fixesUsed(repos, task.id);
  if (used >= c.setup.automation.fix_attempts) return void (await conflictEscalation(c, row, { attempts: used }));
  const prompt = fixerPrompt({
    ref: task.ref,
    branch: row.head_ref,
    base,
    reason: 'conflict',
    detail: `PR ${row.url}`,
    naming: namingRule(task, c.setup.repo),
    custom: c.setup.automation.prompts.fixer,
    stopOnDecisions: c.setup.automation.stop_on_decisions,
    rules: await currentRulesBlock(repos, c.project.owner_id, c.project.id),
    ...(await fixerRepos(c)),
  });
  const started = await deps.startFixer({ projectId: c.project.id, taskId: task.id, role: 'fixer', triggerSha: row.head_sha, branch: row.head_ref, base, prompt });
  if (started === 'started') log.info({ projectId: c.project.id, taskId: task.id, pr: row.number }, 'automation: fixer started for a conflict');
  // TER-1051: the card's open tab is busy or in use; the next sync asks again
  if (started === 'tab_busy') return waitOn(c, 'merge_fix_waits_for_tab');
  if (started !== 'taken') return;
  // taken: a run of the card is still on (it may be the fixer itself), or this head's fixer already ended
  if ((await repos.automationRuns.activeByProject(c.project.id)).some((r) => r.task_id === task.id)) return;
  await conflictEscalation(c, row, { attempts: used, cause: FIXER_NO_PUSH });
}

/**
 * A workspace card's repositories for its fixer's prompt (multi-repo Task 12): each with the base its PR goes
 * to, and the key of this PR's repository. Nothing for a card in one repository (its prompt stays as it was).
 */
async function fixerRepos(c: PullCtx): Promise<{ repos: PromptRepo[]; repoKey: string | null }> {
  const keys = [...new Set(c.primary.repo_keys ?? [])];
  if (keys.length < 2) return { repos: [], repoKey: null };
  const entries = activeEntries(await loadRepoEntries(c.deps.repos, c.project.id, c.setup));
  const repos = keys.flatMap((key) => {
    const e = entries.find((x) => x.key === key);
    return e ? [{ key, full_name: e.full_name, base: c.epicBranch ?? e.base_branch }] : [];
  });
  return { repos, repoKey: c.entry.key ?? null };
}

/** The conflict marker's trigger: apart from the fixer's own (the head SHA), so both can exist for one head. */
const conflictMarker = (sha: string) => `${CONFLICT_CAP}:${sha}`;
/** TER-1016: the second marker of a head, for the one "a run ended and the conflict is still there" notice. */
const runDoneMarker = (sha: string) => `${CONFLICT_CAP}:${sha}:${RUN_DONE_NO_PUSH}`;

/**
 * Tells the person a conflict stays on this head (the cap, or a fixer that ended without pushing): once per
 * head, on whichever colour — a marker run (`blocked`, never active, so a card with a run still on gets it
 * too) holds the head's marker trigger. The board says why the PR waits on every pass, naming the head.
 *
 * The escalation is about this head only: a push makes a new head, which the executor reads afresh (a clean
 * one merges once its CI is green). A run of the card that ends after the escalation while the head stays
 * the same (it said it was done, but pushed nothing) leaves a PR that looks finished in the feed and is
 * still in conflict, so the person is told once more for that head (TER-1016).
 */
async function conflictEscalation(c: PullCtx, row: TaskPullRequest, extra: { attempts: number; cause?: string }): Promise<void> {
  const { repos } = c.deps;
  const log = c.deps.log ?? noopLog;
  const about = { project_id: c.project.id, task_id: c.primary.id };
  const payload = { pr: row.number, url: row.url, sha: row.head_sha };
  waitOn(c, 'merge_conflict_cap', row.head_sha);
  const marker = await repos.automationRuns.insertMarker({ ...about, role: 'fixer', instance: c.deps.instance, trigger_sha: conflictMarker(row.head_sha), waiting_reason: CONFLICT_CAP });
  if (marker) return void (await escalateDelivery(repos, about, CONFLICT_CAP, log, { ...payload, ...extra }));
  if (!(await runEndedSinceEscalation(c, row.head_sha))) return;
  const again = await repos.automationRuns.insertMarker({ ...about, role: 'fixer', instance: c.deps.instance, trigger_sha: runDoneMarker(row.head_sha), waiting_reason: CONFLICT_CAP });
  if (!again) return;
  await escalateDelivery(repos, about, CONFLICT_CAP, log, { ...payload, attempts: extra.attempts, cause: RUN_DONE_NO_PUSH });
}

/** A run of the card ended after this head's conflict escalation, none is on now, and the end is past the
 *  grace in which a push made right before it would have been synced. */
async function runEndedSinceEscalation(c: PullCtx, sha: string): Promise<boolean> {
  const { repos } = c.deps;
  const task = c.primary.id;
  const escalated = await repos.automationRuns.findTriggered(task, 'fixer', conflictMarker(sha));
  if (!escalated?.ended_at) return false;
  const ended = await repos.automationRuns.lastEndedAt(task);
  if (!ended || ended.getTime() <= escalated.ended_at.getTime()) return false;
  if (now(c.deps).getTime() - ended.getTime() < NO_PUSH_GRACE_MS) return false;
  return !(await repos.automationRuns.activeByProject(c.project.id)).some((r) => r.task_id === task);
}

/**
 * The fixes a card's PR already had (spec D21): its conflict and red-CI fixer runs (keyed by the PR head;
 * the conflict cap's marker run is not one) and the red-CI fixes typed into its own runs (`fix_count`).
 * One cap, `fix_attempts`, for both.
 */
async function fixesUsed(repos: Repositories, taskId: string): Promise<number> {
  const [runs, typed] = await Promise.all([repos.automationRuns.countTriggered(taskId, 'fixer', CONFLICT_CAP), repos.automationRuns.sumFixCount(taskId)]);
  return runs + typed;
}

/** What the red-CI message names: the failing workflows' names (never a log line), or a neutral word. */
const failingJobs = (row: TaskPullRequest) => {
  const names = row.ci_summary.failing.map((n) => n.trim()).filter((n) => n.length > 0);
  return names.length > 0 ? names.join(', ') : 'checks do PR';
};

/** A claim no colour settled within this long was left by a process that stopped mid-way: it may be taken again. */
export const CI_CLAIM_STALE_MS = 10 * 60_000;

/**
 * A red CI on the PR's head (spec D21, F-27): asked to fix once per head SHA. Pause, drain, `enabled` and
 * the card's tag are read fresh first; then the card's `ci_fix_requested` event for (PR, SHA) is claimed —
 * a unique index makes that insert the one claim across colours — before anything is typed, started or
 * escalated, and settled with the outcome (`via`). Under `fix_attempts` (shared with the conflict fixes):
 * typed into the run that owns the PR when its tab can take it (`[termhub automático] O CI falhou em
 * <jobs>…`, then `fix_count` bumped), else a fixer run keyed by the head when the card has no active run.
 * An active run whose tab cannot take a line now (a question, a limit, an exit), no place for the fixer, or
 * a stop found right before typing gives the claim back: the next sync asks again. At the cap: escalated,
 * once per head. Only job names are sent, never logs.
 */
async function onRedCi(c: PullCtx, row: TaskPullRequest): Promise<void> {
  const { deps } = c;
  const { repos } = deps;
  const log = deps.log ?? noopLog;
  const task = c.primary;
  const sha = row.head_sha;

  // D24 and the tag (spec §13), read fresh before anything is claimed, typed, started or escalated
  if (await stopped(c)) return;
  const fresh = await repos.tasks.findById(task.id);
  if (!fresh?.auto) return;

  const key = { pr: row.number, sha };
  const about = { project_id: c.project.id, task_id: task.id, kind: 'ci_fix_requested' as const };
  let claim = await claimEvent(repos, { ...about, payload: { ...key, url: row.url, via: 'pending' } });
  if (!claim) {
    // a claim nobody settled (the process stopped mid-way) is taken again once it is stale
    const stale = await repos.automationEvents.removeStale(task.id, 'ci_fix_requested', { ...key, via: 'pending' }, new Date(now(deps).getTime() - CI_CLAIM_STALE_MS));
    if (stale === 0) return void (await onFixedHeadStillRed(c, row));
    claim = await claimEvent(repos, { ...about, payload: { ...key, url: row.url, via: 'pending' } });
    if (!claim) return;
  }
  const held = claim;
  const settle = (via: 'typed' | 'fixer' | 'escalated', extra: Record<string, string | number> = {}) => settleEvent(repos, held, { ...key, url: row.url, via, ...extra });
  const giveBack = () => repos.automationEvents.remove(held.id);

  let acted = false;
  try {
    const used = await fixesUsed(repos, task.id);
    if (used >= c.setup.automation.fix_attempts) {
      waitOn(c, 'merge_ci_cap');
      acted = true;
      await settle('escalated', { attempts: used });
      await escalateDelivery(repos, { project_id: c.project.id, task_id: task.id }, CI_CAP, log, { pr: row.number, url: row.url, sha, attempts: used });
      return;
    }
    const jobs = failingJobs(row);

    const owner = (await repos.automationRuns.activeByProject(c.project.id)).find((r) => r.task_id === task.id);
    if (owner) {
      if (owner.status !== 'running' || !owner.tab_id || owner.branch !== row.head_ref) return void (await giveBack());
      const tab = await repos.tabs.findById(owner.tab_id);
      if (!tab || !takesLine(tab) || (await repos.tabQuestions.hasOpenQuestion(tab.id))) return void (await giveBack());
      const user = await repos.users.findById(c.project.owner_id);
      if (!user || (await stopped(c))) return void (await giveBack());
      await (deps.type ?? defaultType)(controlContextFor(repos, user), tab.id, serverMessage(`O CI falhou em ${jobs}. Corrija e faça push.`));
      acted = true;
      const count = await repos.automationRuns.bump(owner.id, 'fix_count');
      await repos.automationRuns.noteTyped(owner.id, now(deps));
      await settle('typed', { run_id: owner.id, count });
      log.info({ projectId: c.project.id, taskId: task.id, runId: owner.id, pr: row.number }, 'automation: red CI sent to the run that owns the PR');
      return;
    }

    const started = await startCiFixer(c, row, sha);
    // waiting for a place or for the card's open tab (TER-1051), or halted: the next sync asks again. Taken: a
    // fixer already holds this head's trigger.
    if (started === 'tab_busy') waitOn(c, 'merge_fix_waits_for_tab');
    if (started === 'waiting' || started === 'halted' || started === 'tab_busy') return void (await giveBack());
    acted = true;
    await settle('fixer');
    if (started === 'started') log.info({ projectId: c.project.id, taskId: task.id, pr: row.number }, 'automation: fixer started for a red CI');
  } catch (e) {
    // nothing reached the tab, the fixer or the person yet: the head is asked again at the next sync
    if (!acted) await giveBack().catch(() => {});
    throw e;
  }
}

/** A fixer for the red CI of the PR's head, keyed by `trigger` (the head SHA; its retry after GitHub came back has its own). */
async function startCiFixer(c: PullCtx, row: TaskPullRequest, trigger: string): Promise<TriggeredStart> {
  const base = row.base_ref ?? c.baseBranch;
  const rules = await currentRulesBlock(c.deps.repos, c.project.owner_id, c.project.id);
  const prompt = fixerPrompt({
    ref: c.primary.ref,
    branch: row.head_ref,
    base,
    reason: 'ci',
    detail: `PR ${row.url}\nJobs com falha: ${failingJobs(row)}`,
    naming: namingRule(c.primary, c.setup.repo),
    custom: c.setup.automation.prompts.fixer,
    stopOnDecisions: c.setup.automation.stop_on_decisions,
    rules,
    ...(await fixerRepos(c)),
  });
  return c.deps.startFixer({ projectId: c.project.id, taskId: c.primary.id, role: 'fixer', triggerSha: trigger, branch: row.head_ref, base, prompt });
}

/** How long after the card's last run ended a red head that did not move counts as "ended without a push":
 *  past a CI sync or two, so a push made right before the end has been read. */
export const NO_PUSH_GRACE_MS = 3 * 60_000;

/**
 * A red head whose fix was already asked (typed into the owning run, or a fixer) — final review I3: once no
 * run of the card is on and the last one ended NO_PUSH_GRACE_MS ago, the head did not move, so the fix ended
 * without a push. The person is told once per head: the head's claim goes from `typed`/`fixer` to
 * `escalated` in one conditional write, which only one colour wins. Already escalated: the board says so.
 */
async function onFixedHeadStillRed(c: PullCtx, row: TaskPullRequest): Promise<void> {
  const { repos } = c.deps;
  const task = c.primary;
  const key = { pr: row.number, sha: row.head_sha };
  const claim = await repos.automationEvents.findOnce(task.id, 'ci_fix_requested', key);
  const via = claim?.payload.via;
  if (via === 'escalated') return waitOn(c, 'merge_ci_cap');
  if (!claim || (via !== 'typed' && via !== 'fixer')) return;
  if ((await repos.automationRuns.activeByProject(c.project.id)).some((r) => r.task_id === task.id)) return;
  const ended = await repos.automationRuns.lastEndedAt(task.id);
  if (!ended || now(c.deps).getTime() - ended.getTime() < NO_PUSH_GRACE_MS) return;
  if (await retryAfterGithub(c, row, claim, via)) return;
  waitOn(c, 'merge_ci_cap');
  const won = await repos.automationEvents.replacePayloadIf(claim.id, { via }, { ...claim.payload, via: 'escalated', cause: FIXER_NO_PUSH });
  if (!won) return;
  await publishEvent(repos, won);
  await escalateDelivery(repos, { project_id: c.project.id, task_id: task.id }, CI_CAP, c.deps.log ?? noopLog, { ...key, url: row.url, cause: FIXER_NO_PUSH });
}

/**
 * A fix that ended without a push (TER-1025): when GitHub reports trouble with pushes, the API or pull
 * requests, the head is held (`github_hold` on its claim) instead of escalated; once GitHub works again, a
 * held head gets one more fixer (`<sha>:github`, so it is not the first fixer's trigger) — once, marked
 * `github_retry`. True while the head is held or retried: the caller escalates otherwise.
 */
async function retryAfterGithub(c: PullCtx, row: TaskPullRequest, claim: AutomationEvent, via: string): Promise<boolean> {
  const { repos } = c.deps;
  if (!c.deps.githubHealth || claim.payload.github_retry === true) return false;
  const health = await c.deps.githubHealth().catch(() => null);
  if (health && writesDegraded(health)) {
    waitOn(c, 'merge_github_down');
    if (claim.payload.github_hold !== true) await repos.automationEvents.replacePayloadIf(claim.id, { via }, { ...claim.payload, github_hold: true });
    return true;
  }
  if (claim.payload.github_hold !== true) return false;
  if (await stopped(c)) return true;
  const won = await repos.automationEvents.replacePayloadIf(claim.id, { via }, { ...claim.payload, via: 'fixer', github_retry: true });
  if (!won) return true;
  const started = await startCiFixer(c, row, `${row.head_sha}:github`);
  // no place for it now (or the card's open tab is busy): the hold stays, the next sync asks again
  if (started === 'waiting' || started === 'halted' || started === 'tab_busy') await repos.automationEvents.replacePayloadIf(claim.id, { via: 'fixer' }, { ...claim.payload, github_hold: true });
  else (c.deps.log ?? noopLog).info({ projectId: c.project.id, taskId: c.primary.id, pr: row.number, started }, 'automation: red CI asked again after GitHub came back');
  waitOn(c, started === 'tab_busy' ? 'merge_fix_waits_for_tab' : 'merge_github_down');
  return true;
}

/** Whether a line typed into the tab reaches the agent now: it is on, and not on a limit, a swap or an exit. */
const takesLine = (tab: Tab) =>
  (tab.state === 'waiting_input' || tab.state === 'working' || tab.state === 'waiting_background') &&
  tab.rate_limited_at === null &&
  !(tab.state_text ?? '').startsWith(RATE_LIMIT_TEXT) &&
  !isAccountSwapState(tab.state_text) &&
  tab.state_text !== AGENT_EXITED_TEXT;

/** Above the level (D7): one irreversible card per PR head in the owner's project chat, and its event. */
async function askApproval(c: PullCtx, row: TaskPullRequest, base: string, needed: NeededLevel | 'files_incomplete', noCi = false): Promise<void> {
  const { repos } = c.deps;
  const args: MergeArgs = { project_id: c.project.id, repo: c.repo, number: row.number, head_sha: row.head_sha, title: row.title, url: row.url, base, needed, ...(noCi ? { no_ci: true } : {}) };
  const card = await askForAutomation(repos, c.project.owner_id, c.project.id, { tool: MERGE_TOOL, args, key: mergeKey(c.repo, row.number, row.head_sha, base) });
  waitOn(c, needed === 'store' ? 'merge_store' : 'merge_needs_approval');
  if (!card) return;
  for (const task of c.tasks) {
    await recordEvent(repos, {
      project_id: c.project.id,
      task_id: task.id,
      kind: 'merge_needs_approval',
      payload: { repo: c.repo, pr: row.number, url: row.url, sha: row.head_sha, needed, action_id: card.id, ...(noCi ? { no_ci: true } : {}), ...(needed === 'store' ? { text: REASON_TEXT.merge_store } : {}) },
    });
  }
}

/**
 * The merge itself (squash, `<PR title> (#n)` as the subject: F-14), then the record: the `merged` event and
 * a chat line, and each card to the project's first `done` column (F-5). `merged` is recorded only when
 * GitHub says so: a head that moved (409) or a PR it refuses (405) is `not_merged`, a read-only token `no_write`.
 */
async function mergePull(c: PullCtx, row: TaskPullRequest, needed: string, by: 'policy' | 'approval', reason: string | null = null): Promise<'merged' | 'not_merged' | 'no_write'> {
  const { repos } = c.deps;
  const log = c.deps.log ?? noopLog;
  let result: { merged: boolean; sha: string | null };
  try {
    result = await c.deps.gh.merge(c.token, c.repo, row.number, { sha: row.head_sha, title: `${row.title} (#${row.number})`, method: 'squash' });
  } catch (e) {
    if (e instanceof GithubCiError && e.kind === 'not_mergeable') return 'not_merged';
    if (e instanceof GithubCiError && e.kind === 'forbidden') return 'no_write';
    throw e;
  }
  if (!result.merged) return 'not_merged';
  clearMergeWait(c.tasks.map((t) => t.id));
  for (const task of c.tasks) {
    let moved = false;
    // TER-1150: an epic whose merge has a deploy or release to follow stays in Fazendo ("entregando") until
    // the delivery is through; `settleEpic` then finishes it
    const delivering = task.type === 'epic' && deliveryPending(c.setup, { ...row, changed_level: needed, deploy_state: 'none', release_runs: [] }, c.entry);
    try {
      if (!delivering) moved = (await repos.tasks.move(task.id, { status: 'done' }, 0)) !== undefined;
    } catch (e) {
      log.warn({ taskId: task.id, code: codeOf(e) }, 'automation: merged card not moved to done');
    }
    // a run still on for the card (it never called report_card, or it is parked on a question) ends here:
    // nothing is resumed into a merged card's tab, and the cleanup below is not held by it (final review I2)
    await endRunsOfMergedCard(repos, c.project.id, task.id, { url: row.url, number: row.number }, log);
    const kept = await cleanupAfterMerge(c, task);
    await recordEvent(repos, {
      project_id: c.project.id,
      task_id: task.id,
      kind: 'merged',
      payload: { repo: c.repo, pr: row.number, url: row.url, sha: result.sha, base: row.base_ref, level: needed, by, moved_to_done: moved, ...(reason ? { reason } : {}), ...(kept ? { worktree_kept: true } : {}) },
    });
    if (task.type === 'epic' && moved) await epicDied({ repos, gh: c.deps.gh, log }, c.project, c.setup, task, { number: row.number, url: row.url }, c.entry);
  }
  log.info({ projectId: c.project.id, pr: row.number, by, reason }, 'automation: PR merged');
  await postMergeLine(c, row, reason).catch((e: unknown) => log.warn({ pr: row.number, code: codeOf(e) }, 'automation: merge line not posted'));
  return 'merged';
}

/**
 * Spec §7: the merged card's worktree goes (an epic's: its own and any card worktree of its cards that is
 * left) and its finished runs' idle tabs close. What cannot be done now stays due for the dispatcher's
 * retries. Never fails the merge. True when a worktree was kept for uncommitted changes.
 */
async function cleanupAfterMerge(c: PullCtx, task: Task): Promise<boolean> {
  const { repos } = c.deps;
  const log = c.deps.log ?? noopLog;
  try {
    const ids = [task.id];
    if (task.type === 'epic') for (const t of await repos.tasks.listByProject(c.project.id)) if (t.epic_id === task.id) ids.push(t.id);
    const runs = await repos.automationRuns.markCleanupDue(ids);
    const r = await cleanupRuns({ repos, removeWorkspace: c.deps.removeWorkspace, closeTab: c.deps.closeTab, log }, c.project, c.setup, runs);
    return r.kept > 0;
  } catch (e) {
    log.warn({ taskId: task.id, code: codeOf(e) }, 'automation: cleanup after a merge failed');
    return false;
  }
}

/** The chat hears of each merge (spec D25), in the owner's most recent project conversation. */
async function postMergeLine(c: PullCtx, row: TaskPullRequest, reason: string | null): Promise<void> {
  const refs = c.tasks.map((t) => t.ref).join(', ');
  const vars = { n: row.number, ref: refs, url: row.url };
  await postAutomationLine(
    c.deps.repos,
    c.project.id,
    (locale) =>
      reason === MERGED_NO_CI
        ? t(locale, 'Automático mesclou o PR #{{n}} de {{ref}} sem CI (o repositório não tem CI nem regra de proteção na branch base): {{url}}', vars)
        : t(locale, 'Automático mesclou o PR #{{n}} de {{ref}}: {{url}}', vars),
    c.deps.log,
  );
}

/** Closes the approval card with its outcome and tells every open screen. */
async function finish(repos: Repositories, action: ChatAction, ownerId: string, ok: boolean, code: string | null, started: number): Promise<void> {
  await repos.chatActions.markExecuted(action.id, ok, code, Date.now() - started);
  chatBus.publish({ type: 'action_status', user_id: ownerId, conversation_id: action.conversation_id, action_id: action.id, status: ok ? 'executed' : 'failed', error_code: code });
}

/**
 * The person approved an `automation_merge` card (spec D7, F-19): the decision hook of every decision path
 * calls this, and the executor too when it finds an approval a hook never acted on. The whole gate runs
 * again first — the PR is still a candidate on the same head, its checks are explicitly green, and (into
 * the base) it contains the base's head, the base is green and nothing is being delivered — then the pause
 * and the drain are checked once more and the row is claimed right before the merge (`claimApproved`), so
 * two approvals, two hooks or both colours merge once. A gate that only has to wait (checks running, base
 * pending, paused, draining) leaves the approval as it is, and the executor acts on it on a later pass.
 * Closed without a merge: `HEAD_MOVED` (the head the card was asked for is gone), `BASE_CHANGED` (the PR was
 * retargeted), `LEVEL_CHANGED` (its files now need more than what was approved), `CI_FAILED`, `BEHIND_BASE`
 * (the branch was updated: a new head and a new card), `NOT_CANDIDATE`, `GITHUB_NO_ACCESS`.
 */
export async function mergeApproved(deps: MergeDeps, actionId: string): Promise<void> {
  const { repos } = deps;
  const action = await repos.chatActions.findById(actionId);
  if (!action || action.tool !== MERGE_TOOL || action.status !== 'approved') return;
  const parsed = mergeArgs.safeParse(action.args);
  if (!parsed.success) return;
  const args = parsed.data;
  if (deps.lifecycle.draining) return;
  const project = await repos.projects.findById(args.project_id);
  if (!project?.owner_id) return;
  const owned = project as Project & { owner_id: string };
  const setup = (await repos.projectSetup.get(project.id)).data;
  if (!setup.automation.enabled || (await isPaused(repos, owned.owner_id, project.id))) return;
  // the card is the owner's: it was asked in one of the owner's conversations of this project
  const conversation = await repos.chat.findByIdForUser(action.conversation_id, owned.owner_id);
  if (!conversation || conversation.project_id !== project.id) return;

  /** Claims the approval and closes it with an outcome other than a merge. */
  const close = async (code: string) => {
    if (await repos.chatActions.claimApproved(action.id)) await finish(repos, action, owned.owner_id, false, code, Date.now());
  };
  // the PR's repository, read fresh: one taken out of the automation (or gone) since the card was asked has no access
  const entry = entryFor(activeEntries(await loadRepoEntries(repos, project.id, setup)), args.repo);
  const access = entry ? await githubAccess(repos, owned, setup, entry) : null;
  if (!entry || !access || access.repo !== args.repo) return void (await close('GITHUB_NO_ACCESS'));
  const rows = (await repos.taskPullRequests.listWatched(project.id, { repo: args.repo, includeMerged: false }, now(deps))).filter((r) => r.number === args.number && r.state === 'open');
  const row = rows[0];
  if (!row || row.head_sha !== args.head_sha) return void (await close('HEAD_MOVED'));
  const c = await candidateOf(deps, { deps, project: owned, setup, entry, ...access }, rows);
  if (!c || isHeld(c)) return void (await close('NOT_CANDIDATE'));
  // the approval was for this base: a PR retargeted since (say from the epic branch to the deploying base) is a new question
  if (row.base_ref !== args.base) return void (await close('BASE_CHANGED'));

  // R1 again, on the head the card was asked for: the CI may have been re-run since
  if (row.ci_state === 'failed') return void (await close('CI_FAILED'));
  // TER-1188: a card asked for a PR with no CI merges it while the head still has none; a CI that showed up
  // since is read as usual
  const noCi = args.no_ci === true && row.ci_state === 'none';
  if (!noCi && !(await checksGreen(c, row, null, ''))) return;
  if (noCi) {
    const verdict = await noCiVerdict(c, row, `${project.id}:${args.repo}#${args.number}`);
    // the person approved the missing CI, not a rule of the base branch; a reading that failed waits
    if (verdict === 'base_rules' || verdict === 'checks_on_head') return void (await close('NO_CI_RULES'));
    if (verdict === 'rules_unknown' || verdict === 'checks_unknown') return;
  }
  const pull = await deps.gh.pull(access.token, args.repo, args.number);
  if (pull.head_sha !== args.head_sha) return void (await close('HEAD_MOVED'));
  if (pull.base_ref !== args.base) return void (await close('BASE_CHANGED'));
  if (!sameTarget(c, row, pull)) return void (await close('NOT_CANDIDATE'));
  let delivery: 'ok' | MergeWait;
  let detail: string | null;
  try {
    ({ wait: delivery, detail } = await deliveryGate(c, row, pull, noCi));
  } catch (e) {
    if (e instanceof GithubCiError && e.kind === 'forbidden') return noWrite(c);
    throw e;
  }
  if (delivery === 'merge_updating') return void (await close('BEHIND_BASE'));
  if (delivery !== 'ok') return waitOn(c, delivery, null, detail);
  // the files read now may need more than what the person approved (the setup's globs changed, say)
  const fresh = await readNeeded(c, row, pull.base_ref);
  if (needRank(fresh.complete ? fresh.needed : 'files_incomplete') > needRank(args.needed)) return void (await close('LEVEL_CHANGED'));

  // D24 / Review Focus 4: the last check before the merge, after every GitHub read (setup read fresh)
  if (await stopped(c)) return;
  if (!(await repos.chatActions.claimApproved(action.id))) return;

  const started = Date.now();
  try {
    const outcome = await mergePull(c, row, args.needed, 'approval', noCi ? MERGED_NO_CI : null);
    if (outcome === 'no_write') noWrite(c);
    await finish(repos, action, owned.owner_id, outcome === 'merged', outcome === 'merged' ? null : outcome === 'no_write' ? 'GITHUB_FORBIDDEN' : 'NOT_MERGED', started);
  } catch (e) {
    await finish(repos, action, owned.owner_id, false, codeOf(e), started).catch(() => {});
    throw e;
  }
}
