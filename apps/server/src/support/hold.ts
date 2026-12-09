import type { Repositories } from '../db/repositories/index.js';
import type { Severity } from './rules.js';

/**
 * TER-1249: whether a card's PR waits for its ticket's approval before termhub merges it (spec
 * 2026-12-09-support-ticket-pipeline-design.md, "Holding the merge"): the card came from a support ticket that the
 * organization's rules sent to `pr` (medium and critical by default). The merge executor asks it right before it
 * would merge or ask the owner, and only notes `merge_ticket_approval` while it holds.
 *
 * Hook for TER-1250 (dashboard and approval): the approval lifts the hold here (an approved ticket returns null),
 * and the next merge pass merges within the project's level; this stays the one place that decides it.
 */
export interface TicketMergeHold {
  ticketId: string;
  severity: Severity | null;
}

export async function ticketMergeHold(repos: Pick<Repositories, 'supportTickets'>, taskId: string): Promise<TicketMergeHold | null> {
  const ticket = await repos.supportTickets.findByTask(taskId);
  if (!ticket || ticket.triage_action !== 'pr') return null;
  return { ticketId: ticket.id, severity: (ticket.severity as Severity | null) ?? null };
}
