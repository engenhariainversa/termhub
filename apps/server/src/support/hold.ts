import type { Repositories } from '../db/repositories/index.js';
import type { Severity } from './rules.js';

/**
 * TER-1249: whether a card's PR waits for its ticket's approval before termhub merges it (spec
 * 2026-12-09-support-ticket-pipeline-design.md, "Holding the merge"): the card came from a support ticket that the
 * organization's rules sent to `pr` (medium and critical by default). The merge executor asks it right before it
 * would merge or ask the owner, and only notes `merge_ticket_approval` while it holds.
 *
 * TER-1250 (spec 2026-12-09-support-dashboard-design.md): an approver's approval lifts the hold, and the next merge
 * pass merges within the project's level. A refused ticket is held for good, whatever its triage said: its PR was
 * closed and its card untagged, and a PR reopened by hand is not termhub's to merge.
 */
export interface TicketMergeHold {
  ticketId: string;
  severity: Severity | null;
}

export async function ticketMergeHold(repos: Pick<Repositories, 'supportTickets'>, taskId: string): Promise<TicketMergeHold | null> {
  const ticket = await repos.supportTickets.findByTask(taskId);
  if (!ticket) return null;
  const held = ticket.decision === 'refused' || (ticket.triage_action === 'pr' && ticket.decision !== 'approved');
  return held ? { ticketId: ticket.id, severity: (ticket.severity as Severity | null) ?? null } : null;
}
