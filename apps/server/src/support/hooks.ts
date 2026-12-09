import type { SupportTicketRow } from '../db/repositories/support-tickets.js';
import type { Task } from '../db/repositories/types.js';

/**
 * TER-1248: what runs after a ticket and its card are committed.
 *
 * TER-1249 plugs the triage here (`support/pipeline.ts`): `onTicketCreated` queues the classification and returns,
 * so a slow or failing triage never holds the portal's answer nor loses a ticket; errors are logged (ids only)
 * and the ticket stays untriaged until the pipeline's retry sweep takes it.
 */
export interface SupportHooks {
  onTicketCreated?(event: { ticket: SupportTicketRow; card: Task }): Promise<void>;
}

export const noSupportHooks: SupportHooks = {};
