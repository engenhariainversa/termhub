import type { PrismaClient } from '../prisma.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { newId } from '../../lib/ids.js';
import { LocalizedText } from '../../i18n/index.js';
import { orgCan, type OrgRole } from '../../orgs/permissions.js';

/**
 * TER-1247: organizations, their members and the projects that belong to them (spec
 * 2026-12-07-organizations-design.md). A layer over the per-owner scope: a project keeps its owner and only
 * points here. Every change to members and roles takes the organization's row lock first, so two admins
 * acting at once can never leave it without an admin.
 */

export interface Organization {
  id: string;
  name: string;
  domains: string[];
  created_by: string | null;
  created_at: string;
}

export interface Membership {
  organization: Organization;
  role: OrgRole;
}

export interface OrgMember {
  user_id: string;
  name: string;
  email: string;
  role: OrgRole;
  invited_by: string | null;
  created_at: string;
  invited_at: string | null;
  last_login_at: string | null;
}

export interface OrgProject {
  id: string;
  key: string;
  name: string;
  owner_id: string | null;
  support_enabled: boolean;
}

export type OrgRuleCode = 'NOT_FOUND' | 'ORG_LAST_ADMIN' | 'ORG_MEMBER_EXISTS' | 'ORG_HAS_PROJECTS' | 'PROJECT_IN_OTHER_ORG' | 'ORG_HAS_ADMIN';

/** An organization the person is the only admin of, and who would take over if their account went (TER-1265). */
export interface SoleAdminOrg {
  id: string;
  name: string;
  /** The oldest approver, promoted when the account is deleted; null = the organization is left without an admin. */
  successor: { user_id: string; name: string; email: string } | null;
  /** Members other than the person: none (and no project) means the organization goes with the account. */
  other_members: number;
}

/** An organization left without any admin (TER-1265), as the instance admin sees it to name one. */
export interface OrgWithoutAdmin extends Organization {
  members: Pick<OrgMember, 'user_id' | 'name' | 'email' | 'role'>[];
  projects: number;
}

/** What deleting an account did to the organizations it belonged to (TER-1265). */
export interface OrgHandover {
  /** The oldest approver who became admin because the last admin left. */
  promoted: { organization_id: string; organization_name: string; user_id: string; email: string; name: string; locale: string | null }[];
  /** Organizations with no member and no project left: deleted with the account. */
  deleted: { id: string; name: string }[];
  /** Organizations left without an admin: the instance admin names one (or deletes it). */
  orphaned: { id: string; name: string }[];
}

/**
 * Runs inside the account deletion's transaction, after the account's projects are gone and before its user
 * row (whose memberships cascade). For every organization the person belonged to, under its row lock: if
 * nobody else is left and no project points at it, it is deleted; if the person was its last admin, the
 * oldest approver becomes admin; with only collaborators left, it stays without an admin (a collaborator
 * only sees the portal, so never becomes admin on its own). Organizations are locked in id order, so two
 * deletions at once cannot deadlock.
 */
export async function handOverOrganizations(tx: Prisma.TransactionClient, userId: string): Promise<OrgHandover> {
  const out: OrgHandover = { promoted: [], deleted: [], orphaned: [] };
  const mine = await tx.organizationMember.findMany({ where: { userId }, select: { organizationId: true }, orderBy: { organizationId: 'asc' } });
  for (const { organizationId: orgId } of mine) {
    const [org] = await tx.$queryRaw<{ id: string; name: string }[]>`SELECT id, name FROM organizations WHERE id = ${orgId} FOR UPDATE`;
    if (!org) continue;
    const others = await tx.organizationMember.findMany({
      where: { organizationId: orgId, userId: { not: userId } },
      select: { userId: true, role: true, user: { select: { email: true, name: true, locale: true } } },
      orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
    });
    if (others.length === 0) {
      if ((await tx.project.count({ where: { organizationId: orgId } })) === 0) {
        await tx.organization.delete({ where: { id: orgId } });
        out.deleted.push(org);
      } else {
        out.orphaned.push(org);
      }
      continue;
    }
    if (others.some((m) => orgCan(m.role, 'manage_members'))) continue;
    const successor = others.find((m) => m.role === 'approver');
    if (!successor) {
      out.orphaned.push(org);
      continue;
    }
    await tx.organizationMember.update({ where: { organizationId_userId: { organizationId: orgId, userId: successor.userId } }, data: { role: 'admin' } });
    out.promoted.push({ organization_id: orgId, organization_name: org.name, user_id: successor.userId, email: successor.user.email, name: successor.user.name, locale: successor.user.locale });
  }
  return out;
}

export class OrgRuleError extends Error {
  /** Non-enumerable, so equality checks on the error (tests, logs) see only code and message. */
  declare readonly localized: LocalizedText;
  constructor(
    readonly code: OrgRuleCode,
    message: string | LocalizedText,
  ) {
    const localized = message instanceof LocalizedText ? message : new LocalizedText(message);
    super(localized.toString());
    Object.defineProperty(this, 'localized', { value: localized, enumerable: false });
    this.name = 'OrgRuleError';
  }
}

type OrgRow = { id: string; name: string; domains: string[]; createdBy: string | null; createdAt: Date };
const view = (o: OrgRow): Organization => ({ id: o.id, name: o.name, domains: o.domains, created_by: o.createdBy, created_at: o.createdAt.toISOString() });

const lastAdmin = () => new OrgRuleError('ORG_LAST_ADMIN', 'A organização precisa de pelo menos um admin');
const memberNotFound = () => new OrgRuleError('NOT_FOUND', 'Membro não encontrado');
const hasAdmin = () => new OrgRuleError('ORG_HAS_ADMIN', 'Esta organização já tem admin');
const projectNotFound = () => new OrgRuleError('NOT_FOUND', 'Projeto não encontrado nesta organização');

export class OrganizationsRepository {
  constructor(private db: PrismaClient) {}

  /** Creates the organization with its creator as its first admin, in one transaction. */
  async create(input: { name: string; domains: string[]; createdBy: string }): Promise<Organization> {
    const id = newId();
    const row = await this.db.$transaction(async (tx) => {
      const org = await tx.organization.create({ data: { id, name: input.name, domains: input.domains, createdBy: input.createdBy } });
      await tx.organizationMember.create({ data: { organizationId: id, userId: input.createdBy, role: 'admin', invitedBy: input.createdBy } });
      return org;
    });
    return view(row);
  }

  async findById(id: string): Promise<Organization | undefined> {
    const row = await this.db.organization.findUnique({ where: { id } });
    return row ? view(row) : undefined;
  }

  async update(id: string, patch: { name?: string; domains?: string[] }): Promise<Organization> {
    const row = await this.db.organization.update({
      where: { id },
      data: { ...(patch.name === undefined ? {} : { name: patch.name }), ...(patch.domains === undefined ? {} : { domains: patch.domains }) },
    });
    return view(row);
  }

  /** Only an organization without projects: the admin moves them back to personal first. */
  async delete(id: string): Promise<void> {
    await this.db.$transaction(async (tx) => {
      await this.lock(tx, id);
      if ((await tx.project.count({ where: { organizationId: id } })) > 0) {
        throw new OrgRuleError('ORG_HAS_PROJECTS', 'Tire os projetos da organização antes de apagá-la');
      }
      await tx.organization.delete({ where: { id } });
    });
  }

  /** The person's memberships, by organization name. */
  async listForUser(userId: string): Promise<Membership[]> {
    const rows = await this.db.organizationMember.findMany({ where: { userId }, include: { organization: true }, orderBy: { organization: { name: 'asc' } } });
    return rows.map((r) => ({ organization: view(r.organization), role: r.role }));
  }

  async membership(orgId: string, userId: string): Promise<OrgRole | null> {
    const row = await this.db.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: orgId, userId } }, select: { role: true } });
    return row?.role ?? null;
  }

  async members(orgId: string): Promise<OrgMember[]> {
    const rows = await this.db.organizationMember.findMany({
      where: { organizationId: orgId },
      include: { user: { select: { name: true, email: true, invitedAt: true, lastLoginAt: true } } },
      orderBy: [{ createdAt: 'asc' }],
    });
    return rows.map((r) => ({
      user_id: r.userId,
      name: r.user.name,
      email: r.user.email,
      role: r.role,
      invited_by: r.invitedBy,
      created_at: r.createdAt.toISOString(),
      invited_at: r.user.invitedAt?.toISOString() ?? null,
      last_login_at: r.user.lastLoginAt?.toISOString() ?? null,
    }));
  }

  async addMember(orgId: string, userId: string, role: OrgRole, invitedBy: string): Promise<void> {
    try {
      await this.db.organizationMember.create({ data: { organizationId: orgId, userId, role, invitedBy } });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new OrgRuleError('ORG_MEMBER_EXISTS', 'Essa pessoa já é membro da organização');
      throw e;
    }
  }

  async setRole(orgId: string, userId: string, role: OrgRole): Promise<void> {
    await this.db.$transaction(async (tx) => {
      await this.lock(tx, orgId);
      const current = await tx.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: orgId, userId } } });
      if (!current) throw memberNotFound();
      if (current.role === role) return;
      if (orgCan(current.role, 'manage_members') && !orgCan(role, 'manage_members')) await this.assertAnotherAdmin(tx, orgId, userId);
      await tx.organizationMember.update({ where: { organizationId_userId: { organizationId: orgId, userId } }, data: { role } });
    });
  }

  async removeMember(orgId: string, userId: string): Promise<void> {
    await this.db.$transaction(async (tx) => {
      await this.lock(tx, orgId);
      const current = await tx.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: orgId, userId } } });
      if (!current) throw memberNotFound();
      if (orgCan(current.role, 'manage_members')) await this.assertAnotherAdmin(tx, orgId, userId);
      await tx.organizationMember.delete({ where: { organizationId_userId: { organizationId: orgId, userId } } });
    });
  }

  /** The organizations where the person is the only admin, for the account deletion warning (TER-1265). */
  async soleAdminOf(userId: string): Promise<SoleAdminOrg[]> {
    const mine = await this.db.organizationMember.findMany({ where: { userId, role: 'admin' }, include: { organization: true }, orderBy: { organization: { name: 'asc' } } });
    const out: SoleAdminOrg[] = [];
    for (const m of mine) {
      const others = await this.db.organizationMember.findMany({
        where: { organizationId: m.organizationId, userId: { not: userId } },
        select: { userId: true, role: true, user: { select: { name: true, email: true } } },
        orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
      });
      if (others.some((o) => orgCan(o.role, 'manage_members'))) continue;
      const next = others.find((o) => o.role === 'approver');
      out.push({
        id: m.organizationId,
        name: m.organization.name,
        successor: next ? { user_id: next.userId, name: next.user.name, email: next.user.email } : null,
        other_members: others.length,
      });
    }
    return out;
  }

  /** Organizations with no admin left (TER-1265): what the instance admin resolves. */
  async withoutAdmin(): Promise<OrgWithoutAdmin[]> {
    const rows = await this.db.organization.findMany({
      where: { members: { none: { role: 'admin' } } },
      include: {
        members: { include: { user: { select: { name: true, email: true } } }, orderBy: [{ createdAt: 'asc' }] },
        _count: { select: { projects: true } },
      },
      orderBy: { name: 'asc' },
    });
    return rows.map((o) => ({
      ...view(o),
      members: o.members.map((m) => ({ user_id: m.userId, name: m.user.name, email: m.user.email, role: m.role })),
      projects: o._count.projects,
    }));
  }

  async hasAdmin(orgId: string): Promise<boolean> {
    return (await this.db.organizationMember.count({ where: { organizationId: orgId, role: 'admin' } })) > 0;
  }

  /**
   * The instance admin names an admin among the members of an organization left without one (TER-1265).
   * Refused once it has an admin again (409 ORG_HAS_ADMIN): the instance admin never takes over a healthy one.
   */
  async appointAdmin(orgId: string, userId: string): Promise<void> {
    await this.db.$transaction(async (tx) => {
      await this.lock(tx, orgId);
      if ((await tx.organizationMember.count({ where: { organizationId: orgId, role: 'admin' } })) > 0) throw hasAdmin();
      const r = await tx.organizationMember.updateMany({ where: { organizationId: orgId, userId }, data: { role: 'admin' } });
      if (r.count === 0) throw memberNotFound();
    });
  }

  /** The instance admin deletes an organization left without an admin, only when it has no projects (TER-1265). */
  async deleteWithoutAdmin(orgId: string): Promise<void> {
    await this.db.$transaction(async (tx) => {
      await this.lock(tx, orgId);
      if ((await tx.organizationMember.count({ where: { organizationId: orgId, role: 'admin' } })) > 0) throw hasAdmin();
      if ((await tx.project.count({ where: { organizationId: orgId } })) > 0) {
        throw new OrgRuleError('ORG_HAS_PROJECTS', 'Tire os projetos da organização antes de apagá-la');
      }
      await tx.organization.delete({ where: { id: orgId } });
    });
  }

  async projects(orgId: string): Promise<OrgProject[]> {
    const rows = await this.db.project.findMany({
      where: { organizationId: orgId },
      select: { id: true, key: true, name: true, ownerId: true, supportEnabled: true },
      orderBy: { name: 'asc' },
    });
    return rows.map((p) => ({ id: p.id, key: p.key, name: p.name, owner_id: p.ownerId, support_enabled: p.supportEnabled }));
  }

  /** Moves a personal project into the organization; a project of another organization stays where it is. */
  async attachProject(orgId: string, projectId: string): Promise<void> {
    const r = await this.db.project.updateMany({ where: { id: projectId, OR: [{ organizationId: null }, { organizationId: orgId }] }, data: { organizationId: orgId } });
    if (r.count === 0) {
      const exists = await this.db.project.count({ where: { id: projectId } });
      throw exists ? new OrgRuleError('PROJECT_IN_OTHER_ORG', 'O projeto já pertence a outra organização') : projectNotFound();
    }
  }

  /** Back to personal; it stops accepting tickets. */
  async detachProject(orgId: string, projectId: string): Promise<void> {
    const r = await this.db.project.updateMany({ where: { id: projectId, organizationId: orgId }, data: { organizationId: null, supportEnabled: false } });
    if (r.count === 0) throw projectNotFound();
  }

  async setSupport(orgId: string, projectId: string, enabled: boolean): Promise<void> {
    const r = await this.db.project.updateMany({ where: { id: projectId, organizationId: orgId }, data: { supportEnabled: enabled } });
    if (r.count === 0) throw projectNotFound();
  }

  private async lock(tx: Prisma.TransactionClient, orgId: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM organizations WHERE id = ${orgId} FOR UPDATE`;
    if (rows.length === 0) throw new OrgRuleError('NOT_FOUND', 'Organização não encontrada');
  }

  private async assertAnotherAdmin(tx: Prisma.TransactionClient, orgId: string, leaving: string): Promise<void> {
    const others = await tx.organizationMember.count({ where: { organizationId: orgId, role: 'admin', userId: { not: leaving } } });
    if (others === 0) throw lastAdmin();
  }
}
