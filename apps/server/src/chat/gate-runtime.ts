/**
 * The gate at the MCP boundary (spec §5.2): on a gated token — the concierge's, never a person's own
 * — a write is a question to the user, not an action. The HTTP call never waits for the answer, since
 * nginx cuts /mcp at 120 s and a blue/green deploy would lose the question: it returns at once saying
 * the action is pending, and the row in `chat_actions` is what remembers. When the user confirms, the
 * CLI session is told to repeat the call, and *that* arrival executes it.
 */
import { CONTROL_CHARS } from '../control/agents.js';
import { ControlError, controlContextFor, type ControlContext } from '../control/context.js';
import { sendWhatsapp } from '../control/whatsapp.js';
import { readScreen } from '../control/screen.js';
import type { ChatAction, ChatActionClass } from '../db/repositories/chat-actions.js';
import { describeActions } from '../db/repositories/chat-actions-view.js';
import type { Repositories } from '../db/repositories/index.js';
import type { Tab } from '../db/repositories/types.js';
import { HttpError } from '../lib/errors.js';
import { automationCallIsBrake } from '../automation/setup-tools.js';
import { chatBus } from './bus.js';
import { boardProjectOf } from './board-project.js';
import { isReadOnlyCommand, isWrapperCommand, ruleEligible, ruleMatches, untrimmedCommand } from './command-rules.js';
import { effectiveBlocks, openPermissionsOn } from './blocks.js';
import { BLOCK_KIND_LABEL, blockFor, isQuotedAnswerGrantId, openGrantId, openQuotaOf, openKindOf, QUOTED_ANSWER_MAX_AGE_MS, quotedAnswerGrantId, type BlockKind } from './open-permissions.js';
import { verifyOnBehalfOf } from '../control/input-origin.js';
import { normalizeNumber } from '../whatsapp/service.js';
import { openQuotaCallIsBrake } from '../control/open-quotas.js';
import { type ActionClass, actionClass, BOARD_GRANT_BUDGET, BOARD_GRANT_TOOLS, boardGrantable, COMMAND_RULE_BUDGET, DEFAULT_ALLOW_BUDGETS, defaultGrantId, defaultKindOf, FILE_GRANT_BUDGET, fileGrantable, gateDecision, insideFolder, grantable, GRANTABLE_TOOL, idempotencyKeyFor, STANDING_BUDGET_WINDOW_MS, WHATSAPP_WITHOUT_CARD_BUDGET, whatsappGrantId, type WhatsappAuthorization, STANDING_GRANT_BUDGETS, standingKindOf, TAB_TERMINAL_GRANT, TERMINAL_GRANT_BUDGET, TERMINAL_GRANT_TOOLS, terminalGrantable } from './gate.js';
import { SCREEN_STATE_LINES, claudeScreenState } from '../monitor/screen-state.js';
import { STALE_WORKING_MS } from '../monitor/stale-working.js';
import { permissionDialogVisible } from './permission-dialog.js';
import { resurfaceCards } from './resurface.js';
import { ACTION_TTL_MS, scrubSecretArgs } from './service.js';
import { standingProjectOf } from './standing-project.js';
import { subagentOrigins } from './subagent-origin.js';
import { duplicatePendingCreateTask, expireRedoneCreateTask } from './pending-redundancy.js';

/** What the gate did: the tool's own value, or a pt-BR error for the caller to answer with. The
 * error's `code` is what the existing per-call audit row records; the gate writes no audit row. */
export type GateOutcome = { ok: true; value: unknown } | { ok: false; code: string; message: string };

export interface GatedCall {
  /** `gated` decides whether anything is mediated at all; `chat_conversation_id` names the chat a
   * gated write is asked in (see `applyGate`). */
  token: { gated: boolean; chat_conversation_id?: string | null };
  tool: string;
  args: Record<string, unknown>;
  /** The CLI's tool_use_id for this call (`_meta['claudecode/toolUseId']`, spec 2026-09-26 §4), when
   * the transport carried one — set only by the MCP route. Used to look up which subagent's turn (if
   * any) is making this call, through `subagentOrigins`. */
  tool_use_id?: string;
  /** The tool call itself, already scope-checked and argument-validated by the caller. `approval` is
   *  passed only when it runs a card the person clicked, never under a grant (TER-851); `granted` only when
   *  the gate let it through on a grant, a default or the open model (TER-1335). */
  run(approval?: { actionId: string; approvedAt: Date }, granted?: { actionId: string; grantId: string }): Promise<unknown>;
  /** TER-1231: the agent tab whose token made the call (`applyTabGate`): its card is born injected, since the
   *  concierge never made the call, and the server runs it on approval (`runApprovedTabCard`). */
  fromTab?: { id: string; project_id: string };
}

const PENDING = (tool: string) =>
  `Ação pendente de confirmação: o usuário precisa aprovar a ferramenta ${tool} no chat e nada foi executado. Não repita a chamada nem tente outro caminho. Se o mesmo pedido do usuário precisa de outras ações independentes desta, proponha todas agora, nesta mesma resposta: elas aparecem juntas numa só confirmação. Depois diga a ele que está aguardando a confirmação e pare. Quando ele decidir, você será avisado e poderá repetir as chamadas autorizadas.`;

/** The card says why it asked (TER-1192): the open model's hourly budget for its kind ran out. */
export const OPEN_BUDGET_CODE = 'OPEN_BUDGET';
/** What a spent budget is: its kind and the quota in force for the person (TER-1215: theirs or the default). */
export interface SpentBudget {
  kind: BlockKind;
  per_hour: number;
}
/** Says which quota ran out and how to change it (TER-1215). */
export const BUDGET_SPENT = ({ kind, per_hour }: SpentBudget) =>
  `Pediu confirmação porque a cota por hora do modo liberado para «${BLOCK_KIND_LABEL[kind]}» (${per_hour} por hora, somando os chats da pessoa; kind ${kind}) acabou. Diga isso a ela, nomeando a cota; ela volta sozinha em até uma hora. Para mudar a cota: Configurações › Permissões do chat › Cotas por hora, ou set_open_quota (baixar roda na hora; subir pede confirmação num card).`;

const DUPLICATE_CARD: GateOutcome = {
  ok: false,
  code: 'CONFIRMATION_WAITING',
  message:
    'Já existe um pedido pendente para criar um card com este título neste projeto, e ele voltou para o fim do chat: nada foi executado. Não peça de novo nem crie por outro caminho; diga à pessoa que o pedido está esperando a confirmação dela.',
};

const WAITING: GateOutcome = {
  ok: false,
  code: 'CONFIRMATION_WAITING',
  message:
    'Esta ação ainda está aguardando a confirmação do usuário no chat: a pergunta já foi enviada e nada foi executado. Não repita a chamada: diga a ele que está esperando e pare.',
};

/**
 * The same proposal asked again while its card still waits (TER-477): the card was just brought back to
 * the end of the chat, so the model points the person at it instead of telling them to scroll up.
 */
const RESURFACED: GateOutcome = {
  ok: false,
  code: 'CONFIRMATION_WAITING',
  message:
    'Esta ação ainda está aguardando a confirmação do usuário no chat e nada foi executado. O card foi trazido de volta para o fim da conversa: diga a ele que está logo abaixo e pare. Não repita a chamada.',
};

/**
 * A parallel arrival of the same approved proposal that lost the claim: another call already owns the
 * execution. Deliberately the same `CONFIRMATION_WAITING` outcome as a question still on screen —
 * what the model must do is identical, stop and wait — with wording that says which of the two it is.
 */
const ALREADY_CLAIMED: GateOutcome = {
  ok: false,
  code: 'CONFIRMATION_WAITING',
  message:
    'Uma chamada idêntica que chegou antes já está executando esta ação, então esta não executou nada. Não repita a chamada: espere o resultado da primeira e siga a partir dele.',
};

/**
 * An approval that aged out before any call came back to use it. Deliberately not `REFUSED`: the user
 * said yes and nobody ever said no, so the model must read this as a permission that lapsed, not as a
 * decision against the action. Repeating the call is the right next step and is exactly what the model
 * is told to do — the row has just been expired, so that repeat asks the user again instead of finding
 * the same dead approval.
 */
const APPROVAL_EXPIRED: GateOutcome = {
  ok: false,
  code: 'CONFIRMATION_EXPIRED',
  message:
    'A confirmação que o usuário deu para esta ação é antiga e expirou, então nada foi executado. Isto não é uma recusa: se a ação ainda fizer sentido, repita a chamada para propô-la de novo e o usuário confirma outra vez.',
};

const REFUSED: GateOutcome = {
  ok: false,
  code: 'CONFIRMATION_DENIED',
  message:
    'O usuário recusou esta ação no chat, então ela não será executada. Não tente de novo nem por outro caminho: explique a ele o que ficou sem fazer e, se houver, proponha uma alternativa diferente.',
};

/**
 * How long a "no" keeps refusing the identical proposal. What a denial has to defend against is the
 * immediate retry — a model told no that asks again three times in the same turn, wearing the user
 * down and burning quota — and that risk lives in minutes, not for ever: after that the user may well
 * have changed their mind, and a permanent refusal would leave them no way to say so. A question the
 * user never answered (`expired`) is not a "no" at all, and is simply asked again.
 *
 * The window is also cut short by the person writing again (`denialInForce`, TER-530): a message they
 * typed after the "no" is a new request, and the same call then asks again instead of refusing.
 */
const DENIAL_HOLDS_MS = 15 * 60 * 1000;

/**
 * How long a "yes" keeps authorising the identical proposal. An approval is the user's answer to a
 * question asked *now*: the model is expected to re-issue the gated call within the same conversation,
 * seconds later. The row, though, outlives the run — and an approval nobody ever consumed (the model
 * never came back, the run died, the session was dropped) would otherwise stay `approved` for ever:
 * weeks later a byte-identical proposal would find it, claim it and act on the user's machine without
 * anybody being asked. A "yes" has to be as mortal as the "no" it mirrors.
 *
 * The window is the same 24 h the spec fixes for a question the user never answered (`ACTION_TTL_MS`,
 * imported rather than repeated), for two reasons: it is a number the spec already chose, and it is
 * the very window the hourly sweep uses — so the gate's clock and the sweep's clock are one clock, and
 * a row the sweep has not reached yet is judged here exactly as the sweep would judge it.
 */
const APPROVAL_HOLDS_MS = ACTION_TTL_MS;

/** The user's "no" while it still holds. An older one is history: the same proposal is asked again.
 * So is one the person has written after (TER-530): the retry a denial guards against is the model's
 * own, within the turn it was told no; once the person types again — "pode fechar as janelas" — the
 * same call is their request, and it gets a fresh card instead of a refusal they never gave. */
async function denialInForce(ctx: ControlContext, conversationId: string, key: string): Promise<ChatAction | undefined> {
  const row = await ctx.repos.chatActions.findDeniedByKey(conversationId, key);
  if (!row) return undefined;
  const decidedAt = Date.parse(row.decided_at ?? row.created_at);
  if (!(Number.isFinite(decidedAt) && Date.now() - decidedAt < DENIAL_HOLDS_MS)) return undefined;
  const typedAt = Date.parse((await ctx.repos.chat.lastTypedAt(conversationId)) ?? '');
  return Number.isFinite(typedAt) && typedAt > decidedAt ? undefined : row;
}

/** The mirror of `denialInForce` for a "yes": whether this approval is still the user's current
 * answer. An unparseable `decided_at` counts as too old — the safe direction for a permission. */
const approvalInForce = (row: ChatAction): boolean => {
  const decidedAt = Date.parse(row.decided_at ?? row.created_at);
  return Number.isFinite(decidedAt) && Date.now() - decidedAt < APPROVAL_HOLDS_MS;
};

/**
 * Retires an approval the clock has outlived, and says so. The update is conditional on the row still
 * being approved (`expireApproved`), so this can never race a parallel arrival that claimed the very
 * same approval. Losing that update is the same ambiguity a lost claim has, and is read the same way
 * (`raceLost`): somebody is executing this action, or somebody already retired it.
 */
async function expireApproval(ctx: ControlContext, row: ChatAction): Promise<GateOutcome> {
  if (!(await ctx.repos.chatActions.expireApproved(row.id))) return raceLost(ctx, row);
  publishStatus(ctx, row, 'expired', null);
  return APPROVAL_EXPIRED;
}

const TAB_GONE = (tabId: string) => ({
  code: 'TAB_GONE',
  message: `A aba ${tabId} não existe mais, então a confirmação que o usuário deu para esta ação não vale mais e nada foi executado. Veja as abas com list_tabs e proponha a ação de novo se ainda fizer sentido.`,
});

const TAB_WAITING_PERMISSION = (tabId: string) => ({
  code: 'WAITING_PERMISSION',
  message: `A aba ${tabId} passou a esperar uma permissão enquanto a confirmação estava pendente: digitar agora responderia essa pergunta, não o que o usuário confirmou. Nada foi executado e a confirmação não vale mais. Leia a tela com read_screen e proponha a ação de novo.`,
});

/** A call a grant ran into a tab that started asking for a permission after the gate let it through
 * (spec 2026-09-27 TER-325 §2 "Lock at execution time"). Unlike a clicked `send_key`, a granted call
 * never acts on a tab asking a permission — a key would answer it, a standing `close_tab` (TER-386)
 * would kill it: the user has to see that dialog. */
const GRANTED_KEY_ON_PERMISSION = (tabId: string) => ({
  code: 'WAITING_PERMISSION',
  message: `A aba ${tabId} passou a pedir uma permissão antes desta ação: responder permissões nunca é liberado sem o usuário. Nada foi executado. Proponha a ação de novo e o usuário confirma no chat.`,
});

const TAB_PROMPT_CHANGED = (tabId: string) => ({
  code: 'PROMPT_CHANGED',
  message: `A aba ${tabId} está esperando outra permissão, pedida depois da pergunta que o usuário confirmou: responder agora aceitaria algo que ele nunca viu. Nada foi executado e a confirmação não vale mais. Leia a tela com read_screen e proponha a ação de novo.`,
});

/**
 * TER-1153: the refusal for a board write (`boardGrantable`) whose project does not resolve for this
 * user — a deleted project, a card or column that is gone, or an id that was never theirs (one answer
 * for all, so the refusal is no existence oracle). Undefined when the target resolves.
 */
async function boardTargetGone(ctx: ControlContext, call: GatedCall): Promise<{ ok: false; code: string; message: string } | undefined> {
  if (!boardGrantable(call.tool)) return undefined;
  if (await boardProjectOf(ctx.repos, ctx.scope.user.id, call.tool, call.args)) return undefined;
  const id = targetId(call.args.project_id) ?? targetId(call.args.column_id) ?? targetId(call.args.task_id) ?? '?';
  const what = call.tool === 'create_task' || call.tool === 'create_column' ? `O projeto ${id}` : call.tool === 'update_column' ? `A coluna ${id}` : `A tarefa ${id}`;
  return {
    ok: false,
    code: 'TARGET_NOT_FOUND',
    message: `${what} não existe mais ou não é deste usuário, então nada foi pedido a ele nem executado. Ache o projeto certo com find (ou list_projects / list_tasks) e proponha a ação de novo com o id atual; não use ids guardados de conversas antigas sem conferir.`,
  };
}

/** What the action targets, for the chat's card and for re-validating an approval. Ids only: a value
 * of another shape is not an id and is dropped rather than stored. */
const targetId = (v: unknown) => (typeof v === 'string' && v.length >= 1 && v.length <= 64 ? v : null);
const targetOf = (args: Record<string, unknown>) => ({
  machine_id: targetId(args.machine_id),
  project_id: targetId(args.project_id),
  tab_id: targetId(args.tab_id),
});

/**
 * A tab card also keeps its tab's project (TER-986) and its name (TER-1024), read owner-scoped when the
 * card is asked: the card then still says which tab, of which project, it was for once the tab is
 * closed. Only fills a project the call did not name; a tab that does not resolve (gone, or another
 * user's) adds nothing. Best-effort: a failed read keeps the target as the call named it.
 */
type Target = ReturnType<typeof targetOf> & { tab_name?: string | null };
async function withTabSnapshot(ctx: ControlContext, target: ReturnType<typeof targetOf>, tool?: string): Promise<Target> {
  if (!target.tab_id) return target;
  try {
    const [tab] = await ctx.repos.tabs.findByIdsForOwner([target.tab_id], ctx.scope.user.id);
    if (!tab) return target;
    // A command also keeps the machine it ran on (TER-1081): the audit of a rule says where.
    const machine_id = target.machine_id ?? (tool === 'run_command' ? tab.machine_id : null);
    return { ...target, machine_id, project_id: target.project_id ?? tab.project_id, tab_name: tab.name };
  } catch {
    return target;
  }
}

/** The subagent that made this call, if the live run saw its tool frame first and it is this
 * conversation's. */
const originFor = (call: GatedCall, conversationId: string) => {
  if (!call.tool_use_id) return { tool_use_id: null, subagent_id: null };
  const o = subagentOrigins.originOf(call.tool_use_id);
  return { tool_use_id: call.tool_use_id, subagent_id: o && o.conversationId === conversationId ? o.subagentId : null };
};

/**
 * The origin can land between `originFor`'s read and the insert — and then the live run's own bind
 * (`setSubagentByToolUse`) already ran while the row did not exist yet. A second read once the row is
 * stored ties it here, before its card is published, so the card still says which subagent asked.
 * Best-effort: a failure keeps the row as inserted (no origin, exactly as before this read).
 */
async function bindLateOrigin(ctx: ControlContext, call: GatedCall, conversationId: string, row: ChatAction): Promise<ChatAction> {
  if (row.subagent_id !== null || !call.tool_use_id) return row;
  const { subagent_id } = originFor(call, conversationId);
  if (!subagent_id) return row;
  try {
    const bound = await ctx.repos.chatActions.setSubagentByToolUse(conversationId, call.tool_use_id, subagent_id);
    // Nothing bound means the live run's bind got there first, with this same origin.
    return bound.find((r) => r.id === row.id) ?? { ...row, subagent_id };
  } catch {
    return row;
  }
}

/**
 * Tools that type free text at the prompt — exactly what must not land in a permission dialog.
 * `send_key`, and `send_input` with `answering_permission`, are how a pending permission is meant to
 * be answered (the tools' own contract), so for those a tab waiting on a permission is not stale.
 */
/** Tools that name a tab without sending it a key (TER-499): an approval of one is not an answer to
 *  whatever the tab is asking, so only a closed tab spends it. */
const NON_TYPING_TAB_TOOLS: ReadonlySet<string> = new Set(['link_tab_task', 'send_whatsapp']);

const typesFreeText = (call: GatedCall) => call.tool === 'run_command' || (call.tool === 'send_input' && call.args.answering_permission !== true);

/**
 * Whether the permission the tab is asking for now is a different one from the one the user saw when
 * they confirmed. `TabsRepository.recordEvent` treats every `waiting_permission` as a fresh ask and
 * bumps `state_at` for it, so a `state_at` later than the question's `created_at` is another prompt:
 * the first was answered and a second appeared while the approval waited. Without this, an approved
 * "press Enter" could accept a dialog nobody ever read.
 */
function promptChangedSince(tab: Tab, row: ChatAction): boolean {
  const askedAt = Date.parse(tab.state_at ?? '');
  const confirmed = Date.parse(row.created_at);
  return Number.isFinite(askedAt) && Number.isFinite(confirmed) && askedAt > confirmed;
}

/**
 * An approval is a snapshot of the moment the user gave it. Between the question and the keystroke
 * the tab can be killed, or the tool in it can start asking for a permission — and then the approved
 * text would answer the wrong question. Either way the approval is spent: the row fails (never back
 * to pending) and the model is told why. A row a grant approved never answers a permission at all,
 * whatever the tool: nobody saw that dialog.
 */
async function staleApproval(ctx: ControlContext, call: GatedCall, row: ChatAction): Promise<{ code: string; message: string } | undefined> {
  if (!row.tab_id) return undefined;
  // Owner-scoped, batched read — the same one the card's enrichment uses, and for the same reason: a
  // gated model can name any tab id it likes (a prompt injected into a terminal screen would aim for
  // exactly that), and an unscoped read would resolve a stranger's tab and hand the model the tool's
  // own "not found" instead of `TAB_GONE` — an existence oracle for somebody else's tab.
  const [tab] = await ctx.repos.tabs.findByIdsForOwner([row.tab_id], ctx.scope.user.id);
  if (!tab) return TAB_GONE(row.tab_id);
  if (NON_TYPING_TAB_TOOLS.has(call.tool)) return undefined;
  if (tab.state === 'waiting_permission') {
    if (typesFreeText(call)) return TAB_WAITING_PERMISSION(row.tab_id);
    // A grant's call was never shown to the user, so it cannot be the answer they chose.
    // …except a permission answer relayed with the person's own words (TER-1164): it is their answer.
    if (row.grant_id && !isQuotedAnswerGrantId(row.grant_id)) return GRANTED_KEY_ON_PERMISSION(row.tab_id);
    // The exempted tools answer a permission on purpose — but only the one the user actually saw.
    if (promptChangedSince(tab, row)) return TAB_PROMPT_CHANGED(row.tab_id);
  }
  return undefined;
}

/**
 * Why a conditional update on an `approved` row found nothing, in the only terms the model can act on.
 * Two different things take a row out of `approved`: a parallel arrival that is now executing it, and an
 * expiry — the hourly sweep, or another arrival of this same call, retiring an approval nobody consumed.
 * They call for opposite answers — wait for the other call's result, or propose the action again — so the
 * row itself is asked which happened, rather than assumed. Told to wait for a result an expiry made sure
 * will never come, the model stops, the user sees nothing happen, and no new question is ever asked.
 *
 * Anything other than a definite `expired` reads as the genuine race: the row is unreadable, gone, or
 * being executed, and "stop and wait" is the safe answer when this call cannot tell.
 */
async function raceLost(ctx: ControlContext, row: ChatAction): Promise<GateOutcome> {
  const current = await ctx.repos.chatActions.findByIdForUser(row.id, ctx.scope.user.id).catch(() => undefined);
  return current?.status === 'expired' ? APPROVAL_EXPIRED : ALREADY_CLAIMED;
}

/** Tells every open screen how a gated action ended (TER-477). Publishing never throws (`chatBus`). */
function publishStatus(ctx: ControlContext, row: ChatAction, status: 'executed' | 'failed' | 'expired', errorCode: string | null): void {
  chatBus.publish({ type: 'action_status', user_id: ctx.scope.user.id, conversation_id: row.conversation_id, action_id: row.id, status, error_code: errorCode });
}

/** Runs an approved action and closes its row. Ruling R2: an offline machine, an agent too old, any
 * failure at all is a `failed` row carrying the real error code, and the error reaches the model —
 * never a new question, because asking again for what the machine cannot do is a loop with no exit. */
async function execute(ctx: ControlContext, call: GatedCall, row: ChatAction): Promise<GateOutcome> {
  const started = Date.now();
  // Claim the approval before anything else happens. Two identical calls can both read the same
  // `approved` row and, without a claim, both would act on one approval — one confirmation, two
  // commands on the user's machine. The conditional update lets exactly one through.
  if (!(await ctx.repos.chatActions.claimApproved(row.id))) return raceLost(ctx, row);
  const stale = await staleApproval(ctx, call, row);
  if (stale) {
    await ctx.repos.chatActions.markExecuted(row.id, false, stale.code, Date.now() - started);
    await scrubSecretArgs(ctx.repos, [row]);
    publishStatus(ctx, row, 'failed', stale.code);
    return { ok: false, ...stale };
  }
  try {
    // A row born approved by a grant or a default is the gate letting the call through, not the person
    // approving this text: only a clicked card (`grant_id` null) makes what is typed theirs (TER-851).
    const decidedAt = row.decided_at ? new Date(row.decided_at) : null;
    const approval = row.grant_id === null && decidedAt && Number.isFinite(decidedAt.getTime()) ? { actionId: row.id, approvedAt: decidedAt } : undefined;
    // The gate's own "yes" goes along too, so a tool that refuses the concierge's token without a card knows
    // the gate decided (TER-1335: the open model ran update_machine_agent and the tool refused it, no card).
    const granted = row.grant_id !== null ? { actionId: row.id, grantId: row.grant_id } : undefined;
    const value = await call.run(approval, granted);
    await ctx.repos.chatActions.markExecuted(row.id, true, null, Date.now() - started);
    await scrubSecretArgs(ctx.repos, [row]);
    publishStatus(ctx, row, 'executed', null);
    // TER-1192: the card exists now; a card still pending for the same project and title would add it twice.
    if (call.tool === 'create_task') await expireRedoneCreateTask(ctx.repos, ctx.scope.user.id, call.args);
    return { ok: true, value };
  } catch (err) {
    const code = err instanceof ControlError || err instanceof HttpError ? (err.code ?? 'ERROR') : 'INTERNAL';
    await ctx.repos.chatActions.markExecuted(row.id, false, code, Date.now() - started);
    await scrubSecretArgs(ctx.repos, [row]);
    publishStatus(ctx, row, 'failed', code);
    throw err; // the caller turns it into the same answer any other failed tool call gets
  }
}

/**
 * The write that would have recorded a proposal (pending or already-approved) failed for a real
 * reason — not the partial unique index catching a race, which the two callers below check for
 * before reaching here. The original error is deliberately not rethrown: a rejected write carries
 * the rejected data, so logging it upstream would put the proposed command — the whole point of
 * `args` — in a log line. The audit row's code is the signal. Shared by `ask` and `executeGranted`,
 * whose inserts hit the same failure modes and must answer the model identically.
 */
function actionNotRecorded(): never {
  throw new ControlError(
    'ACTION_NOT_RECORDED',
    'Não foi possível registrar esta ação para o usuário confirmar, então nada foi executado. Avise que houve uma falha ao registrar o pedido e tente de novo em alguns segundos.',
  );
}

/** Records the proposal and puts the question in the chat. */
async function ask(ctx: ControlContext, call: GatedCall, conversationId: string, key: string, cls: ChatActionClass, budget: SpentBudget | null = null): Promise<GateOutcome> {
  // TER-1192: the same card asked again (a subagent and then the concierge, two subagents) is one card.
  const duplicate = await duplicatePendingCreateTask(ctx.repos, ctx.scope.user.id, call.tool, call.args);
  if (duplicate) {
    try {
      await resurfaceCards(ctx.repos, ctx.scope.user.id, duplicate.conversation_id, { actionIds: [duplicate.id], questions: false });
    } catch {
      // the card stays where it was
    }
    return DUPLICATE_CARD;
  }
  const target = await withTabSnapshot(ctx, targetOf(call.args), call.tool);
  let row: ChatAction;
  try {
    // `args` is the proposal exactly as the concierge made it — the command, the prompt, the target.
    row = await ctx.repos.chatActions.insertPending({
      conversation_id: conversationId,
      tool: call.tool,
      args: call.args,
      class: cls,
      idempotency_key: key,
      ...target,
      ...originFor(call, conversationId),
      ...(budget ? { error_code: OPEN_BUDGET_CODE } : {}),
      // TER-1231: a tab's call is no concierge proposal: its decision is the server's to act on
      ...(call.fromTab ? { injected: true } : {}),
    });
  } catch {
    // Two calls of the same proposal can both read "no open row" before either inserts; the partial
    // unique index then refuses the loser. The winner's question is already in the chat, so this call
    // is simply waiting on it — asking again would put the same question twice in front of the user.
    // (An approval that landed in this same instant is picked up by the next arrival of the call.)
    if (await ctx.repos.chatActions.findOpenByKey(conversationId, key)) return WAITING;
    actionNotRecorded();
  }
  row = await bindLateOrigin(ctx, call, conversationId, row);
  await publishCard(ctx.repos, ctx.scope.user.id, row);
  if (call.fromTab) return TAB_PENDING;
  return { ok: false, code: 'CONFIRMATION_PENDING', message: budget ? `${PENDING(call.tool)} ${BUDGET_SPENT(budget)}` : PENDING(call.tool) };
}

/**
 * Puts a pending card in front of the person (every open screen, and the phone's push). Enriched the same
 * way, and only in this one place, as `GET /api/chat`'s trail — the browser must never resolve a
 * machine/project/tab name or build the sentence itself. Scoped to the person the card is for: the model
 * on a gated token could name someone else's task/tab/project id in `call.args` (exactly what a prompt
 * injected into a terminal screen would aim for), and this card must never confirm that a foreign id
 * exists, let alone show its name, before the call that would 404 on it.
 */
async function publishCard(repos: Repositories, userId: string, row: ChatAction): Promise<void> {
  const [card] = await describeActions(repos, [row], userId);
  chatBus.publish({
    type: 'confirmation',
    user_id: userId,
    conversation_id: row.conversation_id,
    action_id: row.id,
    tool: row.tool,
    args: row.args,
    class: row.class,
    machine_id: row.machine_id,
    project_id: row.project_id,
    tab_id: row.tab_id,
    summary: card.summary,
    subagent: card.subagent,
    created_at: row.created_at,
    ...(card.command_rule ? { command_rule: card.command_rule } : {}),
    ...(card.target_gone ? { target_gone: true as const } : {}),
  });
}

/**
 * A card the server asks by itself, for automatic work (agentic board D7: a merge above the project's
 * level). It is the gate's pending card — same row, same class rules, same publish as `ask()` — in the
 * owner's most recent conversation of the project (opened when there is none), but it is never a
 * concierge proposal: the row is born injected (the model is never told to repeat a call it never made)
 * and its approval is acted on by the server (`ChatService.onApproved`). Asked once per `key`, whatever
 * became of the earlier card: null when the key was already asked.
 */
export async function askForAutomation(
  repos: Repositories,
  ownerId: string,
  projectId: string,
  payload: { tool: string; args: Record<string, unknown>; key: string },
): Promise<ChatAction | null> {
  if (await repos.chatActions.findLatestByKeyInProject(ownerId, projectId, payload.key)) return null;
  const conversation = (await repos.chat.findLatestActiveForProject(projectId, ownerId)) ?? (await repos.chat.getOrCreateForProject(ownerId, projectId));
  let row: ChatAction;
  try {
    row = await repos.chatActions.insertPending({
      conversation_id: conversation.id,
      tool: payload.tool,
      args: payload.args,
      class: actionClass(payload.tool, payload.args) === 'irreversible' ? 'irreversible' : 'write',
      idempotency_key: payload.key,
      project_id: projectId,
      injected: true,
    });
  } catch (e) {
    // the other colour asked the same key in the same instant: its card is the one
    if (await repos.chatActions.findOpenByKey(conversation.id, payload.key)) return null;
    throw e;
  }
  await publishCard(repos, ownerId, row);
  return row;
}

/**
 * Runs a call a grant (tab or project) already answered ("Permitir sempre nesta aba", spec 2026-09-25;
 * "Permitir sempre neste projeto", spec 2026-09-26; "Liberar teclas e shell nesta aba" / "Liberar tudo
 * neste projeto", spec 2026-09-27 TER-325). The row is
 * born `approved` and goes through `execute()` like a clicked approval — the claim, `staleApproval`
 * (so a dead tab or a tab waiting on a permission still blocks) and the audit — and the trail is told
 * live, since no card was ever shown for it.
 */
async function executeGranted(ctx: ControlContext, call: GatedCall, conversationId: string, key: string, cls: ChatActionClass, grantId: string): Promise<GateOutcome> {
  const target = await withTabSnapshot(ctx, targetOf(call.args), call.tool);
  let row: ChatAction;
  try {
    row = await ctx.repos.chatActions.insertApproved({ conversation_id: conversationId, tool: call.tool, args: call.args, class: cls, idempotency_key: key, ...target, ...originFor(call, conversationId), grant_id: grantId, decided_by: ctx.scope.user.id });
  } catch {
    // Either reading of a failed insert: the partial unique index refused it because an identical
    // call arrived in the same instant and its (approved) row already occupies the key — the same
    // race `ask` checks for, read the same way (`findOpenByKey`) — or the write failed for a real
    // reason and nothing recorded the proposal at all.
    if (await ctx.repos.chatActions.findOpenByKey(conversationId, key)) return ALREADY_CLAIMED;
    actionNotRecorded();
  }
  row = await bindLateOrigin(ctx, call, conversationId, row);
  try {
    return await execute(ctx, call, row);
  } finally {
    // Telling the trail live is best-effort: this step must never turn a keystroke that already ran
    // (or whose failure `execute` already recorded) into a different outcome for the caller, and the
    // grant is still active — a retry driven by an error here would type it again. A reload picks the
    // row up from `GET /api/chat` regardless.
    try {
      const done = await ctx.repos.chatActions.findByIdForUser(row.id, ctx.scope.user.id);
      if (done) {
        const [card] = await describeActions(ctx.repos, [done], ctx.scope.user.id);
        chatBus.publish({ type: 'granted_action', user_id: ctx.scope.user.id, conversation_id: conversationId, action: card });
      }
    } catch {
      // live trail is best-effort; a reload shows the row
    }
  }
}

/**
 * Whether the text half of a call disqualifies it from a grant, beyond the grant existing (spec §2
 * "Agent tabs only"). A grant trusts an agent's prompt, but `send_input` types any text and presses
 * Enter: on a bare shell that is `run_command` under another name, and in Claude Code a leading `!`
 * runs the rest in bash — so text whose first non-blank character is `!` is outside the grant. Any
 * other control character is outside it too: `send_input` delivers the text as keystrokes, and a
 * control character is not "text" to the terminal but an edit to the line being typed — Ctrl-U wipes
 * it, backspace (`\x7f`) erases the character before it — so it can turn text that does not itself
 * start with `!` into a `!` command by the time the TUI reads it. `CONTROL_CHARS` is the same check
 * `checkPrompt` uses for a prompt's own text; only `\n` (a pasted multi-line prompt) is allowed. Both
 * checks read the arguments alone, before any read, and the tab must separately report an agent at
 * work (`working`, `waiting_background`, `waiting_input` or `finished`, from the monitor hooks). A tab that never reported (a shell), an
 * agent that ended (`idle`) or errored falls back to a normal question. Two readings deliberately still
 * go through the grant: a tab that does not resolve (missing, or somebody else's) and one waiting on a
 * permission, so `execute()` records them as the `TAB_GONE` / `WAITING_PERMISSION` locks — the model
 * gets the lock's error, as for a clicked approval.
 */
const textOutsideGrant = (args: Record<string, unknown>) =>
  typeof args.text === 'string' && (args.text.trimStart().startsWith('!') || CONTROL_CHARS.test(args.text));

/** The tab half of the eligibility above, through the same owner-scoped read `staleApproval` uses. */
async function grantCoversTab(ctx: ControlContext, tabId: string): Promise<boolean> {
  const [tab] = await ctx.repos.tabs.findByIdsForOwner([tabId], ctx.scope.user.id);
  if (!tab) return true; // recorded as TAB_GONE by `execute()`
  return tab.state === 'working' || tab.state === 'waiting_background' || tab.state === 'waiting_input' || tab.state === 'finished' || tab.state === 'blocked' || tab.state === 'waiting_permission';
}

/**
 * The project grant that answers a board call, if any (spec 2026-09-26 project grant §4): the project
 * the call writes into, resolved owner-scoped (an unresolved one is never covered), an active grant for
 * it in this conversation, and budget left. Not atomic with the insert — parallel calls at the edge can
 * overshoot by their number, which a brake tolerates.
 */
async function projectGrantCovering(ctx: ControlContext, conversationId: string, call: GatedCall): Promise<string | null> {
  const projectId = await boardProjectOf(ctx.repos, ctx.scope.user.id, call.tool, call.args);
  if (!projectId) return null;
  const grant = await ctx.repos.chatProjectGrants.findActive(conversationId, projectId);
  if (!grant) return null;
  // Board calls only: a "tudo" grant's terminal calls have a budget of their own (spec 2026-09-27 §2).
  const used = await ctx.repos.chatActions.countForGrantSince(conversationId, grant.id, new Date(Date.now() - BOARD_GRANT_BUDGET.windowMs), [...BOARD_GRANT_TOOLS]);
  return used < BOARD_GRANT_BUDGET.calls ? grant.id : null;
}

/** Whether a grant has terminal calls left this hour, against `TERMINAL_GRANT_BUDGET`. */
async function terminalBudgetLeft(ctx: ControlContext, conversationId: string, grantId: string): Promise<boolean> {
  const used = await ctx.repos.chatActions.countForGrantSince(conversationId, grantId, new Date(Date.now() - TERMINAL_GRANT_BUDGET.windowMs), [...TERMINAL_GRANT_TOOLS]);
  return used < TERMINAL_GRANT_BUDGET.calls;
}

/** The live half of "never answer a permission" (spec 2026-09-27 TER-325 §2): a plain capture of the
 * tab's last lines. A dialog on screen — or a capture that fails, since then nothing is known — means
 * ask. The capture is never logged or stored. */
async function permissionOnScreen(ctx: ControlContext, tabId: string): Promise<boolean> {
  try {
    const { text } = await readScreen(ctx, { tab_id: tabId, lines: 40 }, { plain: true });
    return permissionDialogVisible(text);
  } catch {
    return true;
  }
}

/**
 * The terminal-level grant that covers a `send_input`/`send_key` (spec 2026-09-27 TER-325 §4): the tab's
 * own "teclas e shell" grant, else a project "tudo" grant for the tab's project — resolved owner-scoped,
 * so a foreign or missing tab is never covered by a project grant. A tab-level grant naming a tab that no
 * longer resolves still returns, so `execute()` records `TAB_GONE`. `waiting_permission`, a dialog on the
 * screen and a spent budget all return null: the call is asked. Like the board budget, not atomic with
 * the insert.
 */
async function terminalGrantCovering(ctx: ControlContext, conversationId: string, tabId: string): Promise<string | null> {
  const [tab] = await ctx.repos.tabs.findByIdsForOwner([tabId], ctx.scope.user.id);
  const tabGrant = await ctx.repos.chatGrants.findActive(conversationId, tabId, TAB_TERMINAL_GRANT);
  if (!tab) return tabGrant ? tabGrant.id : null;
  if (tab.state === 'waiting_permission') return null;
  let grantId: string | null = null;
  if (tabGrant && (await terminalBudgetLeft(ctx, conversationId, tabGrant.id))) grantId = tabGrant.id;
  if (!grantId) {
    const projectGrant = await ctx.repos.chatProjectGrants.findActive(conversationId, tab.project_id);
    if (projectGrant?.scope === 'all' && (await terminalBudgetLeft(ctx, conversationId, projectGrant.id))) grantId = projectGrant.id;
  }
  if (!grantId) return null;
  return (await permissionOnScreen(ctx, tabId)) ? null : grantId;
}

/**
 * The standing grant ("Liberar sem prazo", spec 2026-09-28 TER-386) that covers this call, if any: the
 * call's kind, its project resolved owner-scoped (an unresolved one is never covered), the per-kind guards
 * — a close only of a tab that is not working nor asking a permission; terminal calls under TER-325's
 * rules — an active grant of this user for that project and kind, and budget left this hour, counted
 * across conversations. Like the other budgets, not atomic with the insert.
 */
async function standingGrantCovering(ctx: ControlContext, call: GatedCall): Promise<string | null> {
  const kind = standingKindOf(call.tool, call.args);
  if (!kind) return null;
  if (kind === 'terminal' && textOutsideGrant(call.args)) return null;
  const target = await standingProjectOf(ctx.repos, ctx.scope.user.id, kind, call.tool, call.args);
  if (!target) return null;
  if (kind === 'close_tab' && (target.tab?.state === 'working' || target.tab?.state === 'waiting_background' || target.tab?.state === 'waiting_permission')) return null;
  if (kind === 'terminal' && target.tab?.state === 'waiting_permission') return null;
  const grant = await ctx.repos.chatStandingGrants.findActive(ctx.scope.user.id, target.projectId, kind);
  if (!grant) return null;
  const used = await ctx.repos.chatActions.countByGrantSince(grant.id, new Date(Date.now() - STANDING_BUDGET_WINDOW_MS));
  if (used >= STANDING_GRANT_BUDGETS[kind]) return null;
  if (kind === 'terminal' && (await permissionOnScreen(ctx, target.tab!.id))) return null;
  return grant.id;
}

/**
 * The folder grant ("Permitir sempre nesta pasta", TER-1086) that covers a `share_file`, if any: an active
 * grant of this user for the call's machine whose folder holds the path, lexically, and budget left this
 * hour. The machine is the call's own id; `shareFile` resolves it owner-scoped before anything is read, so
 * a foreign id finds no grant and fails there like any other call. Not atomic with the insert, like the
 * other budgets.
 */
async function fileGrantCovering(ctx: ControlContext, call: GatedCall): Promise<string | null> {
  if (!fileGrantable(call.tool, call.args)) return null;
  const grants = await ctx.repos.chatFileGrants.listActiveForMachine(ctx.scope.user.id, call.args.machine_id);
  const grant = grants.find((g) => insideFolder(call.args.path as string, g.folder));
  if (!grant) return null;
  const used = await ctx.repos.chatActions.countByGrantSince(grant.id, new Date(Date.now() - STANDING_BUDGET_WINDOW_MS));
  return used < FILE_GRANT_BUDGET ? grant.id : null;
}

/** Tab states a default close is for (TER-627): the agent is not at work — `finished` among them, an agent
 * that reported and asks nothing (TER-972), and `blocked`, a run that reported itself blocked (TER-1046). A
 * login that expired is the person's to see. `null` (a tab that never reported, a bare shell that may be
 * running anything) is not among them, nor `working` read at face value, nor `waiting_permission`, which
 * the person has to see. */
const STOPPED_TAB_STATES: ReadonlySet<string> = new Set(['waiting_input', 'finished', 'blocked', 'idle', 'error']);

/**
 * A Claude Code `working` tab whose state is stale in the TER-615 sense — no hook event for `STALE_WORKING_MS` — and
 * whose screen shows Claude Code back at its input box with no spinner: the check the stale-working
 * sweeper makes, made now, so a close does not wait for its next pass. Any doubt (a fresh state, a
 * failed capture, a spinner, a dialog, a screen it cannot read) is "at work". Never logged.
 */
async function idleDespiteWorking(ctx: ControlContext, tab: Tab): Promise<boolean> {
  // The screen check reads Claude Code's own screen; another tool's is not something it can judge.
  if (tab.state_tool !== 'claude') return false;
  const since = Date.parse(tab.state_at ?? '');
  if (!Number.isFinite(since) || Date.now() - since < STALE_WORKING_MS) return false;
  try {
    const { text } = await readScreen(ctx, { tab_id: tab.id, lines: SCREEN_STATE_LINES + 20 }, { plain: true });
    // back at the input box, also when its last answer is the login error (TER-1046)
    const screen = claudeScreenState(text);
    return screen === 'prompt' || screen === 'auth';
  } catch {
    return false;
  }
}

/**
 * The default allowance (TER-627) that covers this call, as the synthetic grant id it is audited under,
 * or null: what the chat does without asking for every user who did not restrict it in "Permissões do
 * chat". The standing grant's resolution and guards, owner-scoped, and stricter where a default reaches
 * further than a grant someone chose:
 * - terminal: an agent at work in the tab (`working`, `waiting_background`, `waiting_input` or `finished`) — typed text on a bare shell is
 *   `run_command` under another name — never `!`/control characters, never a permission (state or screen);
 * - close_tab: a stopped tab (`STOPPED_TAB_STATES`), or a `working` one the screen shows idle;
 * - link_tab_task: the tab resolves (the tool checks the card itself).
 * Tried last, after every grant of the person's own, so theirs are spent first. Budgeted per user and kind.
 */
async function defaultGrantCovering(ctx: ControlContext, call: GatedCall): Promise<string | null> {
  const kind = defaultKindOf(call.tool, call.args);
  if (!kind) return null;
  if (kind === 'terminal' && textOutsideGrant(call.args)) return null;
  if ((await ctx.repos.chatDefaultRestrictions.listForUser(ctx.scope.user.id)).has(kind)) return null;
  let tab: Tab | undefined;
  if (kind === 'link_tab_task') {
    [tab] = await ctx.repos.tabs.findByIdsForOwner([call.args.tab_id as string], ctx.scope.user.id);
    if (!tab) return null;
  } else {
    const target = await standingProjectOf(ctx.repos, ctx.scope.user.id, kind, call.tool, call.args);
    if (!target) return null;
    tab = target.tab;
  }
  if (kind === 'terminal' && tab?.state !== 'working' && tab?.state !== 'waiting_background' && tab?.state !== 'waiting_input' && tab?.state !== 'finished' && tab?.state !== 'blocked') return null;
  if (kind === 'close_tab' && !(tab && (STOPPED_TAB_STATES.has(tab.state ?? '') || (tab.state === 'working' && (await idleDespiteWorking(ctx, tab)))))) return null;
  const grantId = defaultGrantId(ctx.scope.user.id, kind);
  const used = await ctx.repos.chatActions.countByGrantSince(grantId, new Date(Date.now() - STANDING_BUDGET_WINDOW_MS));
  if (used >= DEFAULT_ALLOW_BUDGETS[kind]) return null;
  if (kind === 'terminal' && (await permissionOnScreen(ctx, tab!.id))) return null;
  return grantId;
}

/** Tab states a covered command may be typed in (TER-1081): a shell. `null` is a tab that never reported
 * (no agent hooks fired in it), `idle` one whose agent session ended and left its shell behind. A tab with
 * an agent in it would read the command as a prompt, so every other state asks. */
const SHELL_TAB_STATES: ReadonlySet<string | null> = new Set([null, 'idle']);

/**
 * The command rule (TER-1081) that covers a `run_command`, as the grant id it is audited under, or null:
 * the command parses as one simple command and is not on the "never" list (chat/command-rules.ts); the
 * tab resolves owner-scoped and is a shell; then the person's own rules in force for the tab's project
 * (or every project) and machine, each with its budget, and last the read-only default list unless the
 * person restricted it. The screen is read last, once something covers the call: an agent's input box or
 * a dialog on it (`claudeScreenState`), or a capture that fails, asks. Not atomic with the insert, like
 * every budget here.
 */
async function commandRuleCovering(ctx: ControlContext, call: GatedCall): Promise<string | null> {
  if (call.tool !== 'run_command' || typeof call.args.command !== 'string' || !targetId(call.args.tab_id)) return null;
  const parsed = ruleEligible(call.args.command);
  if (!parsed.ok) return null;
  const [tab] = await ctx.repos.tabs.findByIdsForOwner([call.args.tab_id as string], ctx.scope.user.id);
  if (!tab || tab.kind !== 'terminal' || !SHELL_TAB_STATES.has(tab.state)) return null;
  const since = new Date(Date.now() - STANDING_BUDGET_WINDOW_MS);
  let grantId: string | null = null;
  for (const rule of await ctx.repos.chatCommandRules.listActiveFor(ctx.scope.user.id, tab.project_id)) {
    if (rule.machine_ids.length > 0 && !rule.machine_ids.includes(tab.machine_id)) continue;
    if (!ruleMatches(rule, parsed.words)) continue;
    if ((await ctx.repos.chatActions.countByGrantSince(rule.id, since)) >= COMMAND_RULE_BUDGET) continue;
    grantId = rule.id;
    break;
  }
  if (!grantId && isReadOnlyCommand(parsed.words) && !(await ctx.repos.chatDefaultRestrictions.listForUser(ctx.scope.user.id)).has('read_commands')) {
    const id = defaultGrantId(ctx.scope.user.id, 'read_commands');
    if ((await ctx.repos.chatActions.countByGrantSince(id, since)) < DEFAULT_ALLOW_BUDGETS.read_commands) grantId = id;
  }
  if (!grantId) return null;
  try {
    const { text } = await readScreen(ctx, { tab_id: tab.id, lines: 40 }, { plain: true });
    return claudeScreenState(text) === null ? grantId : null;
  } catch {
    return null;
  }
}

/**
 * TER-1168: a `run_command` that would ask only because of the trimming around a command (`clear;`, `| tail
 * -40`): refused with no card, naming the simple form and `lines`. A card for a read nobody needed to
 * confirm waits on the person for nothing; the simple form runs under the same rules as any other.
 */
function trimmedCommand(call: GatedCall): GateOutcome | null {
  if (call.tool !== 'run_command' || typeof call.args.command !== 'string') return null;
  const simple = untrimmedCommand(call.args.command);
  if (!simple) return null;
  return {
    ok: false,
    code: 'COMMAND_TRIMMED',
    message: `Nada foi pedido nem executado: clear, ";", "&&" e pipes para tail/head/cat fazem o comando cair na confirmação. Rode só \`${simple}\` e passe lines (quantas linhas do fim da tela devolver) para ler o fim da saída. Num comando git, --no-pager evita o paginador.`,
  };
}

/**
 * TER-1228: whether the person's own words back this `send_whatsapp`: `on_behalf_of` checks out
 * (`verifyOnBehalfOf`: their own typed messages, at most 24 h old) and every quoted message belongs to
 * the conversation the call comes from, so an order given in another chat never sends from this one.
 */
async function quotedWhatsappOrder(ctx: ControlContext, call: GatedCall, conversationId: string): Promise<boolean> {
  // TER-1231: from a tab, the person's message may be in any of their conversations of the tab's project
  if (call.fromTab) return quotedTabOrder(ctx, call, call.fromTab.project_id);
  const refs = call.args.on_behalf_of;
  if (!Array.isArray(refs) || refs.length === 0 || !refs.every((r) => typeof r === 'string')) return false;
  let ids: string[] | undefined;
  try {
    ids = await verifyOnBehalfOf(ctx, refs as string[]);
  } catch {
    return false;
  }
  if (!ids?.length) return false;
  const messages = await ctx.repos.chat.findUserMessagesForUser(ids, ctx.scope.user.id);
  return messages.length === ids.length && messages.every((m) => m.conversation_id === conversationId);
}

/**
 * TER-1228: the audit id a `send_whatsapp` leaves under without a card, or null when it is asked: the
 * person's quoted order (`quotedWhatsappOrder`) or, without one, their standing switch for the destination
 * (own number, or a group/contact) in Configurações → WhatsApp. Either way within
 * `WHATSAPP_WITHOUT_CARD_BUDGET` per rolling hour; past it, the card is back.
 */
async function whatsappWithoutCard(ctx: ControlContext, call: GatedCall, conversationId: string): Promise<string | null> {
  if (call.tool !== 'send_whatsapp') return null;
  const userId = ctx.scope.user.id;
  let via: WhatsappAuthorization | null = null;
  if (await quotedWhatsappOrder(ctx, call, conversationId)) via = 'quoted';
  else {
    const settings = await ctx.repos.whatsapp.get(userId);
    if (!settings?.enabled) return null;
    const { group, number } = call.args as { group?: unknown; number?: unknown };
    const own = group === undefined && (number === undefined || (typeof number === 'string' && normalizeNumber(number) === settings.number));
    if (own ? settings.send_own_without_card : settings.send_others_without_card) via = 'setting';
  }
  if (!via) return null;
  const since = new Date(Date.now() - STANDING_BUDGET_WINDOW_MS);
  const used = await Promise.all((['quoted', 'setting'] as const).map((v) => ctx.repos.chatActions.countByGrantSince(whatsappGrantId(userId, v), since)));
  if (used[0] + used[1] >= WHATSAPP_WITHOUT_CARD_BUDGET) return null;
  return whatsappGrantId(userId, via);
}

/**
 * TER-1231: `quotedWhatsappOrder` for a call from an agent tab. The refs check out (`verifyOnBehalfOf`: the
 * person's own typed messages, at most 24 h old) and every message is in one of the person's conversations
 * of the tab's own project: the order the chat relayed to the tab, never one from another project's chat.
 */
async function quotedTabOrder(ctx: ControlContext, call: GatedCall, projectId: string): Promise<boolean> {
  const refs = call.args.on_behalf_of;
  if (!Array.isArray(refs) || refs.length === 0 || !refs.every((r) => typeof r === 'string')) return false;
  let ids: string[] | undefined;
  try {
    // verifyOnBehalfOf takes the chat's token only; this call is mediated by the gate all the same, and the
    // checks below (the person's own, recent, from this project's chat) are the chat's
    ids = await verifyOnBehalfOf({ ...ctx, token: ctx.token ? { ...ctx.token, gated: true } : ctx.token }, refs as string[]);
  } catch {
    return false;
  }
  if (!ids?.length) return false;
  const userId = ctx.scope.user.id;
  const messages = await ctx.repos.chat.findUserMessagesForUser(ids, userId);
  if (messages.length !== ids.length) return false;
  for (const conversationId of new Set(messages.map((m) => m.conversation_id))) {
    const conversation = await ctx.repos.chat.findByIdForUser(conversationId, userId);
    if (conversation?.project_id !== projectId) return false;
  }
  return true;
}

/** A call a block of the person's says "nunca" to (TER-1164): refused with no card. */
const BLOCKED = (label: string): GateOutcome => ({
  ok: false,
  code: 'BLOCKED_BY_PERSON',
  message: `O usuário bloqueou esta ação (${label}) e marcou "nunca": nada foi pedido a ele nem executado. Não tente por outro caminho; diga a ele o que ficou sem fazer. Só ele tira o bloqueio, em Permissões do chat ou pedindo a você (unblock_action, que vira um card).`,
});

/** Tab states with an agent at work in the tab: typed text is a prompt, not a shell command. */
const AGENT_TAB_STATES: ReadonlySet<string | null> = new Set(['working', 'waiting_background', 'waiting_input', 'finished', 'blocked']);

/**
 * Whether this `send_input` answers a permission with the person's own words (TER-1164): it passes
 * `answering_permission` and `on_behalf_of`, the refs check out (`verifyOnBehalfOf`), and one of the
 * quoted messages is at most `QUOTED_ANSWER_MAX_AGE_MS` old and was written after the tab started asking
 * (its `state_at`), so the person answered this dialog, not an earlier one.
 */
async function quotedAnswer(ctx: ControlContext, call: GatedCall, tab: Tab): Promise<boolean> {
  if (call.tool !== 'send_input' || call.args.answering_permission !== true) return false;
  const refs = call.args.on_behalf_of;
  if (!Array.isArray(refs) || refs.length === 0 || !refs.every((r) => typeof r === 'string')) return false;
  let ids: string[] | undefined;
  try {
    ids = await verifyOnBehalfOf(ctx, refs as string[]);
  } catch {
    return false;
  }
  if (!ids?.length) return false;
  const asked = tab.state === 'waiting_permission' ? Date.parse(tab.state_at ?? '') : Number.NEGATIVE_INFINITY;
  const messages = await ctx.repos.chat.findUserMessagesForUser(ids, ctx.scope.user.id);
  const now = Date.now();
  return messages.some((m) => {
    const at = Date.parse(m.created_at);
    return Number.isFinite(at) && now - at <= QUOTED_ANSWER_MAX_AGE_MS && (!Number.isFinite(asked) || at > asked);
  });
}

type OpenOutcome = { grantId: string } | { refused: GateOutcome } | { budget: SpentBudget } | null;

/**
 * The open model (TER-1164, flag `chat_open_permissions`): what lets a call through without a card, or
 * null when it asks. The call's kind (`openKindOf`; core → null), its target resolved owner-scoped (an
 * unresolved one asks), the guards that keep the core out of reach — a command must be one simple command
 * off the "never" list and not a wrapper, typed text on a shell is such a command, control characters
 * ask, a permission is answered only with the person's quoted words, a working tab is not closed — then
 * the person's blocks (`effectiveBlocks`: "nunca" refuses, "pedir antes" asks), a budget per kind, and
 * last the screen. Replaces every grant and default while the flag is on: a block must win over a grant
 * given before it.
 */
async function openGrantCovering(ctx: ControlContext, call: GatedCall): Promise<OpenOutcome> {
  const kind = openKindOf(call.tool, call.args);
  if (!kind) return null;
  const userId = ctx.scope.user.id;
  let projectId: string | null = null;
  let tab: Tab | undefined;
  if (kind === 'board') {
    projectId = await boardProjectOf(ctx.repos, userId, call.tool, call.args);
    if (!projectId) return null;
  } else if (kind === 'terminal' || kind === 'close_tab' || kind === 'link_tab_task' || kind === 'run_command') {
    const tabId = targetId(call.args.tab_id);
    if (!tabId) return null;
    [tab] = await ctx.repos.tabs.findByIdsForOwner([tabId], userId);
    if (!tab) return null;
    projectId = tab.project_id;
  } else if (call.args.project_id !== undefined) {
    const id = targetId(call.args.project_id);
    if (!id) return null;
    const [project] = await ctx.repos.projects.findByIdsForOwner([id], userId);
    if (!project) return null;
    projectId = project.id;
  }

  // The command a call runs, when it runs one: its words, already off the "never" list.
  let words: string[] | null = null;
  let quoted = false;
  let screen: 'shell' | 'agent' | 'none' = 'none';
  const commandOf = (text: string): string[] | null => {
    const parsed = ruleEligible(text);
    return parsed.ok && !isWrapperCommand(parsed.words) ? parsed.words : null;
  };
  if (kind === 'run_command') {
    if (typeof call.args.command !== 'string' || tab!.kind !== 'terminal' || !SHELL_TAB_STATES.has(tab!.state)) return null;
    words = commandOf(call.args.command);
    if (!words) return null;
    screen = 'shell';
  } else if (kind === 'close_tab') {
    if (!(STOPPED_TAB_STATES.has(tab!.state ?? '') || (tab!.state === 'working' && (await idleDespiteWorking(ctx, tab!))))) return null;
  } else if (kind === 'terminal') {
    const text = typeof call.args.text === 'string' ? call.args.text : null;
    if (text !== null && CONTROL_CHARS.test(text)) return null;
    if (call.args.answering_permission === true || tab!.state === 'waiting_permission') {
      // A permission dialog: only the person's own quoted answer, never free text into it.
      if (!(await quotedAnswer(ctx, call, tab!))) return null;
      quoted = true;
    } else if (AGENT_TAB_STATES.has(tab!.state)) {
      // `!` in Claude Code runs the rest in bash: the same rules as run_command.
      if (text !== null && text.trimStart().startsWith('!')) {
        words = commandOf(text.trimStart().slice(1));
        if (!words) return null;
      }
      screen = 'agent';
    } else {
      // No agent in the tab: what is typed is a shell command, and a key could replay one.
      if (call.tool !== 'send_input' || text === null) return null;
      if (text.trim() !== '') {
        words = commandOf(text);
        if (!words) return null;
      }
      screen = 'shell';
    }
  }

  const blocks = await effectiveBlocks(ctx.repos, userId);
  const block = blockFor(blocks, kind, projectId, words) ?? (kind === 'terminal' && words ? blockFor(blocks, 'run_command', projectId, words) : undefined);
  if (block) return block.effect === 'never' ? { refused: BLOCKED(describeKind(block.kind, block.words)) } : null;

  const grantId = quoted ? quotedAnswerGrantId(userId) : openGrantId(userId, kind);
  const budgetKind: BlockKind = quoted ? 'terminal' : kind;
  const used = await ctx.repos.chatActions.countByGrantSince(grantId, new Date(Date.now() - STANDING_BUDGET_WINDOW_MS));
  // TER-1215: the person's own quota for the kind, within the server's ceiling; the default without one.
  const perHour = openQuotaOf(await ctx.repos.chatOpenQuotas.listForUser(userId), budgetKind);
  if (used >= perHour) return { budget: { kind: budgetKind, per_hour: perHour } };

  // Last, the screen: a dialog the hooks have not reported yet, or the wrong kind of prompt for the text.
  if (screen !== 'none') {
    try {
      const { text } = await readScreen(ctx, { tab_id: tab!.id, lines: 40 }, { plain: true });
      if (permissionDialogVisible(text)) return null;
      if (screen === 'shell' && claudeScreenState(text) !== null) return null;
    } catch {
      return null;
    }
  }
  return { grantId };
}

const describeKind = (kind: BlockKind, words: readonly string[]): string => (kind === 'run_command' && words.length > 0 ? `rodar «${words.join(' ')}…»` : BLOCK_KIND_LABEL[kind]);

/**
 * `actionClass`, plus what only the current state can tell (TER-975): a `set_automation_policy` change is a
 * brake or a widening only against the Setup it changes. A brake goes through like `pause_automation`; a
 * widening keeps the static `write`, which no grant or default covers, so the person is always asked. Only
 * on a gated token: anyone else's call runs unmediated anyway.
 */
async function classOf(ctx: ControlContext, call: GatedCall): Promise<ActionClass> {
  const cls = actionClass(call.tool, call.args);
  if (call.token.gated && cls === 'write' && call.tool === 'set_automation_policy' && (await automationCallIsBrake(ctx, call.args))) return 'self_mediated';
  if (call.token.gated && cls === 'write' && call.tool === 'set_open_quota' && (await openQuotaCallIsBrake(ctx, call.args))) return 'self_mediated';
  if (call.token.gated && cls === 'write' && call.tool === 'admin_user_troubleshoot' && (await troubleshootUserApproved(ctx, call))) return 'read';
  return cls;
}

/**
 * TER-1092: whether the person already let a query about this user run in this conversation. The first
 * one is a card ("consultar dados de suporte de …"); once it ran, the next queries about the same user
 * in the same conversation are not asked again — each is still written to the security trail.
 */
async function troubleshootUserApproved(ctx: ControlContext, call: GatedCall): Promise<boolean> {
  const userId = call.args.user_id;
  if (typeof userId !== 'string' || !userId) return false;
  const conversationId = call.token.chat_conversation_id ?? (await ctx.repos.chat.getOrCreateForUser(ctx.scope.user.id)).id;
  return ctx.repos.chatActions.executedWithArg(conversationId, call.tool, 'user_id', userId);
}

/** TER-1231: the key prefix of a card an agent tab asked, the one `runApprovedTabCard` acts on. */
export const TAB_GATE_KEY_PREFIX = 'tab:';

/** The tab is told its card waits on the person and the server sends it on approval: it never repeats the call. */
const TAB_PENDING: GateOutcome = {
  ok: false,
  code: 'CONFIRMATION_PENDING',
  message:
    'A confirmation card is waiting for the person in the project\'s termhub chat; nothing was sent yet. termhub sends it by itself when they approve, so do not call again. Tell the person it waits on the card in the project\'s chat and go on with your work.',
};

const TAB_WAITING: GateOutcome = {
  ok: false,
  code: 'CONFIRMATION_WAITING',
  message: 'The same request already waits on a card in the project\'s termhub chat; nothing was sent. Do not call again: termhub sends it when the person approves.',
};

const TAB_REFUSED: GateOutcome = {
  ok: false,
  code: 'CONFIRMATION_DENIED',
  message: 'The person refused this request on its card in the project\'s termhub chat; nothing was sent. Do not try again nor by another way.',
};

const TAB_AUTOMATIC: GateOutcome = {
  ok: false,
  code: 'NOT_FOR_AUTOMATION',
  message: 'A tab running automatic work cannot use this tool; nothing was sent or asked. Note it in your report instead.',
};

/**
 * TER-1231: the gate for a tab token's write outside termhub (`TAB_GATED_TOOLS`), run as if the tab's
 * project chat had called it: the person's latest active conversation of the project (opened when there is
 * none) holds the card and the trail. The same rules as the chat for the tool — today only `send_whatsapp`:
 * the person's quoted order (from a conversation of this project) or their standing switch lets it leave
 * with no card, within the hourly budget shared with the chat; otherwise a card born injected, run by the
 * server on approval. A tab running automatic work (`opts.automatic`, the caller's `tabHasActiveRun`) is
 * refused outright.
 */
export async function applyTabGate(ctx: ControlContext, tab: { id: string; project_id: string }, call: GatedCall, opts: { automatic: boolean }): Promise<GateOutcome> {
  if (opts.automatic) return TAB_AUTOMATIC;
  const userId = ctx.scope.user.id;
  const conversation = (await ctx.repos.chat.findLatestActiveForProject(tab.project_id, userId)) ?? (await ctx.repos.chat.getOrCreateForProject(userId, tab.project_id));
  const conversationId = conversation.id;
  // tool_use_id is the tab CLI's own, never a subagent of this conversation
  const tabCall: GatedCall = { ...call, token: { gated: true, chat_conversation_id: conversationId }, args: { ...call.args, tab_id: tab.id }, tool_use_id: undefined, fromTab: tab };
  const cls = await classOf(ctx, tabCall);
  if (cls === 'read' || cls === 'self_mediated') return { ok: true, value: await call.run() };
  const key = `${TAB_GATE_KEY_PREFIX}${idempotencyKeyFor(conversationId, call.tool, tabCall.args)}`;
  const open = await ctx.repos.chatActions.findOpenByKey(conversationId, key);
  if (open?.status === 'approved' && !approvalInForce(open)) return expireApproval(ctx, open);
  const row = open ?? (await denialInForce(ctx, conversationId, key));
  const decision = gateDecision(row, cls);
  if (!row || decision === 'ask') {
    if (!row) {
      const grantId = await whatsappWithoutCard(ctx, tabCall, conversationId);
      if (grantId) return executeGranted(ctx, tabCall, conversationId, key, cls, grantId);
    }
    return ask(ctx, tabCall, conversationId, key, cls);
  }
  if (decision === 'waiting') return TAB_WAITING;
  // approved and not yet run by the server's hook: this arrival runs it (the claim lets exactly one through)
  if (decision === 'allow') return execute(ctx, tabCall, row);
  return TAB_REFUSED;
}

/**
 * TER-1231: the person approved a card an agent tab asked (`applyTabGate`). The server runs it now, as the
 * person: today a `send_whatsapp`. Claimed first (`claimApproved`), so the tab calling again in the same
 * moment, or both colours, run it once; closed with its outcome on the trail. Any other card is left alone.
 */
export async function runApprovedTabCard(repos: Repositories, action: ChatAction): Promise<void> {
  if (action.tool !== 'send_whatsapp' || action.status !== 'approved' || !action.idempotency_key?.startsWith(TAB_GATE_KEY_PREFIX) || !action.decided_by) return;
  const owner = await repos.users.findById(action.decided_by);
  if (!owner || !(await repos.chat.findByIdForUser(action.conversation_id, owner.id))) return;
  if (!(await repos.chatActions.claimApproved(action.id))) return;
  const started = Date.now();
  const args = (action.args ?? {}) as { text?: unknown; group?: unknown; number?: unknown };
  let code: string | null = typeof args.text === 'string' ? null : 'BAD_ARGS';
  if (typeof args.text === 'string') {
    try {
      const ctx = { ...controlContextFor(repos, owner), approval: { actionId: action.id, approvedAt: new Date(action.decided_at ?? Date.now()) } };
      await sendWhatsapp(ctx, { text: args.text, ...(typeof args.group === 'string' ? { group: args.group } : {}), ...(typeof args.number === 'string' ? { number: args.number } : {}) });
    } catch (err) {
      code = err instanceof ControlError || err instanceof HttpError ? (err.code ?? 'ERROR') : 'INTERNAL';
    }
  }
  await repos.chatActions.markExecuted(action.id, code === null, code, Date.now() - started);
  chatBus.publish({ type: 'action_status', user_id: owner.id, conversation_id: action.conversation_id, action_id: action.id, status: code === null ? 'executed' : 'failed', error_code: code });
}

/** The gate itself: run the call, or answer why it did not run. */
export async function applyGate(ctx: ControlContext, call: GatedCall): Promise<GateOutcome> {
  const cls = await classOf(ctx, call);
  // Reads are never gated, whatever the token; and a person's own MCP session acts unmediated —
  // they are the one calling, and asking them to confirm their own keystroke is nonsense. A
  // self-mediated call (spec 2026-09-26 concierge memory D13) is let through the same way even on a
  // gated token: its own effect is already the mediation (a visible, forgettable note; a cancellable
  // countdown, or a suggestion), so a confirmation card here would only double the question.
  if (cls === 'read' || cls === 'self_mediated' || !call.token.gated) return { ok: true, value: await call.run() };

  // The token names the conversation it was minted for (spec 2026-09-23 §4.2): that is the chat the
  // question belongs in. A gated token with none predates per-conversation tokens (24 h at most) and
  // can only have come from the account-wide chat.
  const conversationId = call.token.chat_conversation_id ?? (await ctx.repos.chat.getOrCreateForUser(ctx.scope.user.id)).id;
  const key = idempotencyKeyFor(conversationId, call.tool, call.args);
  const open = await ctx.repos.chatActions.findOpenByKey(conversationId, key);
  // An approval is only an approval while it is fresh (`APPROVAL_HOLDS_MS`). An older one is retired
  // here, before any decision is taken on it, so a "yes" nobody consumed can never authorise a write
  // days after the fact. A stale `pending` row is not this branch's business: it keeps waiting until
  // the hourly sweep expires it, which is what makes the same question askable again.
  if (open?.status === 'approved' && !approvalInForce(open)) return expireApproval(ctx, open);
  // The open row decides; with none, a recent "no" to the same proposal still does. Anything else —
  // no row, an executed one, a question left to expire, a denial older than the window — is asked.
  const row = open ?? (await denialInForce(ctx, conversationId, key));

  const decision = gateDecision(row, cls);
  // `allow` and `refuse` only come back with a row (without one the decision is `ask`), so the guard
  // on `row` narrows the type rather than adding a branch of its own.
  if (!row || decision === 'ask') {
    // TER-1164: with the open model on, it alone decides; the grants and defaults below are the old model.
    const open = !row && (await openPermissionsOn(ctx.repos, ctx.scope.user.id));
    let budget: SpentBudget | null = null;
    if (open) {
      const outcome = await openGrantCovering(ctx, call);
      if (outcome && 'refused' in outcome) return outcome.refused;
      if (outcome && 'budget' in outcome) budget = outcome.budget;
      else if (outcome) return executeGranted(ctx, call, conversationId, key, cls, outcome.grantId);
    }
    // TER-1228: a WhatsApp message the person authorized, in their words or by their standing switch.
    if (!row) {
      const grantId = await whatsappWithoutCard(ctx, call, conversationId);
      if (grantId) return executeGranted(ctx, call, conversationId, key, cls, grantId);
    }
    // Only where the gate would otherwise ask: an open row or a "no" still in force decided above.
    if (!row && !open && grantable(call.tool, call.args) && !textOutsideGrant(call.args)) {
      const grant = await ctx.repos.chatGrants.findActive(conversationId, call.args.tab_id, GRANTABLE_TOOL);
      if (grant && (await grantCoversTab(ctx, call.args.tab_id))) return executeGranted(ctx, call, conversationId, key, cls, grant.id);
    }
    // Wider, and tried after the narrow grant so agent chatter stays off the terminal budget.
    if (!row && !open && terminalGrantable(call.tool, call.args) && !textOutsideGrant(call.args)) {
      const grantId = await terminalGrantCovering(ctx, conversationId, call.args.tab_id);
      if (grantId) return executeGranted(ctx, call, conversationId, key, cls, grantId);
    }
    if (!row && !open && boardGrantable(call.tool)) {
      const grantId = await projectGrantCovering(ctx, conversationId, call);
      if (grantId) return executeGranted(ctx, call, conversationId, key, cls, grantId);
    }
    // Last, the standing grants (TER-386): after every conversation-bound one, so their budgets are spent first.
    if (!row && !open) {
      const grantId = await standingGrantCovering(ctx, call);
      if (grantId) return executeGranted(ctx, call, conversationId, key, cls, grantId);
    }
    // run_command under a command rule of the person's, or the read-only default list (TER-1081).
    if (!row && !open) {
      const grantId = await commandRuleCovering(ctx, call);
      if (grantId) return executeGranted(ctx, call, conversationId, key, cls, grantId);
    }
    // A folder the person trusted for share_file (TER-1086). Never a default.
    if (!row && !open) {
      const grantId = await fileGrantCovering(ctx, call);
      if (grantId) return executeGranted(ctx, call, conversationId, key, cls, grantId);
    }
    // Then the defaults every user gets unless they restricted them (TER-627).
    if (!row && !open) {
      const grantId = await defaultGrantCovering(ctx, call);
      if (grantId) return executeGranted(ctx, call, conversationId, key, cls, grantId);
    }
    // TER-1153: a board write whose project does not resolve would only ask a question nobody can
    // usefully answer (the call 404s once approved). Refused here, with no card.
    if (!row) {
      const gone = await boardTargetGone(ctx, call);
      if (gone) return gone;
      const trimmed = trimmedCommand(call);
      if (trimmed) return trimmed;
    }
    return ask(ctx, call, conversationId, key, cls, budget);
  }
  if (decision === 'waiting') {
    // Asked again while the card still waits (TER-477): bring it back where the person is reading.
    // Best effort — a failure here leaves the card where it was and the answer as before.
    try {
      const { actions } = await resurfaceCards(ctx.repos, ctx.scope.user.id, conversationId, { actionIds: [row.id], questions: false });
      if (actions.length > 0) return RESURFACED;
    } catch {
      // the card stays where it was
    }
    return WAITING;
  }
  if (decision === 'allow') return execute(ctx, call, row);
  return REFUSED;
}
