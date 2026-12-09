import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AccessAllowlist } from '../cloudflare/access.js';
import { config } from '../config.js';
import type { Repositories } from '../db/repositories/index.js';
import { OrgRuleError } from '../db/repositories/organizations.js';
import type { User } from '../db/repositories/types.js';
import type { Mailer } from '../email/mailer.js';
import { orgAdminPromotedMail, orgInviteMail } from '../email/templates.js';
import { requireFeature } from '../features/flags.js';
import { localeOf, msg, t, tk, type Locale } from '../i18n/index.js';
import { audit } from '../auth/audit.js';
import { sendInvite } from '../auth/invite.js';
import { scoped } from '../auth/scope.js';
import { canAccess } from '../auth/permissions.js';
import { forbidden, HttpError, notFound } from '../lib/errors.js';
import { memberDomainOk, normalizeDomain } from '../orgs/domains.js';
import { ORG_ROLES, orgCan, type OrgRole } from '../orgs/permissions.js';
import { orgFor } from '../orgs/scope.js';
import { supportRulesSchema } from '../support/rules.js';

/** The system role of a person who exists only because an organization invited them (migration 20261207120000). */
export const ORG_MEMBER_ROLE = 'ORG_MEMBER';

const ROLE_LABELS: Record<OrgRole, string> = { admin: tk('Admin'), approver: tk('Aprovador'), collaborator: tk('Colaborador') };
const roleLabel = (role: OrgRole, locale: Locale) => t(locale, ROLE_LABELS[role]);

const idParam = z.object({ id: z.string().min(1).max(64) });
const memberParams = z.object({ id: z.string().min(1).max(64), userId: z.string().min(1).max(64) });
const projectParams = z.object({ id: z.string().min(1).max(64), projectId: z.string().min(1).max(64) });
const domainsField = z.array(z.string().max(253)).max(20);
const createBody = z.object({ name: z.string().trim().min(1).max(80), domains: domainsField.default([]) });
const patchBody = z.object({ name: z.string().trim().min(1).max(80).optional(), domains: domainsField.optional() });
const memberBody = z.object({ email: z.string().trim().toLowerCase().email().max(254), role: z.enum(ORG_ROLES) });
const roleBody = z.object({ role: z.enum(ORG_ROLES) });
const projectBody = z.object({ project_id: z.string().min(1).max(64) });
const supportBody = z.object({ support_enabled: z.boolean() });
const appointBody = z.object({ user_id: z.string().min(1).max(64) });

/**
 * A grant of the instance matrix, checked after the plugin's feature gate: declared through `config.resource`
 * it would run in the global auth hook, before the flag, and a 403 would tell a person with the flag off that
 * the route exists.
 */
function requireGrant(repos: Repositories, resource: string, action: string) {
  return {
    preHandler: async (request: FastifyRequest) => {
      if (!(await canAccess(repos, request.user, resource, action))) {
        throw forbidden(msg('Sem permissão: {{permission}}', { permission: `${resource}:${action}` }));
      }
    },
  };
}

export interface OrgRouteDeps {
  mailer: Mailer;
  access: AccessAllowlist;
}

function domainsOf(raw: string[]): string[] {
  const out: string[] = [];
  for (const d of raw) {
    const n = normalizeDomain(d);
    if (!n) throw new HttpError(400, 'Domínio inválido: use algo como empresa.com.br', 'ORG_DOMAIN_INVALID');
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

const domainError = (domains: string[]) =>
  domains.length === 0
    ? new HttpError(400, 'Cadastre os domínios de e-mail da organização antes de adicionar colaboradores', 'ORG_DOMAIN')
    : new HttpError(400, msg('Só e-mails de {{domains}} podem entrar como colaborador', { domains: domains.join(', ') }), 'ORG_DOMAIN');

async function rule<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof OrgRuleError) throw new HttpError(e.code === 'NOT_FOUND' ? 404 : 409, e.localized, e.code);
    throw e;
  }
}

/**
 * TER-1247: organizations, their members and their projects (spec 2026-12-07-organizations-design.md). The
 * gate is the membership, not the instance matrix: a collaborator invited with ORG_MEMBER has no grant and
 * still reaches their organization, so this plugin is registered like /account (any signed-in person), and
 * only the routes that act on instance-owned things declare a resource. Behind the `organizations` flag.
 */
export async function orgRoutes(app: FastifyInstance, repos: Repositories, deps: OrgRouteDeps) {
  app.addHook('preHandler', requireFeature('organizations', repos));
  const CREATE = requireGrant(repos, 'organizations', 'create');
  const PROJECT_WRITE = requireGrant(repos, 'projects', 'update');
  const me = (request: FastifyRequest): User => request.user!;

  app.get('/', async (request) => {
    const memberships = await repos.organizations.listForUser(me(request).id);
    return { organizations: memberships.map((m) => ({ ...m.organization, role: m.role })) };
  });

  app.post('/', CREATE, async (request, reply) => {
    const body = createBody.parse(request.body);
    const org = await repos.organizations.create({ name: body.name, domains: domainsOf(body.domains), createdBy: me(request).id });
    await audit(repos, request, 'organization.create', { target: { type: 'organization', id: org.id, label: org.name } });
    return reply.code(201).send({ organization: { ...org, role: 'admin' } });
  });

  // ---------- organizations left without an admin (TER-1265): the instance admin resolves them ----------

  const RESCUE = requireGrant(repos, 'organizations', 'update');

  app.get('/without-admin', RESCUE, async () => ({ organizations: await repos.organizations.withoutAdmin() }));

  /** Names one of its members admin; only while it has none (409 ORG_HAS_ADMIN). The new admin gets an e-mail. */
  app.post('/without-admin/:id/admin', RESCUE, async (request) => {
    const { id } = idParam.parse(request.params);
    const { user_id } = appointBody.parse(request.body);
    const org = await repos.organizations.findById(id);
    if (!org) throw notFound('Organização não encontrada');
    await rule(() => repos.organizations.appointAdmin(id, user_id));
    const user = await repos.users.findById(user_id);
    await audit(repos, request, 'organization.member_role', { target: { type: 'user', id: user_id, label: user?.email ?? null }, meta: { organization_id: id, role: 'admin', via: 'instance_admin' } });
    if (user) {
      await deps.mailer.send(orgAdminPromotedMail(user.email, { orgName: org.name, reason: 'instance_admin', appUrl: config.publicUrl }, localeOf(user.locale))).catch(() => {
        request.log.warn({ userId: user_id, orgId: id }, 'org rescue: e-mail failed');
      });
    }
    return { ok: true };
  });

  /** Deletes an organization left without an admin, only when no project points at it. */
  app.delete('/without-admin/:id', RESCUE, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const org = await repos.organizations.findById(id);
    if (!org) throw notFound('Organização não encontrada');
    await rule(() => repos.organizations.deleteWithoutAdmin(id));
    await audit(repos, request, 'organization.delete', { target: { type: 'organization', id, label: org.name }, meta: { via: 'instance_admin' } });
    return reply.code(204).send();
  });

  app.patch('/:id', async (request) => {
    const { id } = idParam.parse(request.params);
    const body = patchBody.parse(request.body);
    await orgFor(repos, me(request), id, 'manage_rules');
    const org = await repos.organizations.update(id, { name: body.name, domains: body.domains === undefined ? undefined : domainsOf(body.domains) });
    await audit(repos, request, 'organization.update', { target: { type: 'organization', id, label: org.name }, meta: { domains: org.domains.length } });
    return { organization: org };
  });

  app.delete('/:id', async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const { org } = await orgFor(repos, me(request), id, 'manage_rules');
    await rule(() => repos.organizations.delete(id));
    await audit(repos, request, 'organization.delete', { target: { type: 'organization', id, label: org.name } });
    return reply.code(204).send();
  });

  // ---------- ticket triage (TER-1249) ----------

  /** The organization's triage rules: every member reads them (the portal and the dashboard explain them). */
  app.get('/:id/support-rules', async (request) => {
    const { id } = idParam.parse(request.params);
    await orgFor(repos, me(request), id, 'open_tickets');
    return { rules: await repos.supportTickets.rules(id) };
  });

  /** Admins change them; the next tickets follow, the ones already triaged keep their action. */
  app.put('/:id/support-rules', async (request) => {
    const { id } = idParam.parse(request.params);
    const body = supportRulesSchema.parse(request.body);
    const { org } = await orgFor(repos, me(request), id, 'manage_rules');
    const rules = await repos.supportTickets.setRules(id, body);
    await audit(repos, request, 'organization.support_rules', { target: { type: 'organization', id, label: org.name }, meta: { ...rules.actions, guidance: rules.guidance.length > 0 } });
    return { rules };
  });

  // ---------- members ----------

  app.get('/:id/members', async (request) => {
    const { id } = idParam.parse(request.params);
    await orgFor(repos, me(request), id, 'manage_members');
    return { members: await repos.organizations.members(id) };
  });

  /**
   * Adds a person by e-mail. A collaborator must be of one of the organization's domains. An existing account
   * only gains the membership (its instance role never changes); a new one is created with ORG_MEMBER (no
   * grant in the main app) and gets the invite (Cloudflare Access allowlist + e-mail).
   */
  app.post('/:id/members', async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const body = memberBody.parse(request.body);
    const { org } = await orgFor(repos, me(request), id, 'manage_members');
    if (!memberDomainOk(body.role, body.email, org.domains)) throw domainError(org.domains);
    const invitedBy = me(request).name || me(request).email;
    let user = await repos.users.findByEmail(body.email);
    const newAccount = !user;
    const memberRole = newAccount ? await repos.roles.findByName(ORG_MEMBER_ROLE) : undefined;
    if (newAccount && !memberRole) throw new HttpError(500, 'Role de membro de organização ausente', 'ORG_MEMBER_ROLE_MISSING');
    if (!user) user = await repos.users.create({ email: body.email, name: body.email.split('@')[0]!, role_id: memberRole!.id, role: 'member', invited_at: new Date() });
    await rule(() => repos.organizations.addMember(id, user.id, body.role, me(request).id));
    const locale = localeOf(user.locale);
    const mail = (accessAllowlisted: boolean) =>
      orgInviteMail(user.email, { invitedBy, orgName: org.name, roleLabel: roleLabel(body.role, locale), appUrl: config.publicUrl, newAccount, accessAllowlisted }, locale);
    let effects: { access?: unknown; mail: { sent: boolean; error?: string } };
    if (memberRole) {
      effects = await sendInvite(deps, user, memberRole, invitedBy, request.log, mail);
    } else {
      effects = { mail: { sent: false } };
      try {
        await deps.mailer.send(mail(false));
        effects.mail.sent = true;
      } catch (err) {
        effects.mail.error = err instanceof Error ? err.message : String(err);
        request.log.warn({ userId: user.id, orgId: id }, 'org member: e-mail failed');
      }
    }
    await audit(repos, request, 'organization.member_add', { target: { type: 'user', id: user.id, label: user.email }, meta: { organization_id: id, role: body.role, new_account: newAccount } });
    return reply.code(201).send({ member: { user_id: user.id, email: user.email, name: user.name, role: body.role }, new_account: newAccount, ...effects });
  });

  app.patch('/:id/members/:userId', async (request) => {
    const { id, userId } = memberParams.parse(request.params);
    const { role } = roleBody.parse(request.body);
    const { org } = await orgFor(repos, me(request), id, 'manage_members');
    const user = await repos.users.findById(userId);
    if (!user) throw notFound('Membro não encontrado');
    if (!memberDomainOk(role, user.email, org.domains)) throw domainError(org.domains);
    await rule(() => repos.organizations.setRole(id, userId, role));
    await audit(repos, request, 'organization.member_role', { target: { type: 'user', id: userId, label: user.email }, meta: { organization_id: id, role } });
    return { ok: true };
  });

  /** An admin removes a member, or a member leaves. The last admin can do neither (409 ORG_LAST_ADMIN). */
  app.delete('/:id/members/:userId', async (request, reply) => {
    const { id, userId } = memberParams.parse(request.params);
    const { role } = await orgFor(repos, me(request), id);
    if (userId !== me(request).id && !orgCan(role, 'manage_members')) throw forbidden('Sem permissão nesta organização');
    await rule(() => repos.organizations.removeMember(id, userId));
    await audit(repos, request, 'organization.member_remove', { target: { type: 'user', id: userId }, meta: { organization_id: id, self: userId === me(request).id } });
    return reply.code(204).send();
  });

  // ---------- projects ----------

  app.get('/:id/projects', async (request) => {
    const { id } = idParam.parse(request.params);
    await orgFor(repos, me(request), id, 'manage_projects');
    return { projects: await repos.organizations.projects(id) };
  });

  /** The project's own owner moves it in or out (never someone else's, never through "view as"). */
  const ownProject = async (request: FastifyRequest, projectId: string) => {
    const { project } = await scoped(repos, request).project(projectId);
    if (project.owner_id !== me(request).id) throw notFound('Projeto não encontrado');
    return project;
  };

  app.post('/:id/projects', PROJECT_WRITE, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const { project_id } = projectBody.parse(request.body);
    await orgFor(repos, me(request), id, 'manage_projects');
    const project = await ownProject(request, project_id);
    await rule(() => repos.organizations.attachProject(id, project.id));
    await audit(repos, request, 'organization.project_attach', { target: { type: 'project', id: project.id, label: project.name }, meta: { organization_id: id } });
    return reply.code(204).send();
  });

  app.delete('/:id/projects/:projectId', PROJECT_WRITE, async (request, reply) => {
    const { id, projectId } = projectParams.parse(request.params);
    await orgFor(repos, me(request), id, 'manage_projects');
    const project = await ownProject(request, projectId);
    await rule(() => repos.organizations.detachProject(id, project.id));
    await audit(repos, request, 'organization.project_detach', { target: { type: 'project', id: project.id, label: project.name }, meta: { organization_id: id } });
    return reply.code(204).send();
  });

  app.patch('/:id/projects/:projectId', async (request) => {
    const { id, projectId } = projectParams.parse(request.params);
    const { support_enabled } = supportBody.parse(request.body);
    await orgFor(repos, me(request), id, 'manage_projects');
    await rule(() => repos.organizations.setSupport(id, projectId, support_enabled));
    return { ok: true };
  });
}
