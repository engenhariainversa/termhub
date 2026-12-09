import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../auth/audit.js';
import { scoped } from '../auth/scope.js';
import type { AttachmentStore } from '../chat/attachments/store.js';
import { registerRawBody } from './chat-attachments.js';
import { downloadHeaders, UPLOAD_BODY_LIMIT } from '../chat/attachments/upload.js';
import type { Repositories } from '../db/repositories/index.js';
import { SupportRuleError, type SupportAttachment } from '../db/repositories/support-tickets.js';
import type { User } from '../db/repositories/types.js';
import { requireFeature } from '../features/flags.js';
import { localeOf } from '../i18n/index.js';
import { HttpError, conflict, notFound } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { orgCan } from '../orgs/permissions.js';
import { orgFor } from '../orgs/scope.js';
import { ticketCardDescription } from '../support/card.js';
import { afterApproval, afterRefusal, type TicketDecisionDeps } from '../support/decision.js';
import { noSupportHooks, type SupportHooks } from '../support/hooks.js';
import { MAX_TICKET_ATTACHMENTS, storeSupportUpload } from '../support/upload.js';

export interface SupportRouteDeps {
  /** `<CHAT_FILES_DIR>/.support`, keyed by organization. */
  store: AttachmentStore;
  quotaBytes: number;
  publicUrl: string;
  /** TER-1249 plugs the triage here (support/hooks.ts). */
  hooks?: SupportHooks;
  /** TER-1250: closing a refused ticket's PR and running the merge pass after an approval. */
  decisions?: Pick<TicketDecisionDeps, 'gh' | 'mergeNow'>;
  /**
   * TER-1294: checked right before an approval is written, once the ticket may be approved. The phone passes its
   * PIN proof check (approving merges a PR); false means it already answered (a wrong PIN). The web passes none.
   */
  confirmApproval?: (request: FastifyRequest, reply: FastifyReply, ticketId: string) => Promise<boolean>;
}

/** Tickets one person may open per hour, across organizations: a portal is not a way to flood a board. */
export const TICKETS_PER_HOUR = 20;

const id64 = z.string().min(1).max(64);
const orgParam = z.object({ orgId: id64 });
const attachmentParam = z.object({ id: z.string().regex(/^[a-z0-9]{1,64}$/) });
const orgAttachmentParams = z.object({ orgId: id64, id: z.string().regex(/^[a-z0-9]{1,64}$/) });
const uploadQuery = z.object({ name: z.string().min(1).max(200) });
const orgTicketParams = z.object({ orgId: id64, id: id64 });
const refuseBody = z.object({ reason: z.string().trim().min(3).max(2000) });
const ticketBody = z.object({
  project_id: id64,
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(10000),
  attachment_ids: z.array(z.string().regex(/^[a-z0-9]{1,64}$/)).max(MAX_TICKET_ATTACHMENTS).default([]),
});

const publicAttachment = (a: SupportAttachment) => ({ id: a.id, name: a.name, kind: a.kind, mime: a.mime, bytes: a.bytes });
const attachmentNotFound = () => notFound('Anexo não encontrado');
const ticketNotFound = () => notFound('Chamado não encontrado');
const decided = (d: 'approved' | 'refused') => (d === 'approved' ? new HttpError(409, 'Este chamado já foi aprovado', 'SUPPORT_DECIDED') : new HttpError(409, 'Este chamado já foi recusado', 'SUPPORT_DECIDED'));
const targetOf = (v: { project: { id: string; name: string } | null; card_ref: string | null }) => (v.project ? { type: 'project', id: v.project.id, label: v.card_ref ?? v.project.name } : undefined);

/**
 * TER-1248: an organization's support portal (spec 2026-12-09-support-portal-design.md). Like `/orgs`, the gate is
 * the membership (`open_tickets`, every role), not the instance matrix, so a collaborator with ORG_MEMBER and no
 * grant reaches it; registered for any signed-in person. Every route resolves the organization from the path
 * through the person's membership (404 for any other) and filters every row by it. Behind `organizations`.
 */
export async function supportRoutes(app: FastifyInstance, repos: Repositories, deps: SupportRouteDeps) {
  app.addHook('preHandler', requireFeature('organizations', repos));
  const hooks = deps.hooks ?? noSupportHooks;
  const me = (request: FastifyRequest): User => request.user!;

  /** The projects of this organization that take tickets: what the form offers, nothing more. */
  app.get('/orgs/:orgId/projects', async (request) => {
    const { orgId } = orgParam.parse(request.params);
    await orgFor(repos, me(request), orgId, 'open_tickets');
    return { projects: (await repos.supportTickets.supportProjects(orgId)).map((p) => ({ id: p.id, name: p.name })) };
  });

  // The upload sits in its own child plugin: every content type is bytes there (a .json or .txt is a file, not a
  // body to parse), as in routes/chat-attachments.ts, while the ticket route keeps its JSON parser.
  await app.register(async (files) => {
    registerRawBody(files);
    files.post('/orgs/:orgId/attachments', { bodyLimit: UPLOAD_BODY_LIMIT }, async (request, reply) => {
      const { orgId } = orgParam.parse(request.params);
      const { name } = uploadQuery.parse(request.query);
      await orgFor(repos, me(request), orgId, 'open_tickets');
      const row = await storeSupportUpload({ repo: repos.supportTickets, store: deps.store, quotaBytes: deps.quotaBytes }, { orgId, userId: me(request).id, name, body: request.body });
      request.log.info({ attachmentId: row.id, orgId, kind: row.kind, bytes: row.bytes }, 'support attachment stored');
      return reply.code(201).send({ attachment: publicAttachment(row) });
    });
  });

  /** An upload not sent yet, by the person who made it. */
  app.delete('/orgs/:orgId/attachments/:id', async (request, reply) => {
    const { orgId, id } = orgAttachmentParams.parse(request.params);
    await orgFor(repos, me(request), orgId, 'open_tickets');
    if (!(await repos.supportTickets.deleteUnbound(id, orgId, me(request).id))) {
      const row = await repos.supportTickets.findAttachment(id);
      throw row && row.organization_id === orgId && row.uploaded_by === me(request).id ? conflict('Este anexo já foi enviado') : attachmentNotFound();
    }
    await deps.store.remove(orgId, id);
    return reply.code(204).send();
  });

  /** The person's own tickets in this organization, with the status read off each card. */
  app.get('/orgs/:orgId/tickets', async (request) => {
    const { orgId } = orgParam.parse(request.params);
    await orgFor(repos, me(request), orgId, 'open_tickets');
    return { tickets: await repos.supportTickets.listForCreator(orgId, me(request).id) };
  });

  /**
   * Opens a ticket: a bug card in the chosen project right away (top of its first to-do column), then the ticket
   * row with its attachments bound, in one transaction. A ticket that cannot be written takes its card back.
   */
  app.post('/orgs/:orgId/tickets', async (request, reply) => {
    const { orgId } = orgParam.parse(request.params);
    const body = ticketBody.parse(request.body);
    const user = me(request);
    const { org } = await orgFor(repos, user, orgId, 'open_tickets');
    const project = await repos.supportTickets.supportProject(orgId, body.project_id);
    if (!project) throw new HttpError(400, 'Este projeto não recebe chamados desta organização', 'SUPPORT_PROJECT');
    const attachmentIds = [...new Set(body.attachment_ids)];
    const attachments = await repos.supportTickets.unboundOf(orgId, user.id, attachmentIds);
    if (attachments.length !== attachmentIds.length) throw new HttpError(400, 'Anexo não encontrado ou já enviado', 'SUPPORT_ATTACHMENT');
    if ((await repos.supportTickets.countByCreatorSince(user.id, new Date(Date.now() - 60 * 60 * 1000))) >= TICKETS_PER_HOUR) {
      throw new HttpError(429, 'Muitos chamados em pouco tempo; tente de novo em uma hora', 'SUPPORT_RATE');
    }

    const owner = project.owner_id ? await repos.users.findById(project.owner_id) : undefined;
    const description = ticketCardDescription({
      locale: localeOf(owner?.locale),
      description: body.description,
      orgName: org.name,
      creator: { name: user.name, email: user.email },
      attachments,
      publicUrl: deps.publicUrl,
    });
    const card = await repos.tasks.create(project.id, { title: body.title, description, type: 'bug' });
    let ticket;
    try {
      ticket = await repos.supportTickets.createTicket({ id: newId(), organization_id: orgId, project_id: project.id, task_id: card.id, created_by: user.id, title: body.title, description: body.description, attachment_ids: attachmentIds });
    } catch (err) {
      await repos.tasks.delete(card.id).catch(() => undefined);
      if (err instanceof SupportRuleError) throw new HttpError(400, err.localized, err.code);
      throw err;
    }
    await audit(repos, request, 'organization.ticket_create', { target: { type: 'project', id: project.id, label: project.name }, meta: { organization_id: orgId, ticket_id: ticket.id, task_id: card.id, attachments: attachmentIds.length } });
    if (hooks.onTicketCreated) {
      try {
        await hooks.onTicketCreated({ ticket, card });
      } catch (err) {
        request.log.warn({ ticketId: ticket.id, orgId, err: err instanceof Error ? err.name : typeof err }, 'support: ticket hook failed');
      }
    }
    const [view] = (await repos.supportTickets.listForCreator(orgId, user.id, 1)).filter((t) => t.id === ticket.id);
    return reply.code(201).send({ ticket: view ?? { ...ticket, status: 'open', card_ref: card.ref, project: { id: project.id, name: project.name }, attachments: attachments.map(publicAttachment) } });
  });

  // ---------- TER-1250: the approvers' dashboard (spec 2026-12-09-support-dashboard-design.md) ----------

  /** Every ticket of the organization, with its triage, PR and CI, and who opened it: admins and approvers only. */
  app.get('/orgs/:orgId/dashboard', async (request) => {
    const { orgId } = orgParam.parse(request.params);
    await orgFor(repos, me(request), orgId, 'approve_tickets');
    return { tickets: await repos.supportTickets.listForOrg(orgId) };
  });

  /** Approves a ticket held at the PR: the hold is lifted and the merge follows the project's autonomy level. */
  app.post('/orgs/:orgId/tickets/:id/approve', async (request, reply) => {
    const { orgId, id } = orgTicketParams.parse(request.params);
    const user = me(request);
    await orgFor(repos, user, orgId, 'approve_tickets');
    const ticket = await repos.supportTickets.findInOrg(orgId, id);
    if (!ticket) throw ticketNotFound();
    if (ticket.decision) throw decided(ticket.decision);
    if (ticket.triage_action !== 'pr') throw new HttpError(409, 'Este chamado não espera aprovação', 'SUPPORT_NOT_HELD');
    const view = await repos.supportTickets.dashboardTicket(orgId, id);
    if (!view || view.status === 'resolved' || view.status === 'closed') throw new HttpError(409, 'Este chamado já foi encerrado', 'SUPPORT_CLOSED');
    if (deps.confirmApproval && !(await deps.confirmApproval(request, reply, id))) return reply;
    if (!(await repos.supportTickets.approve(orgId, id, user.id))) throw decided('approved');
    await audit(repos, request, 'organization.ticket_approve', { target: targetOf(view), meta: { organization_id: orgId, ticket_id: id, task_id: ticket.task_id, severity: ticket.severity } });
    afterApproval({ repos, log: request.log, ...deps.decisions }, ticket);
    return { ticket: await repos.supportTickets.dashboardTicket(orgId, id) };
  });

  /** Refuses a ticket with a reason: its open PRs are closed, its card untagged and moved to done. */
  app.post('/orgs/:orgId/tickets/:id/refuse', async (request) => {
    const { orgId, id } = orgTicketParams.parse(request.params);
    const { reason } = refuseBody.parse(request.body);
    const user = me(request);
    await orgFor(repos, user, orgId, 'approve_tickets');
    const ticket = await repos.supportTickets.findInOrg(orgId, id);
    if (!ticket) throw ticketNotFound();
    if (ticket.decision === 'refused') throw decided('refused');
    const view = await repos.supportTickets.dashboardTicket(orgId, id);
    // a merged PR or a done card: the work is in, refusing would close nothing
    if (!view || view.status === 'resolved' || view.status === 'closed' || view.pull?.state === 'merged') throw new HttpError(409, 'Este chamado já foi encerrado', 'SUPPORT_CLOSED');
    if (!(await repos.supportTickets.refuse(orgId, id, user.id, reason))) throw decided('refused');
    await audit(repos, request, 'organization.ticket_refuse', { target: targetOf(view), meta: { organization_id: orgId, ticket_id: id, task_id: ticket.task_id, severity: ticket.severity } });
    const outcome = await afterRefusal({ repos, log: request.log, ...deps.decisions }, ticket, { reason, approverName: user.name });
    return { ticket: await repos.supportTickets.dashboardTicket(orgId, id), pulls_not_closed: outcome.failed };
  });

  /**
   * Download. Who may: the person who uploaded it; once sent, a member of its organization who approves tickets
   * (admin, approver), and the owner of the ticket's project (the board the card is on). Anyone else gets the
   * same 404 as a missing file.
   */
  app.get('/attachments/:id', async (request, reply) => {
    const { id } = attachmentParam.parse(request.params);
    const user = me(request);
    const row = await repos.supportTickets.findAttachment(id);
    if (!row || !(await mayRead(row, user, request))) throw attachmentNotFound();
    let file: Buffer;
    try {
      file = await deps.store.read(row.organization_id, row.id);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw notFound('O arquivo deste anexo não está mais disponível');
      throw err;
    }
    return reply.headers(downloadHeaders(row)).send(file);
  });

  async function mayRead(row: SupportAttachment, user: User, request: FastifyRequest): Promise<boolean> {
    if (row.uploaded_by === user.id) return true;
    if (!row.ticket_id) return false;
    const role = await repos.organizations.membership(row.organization_id, user.id);
    if (role && orgCan(role, 'approve_tickets')) return true;
    const ticket = await repos.supportTickets.findTicket(row.ticket_id);
    if (!ticket?.project_id) return false;
    try {
      const { project } = await scoped(repos, request).project(ticket.project_id);
      return project.owner_id === user.id;
    } catch {
      return false;
    }
  }
}
