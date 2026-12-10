import { expect, it } from 'vitest';
import { lateMessageRefLine, messageRefLine, withMessageRef } from './message-ref.js';

it('names the message and tells the concierge how to relay it', () => {
  expect(messageRefLine('abc123', 'oi')).toContain('its ref is message:abc123');
  expect(messageRefLine('abc123', 'oi')).toContain('on_behalf_of: ["message:abc123"]');
});

it('gives a message that indexes nothing (files alone) no line, since its ref would not resolve', () => {
  expect(messageRefLine('abc123', '')).toBeNull();
  expect(withMessageRef('Anexos…', 'abc123', '', true)).toBe('Anexos…');
});

it('puts the line first, only for a typed message', () => {
  expect(withMessageRef('oi', 'abc123', 'oi', true)).toBe(`${messageRefLine('abc123', 'oi')}\n\noi`);
  expect(withMessageRef('oi', 'abc123', 'oi', false)).toBe('oi');
  expect(withMessageRef('oi', 'abc123', 'oi', undefined)).toBe('oi');
});

const clip = (over: Record<string, unknown> = {}) => ({ kind: 'audio' as const, status: 'ready' as const, extracted_text: 'pode enviar o formulário', message_id: 'abc123', ...over });

it('gives an audio message its ref once the transcript is ready, saying the transcript is the person’s words (TER-1308)', () => {
  const line = messageRefLine('abc123', '', [clip()])!;
  expect(line).toContain('sent the message below as audio; its ref is message:abc123');
  expect(line).toContain('their own spoken words');
  expect(line).toContain('on_behalf_of: ["message:abc123"]');
  expect(messageRefLine('abc123', 'e o currículo', [clip()])).toContain('typed the message below and recorded audio with it');
  expect(withMessageRef('Anexos…', 'abc123', '', true, null, { rows: [clip()] })).toBe(`${line}\n\nAnexos…`);
});

it('holds the ref back while the transcript is being made, failed, empty, or the file is a video', () => {
  for (const row of [clip({ status: 'pending', extracted_text: null }), clip({ status: 'failed', extracted_text: null }), clip({ extracted_text: ' ' }), clip({ kind: 'video' })]) {
    expect(messageRefLine('abc123', '', [row as never])).toBeNull();
  }
});

it('hands the ref of an earlier audio message when its transcript arrives late, even in a wake', () => {
  const out = withMessageRef('Transcrição…', 'wake1', 'Automático: a transcrição ficou pronta.', undefined, null, { late: [clip(), clip({ status: 'failed', extracted_text: null, message_id: 'other' })] });
  expect(out).toBe(`${lateMessageRefLine('abc123')}\n\nTranscrição…`);
  expect(lateMessageRefLine('abc123')).toContain('on_behalf_of: ["message:abc123"]');
});
