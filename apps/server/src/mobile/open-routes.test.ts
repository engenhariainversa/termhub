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
function build() {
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
      membership: vi.fn(async (orgId: string) => (orgId === 'o1' ? 'collaborator' : undefined)),
      findById: vi.fn(async (id: string) => (id === 'o1' ? { id: 'o1', name: 'Acme' } : undefined)),
    },
    supportTickets: { supportProjects: vi.fn(async () => [{ id: 'p1', name: 'App Acme', owner_id: 'adm' }]) },
  } as unknown as Repositories;
  const store = { write: vi.fn(), read: vi.fn(), remove: vi.fn(), listAll: vi.fn() };
  app.register((m) => mobileOpenRoutes(m, { repos, support: { store: store as never, quotaBytes: 1024, publicUrl: 'https://app.test/' } }));
  return { app, configs };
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
    app.register((m) => mobileOpenRoutes(m, { repos: {} as Repositories }));
    await app.ready();
    expect(urls.filter((u) => u.startsWith('GET'))).toEqual(['GET /me']);
    expect(urls.some((u) => u.includes('/support'))).toBe(false);
  });
});
