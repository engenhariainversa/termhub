import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import { applyErrorHandler } from '../lib/errors.js';
import { mobileOpenRoutes } from './app.js';

/**
 * TER-1281: a collaborator who exists only through an organization (ORG_MEMBER, no grant) uses the app. `GET /me`
 * and the support portal carry no `resource`, so the mobile auth hook checks the device and nothing of the
 * instance matrix; the portal's own gate is the membership (routes/support.ts, tested there).
 */
function build(role: 'collaborator' | 'approver' = 'collaborator') {
  const app = Fastify();
  applyErrorHandler(app);
  const configs = new Map<string, { resource?: string }>();
  app.addHook('onRoute', (route) => {
    configs.set(`${String(route.method)} ${route.url}`, (route.config ?? {}) as { resource?: string });
  });
  const user = { id: 'me', name: 'Bia', email: 'bia@acme.com', nickname: null, role_id: 'role_org_member', locale: null };
  const device = { id: 'd1', user_id: 'me', name: 'iPhone', platform: 'ios', model: 'iPhone', created_at: new Date(), last_seen_at: null };
  app.addHook('preHandler', async (request) => {
    request.user = user as never;
    request.scope = { user: user as never, viewAs: { kind: 'self' }, ownerId: 'me', createAs: 'me' };
    request.mobile = { device: device as never, user: user as never };
  });
  const repos = {
    roles: { findById: vi.fn(async () => ({ id: 'role_org_member', is_admin: false })) },
    permissions: { listForRole: vi.fn(async () => []) },
    userNotifications: { countUnread: vi.fn(async () => 0) },
    featureFlags: { overrideFor: vi.fn(async () => null), instanceValue: vi.fn(async () => true), list: vi.fn(async () => []) },
    organizations: {
      listForUser: vi.fn(async () => [{ organization: { id: 'o1', name: 'Acme' }, role: 'collaborator' }]),
      membership: vi.fn(async (orgId: string) => (orgId === 'o1' ? role : undefined)),
      findById: vi.fn(async (id: string) => (id === 'o1' ? { id: 'o1', name: 'Acme' } : undefined)),
    },
    supportTickets: {
      supportProjects: vi.fn(async () => [{ id: 'p1', name: 'App Acme', owner_id: 'adm' }]),
      findInOrg: vi.fn(async (orgId: string, id: string) => (orgId === 'o1' && id === 't1' ? { id: 't1', organization_id: 'o1', project_id: 'p1', task_id: 'c1', triage_action: 'pr', decision: null, severity: 'medium' } : null)),
      dashboardTicket: vi.fn(async () => ({ id: 't1', status: 'awaiting_approval', project: { id: 'p1', name: 'App Acme' }, card_ref: 'ACME-1', pull: null })),
      approve: vi.fn(async () => true),
    },
    securityEvents: { record: vi.fn(async () => {}) },
  } as unknown as Repositories;
  const store = { write: vi.fn(), read: vi.fn(), remove: vi.fn(), listAll: vi.fn() };
  const session = {
    consumeDecisionChallenge: vi.fn(async (_d: unknown, challenge: string, actionId: string) => challenge === 'ch1' && actionId === 'support-approve:t1'),
    checkPin: vi.fn(async (_d: unknown, _m: string, proof: string) => (proof === 'good' ? { ok: true } : { ok: false, code: 'PIN_INVALID', failures: 1 })),
  };
  const mergeNow = vi.fn(async () => {});
  app.register((m) => mobileOpenRoutes(m, { repos, session: session as never, support: { store: store as never, quotaBytes: 1024, publicUrl: 'https://app.test/', decisions: { mergeNow } } }));
  return { app, configs, repos, session };
}

describe('mobileOpenRoutes (TER-1281)', () => {
  it('registers /me and the support portal with no instance resource', async () => {
    const { app, configs } = build();
    await app.ready();
    const keys = [...configs.keys()];
    expect(keys).toContain('GET /me');
    expect(keys).toContain('POST /support/orgs/:orgId/tickets');
    expect(keys).toContain('POST /support/orgs/:orgId/attachments');
    for (const [key, cfg] of configs) expect(cfg.resource, key).toBeUndefined();
  });

  it('the portal answers a member of the organization and 404 for any other', async () => {
    const { app } = build();
    const ok = await app.inject({ method: 'GET', url: '/support/orgs/o1/projects' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ projects: [{ id: 'p1', name: 'App Acme' }] });
    expect((await app.inject({ method: 'GET', url: '/support/orgs/o2/projects' })).statusCode).toBe(404);
  });

  it('leaves the portal out when the server has no support deps', async () => {
    const app = Fastify();
    const urls: string[] = [];
    app.addHook('onRoute', (r) => void urls.push(`${String(r.method)} ${r.url}`));
    app.register((m) => mobileOpenRoutes(m, { repos: {} as Repositories, session: {} as never }));
    await app.ready();
    expect(urls.filter((u) => u.startsWith('GET'))).toEqual(['GET /me']);
    expect(urls.some((u) => u.includes('/support'))).toBe(false);
  });

  describe('approving a ticket takes a PIN proof (TER-1294)', () => {
    const approve = (app: ReturnType<typeof build>['app'], payload?: object) => app.inject({ method: 'POST', url: '/support/orgs/o1/tickets/t1/approve', payload: payload ?? {} });

    it('answers 401 PIN_REQUIRED without one, and approves nothing', async () => {
      const { app, repos } = build('approver');
      const res = await approve(app);
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('PIN_REQUIRED');
      expect(repos.supportTickets.approve).not.toHaveBeenCalled();
    });

    it('approves with a proof over this ticket’s challenge', async () => {
      const { app, repos, session } = build('approver');
      const res = await approve(app, { challenge: 'ch1', pin_proof: 'good' });
      expect(res.statusCode).toBe(200);
      expect(session.checkPin).toHaveBeenCalledWith(expect.anything(), 'ch1\nsupport-approve:t1\nsupport_approve', 'good', expect.anything());
      expect(repos.supportTickets.approve).toHaveBeenCalledWith('o1', 't1', 'me');
    });

    it('a wrong PIN answers 401 PIN_INVALID; a challenge of another action is refused', async () => {
      const { app, repos } = build('approver');
      const wrong = await approve(app, { challenge: 'ch1', pin_proof: 'bad' });
      expect(wrong.statusCode).toBe(401);
      expect(wrong.json().code).toBe('PIN_INVALID');
      expect((await approve(app, { challenge: 'other', pin_proof: 'good' })).json().code).toBe('CHALLENGE_INVALID');
      expect(repos.supportTickets.approve).not.toHaveBeenCalled();
    });

    it('a collaborator is refused before any PIN is asked', async () => {
      const { app, session } = build('collaborator');
      expect((await approve(app, { challenge: 'ch1', pin_proof: 'good' })).statusCode).toBe(403);
      expect(session.checkPin).not.toHaveBeenCalled();
    });
  });
});
