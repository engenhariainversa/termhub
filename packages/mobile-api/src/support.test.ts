import { describe, expect, it } from 'vitest';
import { supportTicketBody, supportTicketsResponse } from './support.js';

// What the server's `listForCreator` answers (apps/server/src/db/repositories/support-tickets.ts).
const fromServer = {
  id: 't1',
  organization_id: 'o1',
  project: { id: 'p1', name: 'App Acme' },
  title: 'Botão não salva',
  description: 'Nada acontece',
  severity: 'baixa',
  status: 'awaiting_approval',
  card_ref: 'ACME-7',
  refusal_reason: null,
  created_at: '2026-12-09T12:00:00.000Z',
  attachments: [{ id: 'a1', name: 'tela.png', kind: 'image', mime: 'image/png', bytes: 2048 }],
};

describe('support contract (TER-1281)', () => {
  it('reads the server ticket and leaves the triage out', () => {
    const [ticket] = supportTicketsResponse.parse({ tickets: [fromServer] }).tickets;
    expect(ticket).toMatchObject({ id: 't1', status: 'awaiting_approval', card_ref: 'ACME-7' });
    expect(ticket).not.toHaveProperty('severity');
    expect(ticket).not.toHaveProperty('severity_reason');
  });

  it('a status or kind a newer server adds does not break the app', () => {
    const [ticket] = supportTicketsResponse.parse({ tickets: [{ ...fromServer, status: 'snoozed', attachments: [{ ...fromServer.attachments[0], kind: 'model3d' }] }] }).tickets;
    expect(ticket!.status).toBe('in_progress');
    expect(ticket!.attachments[0]!.kind).toBe('file');
  });

  it('the body keeps the server limits', () => {
    expect(supportTicketBody.safeParse({ project_id: 'p1', title: ' ', description: 'x', attachment_ids: [] }).success).toBe(false);
    expect(supportTicketBody.safeParse({ project_id: 'p1', title: 't', description: 'x', attachment_ids: Array.from({ length: 11 }, (_, i) => `a${i}`) }).success).toBe(false);
    expect(supportTicketBody.parse({ project_id: 'p1', title: ' t ', description: 'x', attachment_ids: ['a1'] }).title).toBe('t');
  });
});
