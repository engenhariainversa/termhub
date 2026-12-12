import type { FastifyBaseLogger } from 'fastify';
import type { Repositories } from '../db/repositories/index.js';
import type { ChoiceAnswer } from './tab-question-payload.js';
import { sameAnswer, type SuggestionItem } from './decision-text.js';
import { nudgeAiMemoryRulesForOwner } from '../memory/ai-memory-sync.js';
import { notFound } from '../lib/errors.js';

type Log = Pick<FastifyBaseLogger, 'info' | 'warn'>;

/**
 * The precedents of a card's suggestion that came from another project (TER-1318: `other_project`) and
 * that the person kept: once the card is answered, only those whose suggested answer is the one sent for
 * that question; before, all of them. A concierge suggestion item is never one (it cites no memory of its own).
 */
export function promotableItems(items: SuggestionItem[], answer: ChoiceAnswer | null): SuggestionItem[] {
  return items.filter((it) => {
    if (it.other_project !== true || it.by === 'concierge') return false;
    if (!answer) return true;
    const given = answer.answers[it.question_index];
    return given !== undefined && sameAnswer({ selected: given.selected, text: given.text }, { selected: it.selected, text: it.text });
  });
}

/**
 * "Vale para todos os projetos" on a question card (TER-1319): the decisions and notes of another project
 * that pre-selected this card now hold in every project of their organization group (scope `user`), so the
 * next project does not ask again. Always the person's click: nothing here runs on its own, and two
 * projects agreeing is never taken for consent. A `user` precedent may then back a countdown, under the
 * person's own thresholds and only with "Responder sozinho" on; the blocklist (deploys, pushes, merges,
 * deletions) and the countdown's focus rule are untouched. Only the card's owner's rows. Logs ids and counts.
 */
export async function promoteCardPrecedents(repos: Repositories, userId: string, cardId: string, log: Log): Promise<{ promoted: number }> {
  const row = await repos.tabQuestions.findByIdForUser(cardId, userId);
  if (!row || row.kind !== 'choice') throw notFound('Pergunta não encontrada');
  const answer = row.answer && 'answers' in row.answer ? (row.answer as ChoiceAnswer) : null;
  const items = promotableItems(row.suggestion?.items ?? [], answer);
  const decisionIds = [...new Set(items.flatMap((it) => (it.decision_id ? [it.decision_id] : [])))];
  const noteIds = [...new Set(items.flatMap((it) => (it.decision_id ? [] : (it.sources ?? []).filter((s) => s.startsWith('note:')).map((s) => s.slice('note:'.length)))))];
  let promoted = await repos.chatDecisions.promoteToUser(decisionIds, userId);
  let notes = 0;
  for (const id of noteIds) if (await repos.memoryItems.setNoteScope(id, userId, 'user')) notes += 1;
  promoted += notes;
  // A note now account-wide is a current rule of every project (TER-1019's ai-memory pages too).
  if (notes > 0) nudgeAiMemoryRulesForOwner(repos, userId, log);
  log.info({ tabQuestionId: row.id, decisions: decisionIds.length, notes: noteIds.length, promoted }, 'card precedents promoted to every project');
  return { promoted };
}
