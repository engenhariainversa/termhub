// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TabSuggestionCard } from './TabSuggestionCard';
import type { TabSuggestion } from '../../lib/types';

afterEach(() => cleanup());

const open = (over: Partial<TabSuggestion> = {}): TabSuggestion => ({ id: 's1', tab_id: 't1', tab_name: 'api', kind: 'suggestion', payload: { text: '', agent: 'codex' }, status: 'open', answer: null, error_code: null, created_at: '', answered_at: null, closed_at: null, ...over });
/** A resume card (TER-643): the tab's agent exited; the card holds the line that resumes it. */
const resume = (over: Partial<TabSuggestion> = {}): TabSuggestion => open({ payload: { text: 'codex --no-alt-screen resume --last', agent: 'codex', exited: true, last_at: null }, ...over });

it('a Codex reply card: "«api» terminou — o Codex perguntou:", answer field; Enviar sends it trimmed, Dispensar dismisses', () => {
  const onSend = vi.fn();
  const onDismiss = vi.fn();
  render(<TabSuggestionCard suggestion={open()} busy={false} onSend={onSend} onDismiss={onDismiss} />);
  expect(screen.getByText('«api» terminou — o Codex perguntou:')).toBeInTheDocument();
  expect(screen.getByText('Responda aqui ou na aba.')).toBeInTheDocument();
  const field = screen.getByPlaceholderText('Sua resposta');
  expect(field).toHaveValue('');
  fireEvent.change(field, { target: { value: '  sim, pode seguir ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
  expect(onSend).toHaveBeenCalledWith('sim, pode seguir');
  fireEvent.click(screen.getByRole('button', { name: 'Dispensar' }));
  expect(onDismiss).toHaveBeenCalled();
});

it('Enviar is disabled while sending or with an empty field', () => {
  const { rerender } = render(<TabSuggestionCard suggestion={open()} busy={true} onSend={vi.fn()} onDismiss={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'Enviar' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Dispensar' })).toBeDisabled();
  rerender(<TabSuggestionCard suggestion={open()} busy={false} onSend={vi.fn()} onDismiss={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'Enviar' })).toBeDisabled();
  fireEvent.change(screen.getByPlaceholderText('Sua resposta'), { target: { value: '   ' } });
  expect(screen.getByRole('button', { name: 'Enviar' })).toBeDisabled();
});

it('a card with no tab name says "Uma aba terminou — o Codex perguntou:"', () => {
  render(<TabSuggestionCard suggestion={open({ tab_name: null })} busy={false} onSend={vi.fn()} onDismiss={vi.fn()} />);
  expect(screen.getByText('Uma aba terminou — o Codex perguntou:')).toBeInTheDocument();
});

it('an open card shows its hint; a closed card does not', () => {
  const { rerender } = render(<TabSuggestionCard suggestion={open()} busy={false} onSend={vi.fn()} onDismiss={vi.fn()} />);
  expect(screen.getByText('Responda aqui ou na aba.')).toBeInTheDocument();
  rerender(<TabSuggestionCard suggestion={open({ id: 's2', status: 'dismissed' })} busy={false} onSend={vi.fn()} onDismiss={vi.fn()} />);
  expect(screen.queryByText('Responda aqui ou na aba.')).not.toBeInTheDocument();
});

it.each([
  [open({ status: 'answered', answer: { text: 'sim, pode seguir' } }), 'sim, pode seguir', 'Enviada'],
  [resume({ status: 'dismissed' }), 'codex --no-alt-screen resume --last', 'Dispensada'],
  [resume({ status: 'answered_in_tab' }), 'codex --no-alt-screen resume --last', 'Respondida na aba'],
  [resume({ status: 'expired' }), 'codex --no-alt-screen resume --last', 'Expirada'],
  [open({ status: 'failed', error_code: 'MACHINE_OFFLINE', answer: { text: 'sim' } }), 'sim', 'Falhou — a máquina está offline'],
])('a closed card is read-only and says how it ended (%#)', (s, text, label) => {
  render(<TabSuggestionCard suggestion={s} busy={false} onSend={vi.fn()} onDismiss={vi.fn()} />);
  expect(screen.getByText(text)).toBeInTheDocument();
  expect(screen.getByText(label)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Enviar' })).toBeNull();
  expect(screen.queryByPlaceholderText('Sua resposta')).toBeNull();
  expect(screen.queryByLabelText('Comando para retomar (edite ou dispense)')).toBeNull();
});

it('shows the error it is given', () => {
  render(<TabSuggestionCard suggestion={open()} busy={false} error="A sugestão mudou na aba" onSend={vi.fn()} onDismiss={vi.fn()} />);
  expect(screen.getByText('A sugestão mudou na aba')).toBeInTheDocument();
});

const CONTEXT = `Criei o arquivo notes.txt.\n\n${'Detalhe. '.repeat(10).trim()}\n\nQuer que eu faça o commit?`;

it('shows the message it answers: the last paragraph, the whole message on demand (spec 2026-09-26 §6.4)', () => {
  render(<TabSuggestionCard suggestion={open({ payload: { text: '', context: CONTEXT, agent: 'codex' } })} busy={false} onSend={vi.fn()} onDismiss={vi.fn()} />);
  expect(screen.getByText('Quer que eu faça o commit?')).toBeInTheDocument();
  expect(screen.queryByText(/Criei o arquivo/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Ver mensagem inteira' }));
  expect(screen.getByText(/Criei o arquivo notes\.txt\./)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Recolher' }));
  expect(screen.queryByText(/Criei o arquivo/)).toBeNull();
});

it('a one-paragraph message has nothing to expand; no message, no quote', () => {
  const { rerender, container } = render(<TabSuggestionCard suggestion={open({ payload: { text: '', context: 'Quer que eu faça o commit?', agent: 'codex' } })} busy={false} onSend={vi.fn()} onDismiss={vi.fn()} />);
  expect(screen.getByText('Quer que eu faça o commit?')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Ver mensagem inteira' })).toBeNull();
  rerender(<TabSuggestionCard suggestion={open({ payload: { text: '', context: null, agent: 'codex' } })} busy={false} onSend={vi.fn()} onDismiss={vi.fn()} />);
  expect(container.querySelector('blockquote')).toBeNull();
});

it('a closed card keeps the message, collapsed, under its old title', () => {
  render(<TabSuggestionCard suggestion={open({ status: 'answered', answer: { text: 'C, pode seguir' }, payload: { text: '', context: CONTEXT, agent: 'codex' } })} busy={false} onSend={vi.fn()} onDismiss={vi.fn()} />);
  expect(screen.getByText('«api» perguntou; você respondeu:')).toBeInTheDocument();
  expect(screen.getByText('Quer que eu faça o commit?')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Ver mensagem inteira' })).toBeInTheDocument();
});

it('a Codex reply card asks for an answer: empty input, Enviar disabled while blank, then sends it', () => {
  const onSend = vi.fn();
  const codex = open({ payload: { text: '', context: 'Fiz o merge.\n\nQuer que eu faça o deploy?', agent: 'codex' } });
  render(<TabSuggestionCard suggestion={codex} busy={false} onSend={onSend} onDismiss={vi.fn()} />);
  expect(screen.getByText('«api» terminou — o Codex perguntou:')).toBeInTheDocument();
  expect(screen.getByText('Responda aqui ou na aba.')).toBeInTheDocument();
  expect(screen.getByText('Quer que eu faça o deploy?')).toBeInTheDocument();
  const field = screen.getByPlaceholderText('Sua resposta');
  expect(field).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Enviar' })).toBeDisabled();
  fireEvent.change(field, { target: { value: ' sim ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
  expect(onSend).toHaveBeenCalledWith('sim');
});

it('a closed Codex reply card says the tab asked and the person answered', () => {
  render(<TabSuggestionCard suggestion={open({ status: 'answered', answer: { text: 'sim' }, payload: { text: '', agent: 'codex' } })} busy={false} onSend={vi.fn()} onDismiss={vi.fn()} />);
  expect(screen.getByText('«api» perguntou; você respondeu:')).toBeInTheDocument();
  expect(screen.getByText('sim')).toBeInTheDocument();
});

it('a resume card (TER-643): the agent exited, the line is editable and Enviar types it as edited', () => {
  const onSend = vi.fn();
  render(<TabSuggestionCard suggestion={resume()} busy={false} onSend={onSend} onDismiss={vi.fn()} />);
  expect(screen.getByText('«api» parou: o agente encerrou sem terminar o turno.')).toBeInTheDocument();
  const field = screen.getByLabelText('Comando para retomar (edite ou dispense)');
  expect(field).toHaveValue('codex --no-alt-screen resume --last');
  expect(screen.getByText('Envie o comando para retomar a sessão na aba, ou dispense.')).toBeInTheDocument();
  expect(screen.queryByPlaceholderText('Sua resposta')).toBeNull();
  fireEvent.change(field, { target: { value: ' codex resume --last ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
  expect(onSend).toHaveBeenCalledWith('codex resume --last');
});
