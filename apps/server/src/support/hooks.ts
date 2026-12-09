import type { SupportTicketRow } from '../db/repositories/support-tickets.js';
import type { Task } from '../db/repositories/types.js';

/**
 * TER-1248: what runs after a ticket and its card are committed. Empty today.
 *
 * Hook for TER-1249 (triage and pipeline): `onTicketCreated` is where the severity is classified (and written to
 * `support_tickets.severity`), and the card is tagged for automatic work or held at its PR, with the
 * organization's AI accounts and GitHub. It runs after the response is decided, so a slow or failing triage never
 * loses a ticket: errors are logged (ids only) and the ticket stays as it was.
 */
export interface SupportHooks {
  onTicketCreated?(event: { ticket: SupportTicketRow; card: Task }): Promise<void>;
}

export const noSupportHooks: SupportHooks = {};
