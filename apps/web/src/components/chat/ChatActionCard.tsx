import { i18n, tk, useTranslation } from '../../i18n';
import { memo, useState } from 'react';
import type { ChatAction, ChatCommandRule, ChatDecisionWord, ChatGrant, ChatProjectGrant, ChatStandingGrant, ChatStandingKind } from '../../lib/types';
import { actionAutoDecision, AutoDecisionBadge } from './AutoDecisionBadge';
import { STANDING_KIND_LABEL, standingKindLabel } from './grant-list-text';
import { untilLabel } from './grant-time';
import { ChatReplyButton } from './ChatReplyButton';

/** How a decided action reads once there is nothing left to click. `pending` has its own buttons
 * instead of a label here. */
const ACTION_STATUS_LABEL: Record<Exclude<ChatAction['status'], 'pending'>, string> = {
  approved: tk('Autorizado'),
  denied: tk('Recusado'),
  expired: tk('Expirou sem resposta'),
  executed: tk('Executado'),
  failed: tk('Falhou'),
};

/** Why a `failed` card went stale rather than failing to run (TER-477): the gate refused to run a
 * decision that no longer fits the tab. Read as "Expirou", with the reason. */
const STALE_REASON: Record<string, string> = {
  TAB_GONE: tk('Expirou: a aba foi fechada'),
  WAITING_PERMISSION: tk('Expirou: a aba passou a pedir uma permissão'),
  PROMPT_CHANGED: tk('Expirou: a aba está pedindo outra permissão'),
};

/** Why an `expired` card expired, when the server says (TER-1192); any other reads "Expirou sem resposta". */
const EXPIRED_REASON: Record<string, string> = {
  REDONE: tk('Expirou: o card já foi criado por outro pedido'),
  SUBAGENT_ENDED: tk('Expirou: o subagente que pediu terminou e ninguém respondeu'),
};

/** A pending card asked because the open model's hourly budget for its kind ran out (TER-1192). */
export const OPEN_BUDGET_CODE = 'OPEN_BUDGET';
export const OPEN_BUDGET_NOTE = tk('Pediu confirmação porque a cota por hora do modo liberado para este tipo de ação acabou. Mude as cotas em Configurações › Permissões do chat ou pedindo ao chat.');

/** The line an expired or stale card reads, or null for any other card (TER-477). */
export function staleLabel(action: ChatAction): string | null {
  if (action.status === 'expired') return i18n.t(EXPIRED_REASON[action.error_code ?? ''] ?? ACTION_STATUS_LABEL.expired);
  if (action.status === 'failed') {
    const reason = STALE_REASON[action.error_code ?? ''];
    return reason ? i18n.t(reason) : null;
  }
  return null;
}

/** Mirrors the server's `grantable` (apps/server/src/chat/gate.ts): the server refuses anything else. */
export function isTabGrantable(action: ChatAction): boolean {
  const args = (action.args ?? {}) as Record<string, unknown>;
  return action.tool === 'send_input' && args.answering_permission !== true && Boolean(action.tab_id);
}

/** Mirrors the server's `fileGrantable` and `assertFileGrantableAction` (TER-1086): a `share_file` card
 *  naming a machine, for a file inside a folder (never straight in `~` or `/`). The server is the judge. */
export function isFolderGrantable(action: ChatAction): boolean {
  const args = (action.args ?? {}) as Record<string, unknown>;
  if (action.tool !== 'share_file' || typeof args.machine_id !== 'string' || typeof args.path !== 'string') return false;
  const folder = args.path.replace(/\/+$/, '').split('/').slice(0, -1).join('/');
  return folder !== '' && folder !== '~' && folder !== '.';
}

/** The tools "Permitir sempre neste projeto" can trust: every write that only ever touches the board. */
const BOARD_GRANT_TOOLS = new Set(['create_task', 'add_subtasks', 'update_task', 'move_task', 'create_column', 'update_column']);
/** Mirrors the server's `BOARD_GRANT_TOOLS`; the server still refuses a card whose project does not resolve. */
export const isBoardGrantable = (action: ChatAction): boolean => BOARD_GRANT_TOOLS.has(action.tool);

/** Mirrors the server's `terminalGrantable` (apps/server/src/chat/gate.ts). */
export function isTerminalGrantable(action: ChatAction): boolean {
  const args = (action.args ?? {}) as Record<string, unknown>;
  return (action.tool === 'send_input' || action.tool === 'send_key') && args.answering_permission !== true && Boolean(action.tab_id);
}

/** Mirrors the server's `standingKindOf` (apps/server/src/chat/gate.ts, and its copy in
 * `packages/mobile-api`): which "Liberar sem prazo" kind this card may offer, or null. The server is the
 * judge and also refuses a card whose project (or tab) does not resolve. */
export function standingKindOf(action: ChatAction): ChatStandingKind | null {
  if (action.tool === 'open_tab' || action.tool === 'start_agent') return action.project_id ? action.tool : null;
  if (action.tool === 'close_tab') return action.tab_id ? 'close_tab' : null;
  if (isBoardGrantable(action)) return 'board';
  if (isTerminalGrantable(action)) return 'terminal';
  return null;
}

/** Tools whose standing grant trusts the project's tabs themselves (open, close, start an agent). */
const TAB_LIFECYCLE_TOOLS = new Set(['open_tab', 'close_tab', 'start_agent']);

/** What a call run under a grant adds to its "Executado" line (after a space). */
function grantedLabel(action: ChatAction): string {
  // TER-627: a default allowance, not a grant the person gave (`default:<kind>:<user>`).
  if (action.grant_id?.startsWith('default:')) return i18n.t('· liberado por padrão');
  // TER-1081: a command one of the person's command rules let through.
  if (action.tool === 'run_command') return i18n.t('· liberado por regra');
  if (isBoardGrantable(action)) return i18n.t('· quadro confiado');
  if (TAB_LIFECYCLE_TOOLS.has(action.tool)) return i18n.t('· liberado no projeto');
  return i18n.t('· aba confiada');
}

/** How a command rule (TER-1081) reads: what it allows and where. Shared with "Permissões do chat". */
export function commandRuleLabel(rule: ChatCommandRule): string {
  const where = rule.project_id === null ? i18n.t('em todos os projetos') : rule.project_name ? i18n.t('no projeto {{project}}', { project: rule.project_name }) : i18n.t('neste projeto');
  return rule.match === 'prefix'
    ? i18n.t('Comandos que começam com «{{pattern}}» liberados {{where}}', { pattern: rule.pattern, where })
    : i18n.t('Comando «{{pattern}}» liberado {{where}}', { pattern: rule.pattern, where });
}

export interface ChatActionCardProps {
  action: ChatAction;
  /** This card's decision is in flight (`decidingId` in `ChatPanel`): its buttons are disabled. */
  deciding: boolean;
  /** The server's note (in the request's language) for a decision queued behind a busy run (`queuedNotes` in `ChatPanel`). */
  note?: string;
  /** The active grant this card created ("Permitir sempre nesta aba"), if it is still in force. */
  grant?: ChatGrant;
  /** The active project grant this card created ("Permitir sempre neste projeto"), if still in force. */
  projectGrant?: ChatProjectGrant;
  /** The standing grant this card created ("Liberar sem prazo"), if it has not been revoked. */
  standingGrant?: ChatStandingGrant;
  /** The command rule this card created ("Permitir sempre este comando…", TER-1081), while in force. */
  commandRule?: ChatCommandRule;
  /** Revokes a command rule: takes its id, like `onRevoke`. */
  onRevokeRule?: (ruleId: string) => void;
  revoking?: boolean;
  /** Takes the grant's id, so the panel can pass one stable callback to every card. */
  onRevoke?: (grantId: string) => void;
  /** Takes the action's id, for the same reason. */
  onDecide: (id: string, decision: ChatDecisionWord) => void;
  /** "Propor de novo" on an expired or stale card (TER-477): asks the concierge for a fresh card. */
  onRepropose?: (action: ChatAction) => void;
  /** "Responder" (TER-849): quotes this card in the composer; absent, the button is not offered. */
  onReply?: (action: ChatAction) => void;
}

/**
 * One gate card, inline in the thread where the concierge proposed it. Presentational only: the
 * request, the decision call and the queued note all live in `ChatPanel`. Memoised, with callbacks
 * that take the id: a streamed delta re-renders the panel, and this card must not follow.
 */
export const ChatActionCard = memo(function ChatActionCard({ action, deciding, note, grant, projectGrant, standingGrant, commandRule, revoking, onRevoke, onRevokeRule, onDecide, onRepropose, onReply }: ChatActionCardProps) {
  const { t } = useTranslation();
  // TER-1153: a card whose target is gone can still be answered, but nothing can be trusted from it.
  const offersGrants = !action.target_gone;
  const standingKind = offersGrants ? standingKindOf(action) : null;
  const stale = staleLabel(action);
  const autoDecision = actionAutoDecision(action);
  // TER-984: a call that ran under a grant asked nobody, so it reads as one line — what it did and how
  // it ended — and opens to the whole card on a click. A card that asks (or asked) keeps its full form.
  const compact = Boolean(action.grant_id) && action.status !== 'pending' && !stale;
  const [expanded, setExpanded] = useState(false);
  const statusLine = action.status === 'pending' ? '' : `${t(ACTION_STATUS_LABEL[action.status])}${action.grant_id ? ` ${grantedLabel(action)}` : ''}`;
  if (compact && !expanded) {
    return (
      <li data-chat-card={action.id} data-compact="" className="chat-enter flex min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-xs text-fg-dim">
        <span aria-hidden="true" className={action.status === 'failed' ? 'text-danger' : 'text-ok'}>
          {action.status === 'failed' ? '✗' : '✓'}
        </span>
        {/* Plain text, first line only: the whole sentence (never HTML) is in the expanded card. */}
        <span className="min-w-0 flex-1 truncate text-fg-muted" title={action.summary}>
          {action.summary.split('\n')[0]}
        </span>
        <span className="shrink-0">{statusLine}</span>
        {autoDecision && <AutoDecisionBadge decision={autoDecision} />}
        <button type="button" className="shrink-0 underline hover:text-fg" aria-expanded={false} onClick={() => setExpanded(true)}>
          {t('Ver detalhes')}
        </button>
      </li>
    );
  }
  return (
    // `data-chat-card`: how the pending bar finds this card to scroll to it (TER-477). A stale card waits
    // on nobody, so it drops the attention border.
    <li data-chat-card={action.id} className={`chat-enter group rounded-xl border ${stale ? 'border-line' : 'border-attention/40'} bg-bg-2 px-4 py-3 text-sm`}>
      <div className="flex items-start gap-2">
        {/* Plain text only — never HTML: this sentence can carry a command the model read off a real terminal screen. */}
        <p className="flex-1 whitespace-pre-wrap text-fg">{action.summary}</p>
        {onReply && <ChatReplyButton onClick={() => onReply(action)} />}
        {compact && (
          <button type="button" className="text-xs text-fg-dim underline hover:text-fg" aria-expanded onClick={() => setExpanded(false)}>
            {t('Recolher')}
          </button>
        )}
      </div>
      {/* The subagent whose turn proposed this action (spec 2026-09-26 §4), when there is one. */}
      {action.subagent && <p className="text-xs text-fg-dim">{t('Pedido pelo subagente «{{name}}»', { name: action.subagent.description })}</p>}
      {action.status === 'pending' && action.error_code === OPEN_BUDGET_CODE && <p className="text-xs text-fg-dim">{t(OPEN_BUDGET_NOTE)}</p>}
      {action.status === 'pending' ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className="btn-primary" disabled={deciding} onClick={() => onDecide(action.id, 'approve')}>
            {t('Autorizar')}
          </button>
          {offersGrants && isTabGrantable(action) && (
            <button type="button" className="btn-ghost" disabled={deciding} onClick={() => onDecide(action.id, 'approve_tab')}>
              {t('Permitir sempre nesta aba')}
            </button>
          )}
          {offersGrants && isBoardGrantable(action) && (
            <button type="button" className="btn-ghost" disabled={deciding} onClick={() => onDecide(action.id, 'approve_project')}>
              {t('Permitir sempre neste projeto')}
            </button>
          )}
          {offersGrants && isTerminalGrantable(action) && (
            <button type="button" className="btn-ghost" disabled={deciding} onClick={() => onDecide(action.id, 'approve_tab_terminal')}>
              {t('Liberar teclas e shell nesta aba')}
            </button>
          )}
          {offersGrants && (isTerminalGrantable(action) || isBoardGrantable(action)) && (
            <button type="button" className="btn-ghost" disabled={deciding} onClick={() => onDecide(action.id, 'approve_project_all')}>
              {t('Liberar tudo neste projeto')}
            </button>
          )}
          {standingKind && (
            <button type="button" className="btn-ghost" disabled={deciding} onClick={() => onDecide(action.id, 'approve_project_always')}>
              {t('Liberar sem prazo: {{kind}} neste projeto', { kind: STANDING_KIND_LABEL[standingKind] })}
            </button>
          )}
          {/* TER-1081: the server sends `command_rule` only for a command a rule could cover. */}
          {offersGrants && action.tool === 'run_command' && action.command_rule && (
            <button type="button" className="btn-ghost" disabled={deciding} onClick={() => onDecide(action.id, 'approve_command')}>
              {t('Permitir sempre este comando neste projeto')}
            </button>
          )}
          {offersGrants && action.tool === 'run_command' && action.command_rule?.prefix && (
            <button type="button" className="btn-ghost" disabled={deciding} onClick={() => onDecide(action.id, 'approve_command_prefix')}>
              {t('Permitir sempre comandos que começam com «{{prefix}}»', { prefix: action.command_rule.prefix })}
            </button>
          )}
          {offersGrants && isFolderGrantable(action) && (
            <button type="button" className="btn-ghost" disabled={deciding} onClick={() => onDecide(action.id, 'approve_folder_always')}>
              {t('Permitir sempre nesta pasta')}
            </button>
          )}
          <button type="button" className="btn-danger" disabled={deciding} onClick={() => onDecide(action.id, 'deny')}>
            {t('Recusar')}
          </button>
        </div>
      ) : stale ? (
        <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-fg-dim">
          <span>{stale}</span>
          {/* A card created since by another request: asking again would only put it on the board twice. */}
          {onRepropose && action.error_code !== 'REDONE' && (
            <button type="button" className="btn-ghost text-xs" onClick={() => onRepropose(action)}>
              {t('Propor de novo')}
            </button>
          )}
        </p>
      ) : (
        <p className="mt-1 text-xs text-fg-dim">{statusLine}</p>
      )}
      {/* TER-641: sent without a click on a precedent from memory — apart from the allowance it ran under. */}
      {autoDecision && <AutoDecisionBadge decision={autoDecision} />}
      {grant && (
        <p className="mt-1 flex items-center gap-2 text-xs text-fg-dim">
          <span>
            {grant.tool === 'terminal' ? t('Teclas e shell liberados nesta aba') : t('Permitido nesta aba')} {untilLabel(grant.expires_at)}
          </span>
          <button type="button" className="underline hover:text-fg" disabled={revoking} onClick={() => onRevoke?.(grant.id)}>
            {t('Revogar')}
          </button>
        </p>
      )}
      {projectGrant && (
        <p className="mt-1 flex items-center gap-2 text-xs text-fg-dim">
          <span>
            {projectGrant.scope === 'all' ? t('Tudo liberado neste projeto') : t('Permitido neste projeto')} {untilLabel(projectGrant.expires_at)}
          </span>
          <button type="button" className="underline hover:text-fg" disabled={revoking} onClick={() => onRevoke?.(projectGrant.id)}>
            {t('Revogar')}
          </button>
        </p>
      )}
      {standingGrant && (
        <p className="mt-1 flex items-center gap-2 text-xs text-fg-dim">
          <span>{t('{{kind}} liberado neste projeto, sem prazo', { kind: standingKindLabel(standingGrant.kind) })}</span>
          <button type="button" className="underline hover:text-fg" disabled={revoking} onClick={() => onRevoke?.(standingGrant.id)}>
            {t('Revogar')}
          </button>
        </p>
      )}
      {commandRule && (
        <p className="mt-1 flex items-center gap-2 text-xs text-fg-dim">
          <span>
            {commandRuleLabel(commandRule)}
          </span>
          <button type="button" className="underline hover:text-fg" disabled={revoking} onClick={() => onRevokeRule?.(commandRule.id)}>
            {t('Revogar')}
          </button>
        </p>
      )}
      {note && <p className="mt-1 text-xs text-fg-dim">{note}</p>}
    </li>
  );
});
