// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatTurn } from '../components/chat/ChatTurn';
import type { ChatMessage } from './types';
import { decorateReplyBlocks, markReplyCards } from './draft-blocks';
import { renderMarkdown } from './markdown';

// TER-1309: a ```reply fence in an answer becomes a "Resposta sugerida" card whose "Enviar" sends the
// text, exactly as shown, as the person's own message quoting that answer.

const REPLY = 'Pode abrir o LinkedIn e responder ao recrutador:\n"Obrigado, tenho interesse."';
const ANSWER = `Posso mandar isto à aba:\n\n\`\`\`reply\n${REPLY}\n\`\`\`\n\nOu esta:\n\n\`\`\`reply\nNão responda agora.\n\`\`\``;

function answer(text: string): ChatMessage {
  return { id: 'm1', conversation_id: 'c1', role: 'assistant', text, error_code: null, created_at: '2026-12-10T00:00:00.000Z' };
}

afterEach(cleanup);

describe('decorateReplyBlocks', () => {
  it('turns each reply fence into a card holding the exact text, shown plain', () => {
    const el = document.createElement('div');
    el.innerHTML = decorateReplyBlocks(renderMarkdown(ANSWER, { markdownOnly: true }));
    const cards = el.querySelectorAll('figure.reply-card');
    expect(cards).toHaveLength(2);
    expect(el.querySelector('pre')).toBeNull();
    expect(cards[0]?.querySelector('.draft-card__title')?.textContent).toBe('Resposta sugerida');
    expect(cards[0]?.getAttribute('data-reply-text')).toBe(REPLY);
    expect(cards[0]?.querySelector('.reply-card__text')?.textContent).toBe(REPLY);
    expect(cards[1]?.getAttribute('data-reply-text')).toBe('Não responda agora.');
    expect(el.textContent).toContain('Ou esta:');
  });

  it('keeps markup in the text inert, leaves other and empty fences alone, and is idempotent', () => {
    const el = document.createElement('div');
    el.innerHTML = decorateReplyBlocks(renderMarkdown('```reply\n<img src=x onerror=alert(1)> **bold**\n```', { markdownOnly: true }));
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('strong')).toBeNull();
    expect(el.querySelector('.reply-card__text')?.textContent).toBe('<img src=x onerror=alert(1)> **bold**');
    const other = renderMarkdown('```bash\nnpm test\n```', { markdownOnly: true });
    expect(decorateReplyBlocks(other)).toBe(other);
    expect(decorateReplyBlocks(renderMarkdown('```reply\n\n```', { markdownOnly: true }))).toContain('<pre');
    const once = decorateReplyBlocks(renderMarkdown(ANSWER, { markdownOnly: true }));
    expect(decorateReplyBlocks(once)).toBe(once);
  });
});

describe('markReplyCards', () => {
  const html = () => decorateReplyBlocks(renderMarkdown(ANSWER, { markdownOnly: true }));

  it('adds no button without a sender', () => {
    const h = html();
    expect(markReplyCards(h, () => 'ready', false)).toBe(h);
  });

  it('puts each card in the state the row says', () => {
    const el = document.createElement('div');
    el.innerHTML = markReplyCards(html(), (text) => (text === REPLY ? 'sent' : 'ready'), true);
    const buttons = el.querySelectorAll<HTMLButtonElement>('[data-reply-send]');
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.textContent).toBe('Enviada');
    expect(buttons[0]?.disabled).toBe(true);
    expect(buttons[1]?.textContent).toBe('Enviar');
    expect(buttons[1]?.disabled).toBe(false);
  });
});

describe('ChatTurn with a proposed reply', () => {
  it('sends the exact text quoting the answer, once, and shows no button without a sender', async () => {
    const onSendReply = vi.fn(() => Promise.resolve(true));
    const message = answer(ANSWER);
    const { container, rerender } = render(<ChatTurn message={message} waiting={false} failed={false} onSendReply={onSendReply} />);
    const button = container.querySelector<HTMLButtonElement>('[data-reply-send]')!;
    fireEvent.click(button);
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-reply-send]')!);
    expect(onSendReply).toHaveBeenCalledTimes(1);
    expect(onSendReply).toHaveBeenCalledWith(message, REPLY);
    await waitFor(() => expect(container.querySelector('[data-reply-send]')?.textContent).toBe('Enviar'));

    rerender(<ChatTurn message={message} waiting={false} failed={false} onSendReply={onSendReply} sentReplies={new Set([REPLY])} />);
    expect(container.querySelector('[data-reply-send]')?.textContent).toBe('Enviada');
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-reply-send]')!);
    expect(onSendReply).toHaveBeenCalledTimes(1);

    rerender(<ChatTurn message={message} waiting={false} failed={false} />);
    expect(container.querySelector('[data-reply-send]')).toBeNull();
    expect(container.querySelector('figure.reply-card')).not.toBeNull();
  });

  it('offers no button while the answer is still streaming', () => {
    const onSendReply = vi.fn(() => Promise.resolve(true));
    const { container } = render(<ChatTurn message={answer('')} streaming={ANSWER} waiting={false} failed={false} onSendReply={onSendReply} />);
    expect(container.querySelector('figure.reply-card')).not.toBeNull();
    expect(container.querySelector('[data-reply-send]')).toBeNull();
  });
});
