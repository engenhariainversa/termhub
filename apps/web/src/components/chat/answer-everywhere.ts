import { i18n } from '../../i18n';
import { api, ApiError } from '../../lib/api';
import type { TabQuestion, TabQuestionAnswer } from '../../lib/types';

/** How a "Vale para todos os projetos" went, as the card shows it (TER-1319). */
export interface CardNotice {
  text: string;
  tone: 'ok' | 'danger';
}

/**
 * "Vale para todos os projetos" (TER-1319): the same answer "Responder" sends, then the other project's
 * precedent that pre-selected the card is promoted to the owner profile. The promotion also runs when the
 * answer comes back 409 `TAB_PROMPT_CHANGED`: the server records that click as a decision all the same.
 * Never throws: `error` is the answer's own failure (the host words it as it does for "Responder"),
 * `notice` how the promotion went (`null` when it was not attempted).
 */
export async function answerEverywhere(id: string, body: TabQuestionAnswer): Promise<{ tab_question: TabQuestion | null; error: unknown; notice: CardNotice | null }> {
  let tabQuestion: TabQuestion | null = null;
  let error: unknown = null;
  try {
    tabQuestion = (await api.answerTabQuestion(id, body)).tab_question;
  } catch (e) {
    error = e;
    if (!(e instanceof ApiError && e.code === 'TAB_PROMPT_CHANGED')) return { tab_question: null, error, notice: null };
  }
  let notice: CardNotice;
  try {
    const { promoted } = await api.tabQuestionEverywhere(id);
    notice = promoted > 0 ? { text: i18n.t('Esta resposta agora vale para todos os projetos.'), tone: 'ok' } : { text: i18n.t('Nenhuma regra nova para os outros projetos.'), tone: 'ok' };
  } catch (e) {
    notice = { text: e instanceof ApiError && e.code && !e.code.startsWith('HTTP_') ? e.message : i18n.t('Não foi possível fazer valer para todos os projetos.'), tone: 'danger' };
  }
  return { tab_question: tabQuestion, error, notice };
}
