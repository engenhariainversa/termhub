import { z } from 'zod';

/**
 * The support portal of an organization (TER-1248 on the web, TER-1281 in the app): the server's
 * `routes/support.ts`, mounted at `/support` of the mobile API too. The gate is the membership of the
 * organization in the path, not the instance matrix, so a collaborator with no grant reaches it. Behind the
 * `organizations` flag: every route answers 404 while it is off.
 *
 * The approvers' dashboard (TER-1250 on the web, TER-1294 in the app) reads the same organization routes and
 * shares the status and the attachment below.
 */

/** Attachments one ticket may carry (the server's `MAX_TICKET_ATTACHMENTS`). */
export const SUPPORT_MAX_ATTACHMENTS = 10;

/**
 * A ticket's status, read off the card it became (server `support/status.ts`): never stored. A status a newer
 * server adds reads as `in_progress`, so an installed app never fails on it.
 */
export const SUPPORT_TICKET_STATUSES = ['open', 'in_progress', 'awaiting_approval', 'refused', 'resolved', 'closed'] as const;
export type SupportTicketStatus = (typeof SUPPORT_TICKET_STATUSES)[number];
export const supportTicketStatus = z.enum(SUPPORT_TICKET_STATUSES).catch('in_progress');

/** What an upload was classified as; a kind a newer server adds reads as `file` (a download only). */
export const SUPPORT_ATTACHMENT_KINDS = ['image', 'pdf', 'docx', 'xlsx', 'audio', 'video', 'text', 'file'] as const;
export const supportAttachment = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(SUPPORT_ATTACHMENT_KINDS).catch('file'),
  mime: z.string(),
  bytes: z.number().int().nonnegative(),
});
export type TSupportAttachment = z.infer<typeof supportAttachment>;

/** `POST support/orgs/:orgId/attachments?name=` (raw body) → 201. */
export const supportAttachmentResponse = z.object({ attachment: supportAttachment });

/** `GET support/orgs/:orgId/projects`: the organization's projects that take tickets, id and name only. */
export const supportProjectsResponse = z.object({ projects: z.array(z.object({ id: z.string(), name: z.string() })) });
export type TSupportProjectsResponse = z.infer<typeof supportProjectsResponse>;

/**
 * One of the person's own tickets, as the portal shows it. The triage's justification is never part of it: the
 * classifier reads the ticket's text, which the person wrote, so it is for approvers only (TER-1250).
 */
export const supportTicket = z.object({
  id: z.string(),
  project: z.object({ id: z.string(), name: z.string() }).nullable(),
  title: z.string(),
  description: z.string(),
  status: supportTicketStatus,
  /** "ACME-12" while the card exists. */
  card_ref: z.string().nullable(),
  /** The approver's reason, once refused. */
  refusal_reason: z.string().nullable().default(null),
  created_at: z.string(),
  attachments: z.array(supportAttachment).default([]),
});
export type TSupportTicket = z.infer<typeof supportTicket>;

/** `GET support/orgs/:orgId/tickets`: the person's own tickets in that organization, newest first. */
export const supportTicketsResponse = z.object({ tickets: z.array(supportTicket) });
export type TSupportTicketsResponse = z.infer<typeof supportTicketsResponse>;

/** `POST support/orgs/:orgId/tickets`: the same limits as the server's `ticketBody`. */
export const supportTicketBody = z.object({
  project_id: z.string().min(1).max(64),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(10000),
  attachment_ids: z.array(z.string().min(1).max(64)).max(SUPPORT_MAX_ATTACHMENTS),
});
export type TSupportTicketBody = z.infer<typeof supportTicketBody>;

/** `POST support/orgs/:orgId/tickets` → 201. */
export const supportTicketResponse = z.object({ ticket: supportTicket });

// ---------- TER-1294: the approvers' dashboard (web TER-1250, spec 2026-12-09-support-dashboard-design.md) ----------

/** The triage's severity; one a newer server adds reads as null (shown as "Sem triagem"). */
export const SUPPORT_SEVERITIES = ['low', 'medium', 'critical'] as const;
export type SupportSeverity = (typeof SUPPORT_SEVERITIES)[number];

/** The card's own PR (an open one first, else the newest), with its CI. */
export const supportPull = z.object({
  repo: z.string(),
  number: z.number().int(),
  url: z.string(),
  state: z.enum(['open', 'closed', 'merged']).catch('open'),
  draft: z.boolean().default(false),
  ci_state: z.enum(['none', 'running', 'passed', 'failed']).catch('none'),
  ci_summary: z.object({ total: z.number().int(), passed: z.number().int() }).passthrough(),
});
export type TSupportPull = z.infer<typeof supportPull>;

/**
 * A ticket as its organization's admins and approvers see it: the portal's view plus the triage (justification
 * included: approvers only), who opened it, the PR with its CI and the decision.
 */
export const supportDashboardTicket = supportTicket.extend({
  severity: z.enum(SUPPORT_SEVERITIES).nullable().catch(null),
  severity_reason: z.string().nullable(),
  triage_source: z.enum(['ai', 'rules']).nullable().catch(null),
  /** `pr` holds the merge until an approver approves; `auto` merges within the project's level; `manual` waits on a person. */
  triage_action: z.enum(['auto', 'pr', 'manual']).nullable().catch(null),
  created_by: z.object({ id: z.string(), name: z.string(), email: z.string() }).nullable(),
  pull: supportPull.nullable(),
  decision: z.enum(['approved', 'refused']).nullable(),
  decided_by: z.object({ id: z.string(), name: z.string() }).nullable(),
  decided_at: z.string().nullable(),
});
export type TSupportDashboardTicket = z.infer<typeof supportDashboardTicket>;

/** `GET support/orgs/:orgId/dashboard` (`approve_tickets`: admins and approvers). */
export const supportDashboardResponse = z.object({ tickets: z.array(supportDashboardTicket) });

/**
 * Approving merges the ticket's PR (within the project's autonomy level): on the phone it needs a fresh PIN proof
 * over a decision challenge for this action id, signed `support_approve`; without one the answer is 401
 * PIN_REQUIRED. Refusing needs none.
 */
export const supportApproveActionId = (ticketId: string) => `support-approve:${ticketId}`;

/** `POST support/orgs/:orgId/tickets/:id/approve` on the phone. */
export const supportApproveBody = z.object({ challenge: z.string().min(1).max(200), pin_proof: z.string().min(1).max(500) });
export const supportApproveResponse = z.object({ ticket: supportDashboardTicket });

/** `POST support/orgs/:orgId/tickets/:id/refuse`: the reason the collaborator reads in the portal. */
export const supportRefuseBody = z.object({ reason: z.string().trim().min(3).max(2000) });
/** `pulls_not_closed`: PRs termhub could not close on GitHub (the approver closes them there). */
export const supportRefuseResponse = z.object({
  ticket: supportDashboardTicket,
  pulls_not_closed: z.array(z.object({ repo: z.string(), number: z.number().int() }).passthrough()).default([]),
});
