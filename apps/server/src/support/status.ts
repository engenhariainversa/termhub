import type { TaskStatus } from '../db/repositories/types.js';

/**
 * TER-1248: a ticket's status as the portal shows it. Never stored: read off the card the ticket became.
 *
 * Hook for TER-1250 (dashboard and approval): `awaiting_approval` and `refused` are added here, from the
 * card's PR and the ticket's approval columns, so the portal and the dashboard keep reading one function.
 */
export const TICKET_STATUSES = ['open', 'in_progress', 'resolved', 'closed'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export function ticketStatus(card: { status: TaskStatus } | null): TicketStatus {
  if (!card) return 'closed'; // the card (or its project) was deleted
  switch (card.status) {
    case 'done':
      return 'resolved';
    case 'doing':
      return 'in_progress';
    default:
      return 'open';
  }
}
