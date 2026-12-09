// The support portal (TER-1281): `support/orgs/:orgId/{projects,tickets,attachments}`, as `routes/support.ts`
// answers them. A member reaches only their organizations (404 for any other, and everywhere while the
// `organizations` flag is off); uploads are unbound until a ticket takes them.
import { SUPPORT_MAX_ATTACHMENTS, supportApproveActionId, supportRefuseBody, supportTicketBody } from '../../contract';
import { checkDecisionProof } from './chat';
import type { MockContext, MockRouter } from '../router';
import { isUploadBody } from '../router';
import { verifyAuth, WireError, type MockState } from '../state';

const KINDS: Record<string, 'image' | 'video' | 'audio' | 'pdf'> = { 'image/': 'image', 'video/': 'video', 'audio/': 'audio', 'application/pdf': 'pdf' };
const kindOf = (mime: string): 'image' | 'video' | 'audio' | 'pdf' | 'file' => Object.entries(KINDS).find(([p]) => mime.startsWith(p))?.[1] ?? 'file';

export function registerSupportRoutes(router: MockRouter, state: MockState): void {
  /** The organization of the path, once the device and the membership check out; `auth` is the verified call. */
  const memberAuth = (ctx: MockContext, htm: string) => {
    const auth = verifyAuth(state, { headers: ctx.headers, htm, htu: ctx.htu, now: ctx.now() });
    const orgId = ctx.params.orgId ?? '';
    if (!state.features.organizations || !state.organizations.some((o) => o.id === orgId)) throw new WireError(404, 'NOT_FOUND', 'Organização não encontrada');
    return { orgId, device: auth.device };
  };
  const member = (ctx: MockContext, htm: string): string => memberAuth(ctx, htm).orgId;
  const mine = (orgId: string) => state.support.tickets.filter((t) => t.organization_id === orgId);
  const view = ({ organization_id: _org, severity: _s, severity_reason: _r, triage_source: _src, triage_action: _a, created_by: _c, pull: _p, decision: _d, decided_by: _db, decided_at: _da, ...t }: MockState['support']['tickets'][number]) => t;
  /** TER-1294: the dashboard's view of a ticket, with the defaults of an untriaged one. */
  const dashboardView = ({ organization_id: _org, ...t }: MockState['support']['tickets'][number]) => ({
    severity: null,
    severity_reason: null,
    triage_source: null,
    triage_action: null,
    created_by: { id: 'u1', name: 'Pedro', email: 'pedro@example.com' },
    pull: null,
    decision: null,
    decided_by: null,
    decided_at: null,
    ...t,
  });
  const approverAuth = (ctx: MockContext, htm: string) => {
    const auth = memberAuth(ctx, htm);
    const role = state.organizations.find((o) => o.id === auth.orgId)?.role;
    if (role !== 'admin' && role !== 'approver') throw new WireError(403, 'FORBIDDEN', 'Sem permissão nesta organização');
    return auth;
  };
  const approver = (ctx: MockContext, htm: string): string => approverAuth(ctx, htm).orgId;
  const ticketOf = (orgId: string, id: string | undefined) => {
    const ticket = state.support.tickets.find((t) => t.id === id && t.organization_id === orgId);
    if (!ticket) throw new WireError(404, 'NOT_FOUND', 'Chamado não encontrado');
    return ticket;
  };

  router.route('GET', '/api/m/v1/support/orgs/:orgId/projects', (ctx) => {
    const orgId = member(ctx, 'GET');
    return { status: 200, body: { projects: state.support.projects[orgId] ?? [] } };
  });

  router.route('GET', '/api/m/v1/support/orgs/:orgId/dashboard', (ctx) => {
    const orgId = approver(ctx, 'GET');
    return { status: 200, body: { tickets: mine(orgId).map(dashboardView) } };
  });

  router.route('POST', '/api/m/v1/support/orgs/:orgId/tickets/:id/approve', (ctx) => {
    const { orgId, device } = approverAuth(ctx, 'POST');
    const ticket = ticketOf(orgId, ctx.params.id);
    if (ticket.decision) throw new WireError(409, 'SUPPORT_DECIDED', 'Este chamado já foi decidido');
    if (ticket.triage_action !== 'pr') throw new WireError(409, 'SUPPORT_NOT_HELD', 'Este chamado não espera aprovação');
    const body = (ctx.body ?? {}) as { challenge?: string; pin_proof?: string };
    if (!body.challenge || !body.pin_proof) throw new WireError(401, 'PIN_REQUIRED', 'Confirme com o PIN para aprovar o chamado.');
    checkDecisionProof(state, device, supportApproveActionId(ticket.id), 'support_approve', { challenge: body.challenge, pin_proof: body.pin_proof }, ctx.now());
    device.pinFailures = 0;
    Object.assign(ticket, { decision: 'approved', decided_by: { id: 'u1', name: 'Pedro' }, decided_at: new Date(ctx.now()).toISOString(), status: ticket.status === 'awaiting_approval' ? 'in_progress' : ticket.status });
    return { status: 200, body: { ticket: dashboardView(ticket) } };
  });

  router.route('POST', '/api/m/v1/support/orgs/:orgId/tickets/:id/refuse', (ctx) => {
    const orgId = approver(ctx, 'POST');
    const ticket = ticketOf(orgId, ctx.params.id);
    const parsed = supportRefuseBody.safeParse(ctx.body);
    if (!parsed.success) throw new WireError(400, 'VALIDATION', 'Pedido inválido.');
    if (ticket.decision === 'refused') throw new WireError(409, 'SUPPORT_DECIDED', 'Este chamado já foi recusado');
    Object.assign(ticket, { decision: 'refused', decided_by: { id: 'u1', name: 'Pedro' }, decided_at: new Date(ctx.now()).toISOString(), status: 'refused', refusal_reason: parsed.data.reason });
    return { status: 200, body: { ticket: dashboardView(ticket), pulls_not_closed: ticket.pull?.state === 'open' ? [{ repo: ticket.pull.repo, number: ticket.pull.number, url: ticket.pull.url }] : [] } };
  });

  router.route('GET', '/api/m/v1/support/orgs/:orgId/tickets', (ctx) => {
    const orgId = member(ctx, 'GET');
    return { status: 200, body: { tickets: mine(orgId).map(view) } };
  });

  router.route('POST', '/api/m/v1/support/orgs/:orgId/attachments', (ctx) => {
    const orgId = member(ctx, 'POST');
    if (!isUploadBody(ctx.body)) throw new WireError(400, 'VALIDATION', 'Envie o arquivo como corpo binário');
    const id = `sa${state.support.nextId++}`;
    const attachment = { id, name: ctx.query.name ?? 'arquivo', kind: kindOf(ctx.body.upload.mime), mime: ctx.body.upload.mime, bytes: 1024 };
    state.support.attachments.set(id, { ...attachment, organization_id: orgId, sent: false });
    return { status: 201, body: { attachment } };
  });

  router.route('DELETE', '/api/m/v1/support/orgs/:orgId/attachments/:id', (ctx) => {
    const orgId = member(ctx, 'DELETE');
    const row = state.support.attachments.get(ctx.params.id ?? '');
    if (!row || row.organization_id !== orgId) throw new WireError(404, 'NOT_FOUND', 'Anexo não encontrado');
    if (row.sent) throw new WireError(409, 'CONFLICT', 'Este anexo já foi enviado');
    state.support.attachments.delete(row.id);
    return { status: 204, body: {} };
  });

  router.route('POST', '/api/m/v1/support/orgs/:orgId/tickets', (ctx) => {
    const orgId = member(ctx, 'POST');
    const parsed = supportTicketBody.safeParse(ctx.body);
    if (!parsed.success || parsed.data.attachment_ids.length > SUPPORT_MAX_ATTACHMENTS) throw new WireError(400, 'VALIDATION', 'Pedido inválido.');
    const body = parsed.data;
    const project = (state.support.projects[orgId] ?? []).find((p) => p.id === body.project_id);
    if (!project) throw new WireError(400, 'SUPPORT_PROJECT', 'Este projeto não recebe chamados desta organização');
    const files = body.attachment_ids.map((id) => state.support.attachments.get(id));
    if (files.some((f) => !f || f.organization_id !== orgId || f.sent)) throw new WireError(400, 'SUPPORT_ATTACHMENT', 'Anexo não encontrado ou já enviado');
    for (const f of files) f!.sent = true;
    const n = state.support.nextId++;
    const ticket = {
      id: `st${n}`,
      organization_id: orgId,
      project,
      title: body.title,
      description: body.description,
      status: 'open' as const,
      card_ref: `SUP-${n}`,
      refusal_reason: null,
      created_at: new Date(ctx.now()).toISOString(),
      attachments: files.map((f) => ({ id: f!.id, name: f!.name, kind: f!.kind, mime: f!.mime, bytes: f!.bytes })),
    };
    state.support.tickets.unshift(ticket);
    return { status: 201, body: { ticket: view(ticket) } };
  });
}
