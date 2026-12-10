import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { chatMarkdownIt, chatMarkdownRules } from './chat-links';
import { markdownStyle } from './markdown-style';
import { ReplySenderContext, type ReplySender } from './reply-card';

// The real renderer: test/ui-setup.js swaps the package for a plain `Text`.
jest.mock('react-native-markdown-display', () => jest.requireActual('react-native-markdown-display'));
const Markdown = jest.requireActual('react-native-markdown-display').default as typeof import('react-native-markdown-display').default;

const REPLY = 'Pode abrir o LinkedIn e responder ao recrutador:\n"Obrigado, tenho interesse."';
const ANSWER = `Posso mandar isto à aba:\n\n\`\`\`reply\n${REPLY}\n\`\`\`\n`;

const show = (text: string, sender: ReplySender | null) =>
  render(
    <ReplySenderContext.Provider value={sender}>
      <Markdown style={markdownStyle('dark')} rules={chatMarkdownRules} markdownit={chatMarkdownIt}>
        {text}
      </Markdown>
    </ReplySenderContext.Provider>,
  );

// TER-1309: a ```reply fence is a "Resposta sugerida" card whose Enviar sends the exact text as the person's message.
describe('ReplyCard', () => {
  it('shows the text plain under "Resposta sugerida" and sends it on a tap, once', async () => {
    let finish: (ok: boolean) => void = () => undefined;
    const send = jest.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    await show(ANSWER, { send, sent: new Set() });
    expect(screen.getByText('Resposta sugerida')).toBeTruthy();
    expect(screen.getByText(REPLY)).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Enviar como minha mensagem' });
    await act(async () => {
      fireEvent.press(button);
    });
    expect(send).toHaveBeenCalledWith(REPLY);
    // While it is on its way, the button says so and does not send again.
    expect(screen.getByText('Enviando…')).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Enviando…' }));
    });
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => finish(true));
    expect(screen.getByText('Enviar')).toBeTruthy();
  });

  it('says "Enviada" once a message with that text answers the row', async () => {
    const send = jest.fn(() => Promise.resolve(true));
    await show(ANSWER, { send, sent: new Set([REPLY]) });
    const button = screen.getByRole('button', { name: 'Enviada' });
    await act(async () => {
      fireEvent.press(button);
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('has no button where nothing sends it', async () => {
    await show(ANSWER, null);
    expect(screen.getByText(REPLY)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
