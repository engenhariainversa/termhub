import type { FastifyBaseLogger } from 'fastify';
import { isFreshClaudeStart, scheduleLoginExpiryRead } from '../ai/login-expiry.js';
import { expireTabLimits } from '../chat/tab-limits.js';
import { noteHookEvent } from '../chat/tab-questions.js';
import { openCodexReply } from '../chat/tab-suggestions.js';
import type { Waker } from '../chat/wake.js';
import { autoSwapOnLimit } from '../control/account-swap.js';
import { meterTab } from '../automation/usage.js';
import type { Repositories } from '../db/repositories/index.js';
import type { Tab } from '../db/repositories/types.js';
import { takeInputOrigin } from '../terminal/input-origin.js';
import { buildOriginNote } from '../terminal/origin-note.js';
import { applyRunOutcome, checkAuthOnScreen, defaultAuthScreenDeps } from './attention.js';
import { monitorBus } from './bus.js';
import { followLaunch } from './folder-trust.js';
import { claudeSessionOf, codexSessionOf, interpretHookEvent, isRateLimit, type HookTool, type Interpreted } from './state.js';

/** `origin_note`: what the hook prints back for a prompt termhub typed (TER-851), when one matched. */
export type IngestResult = ({ ok: true; tab: Tab } | { ok: false; reason: 'unknown_session' | 'ignored' }) & { origin_note?: string };

/**
 * A hook fired on a machine: find the tab by its tmux session, interpret the payload, store
 * the event as the tab's state and tell the subscribers. Logs metadata only (never `text`). `waker`
 * (spec 2026-09-26 concierge memory §7) reaches `noteHookEvent` from here — the route's own deps,
 * passed down from `app.ts` next to `repos` and `log` — since this module already sits between the
 * hooks route and the tab-question bookkeeping. `onTabEvent` is told the tab of every Claude and Codex event
 * (the tab chat hub's `poke`).
 */
export async function ingestHookEvent(
  repos: Repositories,
  log: FastifyBaseLogger,
  input: { machineId: string; tool: HookTool; session: string; event: unknown },
  waker?: Waker,
  onTabEvent?: (tabId: string) => void,
): Promise<IngestResult> {
  const tab = await repos.tabs.findByTmuxSession(input.machineId, input.session);
  if (!tab) return { ok: false, reason: 'unknown_session' };
  // Taken before anything else reads the event: the prompt is compared in memory and dropped here.
  const originNote = input.tool === 'claude' ? originNoteFor(repos, log, tab, input.event) : null;
  const result = await ingestForTab(repos, log, tab, input, waker);
  // A Claude or Codex hook means the session's transcript moved: an open tab chat reads it now, after the
  // tab row (session id, state) is updated (spec 2026-10-01 tab chat §5.3). Every event, even one the wait
  // rule dropped: a dropped event still wrote lines.
  if ((input.tool === 'claude' || input.tool === 'codex') && onTabEvent) {
    try {
      onTabEvent(tab.id);
    } catch (err) {
      log.warn({ tabId: tab.id, err: err instanceof Error ? err.message : String(err) }, 'monitor: tab event listener failed');
    }
  }
  const note = await originNote;
  return note ? { ...result, origin_note: note } : result;
}

/**
 * The origin note for a Claude `UserPromptSubmit` whose prompt is a text termhub typed into this tab
 * (TER-851, spec §5.3). Only this machine's tab is looked at (the caller resolved it from the machine's
 * token). Never throws and never logs the prompt: a failure is the same as no note (D4).
 */
async function originNoteFor(repos: Repositories, log: FastifyBaseLogger, tab: Tab, event: unknown): Promise<string | null> {
  if (!event || typeof event !== 'object') return null;
  const { hook_event_name: name, prompt } = event as Record<string, unknown>;
  if (name !== 'UserPromptSubmit' || typeof prompt !== 'string') return null;
  const origin = takeInputOrigin(tab.id, prompt);
  if (!origin) return null;
  try {
    const note = await buildOriginNote(origin, repos);
    log.info({ tabId: tab.id, level: origin.level, noted: note !== null }, 'monitor: prompt origin');
    return note;
  } catch (err) {
    log.warn({ tabId: tab.id, level: origin.level, err: err instanceof Error ? err.name : 'unknown' }, 'monitor: prompt origin note failed');
    return null;
  }
}

async function ingestForTab(
  repos: Repositories,
  log: FastifyBaseLogger,
  tab: Tab,
  input: { machineId: string; tool: HookTool; session: string; event: unknown },
  waker?: Waker,
): Promise<IngestResult> {
  const raw = await dropHintUnlessOptedIn(repos, tab, interpretHookEvent(input.tool, input.event));
  // A turn end right after the tab's automatic run reported: its report decides between finished and blocked
  // (TER-1046). A failed read keeps the hook's own reading.
  const interpreted = raw ? await applyRunOutcome(repos, tab, input.tool, raw).catch(() => raw) : raw;
  // A subagent ended (spec 2026-09-30 tab questions per subagent §5): the tab's screen and state are
  // its main thread's, so nothing is recorded.
  if (interpreted?.closeOnly) {
    await noteHookEvent(repos, log, tab, interpreted, waker);
    return { ok: true, tab };
  }
  if (input.tool === 'claude' && endsOtherSession(tab, input.event)) {
    log.info({ tabId: tab.id, machineId: input.machineId }, "monitor: end of a session that is not the tab's ignored");
    return { ok: false, reason: 'ignored' };
  }
  let current = tab;
  if (input.tool === 'claude') {
    current = await noteClaudeSession(repos, current, input.event, interpreted);
    // The limit ended: a usage-limit card still offering a swap expires (TER-589).
    if (tab.rate_limited_at && !current.rate_limited_at) await expireTabLimits(repos, log, tab.id);
    // A CLI that just started says on screen when its login is about to expire (TER-1079): read in a moment.
    if (isFreshClaudeStart(input.event)) scheduleLoginExpiryRead({ repos, log }, tab.id);
  } else if (input.tool === 'codex') {
    current = await noteCodexSession(repos, current, input.event);
  }
  if (!interpreted) return { ok: false, reason: 'ignored' };
  const recorded = await recordInterpretation(repos, log, current, input.tool, interpreted);
  // Dropped by the wait rule (a Cursor session start that arrived after its own prompt, a Codex
  // PostToolUse that trails an Esc): nothing changed, so no card opens or closes. A background subagent's tool call dropped because the tab waits on its main
  // thread (TER-615) still does that subagent's card bookkeeping: it closes only its own card.
  if (recorded.dropped) {
    if (interpreted.meta.subagent === true) await noteHookEvent(repos, log, current, interpreted, waker);
    return { ok: false, reason: 'ignored' };
  }
  const updated = recorded.tab;
  // After the tab row (spec 2026-09-25 §4.2): a question opens a card in the project's chat, any
  // other event closes the one on screen. Never throws.
  await noteHookEvent(repos, log, updated, interpreted, waker);
  // The turn's tokens, from the new lines of its transcript (agentic board, spec D23): automatic tabs only,
  // checked inside; a Codex tab is only noted, its card shows "—". Not awaited and never throws.
  if ((input.tool === 'claude' || input.tool === 'codex') && interpreted.meta.event === 'Stop' && interpreted.meta.subagent !== true) void meterTab({ repos, log }, updated);
  // A Codex Stop that ends in a question opens a reply card (opt-in), after noteHookEvent
  // (which closed the cards of the turn that just ended). It gets the whole message (`answer`), since the
  // question is at its end and `text` is capped from the start. Not awaited: it
  // never throws, and the hook's answer does not wait for the card.
  if (input.tool === 'codex' && interpreted.meta.event === 'Stop' && interpreted.meta.subagent !== true) void openCodexReply(repos, log, updated.id, interpreted.answer ?? interpreted.text);
  if (isRateLimit(interpreted)) autoSwapOnLimit(repos, log, updated);
  // TER-1122: a Cursor session that just started reads `idle`, so the sweep of tabs with no state never looks
  // at it: its workspace trust dialog is looked for now, as after start_agent. Not awaited; never throws.
  if (input.tool === 'cursor' && interpreted.meta.event === 'sessionStart') void followCursorStart(repos, log, updated);
  // Claude's idle reminder on a wait: the turn may have ended on its login error with nothing in the Stop
  // (TER-1046). Not awaited; it never throws.
  if (input.tool === 'claude' && interpreted.meta.event === 'Notification' && interpreted.meta.type === 'idle_prompt' && updated.state === 'waiting_input') {
    void checkAuthOnScreen(repos, log, updated, defaultAuthScreenDeps(publishTabChange));
  }
  return { ok: true, tab: updated };
}

interface Recorded {
  tab: Tab;
  /** the wait rule dropped the event: the tab is as it was and nothing was published */
  dropped: boolean;
}

/**
 * A permission hint (TER-614) only survives from a machine whose switch is on. The hook script sends the
 * prompt whole only while the machine's opt-in file exists, but that file lives on the machine: one left
 * behind (a switch turned off while the machine was offline, a hand-made file) must not put commands on
 * cards the person turned off.
 */
async function dropHintUnlessOptedIn(repos: Repositories, tab: Tab, interpreted: Interpreted | null): Promise<Interpreted | null> {
  const question = interpreted?.question;
  if (!interpreted || question?.kind !== 'permission' || question.payload.hint === undefined) return interpreted;
  if ((await repos.machines.findById(tab.machine_id))?.permission_hint) return interpreted;
  const { hint: _hint, ...payload } = question.payload;
  return { ...interpreted, question: { ...question, payload } };
}

/** The tab's side of an interpreted event: the light activity path, or a recorded state. */
async function recordInterpretation(repos: Repositories, log: FastifyBaseLogger, tab: Tab, tool: HookTool, interpreted: Interpreted): Promise<Recorded> {
  // A tool (or spinner verb) change on a tab already working is not a state change: the light path
  // moves only the activity and its verb (no event row) and still tells the subscribers. The script
  // already posts only on a change; the equality check here is a defensive no-op for anything else.
  if (interpreted.activity !== undefined && tab.state === 'working' && interpreted.kind === 'working') {
    const verb = interpreted.verb ?? null;
    if (tab.activity === interpreted.activity && tab.activity_verb === verb) return { tab, dropped: false };
    // Nothing updated: the tab stopped working (or is gone) between the read above and this write —
    // the conditional UPDATE is what decides, not the row we read. The full path takes it from here.
    const updated = await repos.tabs.setActivity(tab.id, interpreted.activity, verb);
    if (updated) {
      const machine = await repos.machines.findById(tab.machine_id);
      // the verb came off the person's screen: only whether there was one is logged
      log.debug({ tabId: tab.id, machineId: machine?.id, activity: interpreted.activity, hasVerb: verb !== null }, 'monitor: tab activity');
      publishTabChange(updated, tab.project_id, machine);
      return { tab: updated, dropped: false };
    }
  }
  return recordState(repos, log, tab, tool, interpreted);
}

/** Records the event for the tab, updates its state and publishes the change. */
export async function applyState(repos: Repositories, log: FastifyBaseLogger, tab: Tab, tool: string, next: Interpreted): Promise<Tab> {
  return (await recordState(repos, log, tab, tool, next)).tab;
}

async function recordState(repos: Repositories, log: FastifyBaseLogger, tab: Tab, tool: string, next: Interpreted): Promise<Recorded> {
  const { tab: updated, event, rearm } = await repos.tabs.recordEvent(tab.id, {
    kind: next.kind,
    tool,
    text: next.text,
    meta: next.meta,
    activity: next.activity,
    activityVerb: next.verb,
    ...(next.continuesWait ? { continuesWait: true } : {}),
    ...(next.keepsWaitText ? { keepsWaitText: true } : {}),
    ...(next.answer === undefined ? {} : { answer: next.answer }),
  });
  const name = typeof next.meta.event === 'string' ? next.meta.event : null;
  if (!event) {
    log.debug({ tabId: tab.id, tool, kind: next.kind, event: name }, 'monitor: event dropped');
    return { tab: updated, dropped: true };
  }
  const machine = await repos.machines.findById(tab.machine_id);
  log.info({ tabId: tab.id, machineId: machine?.id, tool, kind: next.kind, textLen: next.text?.length ?? 0, answerLen: next.answer?.length ?? 0 }, 'monitor: tab state');
  // What re-arms a wait the person had seen, counted: names and flags only (spec 2026-09-29 §4.5).
  if (rearm) log.info({ tabId: tab.id, tool, previous: rearm.previous, event: name, background: rearm.background, afterSessionEnd: rearm.afterSessionEnd }, 'monitor: seen wait re-armed');
  publishTabChange(updated, tab.project_id, machine);
  return { tab: updated, dropped: false };
}

/** Tells the monitor subscribers (WS handler) about a tab whose state or seen-ness changed. */
export function publishTabChange(tab: Tab, projectId: string, machine: { id: string; owner_id: string | null } | undefined): void {
  monitorBus.publish({ tab, project_id: projectId, machine_id: machine?.id ?? '', owner_id: machine?.owner_id ?? null });
}

/**
 * What ends a usage limit the tab was stuck on. A turn of the main thread that ended normally proves the
 * account works again (Claude's own auto-continue after the reset may produce nothing else). The Claude
 * that hit it leaving (SessionEnd), or a different session starting, means the limit is no longer that
 * tab's. Prompts, tool calls and a resume of the same session do not (TER-587): right after the
 * StopFailure, Claude Code dequeues a queued prompt (a background task's notification) and subagents
 * keep calling tools, all while the account is still limited — and the hooks are posted in the
 * background, so any of them may even land after the StopFailure.
 */
function endsLimit(i: Interpreted | null, newSession: boolean): boolean {
  if (!i) return false;
  switch (i.meta.event) {
    case 'Stop':
      return i.meta.subagent !== true;
    case 'SessionEnd':
      return true;
    case 'SessionStart':
      return newSession;
    default:
      return false;
  }
}

/**
 * A Claude `SessionEnd` of a session other than the one the tab runs (TER-1366): a `claude mcp list` the tab's
 * agent ran in a tool call sends one, with no `SessionStart` before it, and it read as that agent leaving. The
 * hook script drops the events of a CLI run by another one; this covers the machines whose script is older. A
 * tab with no known session, or a payload with no id, is taken as it comes; an end wrongly ignored here is
 * found by the sweep that sees the pane back at its shell (stale-working.ts).
 */
function endsOtherSession(tab: Tab, event: unknown): boolean {
  if (!event || typeof event !== 'object' || (event as Record<string, unknown>).hook_event_name !== 'SessionEnd') return false;
  const session = claudeSessionOf(event);
  return session !== null && tab.agent_session_id !== null && session.session_id !== tab.agent_session_id;
}

/** The Codex session the tab runs (TER-1095), which its conversation reads. One write, only when it changed. */
async function noteCodexSession(repos: Repositories, tab: Tab, event: unknown): Promise<Tab> {
  const session = codexSessionOf(event);
  if (!session || (session.session_id === tab.agent_session_id && session.transcript_path === tab.agent_transcript_path)) return tab;
  return (await repos.tabs.setAgentFields(tab.id, { agent_session_id: session.session_id, agent_transcript_path: session.transcript_path })) ?? tab;
}

/**
 * The tab's Claude bookkeeping (spec 2026-09-26 account swap): the session it runs (a `/clear` starts a
 * new one) and whether it is stuck on a usage limit. `rate_limited_at` is when the incident began: a
 * second StopFailure keeps it, so the automatic swap the first one scheduled still sees the same limit.
 * One write, only when something changed.
 */
async function noteClaudeSession(repos: Repositories, tab: Tab, event: unknown, interpreted: Interpreted | null): Promise<Tab> {
  const patch: Parameters<Repositories['tabs']['setAgentFields']>[1] = {};
  const session = claudeSessionOf(event);
  if (session && (session.session_id !== tab.agent_session_id || session.transcript_path !== tab.agent_transcript_path)) {
    patch.agent_session_id = session.session_id;
    patch.agent_transcript_path = session.transcript_path;
  }
  if (isRateLimit(interpreted)) {
    if (!tab.rate_limited_at) patch.rate_limited_at = new Date();
  } else if (tab.rate_limited_at && endsLimit(interpreted, !!session && session.session_id !== tab.agent_session_id)) patch.rate_limited_at = null;
  if (Object.keys(patch).length === 0) return tab;
  return (await repos.tabs.setAgentFields(tab.id, patch)) ?? tab;
}

/** The trust dialog check of a Cursor tab that just started (TER-1122): the same reads as after start_agent. Never throws. */
async function followCursorStart(repos: Repositories, log: FastifyBaseLogger, tab: Tab): Promise<void> {
  try {
    const machine = await repos.machines.findById(tab.machine_id);
    if (machine && tab.tmux_session) followLaunch(repos, log, tab.id, machine);
  } catch (err) {
    log.warn({ tabId: tab.id, err: err instanceof Error ? err.name : 'unknown' }, 'monitor: cursor trust check not scheduled');
  }
}
