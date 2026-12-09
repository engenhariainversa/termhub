import { describe, expect, it } from 'vitest';
import { ticketCardDescription } from './card.js';
import { ticketMergeHold } from './hold.js';
import { ticketStatus } from './status.js';
import { classify, OTHER_FILE_LIMIT } from './upload.js';

describe('ticketStatus', () => {
  it('reads the status off the card, closed once the card is gone', () => {
    expect(ticketStatus({ card: { status: 'backlog' } })).toBe('open');
    expect(ticketStatus({ card: { status: 'todo' } })).toBe('open');
    expect(ticketStatus({ card: { status: 'doing' } })).toBe('in_progress');
    expect(ticketStatus({ card: { status: 'done' } })).toBe('resolved');
    expect(ticketStatus({ card: null })).toBe('closed');
  });
  it('TER-1250: a held ticket with an open PR awaits approval; approving lets it go on; a refusal wins', () => {
    const doing = { status: 'doing' as const };
    expect(ticketStatus({ card: doing, triage_action: 'pr', open_pr: true })).toBe('awaiting_approval');
    expect(ticketStatus({ card: doing, triage_action: 'pr', open_pr: false })).toBe('in_progress');
    expect(ticketStatus({ card: doing, triage_action: 'auto', open_pr: true })).toBe('in_progress');
    expect(ticketStatus({ card: doing, triage_action: 'pr', open_pr: true, decision: 'approved' })).toBe('in_progress');
    expect(ticketStatus({ card: { status: 'todo' }, triage_action: 'pr', open_pr: true, decision: 'approved' })).toBe('in_progress');
    expect(ticketStatus({ card: { status: 'done' }, triage_action: 'pr', decision: 'refused' })).toBe('refused');
    expect(ticketStatus({ card: null, decision: 'refused' })).toBe('closed');
  });
});

describe('ticketMergeHold', () => {
  const reposWith = (ticket: object | null) => ({ supportTickets: { findByTask: async () => ticket } }) as unknown as Parameters<typeof ticketMergeHold>[0];
  it('holds a pr ticket until approved, holds a refused one for good, never holds the rest', async () => {
    expect(await ticketMergeHold(reposWith({ id: 't', triage_action: 'pr', severity: 'medium', decision: null }), 'c')).toEqual({ ticketId: 't', severity: 'medium' });
    expect(await ticketMergeHold(reposWith({ id: 't', triage_action: 'pr', severity: 'medium', decision: 'approved' }), 'c')).toBeNull();
    expect(await ticketMergeHold(reposWith({ id: 't', triage_action: 'auto', severity: 'low', decision: 'refused' }), 'c')).toEqual({ ticketId: 't', severity: 'low' });
    expect(await ticketMergeHold(reposWith({ id: 't', triage_action: 'auto', severity: 'low', decision: null }), 'c')).toBeNull();
    expect(await ticketMergeHold(reposWith(null), 'c')).toBeNull();
  });
});

describe('classify', () => {
  it('uses the chat sniffer, and takes anything else as a plain file', () => {
    expect(classify(Buffer.from('%PDF-1.4 x'), 'a.pdf')).toMatchObject({ kind: 'pdf' });
    expect(classify(Buffer.from([0, 1, 2]), 'dump.bin')).toEqual({ kind: 'file', mime: 'application/octet-stream', limit: OTHER_FILE_LIMIT });
    // A legacy .doc (OLE) is refused by the chat, but the portal keeps it as a file.
    expect(classify(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]), 'old.doc').kind).toBe('file');
  });
});

describe('ticketCardDescription', () => {
  const base = { locale: 'pt-BR' as const, description: 'Quebrou', orgName: 'Acme', creator: { name: 'Bia', email: 'bia@acme.com' }, publicUrl: 'https://app.test/' };
  it('says who opened it and lists the attachments with their links', () => {
    const d = ticketCardDescription({ ...base, attachments: [{ id: 'a1', name: 'tela [1].png', kind: 'image', bytes: 3 * 1024 * 1024 }] });
    expect(d).toContain('Quebrou');
    expect(d).toContain('Chamado de suporte aberto por Bia (bia@acme.com) no portal da organização Acme.');
    expect(d).toContain('- [tela _1_.png](https://app.test/api/support/attachments/a1) (image, 3.0 MB)');
  });
  it('leaves the attachment list out when there is none', () => {
    expect(ticketCardDescription({ ...base, attachments: [] })).not.toContain('Anexos');
  });
});
