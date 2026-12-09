import { describe, expect, it } from 'vitest';
import { ticketCardDescription } from './card.js';
import { ticketStatus } from './status.js';
import { classify, OTHER_FILE_LIMIT } from './upload.js';

describe('ticketStatus', () => {
  it('reads the status off the card, closed once the card is gone', () => {
    expect(ticketStatus({ status: 'backlog' })).toBe('open');
    expect(ticketStatus({ status: 'todo' })).toBe('open');
    expect(ticketStatus({ status: 'doing' })).toBe('in_progress');
    expect(ticketStatus({ status: 'done' })).toBe('resolved');
    expect(ticketStatus(null)).toBe('closed');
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
