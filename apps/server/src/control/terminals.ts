import type { TmuxKey } from '@termhub/agent-protocol';
import { requireAgentVersion } from '../agent/errors.js';
import { agents } from '../agent/registry.js';
import { captureScreen } from '../agent/screen.js';
import type { Machine, Tab, TabState } from '../db/repositories/types.js';
import { HttpError, localizedOf } from '../lib/errors.js';
import { nextTerminalName } from '../lib/tab-names.js';
import { killTmuxSession } from '../terminal/machine-exec.js';
import { removeTabMcp } from '../terminal/tab-mcp.js';
import { recordInputOrigin, type InputOrigin } from '../terminal/input-origin.js';
import { ensureSession, INPUT_MAX_CHARS, paneForeground, sendKeyToSession, sendTextToSession, TERMINAL_RPC_MIN_AGENT_VERSION, typeCommandLine } from '../terminal/session-ops.js';
import { clearUndelivered, recordUndelivered, type UndeliveredReason } from '../terminal/deliveries.js';
import { isAgentTab, paneLeft } from '../monitor/agent-gone.js';
import { ControlError, type ControlContext } from './context.js';
import { deriveInputOrigin, verifyOnBehalfOf } from './input-origin.js';
import { assertTerminal, clamp, offline, SCREEN_DEFAULT_LINES, SCREEN_MAX_LINES, waitForState } from './screen.js';
import { publicBus } from '../public/bus.js';
import { publishTabOpened, publishTabRemoved } from '../monitor/tab-events.js';
import { followLaunch, pretrustFolder } from '../monitor/folder-trust.js';
import { msg } from '../i18n/index.js';
import { cliDialogOf, DIALOG_CLI_LABEL, type CliDialog } from '../monitor/cli-dialogs.js';
import { SCREEN_STATE_LINES } from '../monitor/screen-state.js';
import type { PaneForeground } from '@termhub/machine-ops';

export { INPUT_MAX_CHARS };

/** Tabs one token may keep open at a time (spec §4.2): a runaway loop cannot bury the project in tabs. */
export const MAX_TABS_PER_TOKEN = 10;
export const RUN_DEFAULT_SECONDS = 30;
export const RUN_MAX_SECONDS = 90;
const SETTLE_POLL_MS = 1000;
/** Budget-bounded window given to the hook to mark the tab "working" right after we typed a command,
 * before falling back to the screen poll (spec §4.2 line 118: run_command must actually wait). */
const WORKING_WAIT_MS = 2 * SETTLE_POLL_MS;

/** Online (or moving between instances — spec 2026-09-27 §5.3) and new enough to answer the terminal
 *  RPCs — checked before anything is created or typed. */
async function assertReady(machine: Machine): Promise<void> {
  if (machine.type !== 'agent') return;
  if (!(await agents.awaitAgent(machine))) throw offline();
  requireAgentVersion(machine, TERMINAL_RPC_MIN_AGENT_VERSION); // HttpError 409 AGENT_OUTDATED
}

/** A terminal tab with a session name, on a machine that can answer right now. */
async function terminal(ctx: ControlContext, tabId: string): Promise<{ tab: Tab; machine: Machine; cwd: string; session: string }> {
  const { tab, machine, cwd } = await ctx.scoped.tab(tabId);
  assertTerminal(tab);
  await assertReady(machine);
  return { tab, machine, cwd, session: tab.tmux_session };
}

/** How long send_key waits before it reads whether a dialog is still open (TER-1166): the CLI redraws in less. */
const KEY_SETTLE_MS = 300;

/**
 * The modal dialog of the agent CLI the tab shows now (TER-1166), or null — also when the screen cannot be read:
 * the check never blocks typing on its own failure. The screen is compared and dropped, never logged.
 */
async function openDialog(machine: Machine, session: string): Promise<CliDialog | null> {
  try {
    return cliDialogOf(await captureScreen(machine, session, SCREEN_STATE_LINES + 20));
  } catch {
    return null;
  }
}

/** What send_key reports about a dialog still open after the key (TER-1166). */
export interface DialogNotice {
  cli: CliDialog['cli'];
  id: string;
  title: string | null;
  note: string;
}

const dialogNotice = (d: CliDialog): DialogNotice => ({
  cli: d.cli,
  id: d.id,
  title: d.title,
  // for the caller (an agent, like the tools' descriptions), not for a person
  note: `${d.title ? `The ${DIALOG_CLI_LABEL[d.cli]} dialog "${d.title}"` : `A ${DIALOG_CLI_LABEL[d.cli]} dialog`} is still open: text typed into this tab is lost until it closes. See its options with read_screen.`,
});

/** No hooks report state (or they never marked the tab "working" for this command): settle by
 * screen instead — two identical captures in a row mean nothing is moving. Mirrors the exact
 * abort/deadline semantics of the original single-branch loop: aborting or two matching captures
 * resolve as "not timed out", only running past the deadline sets `timed_out`. */
async function settleByScreen(machine: Machine, session: string, lines: number, deadline: number, signal?: AbortSignal): Promise<boolean> {
  let previous: string | null = null;
  for (;;) {
    if (signal?.aborted) return false;
    const now = await captureScreen(machine, session, lines);
    if (previous !== null && now === previous) return false;
    previous = now;
    if (Date.now() + SETTLE_POLL_MS >= deadline) return true;
    await new Promise((r) => setTimeout(r, SETTLE_POLL_MS));
  }
}

/**
 * What the tab's pane runs in front (TER-1168), or null when it cannot tell (an agent older than 0.14.0, a failed
 * call): the check never blocks typing on its own failure.
 */
async function foregroundOf(machine: Machine, session: string): Promise<PaneForeground | null> {
  try {
    return await paneForeground(machine, session);
  } catch {
    return null;
  }
}

/**
 * TER-1168: an agent tab whose CLI exited is back at its shell. Text typed there runs as shell commands (the
 * concierge's request answered with syntax errors) while the answer said "sent". Refused before anything is
 * typed, unless the caller means the shell (`to_shell` in the tools). A shell tab that never ran an agent is
 * never checked: typing into it is the point.
 */
async function assertAgentInFront(tab: Tab, machine: Machine, session: string): Promise<void> {
  if (!isAgentTab(tab)) return;
  if (!paneLeft(await foregroundOf(machine, session))) return;
  throw new ControlError(
    'AGENT_NOT_RUNNING',
    msg('Nada foi enviado: o agente desta aba não está mais rodando (o terminal voltou ao shell) e o que fosse digitado iria para o shell. Retome o agente (o card de agente encerrado no chat, ou start_agent com o card) ou avise a pessoa. Se quer mesmo usar o shell, repita com to_shell: true.'),
  );
}

/** How long `send_input` waits for an agent tab to start a turn on what it typed (TER-1168). */
export const DELIVERY_WAIT_MS = 15_000;
const DELIVERY_POLL_MS = 500;
/** Events that show a turn began after the text was typed (a fast turn may already be past `working`). */
const TURN_STARTED: readonly TabState[] = ['working', 'waiting_permission', 'error'];

/** What `send_input` says about a text it could not see reach the agent (for the caller, an agent). */
const UNDELIVERED_NOTE: Record<UndeliveredReason, (seconds: number) => string> = {
  agent_exited: () => 'Not delivered: the agent of this tab exited and the text landed in its shell. Do not promise the person to report back; tell them now.',
  cli_dialog: () => 'Not delivered: a dialog of the CLI took the input and the text was lost. See it with read_screen, close it with send_key, send again; do not promise to report back before that.',
  no_reaction: (s) => `Not confirmed: the tab started no turn within ${s} s. The text may not have reached the agent: check with read_screen before promising the person to report back, and tell them if it did not.`,
};

export interface DeliveryResult {
  /** true: the tab started a turn after the text; false: it did not (see reason). Absent when not checked. */
  delivered?: boolean;
  reason?: UndeliveredReason;
  note?: string;
}

/**
 * TER-1168: after typing into an agent tab at rest, whether it started a turn within `waitMs`. When it did
 * not, the reason (the agent left, a CLI dialog, no reaction) is kept for the tab's watches (terminal/deliveries.ts),
 * so one created around this send wakes the chat instead of waiting for a stop that never comes.
 */
async function confirmDelivery(ctx: ControlContext, tab: Tab, machine: Machine, session: string, sentAt: Date, waitMs: number, pollMs: number): Promise<DeliveryResult> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const events = await ctx.repos.tabs.eventsAfter(tab.id, sentAt, TURN_STARTED, 1).catch(() => []);
    if (events.length > 0) {
      clearUndelivered(tab.id);
      return { delivered: true };
    }
    if (Date.now() + pollMs > deadline) break;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  const reason: UndeliveredReason = paneLeft(await foregroundOf(machine, session)) ? 'agent_exited' : (await openDialog(machine, session)) ? 'cli_dialog' : 'no_reaction';
  recordUndelivered(tab.id, reason);
  ctx.log?.info({ tabId: tab.id, machineId: machine.id, reason }, 'send_input: delivery not confirmed');
  return { delivered: false, reason, note: UNDELIVERED_NOTE[reason](Math.ceil(waitMs / 1000)) };
}

/** What a caller of `sendInput` / `sendKey` asks for beyond typing (TER-1168). */
export interface SendOptions {
  /** refuse an agent tab whose CLI exited (AGENT_NOT_RUNNING) instead of typing into its shell */
  requireAgent?: boolean;
  /** wait for the agent tab to start a turn and say whether it did (`delivered`) */
  confirm?: boolean;
  /** tests only */
  deliveryWaitMs?: number;
  deliveryPollMs?: number;
}

/**
 * Opens a tab and starts its tmux session detached, so it is alive without a browser attached.
 * `internal.cwd` (server callers only — the MCP tool's input has no such field): the session starts there
 * instead of the project's folder, and the tab keeps it, so a recreated session reopens there too
 * (`scoped.tab()` resolves `tab.cwd ?? link.cwd`). The caller has validated it (`startAgent`).
 */
export async function openTab(
  ctx: ControlContext,
  input: { project_id: string; machine_id?: string; name?: string },
  internal?: { cwd?: string },
): Promise<{ tab_id: string; name: string; project_id: string; machine_id: string; tmux_session: string | null; created: boolean }> {
  const { project, machine, link } = await ctx.scoped.projectMachineFor(input.project_id, input.machine_id);
  await assertReady(machine);

  if (ctx.token) {
    const open = await ctx.repos.tabs.countOpenByToken(ctx.token.id);
    if (open >= MAX_TABS_PER_TOKEN) {
      throw new ControlError('TAB_LIMIT', msg('Este token já tem {{open}} abas abertas (limite de {{max}}): feche alguma com close_tab antes de abrir outra', { open, max: MAX_TABS_PER_TOKEN }));
    }
  }

  const existing = await ctx.repos.tabs.listByProject(project.id);
  const name = input.name?.trim() || nextTerminalName(existing.map((t) => t.name));
  const cwd = internal?.cwd;
  const tab = await ctx.repos.tabs.create(project.id, machine.id, name, { created_by_token_id: ctx.token?.id ?? null, ...(cwd !== undefined ? { cwd } : {}) });
  publishTabOpened(tab, machine);

  try {
    const { created } = await ensureSession(machine, tab.tmux_session as string, cwd ?? link.cwd);
    return { tab_id: tab.id, name: tab.name, project_id: project.id, machine_id: machine.id, tmux_session: tab.tmux_session, created };
  } catch (e) {
    // The tab is kept on purpose (spec §4.4): the error carries its id so the screen can be inspected.
    // The original code travels with it, so the audit row says what actually failed.
    const code = e instanceof ControlError || e instanceof HttpError ? (e.code ?? 'SESSION_FAILED') : 'SESSION_FAILED';
    throw new ControlError(
      code,
      msg('A aba {{tab}} foi criada, mas a sessão tmux não subiu: {{reason}}. Se não for usá-la, feche-a com close_tab.', {
        tab: tab.id,
        reason: e instanceof Error ? localizedOf(e) : msg('erro desconhecido'),
      }),
    );
  }
}

/**
 * Types text into the tab. `enter` defaults to true: the point is almost always to submit it.
 *
 * Records who wrote the text (TER-851) so the tab's hook can tell the session: `origin` when the caller
 * knows it (a termhub screen), derived from `ctx` otherwise, `null` for termhub's own keystrokes that
 * are not a prompt (`/clear`, an answer typed into a question dialog).
 */
export async function sendInput(
  ctx: ControlContext,
  input: { tab_id: string; text: string; enter?: boolean; answering_permission?: boolean; on_behalf_of?: string[] },
  origin?: InputOrigin | null,
  opts: SendOptions = {},
): Promise<{ tab_id: string; sent: true } & DeliveryResult> {
  if (input.text.length > INPUT_MAX_CHARS) throw new ControlError('TEXT_TOO_LONG', msg('Texto longo demais: {{length}} caracteres, máximo {{max}}', { length: input.text.length, max: INPUT_MAX_CHARS }));
  const onBehalfOf = await verifyOnBehalfOf(ctx, input.on_behalf_of);
  const { tab, machine, cwd, session } = await terminal(ctx, input.tab_id);
  if (tab.state === 'waiting_permission' && !input.answering_permission) {
    throw new ControlError(
      'WAITING_PERMISSION',
      msg('Esta aba está esperando uma permissão: "{{question}}". Se a sua resposta é para essa pergunta, repita com answering_permission: true.', {
        question: tab.state_text ?? msg('pergunta não registrada'),
      }),
    );
  }
  await ensureSession(machine, session, cwd);
  if (opts.requireAgent && !input.answering_permission) await assertAgentInFront(tab, machine, session);
  // TER-1166: a modal dialog of the CLI holds the input. The text would be lost — or, in Codex, its letters would
  // move the dialog's selection and Enter pick an option — while the answer said "sent". An answer to a
  // permission or a question (answering_permission) is typed into its dialog on purpose.
  if (!input.answering_permission) {
    const dialog = await openDialog(machine, session);
    if (dialog) {
      throw new ControlError(
        'CLI_DIALOG_OPEN',
        dialog.title
          ? msg('Nada foi digitado: a aba está no diálogo "{{title}}" do {{cli}}, que segura a entrada e faria o texto se perder. Veja as opções com read_screen, feche-o com send_key (Escape costuma ser "agora não") ou peça à pessoa, e mande de novo.', { title: dialog.title, cli: DIALOG_CLI_LABEL[dialog.cli] })
          : msg('Nada foi digitado: a aba mostra um diálogo do {{cli}}, que segura a entrada e faria o texto se perder. Veja o que ele pede com read_screen, feche-o com send_key ou peça à pessoa, e mande de novo.', { cli: DIALOG_CLI_LABEL[dialog.cli] }),
      );
    }
  }
  const enter = input.enter ?? true;
  // TER-1168: a text submitted to an agent at rest must start a turn; one typed while it works is queued by the CLI
  const confirm = opts.confirm && enter && !input.answering_permission && !!tab.state_tool && tab.state !== 'working' && tab.state !== 'waiting_permission';
  const sentAt = new Date();
  if (origin !== null) recordInputOrigin(tab.id, input.text, origin ?? deriveInputOrigin(ctx, onBehalfOf));
  // An embedded newline means a multi-line prompt: paste it so the TUI reads the newline as part
  // of the text, not as Enter submitting a half-typed line (spec: bracketed paste).
  if (input.text.includes('\n')) {
    await sendTextToSession(machine, session, input.text, enter, { paste: true });
  } else {
    await sendTextToSession(machine, session, input.text, enter);
  }
  if (!confirm) return { tab_id: tab.id, sent: true };
  return { tab_id: tab.id, sent: true, ...(await confirmDelivery(ctx, tab, machine, session, sentAt, opts.deliveryWaitMs ?? DELIVERY_WAIT_MS, opts.deliveryPollMs ?? DELIVERY_POLL_MS)) };
}

/**
 * Types a shell command line into a tab sitting at its shell and runs it: the line that resumes an exited
 * agent (TER-988). It goes through `typeCommandLine`, so a line too long to type safely (an automatic
 * tab's resume line, with its allow and deny lists, runs past 1 KB) is sourced from a file on the machine.
 * No origin is recorded: a shell line is never the prompt Claude Code submits.
 */
export async function typeCommandInTab(ctx: ControlContext, tabId: string, line: string): Promise<void> {
  const { tab, machine, cwd, session } = await terminal(ctx, tabId);
  const log = ctx.log ?? quietLog;
  await ensureSession(machine, session, cwd);
  // TER-1148: the resumed agent may open its folder's trust dialog again (a new account, a new folder)
  if (tab.state_tool !== 'codex' && tab.state_tool !== 'cursor' && tab.state_tool !== 'gemini') await pretrustFolder(ctx.repos, log, tab, machine, await accountDirOf(ctx, tab));
  await typeCommandLine(machine, session, line);
  followLaunch(ctx.repos, log, tab.id, machine);
}

const quietLog = { info: () => undefined, warn: () => undefined };

/** The config dir of the tab's own AI account, when termhub knows it: that account resumes the session. */
async function accountDirOf(ctx: ControlContext, tab: Tab): Promise<(string | null)[]> {
  if (!tab.ai_account_id) return [];
  const account = await ctx.repos.aiAccounts.findById(tab.ai_account_id).catch(() => null);
  return account ? [account.config_dir] : [];
}

/**
 * Presses one key from the closed list in the tab. A key is how a CLI dialog is closed, so it is never refused;
 * when a dialog is still open after it (TER-1166), the answer says which, so the caller does not take the tab
 * for ready to type into.
 */
export async function sendKey(ctx: ControlContext, input: { tab_id: string; key: TmuxKey }, opts: Pick<SendOptions, 'requireAgent'> = {}): Promise<{ tab_id: string; key: TmuxKey; sent: true; dialog?: DialogNotice }> {
  const { tab, machine, cwd, session } = await terminal(ctx, input.tab_id);
  await ensureSession(machine, session, cwd);
  if (opts.requireAgent) await assertAgentInFront(tab, machine, session);
  await sendKeyToSession(machine, session, input.key);
  await new Promise((r) => setTimeout(r, KEY_SETTLE_MS));
  const dialog = await openDialog(machine, session);
  return { tab_id: tab.id, key: input.key, sent: true, ...(dialog ? { dialog: dialogNotice(dialog) } : {}) };
}

/**
 * Types a command, presses Enter and comes back with the screen once the tab settles. There is no
 * exit code — this is an interactive session, not a process runner. A command still running when the
 * timeout hits is not an error: the screen comes back with `timed_out: true`.
 */
export async function runCommand(
  ctx: ControlContext,
  input: { tab_id: string; command: string; timeout_seconds?: number; lines?: number },
  signal?: AbortSignal,
): Promise<{ tab_id: string; state: TabState | null; timed_out: boolean; lines: number; text: string }> {
  const { tab, machine, cwd, session } = await terminal(ctx, input.tab_id);
  // run_command is send_input + Enter (spec §4.2 line 118); the permission guard on send_input
  // (line 116) applies here too, but there is no answering_permission for run_command — the pending
  // question must be settled with send_input or send_key first.
  if (tab.state === 'waiting_permission') {
    throw new ControlError(
      'WAITING_PERMISSION',
      msg('Esta aba está esperando uma permissão: "{{question}}". Responda com send_input (answering_permission: true) ou send_key antes de rodar um comando.', {
        question: tab.state_text ?? msg('pergunta não registrada'),
      }),
    );
  }
  if (input.command.length > INPUT_MAX_CHARS) throw new ControlError('TEXT_TOO_LONG', msg('Comando longo demais: {{length}} caracteres, máximo {{max}}', { length: input.command.length, max: INPUT_MAX_CHARS }));
  const timeoutMs = clamp(input.timeout_seconds, RUN_DEFAULT_SECONDS, RUN_MAX_SECONDS) * 1000;
  const lines = clamp(input.lines, SCREEN_DEFAULT_LINES, SCREEN_MAX_LINES);

  await ensureSession(machine, session, cwd);
  recordInputOrigin(tab.id, input.command, deriveInputOrigin(ctx));
  await sendTextToSession(machine, session, input.command, true);

  const deadline = Date.now() + timeoutMs;
  let timedOut: boolean;
  let state: TabState | null = null;

  if (tab.state !== null) {
    // The machine has monitor hooks, but the tab we read above is from BEFORE we typed the command:
    // the hook has not necessarily marked it "working" yet. Give it a short, budget-bounded window to
    // do so before delegating to waitForState; if it never does, fall back to the screen poll below —
    // run_command must always observe the tab actually settle, one way or the other.
    const workingDeadline = Math.min(deadline, Date.now() + WORKING_WAIT_MS);
    let current: Tab | undefined = tab;
    while (current && current.state !== 'working' && !signal?.aborted && Date.now() < workingDeadline) {
      await new Promise((r) => setTimeout(r, SETTLE_POLL_MS));
      current = await ctx.repos.tabs.findById(tab.id);
    }
    if (current?.state === 'working') {
      const waited = await waitForState(ctx, { tab_id: tab.id, timeout_seconds: Math.max(1, Math.ceil((deadline - Date.now()) / 1000)) }, signal);
      timedOut = waited.timed_out;
      state = waited.state;
    } else {
      state = current?.state ?? tab.state;
      timedOut = await settleByScreen(machine, session, lines, deadline, signal);
    }
  } else {
    // No hooks at all: settle on the screen instead.
    timedOut = await settleByScreen(machine, session, lines, deadline, signal);
  }

  return { tab_id: tab.id, state, timed_out: timedOut, lines, text: await captureScreen(machine, session, lines) };
}

/** Kills the tab's session and removes it. A person's own token closes only the tabs it opened,
 * unless `force`. A gated (chat) token skips that check: the chat gate asked the user for this very
 * call, and its card says whose tab it is (TER-184) — the concierge's token rotates every run, so
 * "opened by this token" would never hold for a tab from an earlier run. */
export async function closeTab(ctx: ControlContext, input: { tab_id: string; force?: boolean }): Promise<{ tab_id: string; killed: boolean }> {
  const { tab, machine } = await ctx.scoped.tab(input.tab_id);
  if (!input.force && ctx.token && !ctx.token.gated && tab.created_by_token_id !== ctx.token.id) {
    throw new ControlError('NOT_YOURS', 'Esta aba não foi aberta por este token: repita com force: true se quer fechá-la mesmo assim');
  }
  let killed = false;
  if (tab.tmux_session) {
    try {
      // TER-1232: an agent tab takes what its agent started in the background along with it
      killed = await killTmuxSession(machine, tab.tmux_session, { tree: !!tab.state_tool });
    } catch {
      // An unreachable machine must not leave the tab behind; the row goes either way.
      killed = false;
    }
    // the tab's MCP config dir, if start_agent wrote one; its token dies with the row below (never throws)
    void removeTabMcp(machine, tab.id);
  }
  await ctx.repos.tabs.delete(tab.id);
  publicBus.publishTabRemoved({ tab_id: tab.id, project_id: tab.project_id, machine_id: machine.id });
  publishTabRemoved(tab, machine);
  return { tab_id: tab.id, killed };
}
