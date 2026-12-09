import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../auth/audit.js';
import { sendInvite } from '../auth/invite.js';
import { config } from '../config.js';
import type { Repositories } from '../db/repositories/index.js';
import type { User } from '../db/repositories/types.js';
import { orgInviteMail } from '../email/templates.js';
import { requireFeature } from '../features/flags.js';
import { localeOf, t, tk } from '../i18n/index.js';
import { HttpError, notFound } from '../lib/errors.js';
import { memberCounts, onboardingChecklist, SKIPPABLE_STEPS } from '../orgs/onboarding.js';
import type { OrgRole } from '../orgs/permissions.js';
import { orgFor } from '../orgs/scope.js';
import { ORG_MEMBER_ROLE, type OrgRouteDeps } from './orgs.js';

const idParam = z.object({ id: z.string().min(1).max(64) });
const memberParams = z.object({ id: z.string().min(1).max(64), userId: z.string().min(1).max(64) });
const stateBody = z
  .object({
    skipped: z.array(z.enum(SKIPPABLE_STEPS)).max(SKIPPABLE_STEPS.length).optional(),
    governance_reviewed: z.boolean().optional(),
  })
  .strict();

const ROLE_LABELS: Record<OrgRole, string> = { admin: tk('Admin'), approver: tk('Aprovador'), collaborator: tk('Colaborador') };

/**
 * TER-1269: the guided onboarding of an organization (spec 2026-12-07-organizations-design.md, card TER-1269) and
 * the invite resend its "people" step offers. Registered under `/orgs` next to `orgRoutes`, behind the same flag,
 * and gated by the membership like it: the onboarding is the admins' (`manage_rules`), the resend
 * `manage_members`.
 */
export async function orgOnboardingRoutes(app: FastifyInstance, repos: Repositories, deps: OrgRouteDeps) {
  app.addHook('preHandler', requireFeature('organizations', repos));
  const me = (request: FastifyRequest): User => request.user!;

  /** Everything the walkthrough and the "ready" checklist need, computed from what exists. */
  const view = async (orgId: string) => {
    const [org, members, projects, counts, state] = await Promise.all([
      repos.organizations.findById(orgId),
      repos.organizations.members(orgId),
      repos.organizations.projects(orgId),
      repos.orgOnboarding.counts(orgId),
      repos.orgOnboarding.state(orgId),
    ]);
    if (!org) throw notFound('Organização não encontrada');
    const setups = await Promise.all(projects.map((p) => repos.projectSetup.get(p.id)));
    const members_ = memberCounts(members);
    const projectRows = projects.map((p, i) => {
      const data = setups[i]!.data;
      return {
        ...p,
        repo: data.repo?.full_name ?? null,
        automation_enabled: data.automation.enabled,
        autonomy: data.automation.autonomy,
      };
    });
    const checklist = onboardingChecklist({ domains: org.domains.length, members: members_, projects: projectRows, ...counts }, state);
    return { organization: org, state, checklist, members: members_, projects: projectRows, ...counts };
  };

  app.get('/:id/onboarding', async (request) => {
    const { id } = idParam.parse(request.params);
    await orgFor(repos, me(request), id, 'manage_rules');
    return view(id);
  });

  /** Skip (or bring back) steps, and mark the governance step as reviewed. */
  app.put('/:id/onboarding', async (request) => {
    const { id } = idParam.parse(request.params);
    const body = stateBody.parse(request.body);
    await orgFor(repos, me(request), id, 'manage_rules');
    const current = await repos.orgOnboarding.state(id);
    await repos.orgOnboarding.saveState(id, {
      skipped: body.skipped ?? current.skipped,
      governance_reviewed_at: body.governance_reviewed === undefined ? current.governance_reviewed_at : body.governance_reviewed ? new Date().toISOString() : null,
    });
    return view(id);
  });

  /**
   * Sends a pending member's invite again: the same organization e-mail and, for someone who never signed in, the
   * Cloudflare Access allowlist once more. A member who already signed in has nothing to accept (409).
   */
  app.post('/:id/members/:userId/invite', async (request) => {
    const { id, userId } = memberParams.parse(request.params);
    const { org } = await orgFor(repos, me(request), id, 'manage_members');
    const role = await repos.organizations.membership(id, userId);
    const user = role ? await repos.users.findById(userId) : undefined;
    if (!role || !user) throw notFound('Membro não encontrado');
    if (user.last_login_at) throw new HttpError(409, 'Essa pessoa já entrou no termhub: não há convite pendente', 'ORG_INVITE_ACCEPTED');
    const instanceRole = (user.role_id ? await repos.roles.findById(user.role_id) : undefined) ?? (await repos.roles.findByName(ORG_MEMBER_ROLE));
    if (!instanceRole) throw new HttpError(500, 'Role de membro de organização ausente', 'ORG_MEMBER_ROLE_MISSING');
    const invitedBy = me(request).name || me(request).email;
    const locale = localeOf(user.locale);
    const effects = await sendInvite(deps, user, instanceRole, invitedBy, request.log, (accessAllowlisted) =>
      orgInviteMail(user.email, { invitedBy, orgName: org.name, roleLabel: t(locale, ROLE_LABELS[role]), appUrl: config.publicUrl, newAccount: true, accessAllowlisted }, locale),
    );
    await audit(repos, request, 'organization.member_reinvite', { target: { type: 'user', id: user.id, label: user.email }, meta: { organization_id: id, mail_sent: effects.mail.sent } });
    return { ok: true, ...effects };
  });
}
