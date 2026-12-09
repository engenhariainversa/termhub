import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import { invalidatePermissionCache } from '../auth/permissions.js';
import { applyErrorHandler } from '../lib/errors.js';
import { normalizeSetup, SETUP_VERSION } from '../setup/schema.js';
import { orgOnboardingRoutes } from './org-onboarding.js';

type Role = 'admin' | 'approver' | 'collaborator';
const acme = { id: 'o1', name: 'Acme', domains: ['acme.com'], created_by: 'me', created_at: '' };

function build(opts: { flag?: boolean; role?: Role | null; lastLogin?: string | null; state?: object } = {}) {
  invalidatePermissionCache();
  const app = Fastify();
  applyErrorHandler(app);
  const user = { id: 'me', name: 'Ana', email: 'ana@gmail.com', role_id: 'r-me' };
  app.addHook('preHandler', async (request) => {
    request.user = user as never;
    request.scope = { user: user as never, viewAs: { kind: 'self' }, ownerId: 'me', createAs: 'me' };
  });
  let stored = { skipped: [], governance_reviewed_at: null, ...opts.state };
  const organizations = {
    membership: vi.fn(async (_org: string, userId: string) => (userId === 'me' ? (opts.role === undefined ? 'admin' : opts.role) : userId === 'u2' ? 'collaborator' : null)),
    findById: vi.fn(async () => acme),
    members: vi.fn(async () => [
      { user_id: 'me', role: 'admin', invited_at: null, last_login_at: '2026-12-01T00:00:00.000Z' },
      { user_id: 'u2', role: 'collaborator', invited_at: '2026-12-08T00:00:00.000Z', last_login_at: null },
    ]),
    projects: vi.fn(async () => [{ id: 'p1', key: 'ACM', name: 'App', owner_id: 'me', support_enabled: true }]),
  };
  const orgOnboarding = {
    state: vi.fn(async () => stored),
    saveState: vi.fn(async (_id: string, s: typeof stored) => {
      stored = s;
      return s;
    }),
    counts: vi.fn(async () => ({ ai_accounts: 1, github_integrations: 0 })),
  };
  const projectSetup = {
    get: vi.fn(async (id: string) => ({ project_id: id, version: SETUP_VERSION, data: normalizeSetup({ repo: { full_name: 'acme/app' }, automation: { enabled: true, autonomy: 'merge' } }, SETUP_VERSION), updated_at: null })),
  };
  const users = {
    findById: vi.fn(async (id: string) => (id === 'u2' ? { id: 'u2', email: 'bia@acme.com', name: 'Bia', role_id: 'role_org_member', locale: null, last_login_at: opts.lastLogin ?? null } : undefined)),
  };
  const roles = {
    findById: vi.fn(async (id: string) => ({ id, name: 'ORG_MEMBER', label: 'Membro de organização', is_admin: false })),
    findByName: vi.fn(async () => undefined),
  };
  const featureFlags = { overrideFor: vi.fn(async () => null), instanceValue: vi.fn(async () => opts.flag ?? true) };
  const securityEvents = { record: vi.fn(async () => {}) };
  const mailer = { send: vi.fn(async () => {}) };
  const access = { add: vi.fn(async () => {}) };
  const repos = { organizations, orgOnboarding, projectSetup, users, roles, featureFlags, securityEvents } as unknown as Repositories;
  app.register((a) => orgOnboardingRoutes(a, repos, { mailer, access } as never), { prefix: '/orgs' });
  return { app, orgOnboarding, mailer, securityEvents };
}

describe('organization onboarding routes', () => {
  it('answer 404 while the flag is off', async () => {
    const { app } = build({ flag: false });
    expect((await app.inject({ method: 'GET', url: '/orgs/o1/onboarding' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/orgs/o1/members/u2/invite' })).statusCode).toBe(404);
  });

  it('are for the organization admins: 404 to a stranger, 403 to an approver', async () => {
    expect((await build({ role: null }).app.inject({ method: 'GET', url: '/orgs/o1/onboarding' })).statusCode).toBe(404);
    expect((await build({ role: 'approver' }).app.inject({ method: 'GET', url: '/orgs/o1/onboarding' })).statusCode).toBe(403);
    expect((await build({ role: 'approver' }).app.inject({ method: 'PUT', url: '/orgs/o1/onboarding', payload: { skipped: ['people'] } })).statusCode).toBe(403);
  });

  it('computes the checklist from what exists, with each project repository and autonomy', async () => {
    const res = await build().app.inject({ method: 'GET', url: '/orgs/o1/onboarding' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.members).toEqual({ total: 2, admins: 1, approvers: 0, collaborators: 1, pending: 1 });
    expect(body.projects).toEqual([{ id: 'p1', key: 'ACM', name: 'App', owner_id: 'me', support_enabled: true, repo: 'acme/app', automation_enabled: true, autonomy: 'merge' }]);
    expect(Object.fromEntries(body.checklist.items.map((i: { key: string; status: string }) => [i.key, i.status]))).toMatchObject({ domains: 'done', project: 'done', support: 'done', ai_account: 'done', github: 'missing', people: 'done', governance: 'missing', triage: 'available', portal: 'available', dashboard: 'available' });
    expect(body.checklist.next_step).toBe('accounts');
  });

  it('keeps skipped steps and the governance review', async () => {
    const { app, orgOnboarding } = build();
    const res = await app.inject({ method: 'PUT', url: '/orgs/o1/onboarding', payload: { skipped: ['accounts'], governance_reviewed: true } });
    expect(res.statusCode).toBe(200);
    expect(res.json().checklist.ready).toBe(true);
    const saved = orgOnboarding.saveState.mock.calls[0]![1];
    expect(saved.skipped).toEqual(['accounts']);
    expect(saved.governance_reviewed_at).toMatch(/^\d{4}-/);
  });

  it('refuses to skip the organization step and unknown fields', async () => {
    const { app } = build();
    expect((await app.inject({ method: 'PUT', url: '/orgs/o1/onboarding', payload: { skipped: ['organization'] } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/orgs/o1/onboarding', payload: { ready: true } })).statusCode).toBe(400);
  });

  it('sends a pending invite again, and audits it', async () => {
    const { app, mailer, securityEvents } = build();
    const res = await app.inject({ method: 'POST', url: '/orgs/o1/members/u2/invite' });
    expect(res.statusCode).toBe(200);
    expect(res.json().mail.sent).toBe(true);
    expect(mailer.send).toHaveBeenCalledTimes(1);
    expect(mailer.send.mock.calls[0]![0]).toMatchObject({ to: 'bia@acme.com' });
    expect(securityEvents.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'organization.member_reinvite' }));
  });

  it('refuses to resend to someone who already signed in, or who is not a member', async () => {
    const accepted = await build({ lastLogin: '2026-12-09T00:00:00.000Z' }).app.inject({ method: 'POST', url: '/orgs/o1/members/u2/invite' });
    expect(accepted.statusCode).toBe(409);
    expect(accepted.json().code).toBe('ORG_INVITE_ACCEPTED');
    expect((await build().app.inject({ method: 'POST', url: '/orgs/o1/members/u9/invite' })).statusCode).toBe(404);
    expect((await build({ role: 'approver' }).app.inject({ method: 'POST', url: '/orgs/o1/members/u2/invite' })).statusCode).toBe(403);
  });
});
