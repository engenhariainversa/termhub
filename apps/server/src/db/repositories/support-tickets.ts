import type { PrismaClient } from '../prisma.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { newId } from '../../lib/ids.js';
import type { TaskStatus } from './types.js';
import { LocalizedText } from '../../i18n/index.js';
import { readSupportRules, type Severity, type SupportRules, type TriageAction } from '../../support/rules.js';
import { isTicketDecision, ticketStatus, type TicketDecision, type TicketStatus } from '../../support/status.js';
import type { CiState, CiSummary } from './task-pull-requests.js';

/**
 * TER-1248 (spec 2026-12-09-support-portal-design.md): support tickets opened through an organization's portal,
 * and the files uploaded with them. Every read and write is filtered by the organization id it is given, so a
 * caller that resolved the organization from the person's membership can never reach another one's rows.
 */

/** The chat's kinds, plus `file`: anything else, always served as a download. */
export type SupportAttachmentKind = 'image' | 'pdf' | 'docx' | 'xlsx' | 'audio' | 'video' | 'text' | 'file';

export interface SupportAttachment {
  id: string;
  organization_id: string;
  ticket_id: string | null;
  uploaded_by: string | null;
  name: string;
  mime: string;
  kind: SupportAttachmentKind;
  bytes: number;
  created_at: string;
}

/** What the portal shows of a ticket: never the card itself, only its reference and the derived status. */
export interface SupportTicketView {
  id: string;
  organization_id: string;
  project: { id: string; name: string } | null;
  title: string;
  description: string;
  /** TER-1249 fills it; null until then. */
  severity: string | null;
  status: TicketStatus;
  /** "ACME-12", while the card exists. */
  card_ref: string | null;
  /** TER-1250: the approver's reason, once the ticket was refused (never the triage's justification). */
  refusal_reason: string | null;
  created_at: string;
  attachments: Array<Pick<SupportAttachment, 'id' | 'name' | 'kind' | 'mime' | 'bytes'>>;
}

/** TER-1250: the card's own PR as the dashboard shows it (the newest one, an open one first). */
export interface SupportTicketPull {
  repo: string;
  number: number;
  url: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  ci_state: CiState;
  ci_summary: CiSummary;
}

/**
 * TER-1250: a ticket as the organization's approvers see it on the dashboard: the portal's view plus the triage
 * (justification included), who opened it, the card's PR with its CI and the decision.
 */
export interface SupportDashboardTicket extends Omit<SupportTicketView, 'organization_id'> {
  severity_reason: string | null;
  triage_source: 'ai' | 'rules' | null;
  triage_action: TriageAction | null;
  triaged_at: string | null;
  created_by: { id: string; name: string; email: string } | null;
  pull: SupportTicketPull | null;
  decision: TicketDecision | null;
  decided_by: { id: string; name: string } | null;
  decided_at: string | null;
}

export interface SupportTicketRow {
  id: string;
  organization_id: string;
  project_id: string | null;
  task_id: string | null;
  created_by: string | null;
  title: string;
  description: string;
  severity: string | null;
  /** TER-1249: the triage (null until it ran). */
  severity_reason: string | null;
  triage_source: 'ai' | 'rules' | null;
  triage_action: TriageAction | null;
  triaged_at: string | null;
  /** TER-1250: the approver's decision. */
  decision: TicketDecision | null;
  decided_by: string | null;
  decided_at: string | null;
  refusal_reason: string | null;
  created_at: string;
}

/** TER-1249: what the triage writes on a ticket. */
export interface TicketTriage {
  severity: Severity;
  reason: string;
  source: 'ai' | 'rules';
  action: TriageAction;
}

export interface SupportProject {
  id: string;
  name: string;
  owner_id: string | null;
}

export type SupportRuleCode = 'SUPPORT_ATTACHMENT';

export class SupportRuleError extends Error {
  declare readonly localized: LocalizedText;
  constructor(
    readonly code: SupportRuleCode,
    message: string | LocalizedText,
  ) {
    const localized = message instanceof LocalizedText ? message : new LocalizedText(message);
    super(localized.toString());
    Object.defineProperty(this, 'localized', { value: localized, enumerable: false });
    this.name = 'SupportRuleError';
  }
}

type AttachmentRow = { id: string; organizationId: string; ticketId: string | null; uploadedBy: string | null; name: string; mime: string; kind: string; bytes: number; createdAt: Date };
const mapAttachment = (a: AttachmentRow): SupportAttachment => ({
  id: a.id,
  organization_id: a.organizationId,
  ticket_id: a.ticketId,
  uploaded_by: a.uploadedBy,
  name: a.name,
  mime: a.mime,
  kind: a.kind as SupportAttachmentKind,
  bytes: a.bytes,
  created_at: a.createdAt.toISOString(),
});

type TicketRow = {
  id: string;
  organizationId: string;
  projectId: string | null;
  taskId: string | null;
  createdBy: string | null;
  title: string;
  description: string;
  severity: string | null;
  severityReason: string | null;
  triageSource: string | null;
  triageAction: string | null;
  triagedAt: Date | null;
  decision: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  refusalReason: string | null;
  createdAt: Date;
};
const mapTicket = (t: TicketRow): SupportTicketRow => ({
  id: t.id,
  organization_id: t.organizationId,
  project_id: t.projectId,
  task_id: t.taskId,
  created_by: t.createdBy,
  title: t.title,
  description: t.description,
  severity: t.severity,
  severity_reason: t.severityReason,
  triage_source: t.triageSource === 'ai' || t.triageSource === 'rules' ? t.triageSource : null,
  triage_action: t.triageAction === 'auto' || t.triageAction === 'pr' || t.triageAction === 'manual' ? t.triageAction : null,
  triaged_at: t.triagedAt?.toISOString() ?? null,
  decision: isTicketDecision(t.decision) ? t.decision : null,
  decided_by: t.decidedBy,
  decided_at: t.decidedAt?.toISOString() ?? null,
  refusal_reason: t.refusalReason,
  created_at: t.createdAt.toISOString(),
});

/** What a ticket's status and the dashboard need of its card: status, reference and its own PRs (newest first). */
const CARD_INCLUDE = {
  select: {
    status: true,
    number: true,
    project: { select: { key: true } },
    pullRequests: {
      where: { mentionOnly: false },
      orderBy: { syncedAt: 'desc' as const },
      take: 5,
      select: { repo: true, number: true, url: true, state: true, draft: true, ciState: true, ciSummary: true },
    },
  },
};
type CardRow = {
  status: string;
  number: number;
  project: { key: string };
  pullRequests: Array<{ repo: string; number: number; url: string; state: string; draft: boolean; ciState: string; ciSummary: unknown }>;
} | null;

const EMPTY_CI: CiSummary = { total: 0, passed: 0, failed: 0, running: 0, failing: [] };
/** The card's PR to show: an open one first, else the newest. */
function pullOf(card: CardRow): SupportTicketPull | null {
  const rows = card?.pullRequests ?? [];
  const p = rows.find((r) => r.state === 'open') ?? rows[0];
  if (!p) return null;
  return {
    repo: p.repo,
    number: p.number,
    url: p.url,
    state: p.state === 'merged' || p.state === 'closed' ? p.state : 'open',
    draft: p.draft,
    ci_state: p.ciState as CiState,
    ci_summary: { ...EMPTY_CI, ...(p.ciSummary as Partial<CiSummary> | null) },
  };
}

function statusOf(t: { triageAction: string | null; decision: string | null; project: unknown }, card: CardRow): TicketStatus {
  return ticketStatus({
    card: card && t.project ? { status: card.status as TaskStatus } : null,
    triage_action: t.triageAction,
    decision: isTicketDecision(t.decision) ? t.decision : null,
    open_pr: !!card?.pullRequests.some((p) => p.state === 'open'),
  });
}

const cardRef = (card: CardRow): string | null => (card ? `${card.project.key}-${card.number}` : null);
const ATTACHMENTS_INCLUDE = { select: { id: true, name: true, kind: true, mime: true, bytes: true }, orderBy: { createdAt: 'asc' as const } };

const DASHBOARD_INCLUDE = {
  project: { select: { id: true, name: true } },
  task: CARD_INCLUDE,
  attachments: ATTACHMENTS_INCLUDE,
  creator: { select: { id: true, name: true, email: true } },
  decider: { select: { id: true, name: true } },
};
type DashboardRow = TicketRow & {
  project: { id: string; name: string } | null;
  task: CardRow;
  attachments: Array<{ id: string; name: string; kind: string; mime: string; bytes: number }>;
  creator: { id: string; name: string; email: string } | null;
  decider: { id: string; name: string } | null;
};
function mapDashboard(t: DashboardRow): SupportDashboardTicket {
  const row = mapTicket(t);
  return {
    id: t.id,
    project: t.project ? { id: t.project.id, name: t.project.name } : null,
    title: t.title,
    description: t.description,
    severity: t.severity,
    severity_reason: row.severity_reason,
    triage_source: row.triage_source,
    triage_action: row.triage_action,
    triaged_at: row.triaged_at,
    status: statusOf(t, t.task),
    card_ref: cardRef(t.task),
    created_by: t.creator,
    pull: pullOf(t.task),
    decision: row.decision,
    decided_by: t.decider,
    decided_at: row.decided_at,
    refusal_reason: row.decision === 'refused' ? row.refusal_reason : null,
    created_at: row.created_at,
    attachments: t.attachments.map((a) => ({ id: a.id, name: a.name, kind: a.kind as SupportAttachmentKind, mime: a.mime, bytes: a.bytes })),
  };
}

/** A project that accepts tickets: of this organization, "Recebe chamados" on, not archived. */
const acceptsTickets = (orgId: string) => ({ organizationId: orgId, supportEnabled: true, status: { not: 'archived' as const } });

export class SupportTicketsRepository {
  constructor(private db: PrismaClient) {}

  /** The organization's projects a ticket may target, by name. */
  async supportProjects(orgId: string): Promise<SupportProject[]> {
    const rows = await this.db.project.findMany({ where: acceptsTickets(orgId), select: { id: true, name: true, ownerId: true }, orderBy: { name: 'asc' } });
    return rows.map((p) => ({ id: p.id, name: p.name, owner_id: p.ownerId }));
  }

  /** One of them, or null when the project is not of this organization or does not take tickets. */
  async supportProject(orgId: string, projectId: string): Promise<SupportProject | null> {
    const p = await this.db.project.findFirst({ where: { id: projectId, ...acceptsTickets(orgId) }, select: { id: true, name: true, ownerId: true } });
    return p ? { id: p.id, name: p.name, owner_id: p.ownerId } : null;
  }

  // ---------- attachments ----------

  async createAttachment(row: { id: string; organization_id: string; uploaded_by: string; name: string; mime: string; kind: SupportAttachmentKind; bytes: number; sha256: string }): Promise<SupportAttachment> {
    const a = await this.db.supportAttachment.create({
      data: { id: row.id, organizationId: row.organization_id, uploadedBy: row.uploaded_by, name: row.name, mime: row.mime, kind: row.kind, bytes: row.bytes, sha256: row.sha256 },
    });
    return mapAttachment(a);
  }

  async findAttachment(id: string): Promise<SupportAttachment | null> {
    const a = await this.db.supportAttachment.findUnique({ where: { id } });
    return a ? mapAttachment(a) : null;
  }

  /** Bytes the organization's attachments hold, bound or not. */
  async usageBytes(orgId: string): Promise<number> {
    const r = await this.db.supportAttachment.aggregate({ where: { organizationId: orgId }, _sum: { bytes: true } });
    return r._sum.bytes ?? 0;
  }

  /** An unbound upload of this person in this organization; false when it is not one (sent, someone else's, another org's). */
  async deleteUnbound(id: string, orgId: string, userId?: string): Promise<boolean> {
    const r = await this.db.supportAttachment.deleteMany({ where: { id, organizationId: orgId, ticketId: null, ...(userId ? { uploadedBy: userId } : {}) } });
    return r.count > 0;
  }

  /** The sweep's reads (shape of `chat/attachments/sweep.ts`, the organization standing where the user is there). */
  async listStaleUnbound(olderThan: Date): Promise<Array<{ id: string; user_id: string }>> {
    const rows = await this.db.supportAttachment.findMany({ where: { ticketId: null, createdAt: { lt: olderThan } }, select: { id: true, organizationId: true }, take: 1000 });
    return rows.map((r) => ({ id: r.id, user_id: r.organizationId }));
  }

  async existingAttachmentIds(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.db.supportAttachment.findMany({ where: { id: { in: ids } }, select: { id: true } });
    return new Set(rows.map((r) => r.id));
  }

  // ---------- tickets ----------

  /**
   * Writes the ticket for a card that already exists and binds the person's unbound uploads to it, in one
   * transaction. An attachment id that is not an unbound upload of this person in this organization makes the
   * whole thing fail (SUPPORT_ATTACHMENT) and nothing is written.
   */
  async createTicket(input: { id: string; organization_id: string; project_id: string; task_id: string; created_by: string; title: string; description: string; attachment_ids: string[] }): Promise<SupportTicketRow> {
    return this.db.$transaction(async (tx) => {
      const t = await tx.supportTicket.create({
        data: { id: input.id, organizationId: input.organization_id, projectId: input.project_id, taskId: input.task_id, createdBy: input.created_by, title: input.title, description: input.description },
      });
      if (input.attachment_ids.length > 0) {
        const bound = await tx.supportAttachment.updateMany({
          where: { id: { in: input.attachment_ids }, organizationId: input.organization_id, uploadedBy: input.created_by, ticketId: null },
          data: { ticketId: t.id },
        });
        if (bound.count !== new Set(input.attachment_ids).size) throw new SupportRuleError('SUPPORT_ATTACHMENT', 'Anexo não encontrado ou já enviado');
      }
      return mapTicket(t);
    });
  }

  /** The unbound uploads among `ids` that belong to this person in this organization (checked before the card is made). */
  async unboundOf(orgId: string, userId: string, ids: string[]): Promise<SupportAttachment[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.supportAttachment.findMany({ where: { id: { in: ids }, organizationId: orgId, uploadedBy: userId, ticketId: null }, orderBy: { createdAt: 'asc' } });
    return rows.map(mapAttachment);
  }

  /** Tickets this person opened anywhere since `since` (the per-person rate limit). */
  async countByCreatorSince(userId: string, since: Date): Promise<number> {
    return this.db.supportTicket.count({ where: { createdBy: userId, createdAt: { gte: since } } });
  }

  /** The person's own tickets in this organization, newest first. */
  async listForCreator(orgId: string, userId: string, limit = 100): Promise<SupportTicketView[]> {
    const rows = await this.db.supportTicket.findMany({
      where: { organizationId: orgId, createdBy: userId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { project: { select: { id: true, name: true } }, task: CARD_INCLUDE, attachments: ATTACHMENTS_INCLUDE },
    });
    return rows.map((t) => ({
      id: t.id,
      organization_id: t.organizationId,
      project: t.project ? { id: t.project.id, name: t.project.name } : null,
      title: t.title,
      description: t.description,
      severity: t.severity,
      status: statusOf(t, t.task),
      card_ref: cardRef(t.task),
      refusal_reason: t.decision === 'refused' ? t.refusalReason : null,
      created_at: t.createdAt.toISOString(),
      attachments: t.attachments.map((a) => ({ id: a.id, name: a.name, kind: a.kind as SupportAttachmentKind, mime: a.mime, bytes: a.bytes })),
    }));
  }

  /**
   * TER-1250: every ticket of this organization, newest first, as its approvers see them on the dashboard. The
   * caller checked that the person may approve tickets in it; nothing of another organization is read.
   */
  async listForOrg(orgId: string, limit = 300): Promise<SupportDashboardTicket[]> {
    const rows = await this.db.supportTicket.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'desc' }, take: limit, include: DASHBOARD_INCLUDE });
    return rows.map(mapDashboard);
  }

  /** One ticket of this organization as the dashboard shows it (after a decision), or null. */
  async dashboardTicket(orgId: string, id: string): Promise<SupportDashboardTicket | null> {
    const row = await this.db.supportTicket.findFirst({ where: { id, organizationId: orgId }, include: DASHBOARD_INCLUDE });
    return row ? mapDashboard(row) : null;
  }

  /** A ticket of this organization, or null (another organization's id reads as missing). */
  async findInOrg(orgId: string, id: string): Promise<SupportTicketRow | null> {
    const t = await this.db.supportTicket.findFirst({ where: { id, organizationId: orgId } });
    return t ? mapTicket(t) : null;
  }

  /**
   * TER-1250: an approver approves a ticket held at the PR (`triage_action = pr`, no decision yet). False when it
   * is not one any more (another approver decided first, it was refused, or it is not held).
   */
  async approve(orgId: string, id: string, userId: string, at: Date = new Date()): Promise<boolean> {
    const r = await this.db.supportTicket.updateMany({
      where: { id, organizationId: orgId, triageAction: 'pr', decision: null },
      data: { decision: 'approved', decidedBy: userId, decidedAt: at, refusalReason: null },
    });
    return r.count > 0;
  }

  /** TER-1250: an approver refuses a ticket not refused yet (an approved one too, while its PR is not merged). */
  async refuse(orgId: string, id: string, userId: string, reason: string, at: Date = new Date()): Promise<boolean> {
    const r = await this.db.supportTicket.updateMany({
      where: { id, organizationId: orgId, OR: [{ decision: null }, { decision: 'approved' }] },
      data: { decision: 'refused', decidedBy: userId, decidedAt: at, refusalReason: reason },
    });
    return r.count > 0;
  }

  async findTicket(id: string): Promise<SupportTicketRow | null> {
    const t = await this.db.supportTicket.findUnique({ where: { id } });
    return t ? mapTicket(t) : null;
  }

  // ---------- triage (TER-1249) ----------

  /**
   * Writes the triage once: false when the ticket is gone or was already triaged (two passes racing, the sweep
   * and the hook), so only the first one tags the card.
   */
  async setTriage(id: string, triage: TicketTriage, at: Date = new Date()): Promise<boolean> {
    const r = await this.db.supportTicket.updateMany({
      where: { id, triagedAt: null },
      data: { severity: triage.severity, severityReason: triage.reason, triageSource: triage.source, triageAction: triage.action, triagedAt: at },
    });
    return r.count > 0;
  }

  /** Tickets not triaged yet, opened between `from` and `to`, whose card still exists: the retry sweep's list. */
  async listUntriaged(from: Date, to: Date, limit = 50): Promise<SupportTicketRow[]> {
    const rows = await this.db.supportTicket.findMany({
      where: { triagedAt: null, taskId: { not: null }, createdAt: { gte: from, lt: to } },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    return rows.map(mapTicket);
  }

  /** The names of a ticket's attachments, in upload order (what the triage shows the classifier). */
  async attachmentNames(ticketId: string): Promise<string[]> {
    const rows = await this.db.supportAttachment.findMany({ where: { ticketId }, select: { name: true }, orderBy: { createdAt: 'asc' } });
    return rows.map((r) => r.name);
  }

  /** The organization's triage rules (defaults when it never set them). */
  async rules(orgId: string): Promise<SupportRules> {
    const row = await this.db.organization.findUnique({ where: { id: orgId }, select: { supportRules: true } });
    return readSupportRules(row?.supportRules);
  }

  async setRules(orgId: string, rules: SupportRules): Promise<SupportRules> {
    const row = await this.db.organization.update({ where: { id: orgId }, data: { supportRules: rules }, select: { supportRules: true } });
    return readSupportRules(row.supportRules);
  }

  /** From a card back to the ticket it was opened for (TER-1249 pipeline, TER-1250 dashboard). */
  async findByTask(taskId: string): Promise<SupportTicketRow | null> {
    const t = await this.db.supportTicket.findUnique({ where: { taskId } });
    return t ? mapTicket(t) : null;
  }

  // ---------- approvers' push (TER-1306) ----------

  /**
   * Tickets that entered "Aguardando aprovação" (held at the PR, no decision, the card has an open PR of its own)
   * and were never pushed: each is claimed once (`approval_notified_at`), so both colours never queue it twice.
   * Returns the ones this call claimed.
   */
  async claimAwaitingApproval(at: Date = new Date(), limit = 50): Promise<SupportTicketRow[]> {
    const rows = await this.db.supportTicket.findMany({
      where: { ...AWAITING_APPROVAL, approvalNotifiedAt: null },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    const won: SupportTicketRow[] = [];
    for (const row of rows) {
      const r = await this.db.supportTicket.updateMany({ where: { id: row.id, approvalNotifiedAt: null }, data: { approvalNotifiedAt: at } });
      if (r.count > 0) won.push(mapTicket(row));
    }
    return won;
  }

  /** Of these tickets, the ones still awaiting approval (no decision yet, card and open PR still there). */
  async stillAwaitingApproval(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.db.supportTicket.findMany({ where: { id: { in: ids }, ...AWAITING_APPROVAL }, select: { id: true } });
    return new Set(rows.map((r) => r.id));
  }

  /** Queues one push per recipient (a recipient already queued for the ticket is skipped). */
  async queueApprovalPushes(ticketId: string, userIds: string[]): Promise<number> {
    if (userIds.length === 0) return 0;
    const r = await this.db.supportApprovalPush.createMany({ data: userIds.map((userId) => ({ id: newId(), ticketId, userId })), skipDuplicates: true });
    return r.count;
  }

  /** The queued pushes, oldest first, with what the push shows of their ticket and organization. */
  async pendingApprovalPushes(limit = 500): Promise<ApprovalPushRow[]> {
    const rows = await this.db.supportApprovalPush.findMany({
      where: { status: 'pending' },
      orderBy: { createdAt: 'asc' },
      take: limit,
      include: { ticket: { select: { organizationId: true, title: true, organization: { select: { name: true } } } } },
    });
    return rows.map((r) => ({
      id: r.id,
      ticket_id: r.ticketId,
      user_id: r.userId,
      organization_id: r.ticket.organizationId,
      organization_name: r.ticket.organization.name,
      title: r.ticket.title,
      created_at: r.createdAt.toISOString(),
    }));
  }

  /** Marks these pushes sent; returns the ids this call won (another colour may have sent some first). */
  async claimApprovalPushesSent(ids: string[], at: Date = new Date()): Promise<string[]> {
    const won: string[] = [];
    for (const id of ids) {
      const r = await this.db.supportApprovalPush.updateMany({ where: { id, status: 'pending' }, data: { status: 'sent', sentAt: at, reason: null } });
      if (r.count > 0) won.push(id);
    }
    return won;
  }

  async dropApprovalPushes(ids: string[], reason: string): Promise<void> {
    if (ids.length === 0) return;
    await this.db.supportApprovalPush.updateMany({ where: { id: { in: ids }, status: 'pending' }, data: { status: 'dropped', reason } });
  }

  /** Notes what held these pushes last (quiet hours, the hourly cap). */
  async noteApprovalPushesHeld(ids: string[], reason: string): Promise<void> {
    if (ids.length === 0) return;
    await this.db.supportApprovalPush.updateMany({ where: { id: { in: ids }, status: 'pending' }, data: { reason } });
  }

  /** When this person's approval pushes of the last stretch were sent (the hourly cap). */
  async approvalPushesSentSince(userId: string, since: Date): Promise<Date[]> {
    const rows = await this.db.supportApprovalPush.findMany({ where: { userId, status: 'sent', sentAt: { gte: since } }, select: { sentAt: true } });
    return rows.flatMap((r) => (r.sentAt ? [r.sentAt] : []));
  }

  /** Sent and dropped rows older than `before` are deleted, and pending ones too (stale by then). */
  async purgeApprovalPushes(before: Date): Promise<void> {
    await this.db.supportApprovalPush.deleteMany({ where: { createdAt: { lt: before } } });
  }
}

/** TER-1306: what `ticketStatus` reads as `awaiting_approval`, as a query. */
const AWAITING_APPROVAL = {
  triageAction: 'pr',
  decision: null,
  projectId: { not: null },
  task: { status: { not: 'done' as const }, pullRequests: { some: { state: 'open', mentionOnly: false } } },
} satisfies Prisma.SupportTicketWhereInput;

/** TER-1306: one queued push to an approver, with what it shows. */
export interface ApprovalPushRow {
  id: string;
  ticket_id: string;
  user_id: string;
  organization_id: string;
  organization_name: string;
  title: string;
  created_at: string;
}
