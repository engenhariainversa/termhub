import type { FastifyBaseLogger } from 'fastify';
import type { Repositories } from '../db/repositories/index.js';
import { STATE_TEXT_MAX } from '../monitor/state.js';
import { failureLabel } from './service.js';
import { FORMAT_CHARS_RE } from './tab-question-payload.js';
import { publishTabQuestions } from './tab-questions.js';

// Claude Code's dimmed next-prompt suggestion no longer opens a card in the chat (TER-1222): the concierge
// already sums up what the tabs are doing. What stays here is the Codex reply card (opt-in), a `suggestion`
// row too; the resume card of a tab whose agent exited lives in `agent-exited.ts`.

/** How many bottom lines of the pane a Codex reply card's live check reads (its input box sits there). */
export const SUGGESTION_CAPTURE_LINES = 15;

type Log = Pick<FastifyBaseLogger, 'info' | 'warn'>;

/** What a context drops: every C0 control but the newline, DEL, C1, and the bidi / format controls. */
const CONTEXT_DROP = new RegExp(`[\\x00-\\x09\\x0b-\\x1f\\x7f-\\x9f]|${FORMAT_CHARS_RE.source}`, 'g');

/** A message as a reply card shows it: newlines kept (CRLF read as one), a tab read as a space, every other
 *  control and bidi/format character removed, runs of more than two blank lines collapsed to two. */
function cleanMessage(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(CONTEXT_DROP, '')
    .replace(/\n(?:[ ]*\n){3,}/g, '\n\n\n')
    .trim();
}

/**
 * The last `max` UTF-16 units of `text` (never half a pair). A longer text is cut at the first
 * paragraph boundary inside that tail, or at a line break when it has none; with neither, the cut
 * is marked with a leading "…" that fits in `max`.
 */
export function tailOf(text: string, max: number): string {
  if (text.length <= max) return text;
  const from = (budget: number): string => {
    let start = text.length - budget;
    const code = text.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff) start += 1; // a low surrogate: its pair stays out
    return text.slice(start);
  };
  const tail = from(max);
  for (const boundary of [/\n[ ]*\n/, /\n/]) {
    const match = boundary.exec(tail);
    if (match) {
      const rest = tail.slice(match.index + match[0].length).trim();
      if (rest !== '') return rest;
    }
  }
  return `…${from(max - 1).trimStart()}`;
}

/** A reply card only opens on a question: the message's last paragraph ends with a question mark (ASCII or fullwidth). */
const endsWithQuestion = (context: string): boolean => /[?？]$/.test(context.split(/\n\s*\n/).pop()!.trim());

/**
 * A Codex `Stop` whose message ends in a question (Codex has no dimmed suggestion to read): a
 * `suggestion` row with an empty text and the cleaned message's tail as its context opens in the owner's
 * latest active conversation, so the person can answer from the chat. Called after `noteHookEvent`
 * (a Stop closes the open cards); the paired `notify` does not close it. Only for an owner who opted in
 * (`chatCodexReplies`, off by default). Never throws; logs ids and counts only.
 */
export async function openCodexReply(repos: Repositories, log: Log, tabId: string, message: string | null): Promise<void> {
  try {
    // `message` is the whole final message: the question sits at its end, so a long one is read by its
    // last paragraph and kept by its tail (at most STATE_TEXT_MAX), never by its start.
    const clean = message === null ? '' : cleanMessage(message);
    if (clean === '' || !endsWithQuestion(clean)) return;
    const context = tailOf(clean, STATE_TEXT_MAX);
    const tab = await repos.tabs.findById(tabId);
    if (!tab || tab.kind !== 'terminal' || !tab.tmux_session || tab.state !== 'waiting_input') return;
    const owner = (await repos.projects.findById(tab.project_id))?.owner_id;
    const conversation = owner ? await repos.chat.findLatestActiveForProject(tab.project_id, owner) : undefined;
    if (!conversation) return;
    // Opt-in: the prose reply card only opens for an owner who turned "Responder perguntas do Codex pelo chat" on.
    if (!(await repos.users.chatCodexReplies(owner!))) return;
    const { question, closed } = await repos.tabQuestions.open({ tab_id: tab.id, project_id: tab.project_id, conversation_id: conversation.id, kind: 'suggestion', payload: { text: '', context, agent: 'codex' }, tool_use_id: null, agent_id: null });
    await publishTabQuestions(repos, 'tab_question_closed', closed);
    if (question) {
      await publishTabQuestions(repos, 'tab_question', [question]);
      log.info({ tabId: tab.id, tabQuestionId: question.id, kind: 'suggestion', agent: 'codex', contextChars: context.length }, 'codex reply card opened');
    }
  } catch (err) {
    log.warn({ tabId, code: failureLabel(err) }, 'codex reply card failed');
  }
}
