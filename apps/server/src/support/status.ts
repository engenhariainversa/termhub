import type { TaskStatus } from '../db/repositories/types.js';

/**
 * TER-1248: a ticket's status as the portal and the dashboard show it. Never stored: read off the card the ticket
 * became, its PR and the approver's decision (TER-1250, spec 2026-12-09-support-dashboard-design.md).
 */
export const TICKET_STATUSES = ['open', 'in_progress', 'awaiting_approval', 'refused', 'resolved', 'closed'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

/** TER-1250: an approver's decision on a ticket. */
export type TicketDecision = 'approved' | 'refused';
export const isTicketDecision = (v: unknown): v is TicketDecision => v === 'approved' || v === 'refused';

export interface TicketStatusInput {
  /** The card the ticket became; null once it (or its project) was deleted. */
  card: { status: TaskStatus } | null;
  /** TER-1249: what the organization's rules did with it; `pr` holds the merge until approved. */
  triage_action?: string | null;
  decision?: TicketDecision | null;
  /** Whether the card has an open PR of its own (not one that only cites it). */
  open_pr?: boolean;
}

export function ticketStatus(i: TicketStatusInput): TicketStatus {
  if (!i.card) return 'closed'; // the card (or its project) was deleted
  if (i.decision === 'refused') return 'refused';
  if (i.card.status === 'done') return 'resolved';
  // the PR is there and termhub holds it for an approver (support/hold.ts)
  if (i.triage_action === 'pr' && i.decision !== 'approved' && i.open_pr) return 'awaiting_approval';
  // an open PR is work under way, whatever column the card sits in
  return i.card.status === 'doing' || i.open_pr ? 'in_progress' : 'open';
}
