import { beforeEach, expect, it, vi } from 'vitest';

const { answerTabQuestion, tabQuestionEverywhere } = vi.hoisted(() => ({ answerTabQuestion: vi.fn(), tabQuestionEverywhere: vi.fn() }));
vi.mock('../../lib/api', async (orig) => ({ ...(await orig<typeof import('../../lib/api')>()), api: { answerTabQuestion, tabQuestionEverywhere } }));

import { ApiError } from '../../lib/api';
import { answerEverywhere } from './answer-everywhere';

const body = { answers: [{ selected: [1] }] };

beforeEach(() => {
  answerTabQuestion.mockReset();
  tabQuestionEverywhere.mockReset();
});

it('answers first, then promotes the precedent', async () => {
  const order: string[] = [];
  answerTabQuestion.mockImplementation(async () => (order.push('answer'), { tab_question: { id: 'q1', status: 'answered' } }));
  tabQuestionEverywhere.mockImplementation(async () => (order.push('everywhere'), { promoted: 1 }));
  const done = await answerEverywhere('q1', body);
  expect(answerTabQuestion).toHaveBeenCalledWith('q1', body);
  expect(tabQuestionEverywhere).toHaveBeenCalledWith('q1');
  expect(order).toEqual(['answer', 'everywhere']);
  expect(done).toEqual({ tab_question: { id: 'q1', status: 'answered' }, error: null, notice: { text: 'Esta resposta agora vale para todos os projetos.', tone: 'ok' } });
});

it('still promotes when the tab moved on (409 TAB_PROMPT_CHANGED), and hands the answer error back', async () => {
  const changed = new ApiError(409, 'changed', 'TAB_PROMPT_CHANGED');
  answerTabQuestion.mockRejectedValue(changed);
  tabQuestionEverywhere.mockResolvedValue({ promoted: 0 });
  const done = await answerEverywhere('q1', body);
  expect(tabQuestionEverywhere).toHaveBeenCalledWith('q1');
  expect(done.error).toBe(changed);
  expect(done.notice).toEqual({ text: 'Nenhuma regra nova para os outros projetos.', tone: 'ok' });
});

it('does not promote when the answer failed for any other reason', async () => {
  const failed = new ApiError(500, 'boom', 'HTTP_500');
  answerTabQuestion.mockRejectedValue(failed);
  const done = await answerEverywhere('q1', body);
  expect(tabQuestionEverywhere).not.toHaveBeenCalled();
  expect(done).toEqual({ tab_question: null, error: failed, notice: null });
});

it('a failed promotion after a good answer is a danger notice, the answer stands', async () => {
  answerTabQuestion.mockResolvedValue({ tab_question: { id: 'q1' } });
  tabQuestionEverywhere.mockRejectedValue(new ApiError(502, 'Bad gateway', 'HTTP_502'));
  const done = await answerEverywhere('q1', body);
  expect(done.error).toBeNull();
  expect(done.notice).toEqual({ text: 'Não foi possível fazer valer para todos os projetos.', tone: 'danger' });
});
