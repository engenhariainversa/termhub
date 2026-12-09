import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import { applyErrorHandler } from '../lib/errors.js';
import { supportRoutes } from './support.js';

type Role = 'admin' | 'approver' | 'collaborator';
const acme = { id: 'o1', name: 'Acme', domains: ['acme.com'], created_by: 'adm', created_at: '' };
const beta = { id: 'o2', name: 'Beta', domains: ['beta.com'], created_by: 'adm', created_at: '' };

interface FakeTicket {
  id: string;
  organization_id: string;
  project_id: string | null;
  task_id: string | null;
  triage_action: 'auto' | 'pr' | 'manual' | null;
  severity: string | null;
  decision: 'approved' | 'refused' | null;
  status: string;
  pull: { state: string } | null;
}

/** TER-1250: the dashboard, approve and refuse routes, with the person (`me`) holding `memberships`. */
function build(opts: { flag?: boolean; memberships?: Record<string, Role>; tickets?: FakeTicket[] } = {}) {
  const app = Fastify();
  applyErrorHandler(app);
  const user = { id: 'me', name: 'Ana', email: 'ana@acme.com', role_id: 'role_org_member', locale: null };
  app.addHook('preHandler', async (request) => {
    request.user = user as never;
    request.scope = { user: user as never, viewAs: { kind: 'self' }, ownerId: 'me', createAs: 'me' };
  });
  const memberships = opts.memberships ?? { o1: 'approver' };
  const orgs: Record<string, typeof acme> = { o1: acme, o2: beta };
  const organizations = {
    membership: vi.fn(async (orgId: string, userId: string) => (userId === 'me' ? memberships[orgId] : undefined)),
    findById: vi.fn(async (id: string) => orgs[id]),
  };
  const tickets = new Map((opts.tickets ?? [held()]).map((t) => [t.id, { ...t }]));
  const view = (t: FakeTicket) => ({ id: t.id, project: t.project_id ? { id: t.project_id, name: 'App' } : null, card_ref: 'ACME-7', status: t.status, decision: t.decision, pull: t.pull });
  const supportTickets = {
    listForOrg: vi.fn(async (orgId: string) => [...tickets.values()].filter((t) => t.organization_id === orgId).map(view)),
    findInOrg: vi.fn(async (orgId: string, id: string) => {
      const t = tickets.get(id);
      return t && t.organization_id === orgId ? t : null;
    }),
    dashboardTicket: vi.fn(async (orgId: string, id: string) => {
      const t = tickets.get(id);
      return t && t.organization_id === orgId ? view(t) : null;
    }),
    approve: vi.fn(async (orgId: string, id: string) => {
      const t = tickets.get(id);
      if (!t || t.organization_id !== orgId || t.decision || t.triage_action !== 'pr') return false;
      t.decision = 'approved';
      return true;
    }),
    refuse: vi.fn(async (orgId: string, id: string) => {
      const t = tickets.get(id);
      if (!t || t.organization_id !== orgId || t.decision === 'refused') return false;
      t.decision = 'refused';
      t.status = 'refused';
      return true;
    }),
  };
  // what the refusal touches (support/decision.ts): a card with no open PR, untagged and moved to done
  const tasks = {
    findById: vi.fn(async (id: string) => ({ id, project_id: 'p1', parent_id: null, status: 'doing', auto: true, description: 'Quebrou' })),
    setAuto: vi.fn(async () => ({ changed: 1 })),
    update: vi.fn(async () => ({})),
    move: vi.fn(async () => ({})),
  };
  const taskPullRequests = { listByTasks: vi.fn(async () => []) };
  const users = { findById: vi.fn(async (id: string) => ({ id, locale: 'en', name: 'Adm', email: 'adm@x.com' })) };
  const projects = { findById: vi.fn(async (id: string) => ({ id, owner_id: 'adm', name: 'App' })) };
  const featureFlags = { overrideFor: vi.fn(async () => null), instanceValue: vi.fn(async () => opts.flag ?? true) };
  const securityEvents = { record: vi.fn(async () => {}) };
  const repos = { organizations, supportTickets, tasks, taskPullRequests, users, projects, featureFlags, securityEvents } as unknown as Repositories;
  const mergeNow = vi.fn(async () => {});
  const store = { write: vi.fn(), read: vi.fn(), remove: vi.fn(), listAll: vi.fn() };
  app.register((a) => supportRoutes(a, repos, { store: store as never, quotaBytes: 1, publicUrl: 'https://app.test/', decisions: { mergeNow } }), { prefix: '/support' });
  return { app, supportTickets, tasks, mergeNow, securityEvents, tickets };
}

function held(extra: Partial<FakeTicket> = {}): FakeTicket {
  return { id: 't1', organization_id: 'o1', project_id: 'p1', task_id: 'card1', triage_action: 'pr', severity: 'medium', decision: null, status: 'awaiting_approval', pull: { state: 'open' }, ...extra };
}

const actionOf = (calls: unknown[][]) => calls.map((c) => (c[0] as { action: string }).action);

describe('support dashboard routes (TER-1250)', () => {
  it('answer 404 while the flag is off', async () => {
    const { app } = build({ flag: false });
    expect((await app.inject({ method: 'GET', url: '/support/orgs/o1/dashboard' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/support/orgs/o1/tickets/t1/approve' })).statusCode).toBe(404);
  });

  it('lists the organization tickets for admins and approvers, 403 for a collaborator, 404 outside it', async () => {
    expect((await build().app.inject({ method: 'GET', url: '/support/orgs/o1/dashboard' })).json().tickets).toHaveLength(1);
    expect((await build({ memberships: { o1: 'admin' } }).app.inject({ method: 'GET', url: '/support/orgs/o1/dashboard' })).statusCode).toBe(200);
    const collab = build({ memberships: { o1: 'collaborator' } });
    expect((await collab.app.inject({ method: 'GET', url: '/support/orgs/o1/dashboard' })).statusCode).toBe(403);
    expect((await collab.app.inject({ method: 'POST', url: '/support/orgs/o1/tickets/t1/approve' })).statusCode).toBe(403);
    expect((await collab.app.inject({ method: 'POST', url: '/support/orgs/o1/tickets/t1/refuse', payload: { reason: 'não' } })).statusCode).toBe(403);
    expect((await build().app.inject({ method: 'GET', url: '/support/orgs/o2/dashboard' })).statusCode).toBe(404);
  });

  it('never decides a ticket of another organization, even for an approver of both', async () => {
    const { app, supportTickets } = build({ memberships: { o1: 'approver', o2: 'approver' } });
    expect((await app.inject({ method: 'POST', url: '/support/orgs/o2/tickets/t1/approve' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/support/orgs/o2/tickets/t1/refuse', payload: { reason: 'outra org' } })).statusCode).toBe(404);
    expect(supportTickets.approve).not.toHaveBeenCalled();
    expect(supportTickets.refuse).not.toHaveBeenCalled();
  });

  it('approves a held ticket once, audits it and runs the merge pass of its project', async () => {
    const { app, mergeNow, securityEvents } = build();
    const r = await app.inject({ method: 'POST', url: '/support/orgs/o1/tickets/t1/approve' });
    expect(r.statusCode).toBe(200);
    expect(r.json().ticket).toMatchObject({ id: 't1', decision: 'approved' });
    expect(mergeNow).toHaveBeenCalledWith('p1');
    expect(actionOf(securityEvents.record.mock.calls)).toContain('organization.ticket_approve');
    const again = await app.inject({ method: 'POST', url: '/support/orgs/o1/tickets/t1/approve' });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('SUPPORT_DECIDED');
  });

  it('refuses to approve a ticket that is not held, or one already closed', async () => {
    const auto = build({ tickets: [held({ triage_action: 'auto', status: 'in_progress' })] });
    expect((await auto.app.inject({ method: 'POST', url: '/support/orgs/o1/tickets/t1/approve' })).json().code).toBe('SUPPORT_NOT_HELD');
    const done = build({ tickets: [held({ status: 'resolved' })] });
    expect((await done.app.inject({ method: 'POST', url: '/support/orgs/o1/tickets/t1/approve' })).json().code).toBe('SUPPORT_CLOSED');
    expect(done.mergeNow).not.toHaveBeenCalled();
  });

  it('refuses with a reason: untags the card, notes the reason, moves it to done and audits', async () => {
    const { app, tasks, securityEvents } = build();
    expect((await app.inject({ method: 'POST', url: '/support/orgs/o1/tickets/t1/refuse', payload: { reason: ' ' } })).statusCode).toBe(400);
    const r = await app.inject({ method: 'POST', url: '/support/orgs/o1/tickets/t1/refuse', payload: { reason: 'Comportamento esperado' } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ticket: { decision: 'refused' }, pulls_not_closed: [] });
    expect(tasks.setAuto).toHaveBeenCalledWith('card1', false);
    const [, patch] = tasks.update.mock.calls[0] as unknown as [string, { description: string }];
    expect(patch.description).toContain('Ticket refused by Ana.');
    expect(patch.description).toContain('Reason: Comportamento esperado');
    expect(tasks.move).toHaveBeenCalledWith('card1', { status: 'done' }, 0);
    expect(actionOf(securityEvents.record.mock.calls)).toContain('organization.ticket_refuse');
    expect((await app.inject({ method: 'POST', url: '/support/orgs/o1/tickets/t1/refuse', payload: { reason: 'de novo' } })).json().code).toBe('SUPPORT_DECIDED');
  });

  it('does not refuse a ticket whose PR was merged', async () => {
    const { app, supportTickets } = build({ tickets: [held({ decision: 'approved', status: 'in_progress', pull: { state: 'merged' } })] });
    expect((await app.inject({ method: 'POST', url: '/support/orgs/o1/tickets/t1/refuse', payload: { reason: 'tarde demais' } })).json().code).toBe('SUPPORT_CLOSED');
    expect(supportTickets.refuse).not.toHaveBeenCalled();
  });
});
