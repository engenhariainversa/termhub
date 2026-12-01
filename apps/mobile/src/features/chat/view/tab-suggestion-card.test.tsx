import { fireEvent, render, screen } from '@testing-library/react-native';
import type { TabSuggestion } from '../model/types';
import { TabSuggestionCard } from './tab-suggestion-card';

const BASE: TabSuggestion = { id: 's1', tab_id: 't1', tab_name: 'api', kind: 'suggestion', payload: { text: '' }, status: 'open', answer: null, error_code: null, created_at: '', answered_at: null, closed_at: null };
const RESUME: TabSuggestion = { ...BASE, payload: { text: 'claude --resume abc', exited: true } };
const CODEX: TabSuggestion = { ...BASE, payload: { text: '', context: 'Fiz o merge.\n\nQuer que eu faça o deploy?', agent: 'codex' } };

describe('TabSuggestionCard', () => {
  it('a resume card keeps its command editable under its label, and sends the edited line', async () => {
    const onSend = jest.fn();
    await render(<TabSuggestionCard suggestion={RESUME} busy={false} onSend={onSend} onDismiss={jest.fn()} />);
    expect(screen.getByText('«api» parou: o agente encerrou sem terminar o turno.')).toBeTruthy();
    expect(screen.getByText('Envie o comando para retomar a sessão na aba, ou dispense.')).toBeTruthy();
    expect(screen.getByText('Comando para retomar (edite ou dispense)')).toBeTruthy();
    const field = screen.getByLabelText('Comando para retomar (edite ou dispense)');
    expect(field.props.value).toBe('claude --resume abc');
    await fireEvent.changeText(field, 'claude --resume abc --verbose');
    await fireEvent.press(screen.getByRole('button', { name: 'Enviar' }));
    expect(onSend).toHaveBeenCalledWith('s1', 'claude --resume abc --verbose');
  });
  it('a Codex reply card asks for an answer: empty input, Enviar disabled while blank, then sends it', async () => {
    const onSend = jest.fn();
    await render(<TabSuggestionCard suggestion={CODEX} busy={false} onSend={onSend} onDismiss={jest.fn()} />);
    expect(screen.getByText('«api» terminou — o Codex perguntou:')).toBeTruthy();
    expect(screen.getByText('Responda aqui ou na aba.')).toBeTruthy();
    expect(screen.getByText('Quer que eu faça o deploy?')).toBeTruthy();
    const field = screen.getByPlaceholderText('Sua resposta');
    expect(field.props.value).toBe('');
    expect(screen.getByRole('button', { name: 'Enviar' }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.changeText(field, ' sim ');
    await fireEvent.press(screen.getByRole('button', { name: 'Enviar' }));
    expect(onSend).toHaveBeenCalledWith('s1', 'sim');
  });
});
