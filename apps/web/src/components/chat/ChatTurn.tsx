import { i18n, tk } from '../../i18n';
import { memo, useCallback, useMemo, useState } from 'react';
import type { MouseEvent } from 'react';
import { appNavigate } from '../../lib/app-navigate';
import { copyText } from '../../lib/clipboard';
import { codeLanguage, decorateCodeBlocks } from '../../lib/code-blocks';
import { codeFileName, downloadText } from '../../lib/code-download';
import { copyDraft, decorateDraftBlocks, decorateReplyBlocks, DRAFT_SOURCE_ATTR, markReplyCards, REPLY_SEND_ATTR, REPLY_TEXT_ATTR } from '../../lib/draft-blocks';
import { openLinksInNewTab } from '../../lib/links';
import { renderMarkdown } from '../../lib/markdown';
import { filePreviewHref, linkifyMdPaths, MD_PATH_ATTR } from '../../lib/md-paths';
import { splitSettled } from '../../lib/markdown-split';
import { limitRepeatSentence, limitSentence, swapSentence, unusableSentence } from '../../lib/chat-notice';
import { isReplyable } from '../../lib/chat-reply';
import { messageTime } from '../../lib/chat-day';
import type { ChatErrorCode, ChatMessage } from '../../lib/types';
import { ChatMessageMenu, ChatMoreButton, keepsNativeMenu, type MenuPoint } from './ChatMessageMenu';
import { ChatReplyButton } from './ChatReplyButton';
import { ChatReplyQuote } from './ChatReplyQuote';
import { LinkedText } from './LinkedText';
import { MessageAttachments } from './MessageAttachments';

const COPY_FEEDBACK_MS = 2000;

/** What an answer that stopped says when nothing was said about why. */
const GENERIC_FAILURE = tk('A resposta não terminou — tente de novo.');

/**
 * One sentence per stored failure: what happened, and what to do about it. Short, because this is read
 * on a phone under an answer that stopped — and specific, because "a resposta não terminou" told a
 * person whose machine has no `claude` installed exactly nothing. An unknown code (a server newer than
 * this bundle) falls back to the generic line rather than showing a label. pt-BR keys, translated by
 * `failureLine`.
 */
const FAILURE_LINE: Record<ChatErrorCode, string> = {
  RUNNER_FAILED: GENERIC_FAILURE,
  TOKEN_FAILED: tk('O servidor não conseguiu criar a credencial do concierge. Tente de novo.'),
  CLI_MISSING: tk('Essa máquina não tem o Claude Code instalado. Instale o claude nela e mande a mensagem de novo.'),
  CLI_REJECTED: tk('O Claude Code dessa máquina recusou os parâmetros do chat. Atualize o claude nela e tente de novo.'),
  MISSING_SESSION: tk('A sessão do Claude nessa máquina não existe mais. Mande a mensagem de novo para começar uma nova.'),
  RUN_FAILED: tk('O Claude parou no meio da resposta. Mande a mensagem de novo.'),
  // Unreachable on a stored row today, and kept anyway: the agent only ever sends `killed` in answer
  // to the server's own `close`, and the connection layer swallows that ack (a locally closed channel
  // reports no exit), so nothing writes KILLED. The sentence stays because the label is the protocol's
  // and a future path may store it — but nobody should write a test that expects this on screen, since
  // it would be a test for a state the server cannot produce.
  KILLED: tk('A resposta foi interrompida antes de terminar. Mande a mensagem de novo.'),
  HOST_GONE: tk('A máquina do chat saiu do ar no meio da resposta. Ligue-a e mande a mensagem de novo.'),
  // Not a machine that went away: it is up, and this sentence must not send anyone looking for a
  // problem with it. What unblocks the chat is closing a few terminals, and nothing else.
  HOST_BUSY: tk('A máquina do chat está com terminais demais abertos e não sobrou espaço para a conversa. Feche algumas abas e mande a mensagem de novo.'),
  AGENT_TOO_OLD: tk('O agente dessa máquina ainda não sabe rodar o chat. Atualize o agente e tente de novo.'),
  // The answer's notice says more (which account, when it resets): see `failureLine`.
  USAGE_LIMIT: tk('A conta do Claude deste chat atingiu o limite de uso. Espere o limite voltar e mande a mensagem de novo.'),
  MODEL_UNAVAILABLE: tk('O Claude Code dessa máquina não reconhece o modelo escolhido para o chat. Escolha outro modelo ou atualize o claude nela.'),
  AUTH_FAILED: tk('A conta do Claude deste chat não está logada nessa máquina. Faça o login nela (claude, depois /login) e mande a mensagem de novo.'),
  // TER-1195: the CLI's `oauth_org_not_allowed` / `billing_error`. Sending again never helps.
  SUBSCRIPTION_BLOCKED: tk('A assinatura do Claude da conta deste chat foi recusada, em geral por pagamento pendente. Regularize em claude.ai/settings/billing ou troque a conta do chat e mande a mensagem de novo.'),
};

/** The sentence under a stopped answer: the limit's own, with its reset time, or the code's. */
function failureLine(message: ChatMessage, project: boolean, limitRepeat: boolean): string {
  if (message.error_code === 'USAGE_LIMIT') return limitRepeat ? limitRepeatSentence(message.notice) : limitSentence(message.notice, undefined, undefined, project);
  return i18n.t((message.error_code && FAILURE_LINE[message.error_code]) || GENERIC_FAILURE);
}

/** The two things a copy attempt can end as, in the words the block shows and the ones it announces
 * (pt-BR keys, translated by `flashCopy`). */
const COPY_OUTCOME = {
  copied: { state: 'copied', label: tk('Copiado ✓'), announced: tk('Código copiado'), name: tk('Código copiado') },
  failed: { state: 'failed', label: tk('Falhou'), announced: tk('Não foi possível copiar o código'), name: tk('Não foi possível copiar') },
} as const;

/** The same, for a "Mensagem pronta" card's copy (TER-1159). */
const DRAFT_COPY_OUTCOME = {
  copied: { state: 'copied', label: tk('Copiado ✓'), announced: tk('Mensagem copiada'), name: tk('Mensagem copiada') },
  failed: { state: 'failed', label: tk('Falhou'), announced: tk('Não foi possível copiar a mensagem'), name: tk('Não foi possível copiar') },
} as const;

type CopyOutcome = { state: string; label: string; announced: string; name: string };

/**
 * The one delegated handler for every copy button a message's decorated HTML may contain — there is
 * no React node per block, since the blocks come from an HTML string. `event.target` is whatever the
 * click actually landed on inside the button (its label span, most likely), so this walks up to the
 * element `decorateCodeBlocks` marked with `data-copy`.
 *
 * A missing `navigator.clipboard` (an insecure context, a WebView, an older browser) or a `writeText`
 * that rejects (Firefox without the permission, a document that is not focused) falls back to
 * `execCommand('copy')` (`copyText`); only when that fails too does the button say "Falhou". Copying
 * the block is the whole point of the button — a tap that silently does nothing, again and again, is
 * the one outcome it must never have.
 */
export function handleCopyClick(event: MouseEvent<HTMLDivElement>): void {
  const target = event.target as HTMLElement;
  const button = target.closest('[data-copy]') as HTMLElement | null;
  if (!button) return;

  const pre = button.closest('figure')?.querySelector('pre');
  // `<code>`'s `textContent` for a fenced block always carries the fence's own trailing newline (see
  // markdown.test.ts) — that is a serialiser artefact, not part of what the user typed, so it is
  // trimmed before anything reaches the clipboard.
  const text = (pre?.textContent ?? '').replace(/\n$/, '');

  void copyText(text).then((ok) => flashCopy(button, ok ? COPY_OUTCOME.copied : COPY_OUTCOME.failed, tk('Copiar código')));
}

/**
 * The delegated handler for a "Mensagem pronta" card's "Copiar" (TER-1159): the draft goes to the
 * clipboard as HTML (Teams and Slack keep its lists, bold and links when it is pasted) and as plain
 * text in Slack's typed Markdown (`copyDraft`). Returns whether the click was on that button.
 */
export function handleDraftCopyClick(event: MouseEvent<HTMLDivElement>): boolean {
  const button = (event.target as HTMLElement).closest('[data-draft-copy]') as HTMLElement | null;
  if (!button) return false;
  const source = button.closest(`[${DRAFT_SOURCE_ATTR}]`)?.getAttribute(DRAFT_SOURCE_ATTR) ?? '';
  void copyDraft(source).then((ok) => flashCopy(button, ok ? DRAFT_COPY_OUTCOME.copied : DRAFT_COPY_OUTCOME.failed, tk('Copiar mensagem')));
  return true;
}

/** Transient, DOM-only feedback on the button that was clicked — there is no React state to hold it,
 * since the button is not a React node. The outcome also goes into the block's own live region, which
 * `decorateCodeBlocks` mounted with the block. Reverts on its own after `COPY_FEEDBACK_MS`. */
function flashCopy(button: HTMLElement, outcome: CopyOutcome, restingName: string): void {
  const live = button.closest('figure')?.querySelector('[data-copy-live]') ?? null;
  if (live) live.textContent = i18n.t(outcome.announced);

  const label = button.querySelector('[data-copy-label]');
  if (label) label.textContent = i18n.t(outcome.label);
  button.setAttribute('aria-label', i18n.t(outcome.name));
  // The state keeps the button on screen on a desktop (it otherwise shows only on hover, index.css)
  // while it says how the copy went.
  button.setAttribute('data-copy-state', outcome.state);
  // A second click inside the window restarts it instead of letting the first one's revert cut it short.
  window.clearTimeout(copyTimers.get(button));
  copyTimers.set(
    button,
    window.setTimeout(() => {
      copyTimers.delete(button);
      if (live) live.textContent = '';
      if (label) label.textContent = i18n.t('Copiar');
      button.setAttribute('aria-label', i18n.t(restingName));
      button.removeAttribute('data-copy-state');
    }, COPY_FEEDBACK_MS),
  );
}

/** The pending revert of each button that is showing an outcome. */
const copyTimers = new WeakMap<HTMLElement, number>();

/** Markdown to sanitised HTML, with the copy buttons on any fence and preview links on Markdown paths
 *  (spec 2026-10-04 file preview): the one path both halves go through, and the tab conversation's
 *  (TER-1003) too. */
export function toHtml(markdown: string, projectId: string | null): string {
  if (!markdown) return '';
  const rendered = renderMarkdown(markdown, { markdownOnly: true });
  // No fence in this piece, nothing to decorate: every delta of a prose-only reply would otherwise pay
  // for a full DOMParser round trip that cannot change anything. `linkifyMdPaths` skips the same way.
  // A ```draft fence becomes a "Mensagem pronta" card first (TER-1159), so only real code gets a code header.
  const drafted0 = /language-draft/i.test(rendered) ? decorateDraftBlocks(rendered) : rendered;
  // A ```reply fence becomes a "Resposta sugerida" card (TER-1309); its button is `markReplyCards`'.
  const drafted = /language-reply/i.test(drafted0) ? decorateReplyBlocks(drafted0) : drafted0;
  const decorated = drafted.includes('<pre') ? decorateCodeBlocks(drafted) : drafted;
  // A URL in the answer (a Markdown link or a bare one `marked` autolinked) opens in a new tab (TER-1089).
  return linkifyMdPaths(openLinksInNewTab(decorated), (path) => filePreviewHref(projectId, path));
}

/**
 * The delegated handler for a block's "Baixar" (TER-1084): saves the fenced code as a file named after
 * its first line and the time, with the language's extension (`codeFileName`). Unlike the copy, the
 * fence's own trailing newline is kept: it is the block's last line break, and a text file ends with one.
 * Returns whether the click was on a download button.
 */
export function handleDownloadClick(event: MouseEvent<HTMLDivElement>): boolean {
  const button = (event.target as HTMLElement).closest('[data-download]');
  if (!button) return false;
  const code = button.closest('figure')?.querySelector('pre > code');
  if (!code) return true;
  const content = code.textContent ?? '';
  downloadText(codeFileName(content, codeLanguage(code.getAttribute('class'))), content);
  return true;
}

/** A click in rendered Markdown: a Markdown path opens its preview in the app (a double click pins it; a
 *  modified click keeps the browser's own), a fence's buttons copy or download it. */
export function handleMarkdownClick(event: MouseEvent<HTMLDivElement>): void {
  const link = (event.target as HTMLElement).closest(`a[${MD_PATH_ATTR}]`);
  if (link instanceof HTMLAnchorElement && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    const href = link.getAttribute('href') ?? '';
    appNavigate(event.detail >= 2 ? `${href}&pin=1` : href);
    return;
  }
  if (handleDownloadClick(event)) return;
  if (handleDraftCopyClick(event)) return;
  handleCopyClick(event);
}

export interface ChatTurnProps {
  message: ChatMessage;
  /** What has streamed for this row so far, if anything (`fold.get(id).text` in `ChatPanel`). */
  streaming?: string;
  /** The tool calls seen for this row while it is being written (`fold.get(id).tools` in `ChatPanel`). */
  tools?: readonly { tool: string }[];
  /** The page decided this empty row is the answer being written right now: say "pensando…". */
  waiting: boolean;
  /** The page decided nothing will ever fill this row: say so instead of waiting for ever. */
  failed: boolean;
  /** Show the message a quote points at; answers whether it was found (`ChatPanel` owns the thread). */
  onOpenReply?: (id: string) => boolean;
  /** "Responder" on this row (TER-447); absent, the button is not offered. */
  onReply?: (message: ChatMessage) => void;
  /** The row a quote just scrolled to: a ring for a moment. */
  highlighted?: boolean;
  /** The conversation's project: a Markdown path opens as a file tab there; null = the account chat. */
  projectId?: string | null;
  /** The answer before this one stopped on the same usage limit: the line is said in short (TER-1144). */
  limitRepeat?: boolean;
  /** "Enviar" on a proposed reply of this answer (TER-1309): sends the text as the person's message, a
   *  reply to this row; resolves to whether it was sent. Absent, the cards show no button. */
  onSendReply?: (message: ChatMessage, text: string) => Promise<boolean>;
  /** The texts already sent as replies to this row: their cards say "Enviada". */
  sentReplies?: ReadonlySet<string>;
}

/**
 * One turn of the conversation. The user's words go in a bubble on the right and are never parsed
 * as Markdown — what they typed is what they see. The concierge's answer is left-aligned prose with
 * no bubble, rendered through `renderMarkdown`, which is the only sanitising path in `apps/web` and
 * the only reason `dangerouslySetInnerHTML` is allowed here.
 *
 * Purely presentational: `waiting` and `failed` are decisions `ChatPage` owns (they were each paid
 * for with a production bug) and must never be re-derived here.
 *
 * Memoised, and the parsing memoised inside it: a streamed answer re-renders the whole thread on
 * every delta, and parsing plus sanitising one message costs about 1 ms — a 50-message thread was
 * paying ~51 ms per delta, on the same main thread the answer is being written on.
 */
export const ChatTurn = memo(function ChatTurn({ message, streaming, tools, waiting, failed, onOpenReply, onReply, highlighted = false, projectId = null, limitRepeat = false, onSendReply, sentReplies }: ChatTurnProps) {
  const body = message.role === 'user' ? '' : message.text || streaming || (waiting ? i18n.t('pensando…') : '');
  /**
   * While the answer streams (nothing stored yet), the body is split at its last finished block: the
   * settled prefix is parsed once and kept by its text, and only the tail is parsed again on each
   * delta — parsing the whole answer per delta was O(n²) over a long reply. Once the text is stored the
   * whole body is the settled half, parsed once; it is the same Markdown, so the swap does not reflow.
   */
  const live = message.role === 'assistant' && !message.text && Boolean(streaming);
  const { settled, tail } = useMemo(() => (live ? splitSettled(body) : { settled: body, tail: '' }), [body, live]);
  const parsedSettled = useMemo(() => toHtml(settled, projectId), [settled, projectId]);
  const tailHtml = useMemo(() => toHtml(tail, projectId), [tail, projectId]);
  // Proposed replies (TER-1309): only a stored answer offers its cards' "Enviar" (a streaming one may
  // still change the text), each in the state this row's replies say.
  const [sendingReply, setSendingReply] = useState<string | null>(null);
  const canSendReply = Boolean(onSendReply) && message.role === 'assistant' && message.text.length > 0;
  const settledHtml = useMemo(
    () => markReplyCards(parsedSettled, (text) => (sentReplies?.has(text) ? 'sent' : sendingReply === text ? 'sending' : 'ready'), canSendReply),
    [parsedSettled, sentReplies, sendingReply, canSendReply],
  );
  const onBodyClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const button = (event.target as HTMLElement).closest(`[${REPLY_SEND_ATTR}]`);
      if (!button) return handleMarkdownClick(event);
      const text = button.closest(`[${REPLY_TEXT_ATTR}]`)?.getAttribute(REPLY_TEXT_ATTR);
      if (!text || !onSendReply || button.hasAttribute('disabled') || sendingReply !== null || sentReplies?.has(text)) return;
      setSendingReply(text);
      void onSendReply(message, text).finally(() => setSendingReply(null));
    },
    [message, onSendReply, sendingReply, sentReplies],
  );

  const replyable = Boolean(onReply) && isReplyable(message);
  const reply = replyable ? <ChatReplyButton onClick={() => onReply?.(message)} /> : null;
  // The row's menu (TER-1090): a right click or "⋯". Text selected in the row keeps the browser's own
  // menu, to copy just that. A row with nothing in it yet (an answer being written) has no menu.
  const [menuAt, setMenuAt] = useState<MenuPoint | null>(null);
  const closeMenu = useCallback(() => setMenuAt(null), []);
  const hasMenu = message.text.length > 0 || (message.attachments?.length ?? 0) > 0;
  const onContextMenu = (e: MouseEvent<HTMLLIElement>) => {
    if (!hasMenu || keepsNativeMenu()) return;
    e.preventDefault();
    setMenuAt({ x: e.clientX, y: e.clientY });
  };
  const more = hasMenu ? <ChatMoreButton onOpen={setMenuAt} /> : null;
  const menu = menuAt ? <ChatMessageMenu message={message} onReply={replyable ? () => onReply?.(message) : undefined} at={menuAt} onClose={closeMenu} /> : null;
  // The ring is always there, transparent until a quote scrolls here: showing it must not move the row.
  const ring = highlighted ? 'ring-2 ring-accent/60' : 'ring-2 ring-transparent';
  // When it was written (TER-1267), on the reader's clock: small and dim, under the words.
  const time = messageTime(message.created_at);

  if (message.role === 'user') {
    const attachments = message.attachments ?? [];
    return (
      <li data-message-id={message.id} onContextMenu={onContextMenu} className="chat-enter group flex items-center justify-end gap-1">
        {more}
        {reply}
        {/* `overflow-wrap: anywhere` so a pasted path or URL wraps instead of widening the column:
            `break-words` (`break-word`) wraps too, but keeps the token's min-content width, which is
            what made the whole thread scroll sideways (TER-402). A message may be attachments alone
            (spec §3): then there is no text line at all. */}
        <div className={`max-w-[85%] [overflow-wrap:anywhere] rounded-2xl bg-accent/10 px-4 py-2.5 text-sm leading-relaxed text-fg transition-shadow ${ring}`}>
          {message.reply_to && <ChatReplyQuote reply={message.reply_to} onOpen={onOpenReply} />}
          {message.text && (
            <div className="whitespace-pre-wrap">
              <LinkedText text={message.text} />
            </div>
          )}
          {attachments.length > 0 && <MessageAttachments attachments={attachments} />}
          {time && (
            <time dateTime={message.created_at} className="mt-0.5 block text-right text-[10px] leading-none text-fg-dim">
              {time}
            </time>
          )}
        </div>
        {menu}
      </li>
    );
  }

  return (
    <li data-message-id={message.id} onContextMenu={onContextMenu} className={`chat-enter group rounded-2xl text-fg transition-shadow ${ring}`}>
      {/* The one place in the chat that renders HTML, and only ever `renderMarkdown`'s output: this
       * text comes from an agent that reads real terminal screens, so `markdownOnly` keeps this to
       * the elements Markdown itself produces — nothing here can make the browser fetch a URL.
       *
       * The two classes are on this container, not on `.prose-termhub` (the notes editor shares that
       * class), and they fix the same finding from both ends: a `ol` with `overflow-y-auto` computes
       * `overflow-x` to `auto`, so anything wider than the column makes the whole conversation — the
       * reader's own bubbles included — scroll sideways on a phone. `break-words` wraps an unbroken
       * path quoted off a terminal; `overflow-x-auto` contains what cannot wrap, since a six-column
       * GFM table's min-content width does not shrink, and gives that scroll to the answer instead of
       * to the thread. `pre` keeps its own horizontal scroll either way. */}
      {message.notice?.kind === 'account_swap' && <p className="mb-1 text-xs text-fg-dim">{swapSentence(message.notice)}</p>}
      {message.notice?.kind === 'account_unusable' && <p className="mb-1 text-xs text-fg-dim">{unusableSentence(message.notice)}</p>}
      {body && (
        <div
          // `min-h-10` reserves one line (a paragraph and its margins) under "pensando…", so the first
          // delta does not change the row's height.
          className="prose-termhub min-h-10 overflow-x-auto break-words"
          // The one delegated handler for every copy button this row's HTML may contain (there can be
          // several, one per fence) — a per-block React handler is impossible anyway, since the blocks
          // come from an HTML string, not from JSX.
          onClick={onBodyClick}
        >
          {settledHtml && <div dangerouslySetInnerHTML={{ __html: settledHtml }} />}
          {tailHtml && <div dangerouslySetInnerHTML={{ __html: tailHtml }} />}
        </div>
      )}
      {/* A file the assistant published from a machine (TER-1086): the same previews and downloads as the person's own. */}
      {(message.attachments ?? []).length > 0 && <MessageAttachments attachments={message.attachments!} />}
      {(tools ?? []).length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {(tools ?? []).map((a, i) => (
            <span key={i} className="rounded border border-line px-1.5 py-0.5 font-mono text-[10px] text-fg-dim">
              {a.tool}
            </span>
          ))}
        </div>
      )}
      {(reply || more || (time && !waiting)) && (
        <div className="mt-1 flex items-center gap-1">
          {time && !waiting && (
            <time dateTime={message.created_at} className="mr-1 text-[10px] text-fg-dim">
              {time}
            </time>
          )}
          {reply}
          {more}
        </div>
      )}
      {failed && (
        <p className="mt-1 text-xs text-danger">
          {failureLine(message, projectId !== null, limitRepeat)}
          {/* TER-1144: where a project chat's accounts are set, said once with the full line */}
          {message.error_code === 'USAGE_LIMIT' && projectId !== null && !limitRepeat && (
            <>
              {' '}
              <a href={`/projects/${projectId}/settings`} className="text-accent underline" onClick={(e) => { e.preventDefault(); appNavigate(`/projects/${projectId}/settings`); }}>
                {i18n.t('Contas do projeto')}
              </a>
            </>
          )}
        </p>
      )}
      {menu}
    </li>
  );
});
