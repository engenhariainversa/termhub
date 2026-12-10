import { createHash } from 'node:crypto';
import path from 'node:path';
import type { ChatAction, ChatActionStatus } from '../db/repositories/chat-actions.js';
import { STANDING_GRANT_KINDS, type StandingGrantKind } from '../db/repositories/chat-standing-grants.js';
import { hasAutomationPatch } from '../automation/setup-patch.js';
import { hasTabGcPatch } from '../monitor/tab-gc/config.js';

export { STANDING_GRANT_KINDS, type StandingGrantKind };

export type ActionClass = 'read' | 'self_mediated' | 'write' | 'irreversible';

// Tools whose effect is already mediated by the person, so asking again would double the question
// (spec 2026-09-26 concierge memory D13): record_decision writes a note the person sees and can
// forget on the Memória screen; answer_tab_question only schedules a countdown the person can cancel,
// or leaves a suggestion. record_lesson writes an unverified, visible block the person can forget —
// spec TER-205 D11. Never add a tool here that acts on a machine directly.
// recap_pending_cards only moves the person's own cards to the end of their chat (TER-477): nothing is
// decided, sent or changed on a machine, and a confirmation card for it would be one more card to answer.
// watch and cancel_watch (TER-1099) only decide when the chat itself is woken: nothing is sent to a machine
// or changed on the board, and the person sees every open watch in the chat and can cancel it there.
// schedule_wakeup (TER-1100) is the same: a reminder is a watch on the clock. notify (TER-1101) only tells the
// person themself, by the rules they set (levels, quiet hours, grouping, a cap per hour).
// set_chat_account (TER-1144): the person's own project chat moves to another account the project's Setup
// already lists, on their word ("troca pra conta X"); reversible from the same place, nothing else changes.
// unstick_project_chat (TER-1147) only reads the usage of the project's accounts again, so the chat's next
// message starts on one with room by the project's own rules: nothing is typed or run on a machine, no
// account outside the project's list is picked, and the person asked for it to get the chat going without a click.
// block_action (TER-1164) only narrows what the chat may do: the person said what it must not do, and
// the block shows in the chat and in Permissões do chat, where they lift it. Lifting one (unblock_action)
// is a write no grant or default covers.
// set_project_favorite and set_project_group (TER-1317) only change the person's own sidebar (Favoritos and
// their groups): nothing runs on a machine, nobody else sees it, and one more call or a click undoes it.
// deny_pending_action (TER-1192) is a brake: it only refuses the person's own pending cards, never approves
// one, and every refusal is written to the security trail. Asking before refusing would be one more card.
const selfMediatedTools = new Set(['deny_pending_action', 'block_action', 'record_decision', 'answer_tab_question', 'record_lesson', 'recap_pending_cards', 'escalate_automation_run', 'watch', 'cancel_watch', 'schedule_wakeup', 'notify', 'set_chat_account', 'unstick_project_chat', 'set_project_favorite', 'set_project_group']);

// Tools classified by reversibility
const readTools = new Set([
  'list_machines',
  'list_projects',
  'list_project_groups',
  'list_tabs',
  'list_ai_accounts',
  'find',
  'read_screen',
  'read_last_answer',
  'wait_for_state',
  'list_tasks',
  'list_automation_queue',
  'get_project_health',
  // TER-1171: what the tab GC would close and why; nothing is written
  'list_gc_candidates',
  // TER-1230: what the worktree collector would remove and why; nothing is written
  'list_worktree_gc_candidates',
  'get_automation_policy',
  // a tab tool (agentic board F-8): reads the calling tab's own run card; the concierge never lists it
  'get_card',
  'list_automation_events',
  'list_tickets',
  'get_ticket',
  'read_attachment',
  'search_memory',
  'list_integrations',
  // TER-1201: reads the person's own setup and asks their Evolution server for the instance's state.
  'whatsapp_status',
  'list_whatsapp_groups',
  'get_project_setup',
  // TER-1307: the project's ticket sources and their last sync; nothing is changed.
  'list_ticket_sources',
  // TER-1071: the repositories in the project's folder; the scan only reads the folders and adds rows nobody acts on
  'list_project_repos',
  'scan_project_repos',
  // TER-1192: the person's own pending confirmation cards, across their chats; nothing is decided
  'list_pending_actions',
  // TER-627: lists the tabs' question cards and their answers; nothing is sent or changed.
  'list_tab_questions',
  // TER-1023: the hooks' state on a machine; nothing on the machine is written.
  'get_machine_hooks',
  // TER-1080: the machine's saved network (IPs, MACs); nothing on the machine is written.
  'get_machine_network',
  // TER-1038: the chat's own context fill; nothing is changed.
  'get_chat_context',
  // TER-1081: the command rules run_command honours; nothing is changed.
  'list_command_rules',
  // TER-1088: where the person's last message came from, as the server read it; nothing is changed.
  'get_client_context',
  // TER-1099: the chat's own open watches; nothing is changed.
  'list_watches',
  // TER-1147: the project's AI accounts, their usage and who answers its chat; nothing is changed.
  'get_project_ai_setup',
  // TER-1164: the person's blocks of the open model; nothing is changed.
  'list_blocks',
  // TER-1215: the person's hourly quotas of the open model; nothing is changed.
  'list_open_quotas',
  // TER-1186: the person's features in testing and their values; nothing is changed.
  'list_feature_flags',
]);

const writeTools = new Set([
  'open_tab',
  'send_input',
  'run_command',
  'start_agent',
  'create_task',
  'add_subtasks',
  'update_task',
  'move_task',
  // TER-1134: a board column added or changed (name, category, "aguardando", position); nothing is deleted
  'create_column',
  'update_column',
  'link_tab_task',
  // TER-1163: a new project (and maybe its first machine link). Always a card: no grant or default covers it.
  'create_project',
  'link_project_machine',
  'set_project_machine_cwd',
  'sync_tickets',
  'import_tickets',
  // Lifting the brake lets automatic work start again: the person says so on a card.
  'resume_automation',
  // Hands one parked automatic run back: the follower may type into its tab again.
  'resume_automation_run',
  // TER-1023: rewrites the hooks' entries in the machine's config files (the person's own are kept, an
  // uninstall gives them back). Always a card: no grant or default covers it.
  'install_machine_hooks',
  // TER-1056: installs a newer agent and restarts it (tmux sessions survive). Always a card: no grant or default covers it.
  'update_machine_agent',
  // TER-1080: another machine sends Wake-on-LAN packets on the local network. Always a card: no grant or default covers it.
  'wake_machine',
  // TER-1081: adds a command rule, so later run_command calls it covers run without a card. Always a card:
  // a rule is only born from the person's click, never under a grant or a default.
  'propose_command_rule',
  // TER-1086: a file of a machine published in the chat. A card each time, or the person's own "Permitir
  // sempre nesta pasta" grant for that machine and folder (`FILE_GRANT_TOOL`); never a default.
  'share_file',
  // TER-1164: lifts a block of the person's. Always a card: the open model's core, never a grant or a default.
  'unblock_action',
  // TER-1215: changes one hourly quota of the open model. Raising it is a card no grant or default covers;
  // lowering it is a brake, let through by `classOf` in gate-runtime.ts like a set_automation_policy brake.
  'set_open_quota',
]);

// close_tab stays irreversible. control/terminals.ts skips its per-token ownership check for a gated
// token because the gate mediates every gated close_tab: a card, or a standing grant (TER-386) under
// which the gate itself resolves the tab owner-scoped and requires it to belong to the granted project
// (chat/standing-project.ts) before the call runs — or the default allowance (TER-627), which resolves
// the tab the same owner-scoped way and only for a stopped tab. Never let close_tab through without one.
// create_integration and set_project_repo change credentials and where the CI panel reads from
// (spec 2026-09-28 MCP integrations D6): always a card, never covered by a grant.
// automation_merge is the card the merge executor asks for a PR above the project's level (agentic board
// D7): never a concierge tool, never covered by a grant; approving it merges that PR once.
// set_ai_account_exclusive decides where a client's account may run (TER-990): always the person's card.
// start_ai_login and submit_ai_login_code change what a machine's AI CLI is logged in as (TER-1047): always a card.
const irreversibleTools = new Set([
  'close_tab',
  'delete_task',
  'push_ticket_status',
  'create_integration',
  'set_project_repo',
  'automation_merge',
  'set_ai_account_exclusive',
  'start_ai_login',
  'submit_ai_login_code',
  // TER-1201: a WhatsApp message leaves for a third-party system: the person's card, with the destination
  // (own number, a group or a contact) and the text, under any permission mode — unless the person
  // authorized it (TER-1228): their own message in this conversation quoted as `on_behalf_of`, or their
  // standing switch in Configurações → WhatsApp (`whatsappWithoutCard` in gate-runtime.ts). No grant,
  // default nor the open model ever covers it.
  'send_whatsapp',
]);

// Keys that interrupt the running process and cannot be undone
const interruptingKeys = new Set(['C-c', 'Escape']);

/**
 * Arguments that are secrets (TER-1047: the code pasted to finish an AI CLI login). The row keeps them
 * only while it is open, because the model is told to repeat an approved call with the stored arguments;
 * once the row is closed they are replaced by `REDACTED_ARG` (`scrubSecretArgs` in chat/service.ts).
 */
export const SECRET_ARGS: Readonly<Record<string, readonly string[]>> = { submit_ai_login_code: ['code'] };
export const REDACTED_ARG = '[redacted]';

/** The arguments with their secrets redacted; the same object when there is nothing to redact. */
export function redactSecretArgs(tool: string, args: unknown): unknown {
  const keys = SECRET_ARGS[tool];
  if (!keys || !args || typeof args !== 'object') return args;
  const record = args as Record<string, unknown>;
  if (!keys.some((k) => record[k] != null && record[k] !== REDACTED_ARG)) return args;
  const out: Record<string, unknown> = { ...record };
  for (const k of keys) if (out[k] != null) out[k] = REDACTED_ARG;
  return out;
}

/**
 * Classifies a proposed tool action by its reversibility.
 * Unknown tools default to irreversible to ensure new tools are never auto-allowed
 * without explicit evaluation.
 */
export function actionClass(tool: string, args: unknown): ActionClass {
  if (readTools.has(tool)) {
    return 'read';
  }

  if (selfMediatedTools.has(tool)) {
    return 'self_mediated';
  }

  if (writeTools.has(tool)) {
    return 'write';
  }

  if (irreversibleTools.has(tool)) {
    return 'irreversible';
  }

  // TER-1171: run_gc with dry_run (the default) only answers what a pass would do and writes nothing; a real
  // pass closes tabs, which is the person's card every time (no grant nor default covers it). TER-1230: the same
  // for run_worktree_gc, whose real pass removes worktrees
  if (tool === 'run_gc' || tool === 'run_worktree_gc') {
    return (args as { dry_run?: unknown } | undefined)?.dry_run === false ? 'irreversible' : 'read';
  }

  // TER-1232: the project's tab collector settings. Without a field it only reads; a change (closing more, or
  // less) is the person's card.
  if (tool === 'set_tab_gc') {
    return hasTabGcPatch((args ?? {}) as Record<string, unknown>) ? 'write' : 'read';
  }

  // send_key must inspect the key argument: only interrupting keys are irreversible
  if (tool === 'send_key') {
    const key = (args as { key?: string } | undefined)?.key;
    return typeof key === 'string' && interruptingKeys.has(key) ? 'irreversible' : 'write';
  }

  // pause_automation is the brake: on its own it only stops new work, so it never waits for a card. With
  // interrupt it also sends Escape to the tabs running automatic work, which is the person's call.
  if (tool === 'pause_automation') {
    return (args as { interrupt?: unknown } | undefined)?.interrupt === true ? 'write' : 'self_mediated';
  }

  // TER-975: the automation Setup. Without a field to change it only reads. With one, the static class is
  // the worst case (a write no grant or default covers, so it asks); the gate runtime reads the current
  // Setup and lets a brake (off, a lower level, a lower max_parallel) through as self-mediated.
  if (tool === 'set_automation_policy') {
    return hasAutomationPatch((args ?? {}) as Record<string, unknown>) ? 'write' : 'read';
  }

  // The machine's "Aceita trabalho automático": refusing is a brake, accepting asks the person.
  if (tool === 'set_machine_automation') {
    return (args as { accept?: unknown } | undefined)?.accept === false ? 'self_mediated' : 'write';
  }

  // TER-1147: without confirm: true the project's AI Setup is only previewed (before and after, nothing
  // saved); with it the accounts or the model change, always on the person's card (no grant or default).
  // TER-1307: without confirm: true a ticket source is only checked with its provider and previewed (nothing
  // saved); with it the project's ticket sources change, always on the person's card (no grant or default).
  if (tool === 'set_ticket_source') {
    return (args as { confirm?: unknown } | undefined)?.confirm === true ? 'write' : 'read';
  }

  if (tool === 'set_project_ai_setup') {
    return (args as { confirm?: unknown } | undefined)?.confirm === true ? 'write' : 'read';
  }

  // unlink_project_machine only closes tabs (irreversible) when confirm: true; otherwise it either
  // unlinks a machine with no tabs on it, or refuses and asks the caller to confirm — both reversible
  if (tool === 'unlink_project_machine') {
    return (args as { confirm?: unknown } | undefined)?.confirm === true ? 'irreversible' : 'write';
  }

  // TER-1092: support data of one user, for an admin. Finding the user is a read; a query about them is
  // asked the first time in a conversation, and the gate runtime lets the later ones about the same user
  // through (`classOf` in gate-runtime.ts). Never covered by a grant or a default.
  if (tool === 'admin_user_troubleshoot') {
    return (args as { endpoint?: unknown } | undefined)?.endpoint === 'search' ? 'read' : 'write';
  }

  // TER-1186: the person's own value of a feature in testing. Turning one off is a brake (it only takes away
  // what the person had: e.g. "liberado por padrão" back to cards) and runs at once; turning one on, or back to
  // the value for everyone (which may be on), changes what the chat may do: always the person's card, never
  // a grant or a default (`openKindOf` leaves it in the core).
  if (tool === 'set_feature_flag') {
    return (args as { enabled?: unknown } | undefined)?.enabled === false ? 'self_mediated' : 'write';
  }

  // TER-1228: the "send without a card" switches of send_whatsapp. Turning them off is a brake and runs at
  // once; turning one on lets later messages leave with no card: always the person's card, never a grant,
  // a default or the open model (`openKindOf` leaves it in the core).
  if (tool === 'set_whatsapp_send_without_card') {
    const a = (args ?? {}) as { own_number?: unknown; others?: unknown };
    return a.own_number === true || a.others === true ? 'write' : 'self_mediated';
  }

  // Unknown tools default to irreversible: a tool added later must not silently
  // become auto-allowed without explicit review of this decision
  return 'irreversible';
}

/**
 * Recursively sorts object keys and returns canonical JSON representation.
 * Ensures argument order cannot create duplicate questions: { tab_id, text }
 * and { text, tab_id } produce the same serialization.
 */
function canonicalSerialize(obj: unknown): string {
  // Primitives and null/undefined
  if (obj === null || obj === undefined || typeof obj !== 'object') {
    return JSON.stringify(obj);
  }

  // Arrays: serialize each element canonically
  if (Array.isArray(obj)) {
    const serialized = obj.map(canonicalSerialize);
    return JSON.stringify(serialized);
  }

  // Objects: sort keys and serialize recursively
  const sorted: Record<string, string> = {};
  const keys = Object.keys(obj).sort();
  for (const key of keys) {
    sorted[key] = canonicalSerialize((obj as Record<string, unknown>)[key]);
  }
  return JSON.stringify(sorted);
}

/**
 * Generates a stable idempotency key from conversation, tool, and arguments.
 * Uses SHA-256 of canonically serialized data so argument order does not matter.
 */
export function idempotencyKeyFor(conversationId: string, tool: string, args: unknown): string {
  const canonical = canonicalSerialize({ conversationId, tool, args });
  return createHash('sha256').update(canonical).digest('hex');
}

/** The one tool a tab grant can cover (spec 2026-09-25): free text typed at a prompt. */
export const GRANTABLE_TOOL = 'send_input';

/**
 * Whether "Permitir sempre nesta aba" may cover this call. Only `send_input` to a named tab, and
 * never with `answering_permission`: answering a permission dialog, like `send_key` and
 * `run_command`, always asks. Shared by the gate and the decision route, so the button is offered and
 * accepted for exactly the calls the gate will honour.
 */
export function grantable(tool: string, args: Record<string, unknown>): args is Record<string, unknown> & { tab_id: string } {
  const tab = args.tab_id;
  return tool === GRANTABLE_TOOL && args.answering_permission !== true && typeof tab === 'string' && tab.length >= 1 && tab.length <= 64;
}

/** The one tool "Permitir sempre nesta pasta" covers (TER-1086): a file of that folder of that machine. */
export const FILE_GRANT_TOOL = 'share_file';

/** Whether "Permitir sempre nesta pasta" may cover this call: `share_file` naming a machine and a path.
 *  Shared by the gate and the decision routes, so the button is offered for exactly what the gate honours. */
export function fileGrantable(tool: string, args: Record<string, unknown>): args is Record<string, unknown> & { machine_id: string; path: string } {
  return tool === FILE_GRANT_TOOL && idArg(args.machine_id) && typeof args.path === 'string' && args.path.length > 0;
}

/** The lexical folder a path sits in, `~` kept: what "Permitir sempre nesta pasta" trusts (TER-1086). */
export function folderOf(p: string): string {
  return path.posix.dirname(path.posix.normalize(p));
}

/** Whether `p` is inside `folder` (or a subfolder), lexically, both normalized. */
export function insideFolder(p: string, folder: string): boolean {
  const file = path.posix.normalize(p);
  const root = path.posix.normalize(folder).replace(/\/+$/, '');
  return root !== '' && root !== '~' && file.startsWith(`${root}/`) && !file.split('/').includes('..');
}

/** Files one folder grant covers per rolling hour; past it, each one is asked again. */
export const FILE_GRANT_BUDGET = 30;

/**
 * The board tools "Permitir sempre neste projeto" may cover (spec 2026-09-26 project grant §2). Closed
 * on purpose: a board tool added later is not covered until someone decides it. `delete_task` is
 * irreversible and never here.
 */
export const BOARD_GRANT_TOOLS: ReadonlySet<string> = new Set(['create_task', 'add_subtasks', 'update_task', 'move_task', 'create_column', 'update_column']);

export const boardGrantable = (tool: string): boolean => BOARD_GRANT_TOOLS.has(tool);

/** What one project grant covers at most: a brake on what an injected prompt could do before the user
 * notices a card again. Past it, calls are asked as usual. */
export const BOARD_GRANT_BUDGET = { calls: 30, windowMs: 60 * 60 * 1000 } as const;

/** "Liberar teclas e shell" (spec 2026-09-27 TER-325): the `chat_grants.tool` value of a tab trusted for
 * every key and any typed text, and the tools that level (and a project "tudo" grant) covers. Closed on
 * purpose, like `BOARD_GRANT_TOOLS`: `run_command`, `open_tab`, `close_tab` are never covered. */
export const TAB_TERMINAL_GRANT = 'terminal';
export const TERMINAL_GRANT_TOOLS: ReadonlySet<string> = new Set(['send_input', 'send_key']);

/** Whether the terminal level may cover this call: a covered tool, a named tab, and never an answer to
 * a permission dialog (`answering_permission`). The gate adds the tab's state, the screen check and the
 * text rules; the decision routes use this to offer and accept the buttons. */
export function terminalGrantable(tool: string, args: Record<string, unknown>): args is Record<string, unknown> & { tab_id: string } {
  const tab = args.tab_id;
  return TERMINAL_GRANT_TOOLS.has(tool) && args.answering_permission !== true && typeof tab === 'string' && tab.length >= 1 && tab.length <= 64;
}

/** Terminal calls one grant (tab or project) covers per rolling hour; past it, calls are asked. */
export const TERMINAL_GRANT_BUDGET = { calls: 120, windowMs: 60 * 60 * 1000 } as const;

const idArg = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 64;

/**
 * Which standing grant kind ("Liberar sem prazo", spec 2026-09-28 TER-386) may cover this call, or null:
 * a closed map, like the sets above. Terminal calls keep `terminalGrantable`'s rules (never an answer to a
 * permission); the gate adds the tab's state, the screen check and the text rules on top.
 */
export function standingKindOf(tool: string, args: Record<string, unknown>): StandingGrantKind | null {
  if (tool === 'open_tab' || tool === 'start_agent') return idArg(args.project_id) ? tool : null;
  if (tool === 'close_tab') return idArg(args.tab_id) ? 'close_tab' : null;
  if (boardGrantable(tool)) return 'board';
  if (terminalGrantable(tool, args)) return 'terminal';
  return null;
}

/**
 * What the chat does without asking by default, for every user (TER-627): routine, reversible actions.
 * The standing kinds plus `link_tab_task`, under the same guards as a standing grant and stricter ones
 * where the default reaches further (see `defaultGrantCovering` in gate-runtime.ts). A person restricts
 * any of them in "Permissões do chat" (`chat_default_restrictions`), and then it is asked again unless
 * one of their own grants covers it. `read_commands` (TER-1081) is `run_command` limited to the read-only
 * list of chat/command-rules.ts, in a shell tab (`commandRuleCovering` in gate-runtime.ts); `defaultKindOf`
 * never returns it. Closed on purpose, like the sets above: delete_task, any other run_command,
 * answering a permission, `!`/control characters, an interrupting key, closing a tab at work, the
 * integrations, push_ticket_status and set_project_repo never become a default.
 */
export const DEFAULT_ALLOW_KINDS = ['open_tab', 'start_agent', 'link_tab_task', 'board', 'terminal', 'close_tab', 'read_commands'] as const;
export type DefaultAllowKind = (typeof DEFAULT_ALLOW_KINDS)[number];
export const isDefaultAllowKind = (v: unknown): v is DefaultAllowKind => (DEFAULT_ALLOW_KINDS as readonly string[]).includes(v as string);

/** pt-BR, for "Permissões do chat" and the concierge's prompt. */
export const DEFAULT_KIND_LABEL: Record<DefaultAllowKind, string> = {
  open_tab: 'abrir abas',
  start_agent: 'iniciar agentes',
  link_tab_task: 'ligar aba a card',
  board: 'mexer no quadro (criar, mover e editar cards)',
  terminal: 'teclas e texto nas abas de agente',
  close_tab: 'fechar abas paradas',
  read_commands: 'rodar comandos só de leitura em abas de shell (git status, gh pr checks, ls, df…)',
};

/** Which default kind may cover this call, or null. Mirrors `standingKindOf`, plus `link_tab_task`, and
 * minus the interrupting keys (C-c, Escape): a default never stops a process mid-way. */
export function defaultKindOf(tool: string, args: Record<string, unknown>): Exclude<DefaultAllowKind, 'read_commands'> | null {
  if (tool === 'link_tab_task') return idArg(args.tab_id) && idArg(args.task_id) ? 'link_tab_task' : null;
  if (tool === 'send_key' && actionClass(tool, args) === 'irreversible') return null;
  return standingKindOf(tool, args);
}

/** The `chat_actions.grant_id` a default-allowed call is audited under: no grant row has it (ids are
 * random, never with a colon), and it names the user so the budget counts one person's calls. */
export const defaultGrantId = (userId: string, kind: DefaultAllowKind): string => `default:${kind}:${userId}`;
export const isDefaultGrantId = (id: string | null | undefined): boolean => typeof id === 'string' && id.startsWith('default:');

/**
 * TER-1228: how a send_whatsapp left without a card. `quoted`: the person's own message of the same
 * conversation, at most 24 h old, passed as `on_behalf_of`; `setting`: their standing switch in
 * Configurações → WhatsApp. The `default:` prefix keeps the "liberado" mark on the security trail.
 */
export type WhatsappAuthorization = 'quoted' | 'setting';
export const whatsappGrantId = (userId: string, via: WhatsappAuthorization): string => `default:whatsapp-${via}:${userId}`;
/** Messages that leave without a card per user and rolling hour, both ways counted together: a brake
 *  against an injected prompt. Past it, each message is asked on a card again. */
export const WHATSAPP_WITHOUT_CARD_BUDGET = 20;

/** Calls one standing grant covers per rolling hour, per kind — a brake, not a quota (spec §2). */
export const STANDING_GRANT_BUDGETS: Record<StandingGrantKind, number> = { open_tab: 30, close_tab: 30, start_agent: 10, board: 30, terminal: 120 };

/** Calls the defaults cover per user and rolling hour, per kind (TER-627): the standing budgets, the same
 * brake, counted apart from any grant of the person's own. */
export const DEFAULT_ALLOW_BUDGETS: Record<DefaultAllowKind, number> = { ...STANDING_GRANT_BUDGETS, link_tab_task: 30, read_commands: 120 };
export const STANDING_BUDGET_WINDOW_MS = 60 * 60 * 1000;

/** Commands one command rule (TER-1081) covers per rolling hour, across conversations; past it, they are asked. */
export const COMMAND_RULE_BUDGET = 60;

/**
 * Decides whether to allow, ask, wait, or refuse a proposed action.
 * - No row + read class → allow (reads are always safe)
 * - No row + write/irreversible → ask (needs user confirmation)
 * - Pending row → waiting (a decision is pending on the same proposal)
 * - Approved row → allow (user already approved this exact action)
 * - Denied/expired row → refuse (user already rejected or it timed out)
 */
export function gateDecision(
  row: ChatAction | undefined,
  cls: ActionClass,
): 'allow' | 'ask' | 'refuse' | 'waiting' {
  if (!row) {
    // No prior row: reads are always auto-allowed, writes need permission
    return cls === 'read' ? 'allow' : 'ask';
  }

  const status: ChatActionStatus = row.status;

  // Waiting for a decision on the same proposal
  if (status === 'pending') {
    return 'waiting';
  }

  // User already decided: approved means proceed, anything else means no
  if (status === 'approved') {
    return 'allow';
  }

  // Denied, expired, executed, or failed all mean refuse
  return 'refuse';
}
