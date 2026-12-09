import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import { OrgRuleError } from '../db/repositories/organizations.js';
import { invalidatePermissionCache } from '../auth/permissions.js';
import { applyErrorHandler } from '../lib/errors.js';
import { orgRoutes } from './orgs.js';

type Role = 'admin' | 'approver' | 'collaborator';
const acme = { id: 'o1', name: 'Acme', domains: ['acme.com'], created_by: 'me', created_at: '' };

function build(opts: { flag?: boolean; role?: Role | null; grants?: string[]; existing?: { id: string; email: string; name: string; role_id: string } | null; projectOwner?: string } = {}) {
  invalidatePermissionCache();
  const app = Fastify();
  applyErrorHandler(app);
  const user = { id: 'me', name: 'Ana', email: 'ana@gmail.com', role_id: 'r-me' };
  app.addHook('preHandler', async (request) => {
    request.user = user as never;
    request.scope = { user: user as never, viewAs: { kind: 'self' }, ownerId: 'me', createAs: 'me' };
  });
  const organizations = {
    listForUser: vi.fn(async () => (opts.role ? [{ organization: acme, role: opts.role }] : [])),
    membership: vi.fn(async () => (opts.role === undefined ? 'admin' : opts.role)),
    findById: vi.fn(async () => acme),
    create: vi.fn(async (input: { name: string; domains: string[] }) => ({ ...acme, ...input })),
    update: vi.fn(async (_id: string, patch: object) => ({ ...acme, ...patch })),
    delete: vi.fn(async () => {}),
    members: vi.fn(async () => []),
    addMember: vi.fn(async () => {}),
    setRole: vi.fn(async () => {}),
    removeMember: vi.fn(async () => {}),
    projects: vi.fn(async () => []),
    attachProject: vi.fn(async () => {}),
    detachProject: vi.fn(async () => {}),
    setSupport: vi.fn(async () => {}),
    withoutAdmin: vi.fn(async () => [{ ...acme, members: [{ user_id: 'u2', name: 'x', email: 'x@gmail.com', role: 'approver' }], projects: 1 }]),
    appointAdmin: vi.fn(async () => {}),
    deleteWithoutAdmin: vi.fn(async () => {}),
  };
  const created = { id: 'u-new', email: 'bia@acme.com', name: 'bia', role_id: 'role_org_member', locale: null };
  const users = {
    findByEmail: vi.fn(async () => opts.existing ?? undefined),
    findById: vi.fn(async (id: string) => (id === 'u2' ? { id: 'u2', email: 'x@gmail.com', name: 'x' } : { id, email: 'c@acme.com', name: 'c' })),
    create: vi.fn(async () => created),
  };
  const roles = {
    findByName: vi.fn(async (name: string) => (name === 'ORG_MEMBER' ? { id: 'role_org_member', name, label: 'Membro de organização', is_admin: false } : undefined)),
    findById: vi.fn(async () => ({ id: 'r-me', is_admin: false })),
    permissionsOf: vi.fn(async () => (opts.grants ?? []).map((g) => ({ resource: g.split(':')[0], action: g.split(':')[1] }))),
  };
  const featureFlags = { overrideFor: vi.fn(async () => null), instanceValue: vi.fn(async () => opts.flag ?? true) };
  const projects = { findById: vi.fn(async (id: string) => (id === 'p1' ? { id: 'p1', name: 'P1', owner_id: opts.projectOwner ?? 'me' } : undefined)) };
  const securityEvents = { record: vi.fn(async () => {}) };
  const mailer = { send: vi.fn(async () => {}) };
  const access = { add: vi.fn(async () => {}) };
  const supportTickets = {
    rules: vi.fn(async () => ({ actions: { low: 'auto', medium: 'pr', critical: 'pr' }, guidance: '' })),
    setRules: vi.fn(async (_id: string, rules: object) => rules),
  };
  const repos = { organizations, users, roles, featureFlags, projects, securityEvents, supportTickets } as unknown as Repositories;
  app.register((a) => orgRoutes(a, repos, { mailer, access } as never), { prefix: '/orgs' });
  return { app, organizations, users, mailer, securityEvents, supportTickets };
}

describe('organization routes', () => {
  it('TER-1249: every member reads the triage rules; only an admin changes them, validated and audited', async () => {
    const rules = { actions: { low: 'auto', medium: 'auto', critical: 'pr' }, guidance: 'Faturamento é crítico.' };
    expect((await build({ role: 'collaborator' }).app.inject({ method: 'GET', url: '/orgs/o1/support-rules' })).json().rules.actions.medium).toBe('pr');
    expect((await build({ role: null }).app.inject({ method: 'GET', url: '/orgs/o1/support-rules' })).statusCode).toBe(404);
    expect((await build({ role: 'approver' }).app.inject({ method: 'PUT', url: '/orgs/o1/support-rules', payload: rules })).statusCode).toBe(403);
    const { app, supportTickets, securityEvents } = build({ role: 'admin' });
    expect((await app.inject({ method: 'PUT', url: '/orgs/o1/support-rules', payload: { ...rules, actions: { ...rules.actions, low: 'merge' } } })).statusCode).toBe(400);
    const r = await app.inject({ method: 'PUT', url: '/orgs/o1/support-rules', payload: rules });
    expect(r.statusCode).toBe(200);
    expect(supportTickets.setRules).toHaveBeenCalledWith('o1', rules);
    expect(securityEvents.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'organization.support_rules' }));
  });

  it('answer 404 everywhere while the flag is off, even where a grant is missing', async () => {
    const { app } = build({ flag: false });
    expect((await app.inject({ method: 'GET', url: '/orgs' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/orgs', payload: { name: 'X' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/orgs/o1/members' })).statusCode).toBe(404);
  });

  it('lists the person memberships with their role', async () => {
    const { app } = build({ role: 'collaborator' });
    const r = await app.inject({ method: 'GET', url: '/orgs' });
    expect(r.json().organizations).toEqual([{ ...acme, role: 'collaborator' }]);
  });

  it('creates only with the organizations:create grant, normalising the domains', async () => {
    expect((await build().app.inject({ method: 'POST', url: '/orgs', payload: { name: 'Acme' } })).statusCode).toBe(403);
    const { app, organizations } = build({ grants: ['organizations:create'] });
    expect((await app.inject({ method: 'POST', url: '/orgs', payload: { name: 'Acme', domains: ['nope'] } })).json().code).toBe('ORG_DOMAIN_INVALID');
    const r = await app.inject({ method: 'POST', url: '/orgs', payload: { name: 'Acme', domains: ['@ACME.com', 'acme.com'] } });
    expect(r.statusCode).toBe(201);
    expect(organizations.create).toHaveBeenLastCalledWith({ name: 'Acme', domains: ['acme.com'], createdBy: 'me' });
    expect(r.json().organization.role).toBe('admin');
  });

  it('hides an organization from a non-member and forbids what the role lacks', async () => {
    expect((await build({ role: null }).app.inject({ method: 'GET', url: '/orgs/o1/members' })).statusCode).toBe(404);
    expect((await build({ role: 'approver' }).app.inject({ method: 'POST', url: '/orgs/o1/members', payload: { email: 'a@acme.com', role: 'collaborator' } })).statusCode).toBe(403);
    expect((await build({ role: 'collaborator' }).app.inject({ method: 'PATCH', url: '/orgs/o1', payload: { name: 'X' } })).statusCode).toBe(403);
  });

  it('takes collaborators only from the organization domains, admins and approvers from anywhere', async () => {
    const { app, organizations } = build({ role: 'admin' });
    const bad = await app.inject({ method: 'POST', url: '/orgs/o1/members', payload: { email: 'x@gmail.com', role: 'collaborator' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('ORG_DOMAIN');
    expect(organizations.addMember).not.toHaveBeenCalled();
    expect((await app.inject({ method: 'POST', url: '/orgs/o1/members', payload: { email: 'x@gmail.com', role: 'approver' } })).statusCode).toBe(201);
  });

  it('creates a new person with ORG_MEMBER and sends the invite', async () => {
    const { app, users, organizations, mailer } = build({ role: 'admin' });
    const r = await app.inject({ method: 'POST', url: '/orgs/o1/members', payload: { email: 'Bia@acme.com', role: 'collaborator' } });
    expect(r.statusCode).toBe(201);
    expect(users.create).toHaveBeenCalledWith(expect.objectContaining({ email: 'bia@acme.com', role_id: 'role_org_member' }));
    expect(organizations.addMember).toHaveBeenCalledWith('o1', 'u-new', 'collaborator', 'me');
    expect(r.json()).toMatchObject({ new_account: true, mail: { sent: true } });
    expect(mailer.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'bia@acme.com' }));
  });

  it('adds an existing account without touching its instance role', async () => {
    const existing = { id: 'u9', email: 'caio@acme.com', name: 'Caio', role_id: 'role_authenticated' };
    const { app, users, organizations } = build({ role: 'admin', existing });
    const r = await app.inject({ method: 'POST', url: '/orgs/o1/members', payload: { email: 'caio@acme.com', role: 'approver' } });
    expect(r.statusCode).toBe(201);
    expect(users.create).not.toHaveBeenCalled();
    expect(organizations.addMember).toHaveBeenCalledWith('o1', 'u9', 'approver', 'me');
    expect(r.json().new_account).toBe(false);
  });

  it('maps the repository rules: an existing member 409, the last admin 409', async () => {
    const { app, organizations } = build({ role: 'admin', existing: { id: 'u9', email: 'caio@acme.com', name: 'Caio', role_id: 'x' } });
    organizations.addMember.mockRejectedValueOnce(new OrgRuleError('ORG_MEMBER_EXISTS', 'Essa pessoa já é membro da organização'));
    expect((await app.inject({ method: 'POST', url: '/orgs/o1/members', payload: { email: 'caio@acme.com', role: 'approver' } })).json().code).toBe('ORG_MEMBER_EXISTS');
    organizations.removeMember.mockRejectedValueOnce(new OrgRuleError('ORG_LAST_ADMIN', 'A organização precisa de pelo menos um admin'));
    const r = await app.inject({ method: 'DELETE', url: '/orgs/o1/members/me' });
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe('ORG_LAST_ADMIN');
  });

  it('re-checks the domain when a member becomes a collaborator', async () => {
    const { app, organizations } = build({ role: 'admin' });
    expect((await app.inject({ method: 'PATCH', url: '/orgs/o1/members/u2', payload: { role: 'collaborator' } })).json().code).toBe('ORG_DOMAIN');
    expect(organizations.setRole).not.toHaveBeenCalled();
    expect((await app.inject({ method: 'PATCH', url: '/orgs/o1/members/u3', payload: { role: 'collaborator' } })).statusCode).toBe(200);
  });

  it('lets any member leave, but only an admin remove someone else', async () => {
    const { app, organizations } = build({ role: 'collaborator' });
    expect((await app.inject({ method: 'DELETE', url: '/orgs/o1/members/me' })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: '/orgs/o1/members/u2' })).statusCode).toBe(403);
    expect(organizations.removeMember).toHaveBeenCalledTimes(1);
  });

  it('moves only the person own project in or out, with projects:update', async () => {
    expect((await build({ role: 'admin' }).app.inject({ method: 'POST', url: '/orgs/o1/projects', payload: { project_id: 'p1' } })).statusCode).toBe(403);
    const other = build({ role: 'admin', grants: ['projects:update'], projectOwner: 'someone' });
    expect((await other.app.inject({ method: 'POST', url: '/orgs/o1/projects', payload: { project_id: 'p1' } })).statusCode).toBe(404);
    const { app, organizations } = build({ role: 'admin', grants: ['projects:update'] });
    expect((await app.inject({ method: 'POST', url: '/orgs/o1/projects', payload: { project_id: 'p1' } })).statusCode).toBe(204);
    expect(organizations.attachProject).toHaveBeenCalledWith('o1', 'p1');
    organizations.attachProject.mockRejectedValueOnce(new OrgRuleError('PROJECT_IN_OTHER_ORG', 'O projeto já pertence a outra organização'));
    expect((await app.inject({ method: 'POST', url: '/orgs/o1/projects', payload: { project_id: 'p1' } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'DELETE', url: '/orgs/o1/projects/p1' })).statusCode).toBe(204);
    expect(organizations.detachProject).toHaveBeenCalledWith('o1', 'p1');
  });

  it('switches tickets on a project of the organization, 404 outside it', async () => {
    const { app, organizations } = build({ role: 'admin' });
    expect((await app.inject({ method: 'PATCH', url: '/orgs/o1/projects/p1', payload: { support_enabled: true } })).statusCode).toBe(200);
    organizations.setSupport.mockRejectedValueOnce(new OrgRuleError('NOT_FOUND', 'Projeto não encontrado nesta organização'));
    expect((await app.inject({ method: 'PATCH', url: '/orgs/o1/projects/zz', payload: { support_enabled: true } })).statusCode).toBe(404);
  });

  it('refuses deleting an organization that still has projects', async () => {
    const { app, organizations } = build({ role: 'admin' });
    organizations.delete.mockRejectedValueOnce(new OrgRuleError('ORG_HAS_PROJECTS', 'Tire os projetos da organização antes de apagá-la'));
    expect((await app.inject({ method: 'DELETE', url: '/orgs/o1' })).json().code).toBe('ORG_HAS_PROJECTS');
    expect((await app.inject({ method: 'DELETE', url: '/orgs/o1' })).statusCode).toBe(204);
  });

  describe('organizations left without an admin (TER-1265)', () => {
    it('are listed, resolved and deleted only with organizations:update, never by membership', async () => {
      const member = build({ role: 'admin' });
      expect((await member.app.inject({ method: 'GET', url: '/orgs/without-admin' })).statusCode).toBe(403);
      expect((await member.app.inject({ method: 'POST', url: '/orgs/without-admin/o1/admin', payload: { user_id: 'u2' } })).statusCode).toBe(403);
      expect((await member.app.inject({ method: 'DELETE', url: '/orgs/without-admin/o1' })).statusCode).toBe(403);
      expect(member.organizations.appointAdmin).not.toHaveBeenCalled();
      expect((await build({ flag: false, grants: ['organizations:update'] }).app.inject({ method: 'GET', url: '/orgs/without-admin' })).statusCode).toBe(404);
    });

    it('lists them for the instance admin', async () => {
      const { app } = build({ role: null, grants: ['organizations:update'] });
      const r = await app.inject({ method: 'GET', url: '/orgs/without-admin' });
      expect(r.statusCode).toBe(200);
      expect(r.json().organizations[0]).toMatchObject({ id: 'o1', projects: 1 });
    });

    it('names a member admin, audits it and e-mails the person', async () => {
      const { app, organizations, mailer, securityEvents } = build({ role: null, grants: ['organizations:update'] });
      const r = await app.inject({ method: 'POST', url: '/orgs/without-admin/o1/admin', payload: { user_id: 'u2' } });
      expect(r.statusCode).toBe(200);
      expect(organizations.appointAdmin).toHaveBeenCalledWith('o1', 'u2');
      expect(securityEvents.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'organization.member_role', target_id: 'u2', meta: { organization_id: 'o1', role: 'admin', via: 'instance_admin' } }));
      expect(mailer.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'x@gmail.com' }));
      organizations.appointAdmin.mockRejectedValueOnce(new OrgRuleError('ORG_HAS_ADMIN', 'Esta organização já tem admin'));
      const again = await app.inject({ method: 'POST', url: '/orgs/without-admin/o1/admin', payload: { user_id: 'u2' } });
      expect([again.statusCode, again.json().code]).toEqual([409, 'ORG_HAS_ADMIN']);
    });

    it('deletes one without projects, 409 while it has some', async () => {
      const { app, organizations } = build({ role: null, grants: ['organizations:update'] });
      organizations.deleteWithoutAdmin.mockRejectedValueOnce(new OrgRuleError('ORG_HAS_PROJECTS', 'Tire os projetos da organização antes de apagá-la'));
      expect((await app.inject({ method: 'DELETE', url: '/orgs/without-admin/o1' })).statusCode).toBe(409);
      expect((await app.inject({ method: 'DELETE', url: '/orgs/without-admin/o1' })).statusCode).toBe(204);
      expect(organizations.deleteWithoutAdmin).toHaveBeenCalledWith('o1');
    });
  });
});
