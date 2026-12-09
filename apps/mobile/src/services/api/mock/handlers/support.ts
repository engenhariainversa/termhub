// The support portal (TER-1281): `support/orgs/:orgId/{projects,tickets,attachments}`, as `routes/support.ts`
// answers them. A member reaches only their organizations (404 for any other, and everywhere while the
// `organizations` flag is off); uploads are unbound until a ticket takes them.
import { SUPPORT_MAX_ATTACHMENTS, supportTicketBody } from '../../contract';
import type { MockContext, MockRouter } from '../router';
import { isUploadBody } from '../router';
import { verifyAuth, WireError, type MockState } from '../state';

const KINDS: Record<string, 'image' | 'video' | 'audio' | 'pdf'> = { 'image/': 'image', 'video/': 'video', 'audio/': 'audio', 'application/pdf': 'pdf' };
const kindOf = (mime: string): 'image' | 'video' | 'audio' | 'pdf' | 'file' => Object.entries(KINDS).find(([p]) => mime.startsWith(p))?.[1] ?? 'file';

export function registerSupportRoutes(router: MockRouter, state: MockState): void {
  const member = (ctx: MockContext, htm: string): string => {
    verifyAuth(state, { headers: ctx.headers, htm, htu: ctx.htu, now: ctx.now() });
    const orgId = ctx.params.orgId ?? '';
    if (!state.features.organizations || !state.organizations.some((o) => o.id === orgId)) throw new WireError(404, 'NOT_FOUND', 'Organização não encontrada');
    return orgId;
  };
  const mine = (orgId: string) => state.support.tickets.filter((t) => t.organization_id === orgId);
  const view = ({ organization_id: _org, ...t }: MockState['support']['tickets'][number]) => t;

  router.route('GET', '/api/m/v1/support/orgs/:orgId/projects', (ctx) => {
    const orgId = member(ctx, 'GET');
    return { status: 200, body: { projects: state.support.projects[orgId] ?? [] } };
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
