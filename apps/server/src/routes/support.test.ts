import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import { SupportRuleError } from '../db/repositories/support-tickets.js';
import { applyErrorHandler } from '../lib/errors.js';
import { supportRoutes } from './support.js';

type Role = 'admin' | 'approver' | 'collaborator';
const acme = { id: 'o1', name: 'Acme', domains: ['acme.com'], created_by: 'adm', created_at: '' };
const beta = { id: 'o2', name: 'Beta', domains: ['beta.com'], created_by: 'adm', created_at: '' };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/**
 * The person is `me` (Bia, a collaborator of Acme by default). `memberships` maps org id → role; an org absent
 * from it is one she is not a member of. The repository fakes filter by organization like the real one does.
 */
function build(opts: { flag?: boolean; memberships?: Record<string, Role>; projectOwner?: string; ticketsLastHour?: number; createTicketFails?: Error } = {}) {
  const app = Fastify();
  applyErrorHandler(app);
  const user = { id: 'me', name: 'Bia', email: 'bia@acme.com', role_id: 'role_org_member', locale: null };
  app.addHook('preHandler', async (request) => {
    request.user = user as never;
    request.scope = { user: user as never, viewAs: { kind: 'self' }, ownerId: 'me', createAs: 'me' };
  });
  const memberships = opts.memberships ?? { o1: 'collaborator' };
  const orgs: Record<string, typeof acme> = { o1: acme, o2: beta };
  const organizations = {
    membership: vi.fn(async (orgId: string, userId: string) => (userId === 'me' ? memberships[orgId] : undefined)),
    findById: vi.fn(async (id: string) => orgs[id]),
  };
  // p1 takes tickets in o1; p2 takes tickets in o2; p3 is in o1 but does not take tickets.
  const projectRows = [
    { id: 'p1', name: 'App Acme', owner_id: opts.projectOwner ?? 'adm', org: 'o1', support: true },
    { id: 'p2', name: 'App Beta', owner_id: 'adm', org: 'o2', support: true },
    { id: 'p3', name: 'Interno', owner_id: 'adm', org: 'o1', support: false },
  ];
  const attachments = new Map<string, { id: string; organization_id: string; ticket_id: string | null; uploaded_by: string | null; name: string; mime: string; kind: string; bytes: number; created_at: string }>();
  attachments.set('aown', { id: 'aown', organization_id: 'o1', ticket_id: null, uploaded_by: 'me', name: 'tela.png', mime: 'image/png', kind: 'image', bytes: 2048, created_at: '' });
  attachments.set('abeta', { id: 'abeta', organization_id: 'o2', ticket_id: null, uploaded_by: 'me', name: 'b.png', mime: 'image/png', kind: 'image', bytes: 10, created_at: '' });
  attachments.set('aother', { id: 'aother', organization_id: 'o1', ticket_id: null, uploaded_by: 'someone', name: 'x.png', mime: 'image/png', kind: 'image', bytes: 10, created_at: '' });
  attachments.set('asent', { id: 'asent', organization_id: 'o1', ticket_id: 't9', uploaded_by: 'someone', name: 's.pdf', mime: 'application/pdf', kind: 'pdf', bytes: 10, created_at: '' });
  const supportTickets = {
    supportProjects: vi.fn(async (orgId: string) => projectRows.filter((p) => p.org === orgId && p.support)),
    supportProject: vi.fn(async (orgId: string, id: string) => projectRows.find((p) => p.id === id && p.org === orgId && p.support) ?? null),
    unboundOf: vi.fn(async (orgId: string, userId: string, ids: string[]) => ids.map((id) => attachments.get(id)).filter((a) => a && a.organization_id === orgId && a.uploaded_by === userId && !a.ticket_id)),
    countByCreatorSince: vi.fn(async () => opts.ticketsLastHour ?? 0),
    createTicket: vi.fn(async (input: { id: string; organization_id: string; project_id: string; task_id: string; created_by: string; title: string; description: string }) => {
      if (opts.createTicketFails) throw opts.createTicketFails;
      return { ...input, severity: null, created_at: '' };
    }),
    listForCreator: vi.fn(async () => []),
    createAttachment: vi.fn(async (row: { id: string; organization_id: string }) => ({ ...row, ticket_id: null, created_at: '' })),
    usageBytes: vi.fn(async () => 0),
    findAttachment: vi.fn(async (id: string) => attachments.get(id) ?? null),
    deleteUnbound: vi.fn(async (id: string, orgId: string, userId?: string) => {
      const a = attachments.get(id);
      return !!a && a.organization_id === orgId && a.uploaded_by === userId && !a.ticket_id;
    }),
    findTicket: vi.fn(async (id: string) => (id === 't9' ? { id: 't9', project_id: 'p1' } : null)),
  };
  const tasks = {
    create: vi.fn(async (projectId: string, input: { title: string }) => ({ id: 'card1', project_id: projectId, ref: 'ACME-7', title: input.title, status: 'todo' })),
    delete: vi.fn(async () => true),
  };
  const users = { findById: vi.fn(async (id: string) => ({ id, locale: 'en', name: 'Adm', email: 'adm@x.com' })) };
  const projects = { findById: vi.fn(async (id: string) => projectRows.find((p) => p.id === id)) };
  const featureFlags = { overrideFor: vi.fn(async () => null), instanceValue: vi.fn(async () => opts.flag ?? true) };
  const securityEvents = { record: vi.fn(async () => {}) };
  const repos = { organizations, supportTickets, tasks, users, projects, featureFlags, securityEvents } as unknown as Repositories;
  const store = { write: vi.fn(async () => {}), read: vi.fn(async () => Buffer.from('bytes')), remove: vi.fn(async () => {}), listAll: vi.fn() };
  const onTicketCreated = vi.fn(async () => {});
  app.register((a) => supportRoutes(a, repos, { store: store as never, quotaBytes: 1024 * 1024 * 1024, publicUrl: 'https://app.test/', hooks: { onTicketCreated } }), { prefix: '/support' });
  return { app, supportTickets, tasks, store, onTicketCreated, securityEvents };
}

const ticket = (extra: object = {}) => ({ project_id: 'p1', title: 'Botão não salva', description: 'Ao clicar em salvar nada acontece', ...extra });

describe('support portal routes', () => {
  it('answer 404 everywhere while the flag is off', async () => {
    const { app } = build({ flag: false });
    expect((await app.inject({ method: 'GET', url: '/support/orgs/o1/projects' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/support/orgs/o1/tickets', payload: ticket() })).statusCode).toBe(404);
  });

  it('lists only the projects of that organization that take tickets', async () => {
    const r = await build().app.inject({ method: 'GET', url: '/support/orgs/o1/projects' });
    expect(r.json().projects).toEqual([{ id: 'p1', name: 'App Acme' }]);
  });

  it('answers 404 for an organization the person is not a member of, on every route', async () => {
    const { app, tasks } = build();
    for (const [method, url] of [['GET', '/support/orgs/o2/projects'], ['GET', '/support/orgs/o2/tickets'], ['DELETE', '/support/orgs/o2/attachments/abeta']] as const) {
      expect((await app.inject({ method, url })).statusCode).toBe(404);
    }
    expect((await app.inject({ method: 'POST', url: '/support/orgs/o2/tickets', payload: ticket({ project_id: 'p2' }) })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/support/orgs/o2/attachments?name=a.png', headers: { 'content-type': 'image/png' }, payload: PNG })).statusCode).toBe(404);
    expect(tasks.create).not.toHaveBeenCalled();
  });

  it('opens a bug card in the project at once, binds the attachments and runs the hook', async () => {
    const { app, tasks, supportTickets, onTicketCreated, securityEvents } = build();
    const r = await app.inject({ method: 'POST', url: '/support/orgs/o1/tickets', payload: ticket({ attachment_ids: ['aown'] }) });
    expect(r.statusCode).toBe(201);
    expect(tasks.create).toHaveBeenCalledTimes(1);
    const [projectId, input] = tasks.create.mock.calls[0] as unknown as [string, { title: string; description: string; type: string }];
    expect(projectId).toBe('p1');
    expect(input.type).toBe('bug');
    expect(input.title).toBe('Botão não salva');
    // In the project owner's language (en), with who opened it and the attachment's download link.
    expect(input.description).toContain('Ao clicar em salvar nada acontece');
    expect(input.description).toContain('Support ticket opened by Bia (bia@acme.com)');
    expect(input.description).toContain('Acme');
    expect(input.description).toContain('[tela.png](https://app.test/api/support/attachments/aown)');
    expect(supportTickets.createTicket).toHaveBeenCalledWith(expect.objectContaining({ organization_id: 'o1', project_id: 'p1', task_id: 'card1', created_by: 'me', attachment_ids: ['aown'] }));
    expect(onTicketCreated).toHaveBeenCalledWith(expect.objectContaining({ card: expect.objectContaining({ id: 'card1' }) }));
    expect(securityEvents.record).toHaveBeenCalled();
    expect(r.json().ticket).toMatchObject({ status: 'open', card_ref: 'ACME-7' });
  });

  it('never targets a project of another organization, nor one that does not take tickets', async () => {
    // Member of both: a ticket sent through Acme cannot land in Beta's project.
    const { app, tasks } = build({ memberships: { o1: 'collaborator', o2: 'collaborator' } });
    for (const project_id of ['p2', 'p3', 'nope']) {
      const r = await app.inject({ method: 'POST', url: '/support/orgs/o1/tickets', payload: ticket({ project_id }) });
      expect(r.statusCode).toBe(400);
      expect(r.json().code).toBe('SUPPORT_PROJECT');
    }
    expect(tasks.create).not.toHaveBeenCalled();
  });

  it('refuses an attachment of another organization, of another person or already sent', async () => {
    const { app, tasks } = build({ memberships: { o1: 'collaborator', o2: 'collaborator' } });
    for (const id of ['abeta', 'aother', 'asent', 'missing']) {
      const r = await app.inject({ method: 'POST', url: '/support/orgs/o1/tickets', payload: ticket({ attachment_ids: [id] }) });
      expect(r.json().code).toBe('SUPPORT_ATTACHMENT');
    }
    expect(tasks.create).not.toHaveBeenCalled();
  });

  it('takes the card back when the ticket cannot be written', async () => {
    const { app, tasks } = build({ createTicketFails: new SupportRuleError('SUPPORT_ATTACHMENT', 'Anexo não encontrado ou já enviado') });
    const r = await app.inject({ method: 'POST', url: '/support/orgs/o1/tickets', payload: ticket({ attachment_ids: ['aown'] }) });
    expect(r.statusCode).toBe(400);
    expect(tasks.delete).toHaveBeenCalledWith('card1');
  });

  it('limits how many tickets one person opens per hour', async () => {
    const r = await build({ ticketsLastHour: 20 }).app.inject({ method: 'POST', url: '/support/orgs/o1/tickets', payload: ticket() });
    expect(r.statusCode).toBe(429);
    expect(r.json().code).toBe('SUPPORT_RATE');
  });

  it('lists only the person own tickets in that organization', async () => {
    const { app, supportTickets } = build();
    await app.inject({ method: 'GET', url: '/support/orgs/o1/tickets' });
    expect(supportTickets.listForCreator).toHaveBeenCalledWith('o1', 'me');
  });

  it('stores any file as raw bytes, an unknown one as a download-only file, keyed by the organization', async () => {
    const { app, store, supportTickets } = build();
    const png = await app.inject({ method: 'POST', url: '/support/orgs/o1/attachments?name=tela.png', headers: { 'content-type': 'image/png' }, payload: PNG });
    expect(png.statusCode).toBe(201);
    expect(png.json().attachment).toMatchObject({ kind: 'image', mime: 'image/png' });
    // A JSON file is a file, not a body to parse.
    const json = await app.inject({ method: 'POST', url: '/support/orgs/o1/attachments?name=log.json', headers: { 'content-type': 'application/json' }, payload: '{"a":1}' });
    expect(json.statusCode).toBe(201);
    const zip = await app.inject({ method: 'POST', url: '/support/orgs/o1/attachments?name=dump.bin', headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.from([0, 1, 2, 3]) });
    expect(zip.json().attachment).toMatchObject({ kind: 'file', mime: 'application/octet-stream' });
    expect(store.write).toHaveBeenCalledWith('o1', expect.any(String), expect.any(Buffer));
    expect(supportTickets.createAttachment).toHaveBeenCalledWith(expect.objectContaining({ organization_id: 'o1', uploaded_by: 'me' }));
  });

  it('removes only the person own unsent upload', async () => {
    const { app, store } = build();
    expect((await app.inject({ method: 'DELETE', url: '/support/orgs/o1/attachments/aown' })).statusCode).toBe(204);
    expect(store.remove).toHaveBeenCalledWith('o1', 'aown');
    expect((await app.inject({ method: 'DELETE', url: '/support/orgs/o1/attachments/aother' })).statusCode).toBe(404);
  });

  describe('download', () => {
    it('serves the uploader, as a download with a sandbox', async () => {
      const r = await build().app.inject({ method: 'GET', url: '/support/attachments/aown' });
      expect(r.statusCode).toBe(200);
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['content-security-policy']).toBe('sandbox');
    });

    it('serves a sent file to an approver of its organization and to the project owner, nobody else', async () => {
      expect((await build({ memberships: { o1: 'collaborator' } }).app.inject({ method: 'GET', url: '/support/attachments/asent' })).statusCode).toBe(404);
      expect((await build({ memberships: { o1: 'approver' } }).app.inject({ method: 'GET', url: '/support/attachments/asent' })).statusCode).toBe(200);
      // An approver of another organization gets nothing.
      expect((await build({ memberships: { o2: 'admin' } }).app.inject({ method: 'GET', url: '/support/attachments/asent' })).statusCode).toBe(404);
      expect((await build({ memberships: {}, projectOwner: 'me' }).app.inject({ method: 'GET', url: '/support/attachments/asent' })).statusCode).toBe(200);
    });
  });
});
