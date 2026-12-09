import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '../../generated/prisma/client.js';
import { newId } from '../../lib/ids.js';
import { handOverOrganizations, OrganizationsRepository } from './organizations.js';

// Needs a migrated Postgres: TERMHUB_DB_TESTS=1 DATABASE_URL=… (see README → Development).
describe.skipIf(process.env.TERMHUB_DB_TESTS !== '1')('OrganizationsRepository (Postgres)', () => {
  let db: PrismaClient;
  let repo: OrganizationsRepository;
  const run = newId().slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
  const [ana, bia, caio, dan, eva] = ['ana', 'bia', 'caio', 'dan', 'eva'].map((n) => `org-${n}-${newId()}`);
  const orgIds: string[] = [];
  const projectIds: string[] = [];

  const project = async (owner: string, n: number) => {
    const id = newId();
    projectIds.push(id);
    await db.project.create({ data: { id, ownerId: owner, key: `O${run}${n}`.slice(0, 10), name: `P${n}` } });
    return id;
  };
  const org = async (name: string, by = ana) => {
    const o = await repo.create({ name, domains: ['acme.com'], createdBy: by });
    orgIds.push(o.id);
    return o;
  };

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
    repo = new OrganizationsRepository(db);
    for (const id of [ana, bia, caio, dan, eva]) await db.user.create({ data: { id, email: `${id}@test.local`, name: id } });
  });

  afterAll(async () => {
    await db.project.deleteMany({ where: { id: { in: projectIds } } });
    await db.organization.deleteMany({ where: { id: { in: orgIds } } });
    await db.user.deleteMany({ where: { id: { in: [ana, bia, caio, dan, eva] } } });
    await db?.$disconnect();
  });

  it('makes the creator its first admin', async () => {
    const o = await org('Acme');
    expect(o.domains).toEqual(['acme.com']);
    expect(await repo.membership(o.id, ana)).toBe('admin');
    expect((await repo.listForUser(ana)).map((m) => [m.organization.id, m.role])).toContainEqual([o.id, 'admin']);
  });

  it('refuses a second membership of the same person', async () => {
    const o = await org('Dup');
    await repo.addMember(o.id, bia, 'collaborator', ana);
    await expect(repo.addMember(o.id, bia, 'approver', ana)).rejects.toMatchObject({ code: 'ORG_MEMBER_EXISTS' });
  });

  it('never leaves an organization without an admin', async () => {
    const o = await org('Admins');
    await expect(repo.setRole(o.id, ana, 'approver')).rejects.toMatchObject({ code: 'ORG_LAST_ADMIN' });
    await expect(repo.removeMember(o.id, ana)).rejects.toMatchObject({ code: 'ORG_LAST_ADMIN' });
    await repo.addMember(o.id, bia, 'admin', ana);
    await repo.setRole(o.id, ana, 'collaborator');
    expect(await repo.membership(o.id, ana)).toBe('collaborator');
    await expect(repo.removeMember(o.id, bia)).rejects.toMatchObject({ code: 'ORG_LAST_ADMIN' });
    await repo.removeMember(o.id, ana);
    expect(await repo.membership(o.id, ana)).toBeNull();
    await expect(repo.removeMember(o.id, caio)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('keeps organizations apart', async () => {
    const a = await org('A');
    const b = await org('B', bia);
    expect(await repo.membership(b.id, ana)).toBeNull();
    const p = await project(ana, 1);
    await repo.attachProject(a.id, p);
    await expect(repo.attachProject(b.id, p)).rejects.toMatchObject({ code: 'PROJECT_IN_OTHER_ORG' });
    await expect(repo.setSupport(b.id, p, true)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await repo.projects(b.id)).map((x) => x.id)).not.toContain(p);
  });

  it('attaches, enables tickets, detaches (clearing tickets) and deletes only an empty organization', async () => {
    const o = await org('Life');
    const p = await project(ana, 2);
    await repo.attachProject(o.id, p);
    await repo.attachProject(o.id, p); // idempotent
    await repo.setSupport(o.id, p, true);
    expect(await repo.projects(o.id)).toEqual([expect.objectContaining({ id: p, support_enabled: true, owner_id: ana })]);
    await expect(repo.delete(o.id)).rejects.toMatchObject({ code: 'ORG_HAS_PROJECTS' });
    await repo.detachProject(o.id, p);
    expect(await db.project.findUnique({ where: { id: p }, select: { organizationId: true, supportEnabled: true } })).toEqual({ organizationId: null, supportEnabled: false });
    await repo.addMember(o.id, bia, 'collaborator', ana);
    await repo.delete(o.id);
    expect(await repo.findById(o.id)).toBeUndefined();
    expect(await repo.membership(o.id, bia)).toBeNull();
  });

  it('lists members with who they are', async () => {
    const o = await org('Members');
    await repo.addMember(o.id, caio, 'approver', ana);
    expect(await repo.members(o.id)).toEqual([
      expect.objectContaining({ user_id: ana, role: 'admin', email: `${ana}@test.local` }),
      expect.objectContaining({ user_id: caio, role: 'approver', invited_by: ana }),
    ]);
  });

  it('returns accounts and integrations to their owner when the organization goes', async () => {
    const o = await org('Gone');
    const integration = await db.integration.create({ data: { id: newId(), provider: 'github', name: 'gh', secret: 'x', ownerId: ana, organizationId: o.id } });
    await repo.delete(o.id);
    expect((await db.integration.findUnique({ where: { id: integration.id } }))?.organizationId).toBeNull();
    await db.integration.delete({ where: { id: integration.id } });
  });

  describe('when an account is deleted (TER-1265)', () => {
    /** The purge's step, then the membership cascade the user row's delete would do. */
    const leave = async (userId: string) => {
      const out = await db.$transaction((tx) => handOverOrganizations(tx, userId));
      await db.organizationMember.deleteMany({ where: { userId } });
      return out;
    };

    it('promotes the oldest approver when the last admin goes, never a collaborator', async () => {
      const o = await org('Handover', dan);
      await repo.addMember(o.id, bia, 'collaborator', dan);
      await repo.addMember(o.id, caio, 'approver', dan);
      await repo.addMember(o.id, eva, 'approver', dan);
      expect(await repo.soleAdminOf(dan)).toContainEqual(expect.objectContaining({ id: o.id, successor: expect.objectContaining({ user_id: caio }), other_members: 3 }));
      const out = await leave(dan);
      expect(out.promoted).toContainEqual(expect.objectContaining({ organization_id: o.id, user_id: caio, email: `${caio}@test.local` }));
      expect(await repo.membership(o.id, caio)).toBe('admin');
      expect(await repo.membership(o.id, eva)).toBe('approver');
      expect(await repo.membership(o.id, bia)).toBe('collaborator');
      expect((await repo.withoutAdmin()).map((x) => x.id)).not.toContain(o.id);
    });

    it('leaves it without an admin when only collaborators remain; the instance admin names one or deletes it', async () => {
      const o = await org('Orphan', dan);
      await repo.addMember(o.id, bia, 'collaborator', dan);
      expect(await repo.soleAdminOf(dan)).toContainEqual(expect.objectContaining({ id: o.id, successor: null, other_members: 1 }));
      const out = await leave(dan);
      expect(out.orphaned).toContainEqual({ id: o.id, name: 'Orphan' });
      expect(out.promoted.map((p) => p.organization_id)).not.toContain(o.id);
      expect(await repo.hasAdmin(o.id)).toBe(false);
      const listed = (await repo.withoutAdmin()).find((x) => x.id === o.id);
      expect(listed).toMatchObject({ projects: 0, members: [expect.objectContaining({ user_id: bia, role: 'collaborator' })] });

      await expect(repo.appointAdmin(o.id, eva)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await repo.appointAdmin(o.id, bia);
      expect(await repo.membership(o.id, bia)).toBe('admin');
      await expect(repo.appointAdmin(o.id, bia)).rejects.toMatchObject({ code: 'ORG_HAS_ADMIN' });
      await expect(repo.deleteWithoutAdmin(o.id)).rejects.toMatchObject({ code: 'ORG_HAS_ADMIN' });
    });

    it('deletes an organization with no member and no project left; keeps one that still has projects', async () => {
      const empty = await org('Empty', dan);
      const withProject = await org('Kept', dan);
      const p = await project(ana, 9);
      await repo.attachProject(withProject.id, p);
      const out = await leave(dan);
      expect(out.deleted).toContainEqual({ id: empty.id, name: 'Empty' });
      expect(await repo.findById(empty.id)).toBeUndefined();
      expect(out.orphaned).toContainEqual({ id: withProject.id, name: 'Kept' });
      await expect(repo.deleteWithoutAdmin(withProject.id)).rejects.toMatchObject({ code: 'ORG_HAS_PROJECTS' });
      await repo.detachProject(withProject.id, p);
      await repo.deleteWithoutAdmin(withProject.id);
      expect(await repo.findById(withProject.id)).toBeUndefined();
    });

    it('changes nothing where another admin stays', async () => {
      const o = await org('TwoAdmins', dan);
      await repo.addMember(o.id, eva, 'admin', dan);
      await repo.addMember(o.id, caio, 'approver', dan);
      expect((await repo.soleAdminOf(dan)).map((x) => x.id)).not.toContain(o.id);
      const out = await leave(dan);
      expect([...out.promoted.map((x) => x.organization_id), ...out.orphaned.map((x) => x.id), ...out.deleted.map((x) => x.id)]).not.toContain(o.id);
      expect(await repo.membership(o.id, caio)).toBe('approver');
    });
  });
});
