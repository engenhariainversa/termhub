import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '../../generated/prisma/client.js';
import { newId } from '../../lib/ids.js';
import { OrganizationsRepository } from './organizations.js';
import { OrgOnboardingRepository } from './org-onboarding.js';

// Needs a migrated Postgres: TERMHUB_DB_TESTS=1 DATABASE_URL=… (see README → Development).
describe.skipIf(process.env.TERMHUB_DB_TESTS !== '1')('OrgOnboardingRepository (Postgres)', () => {
  let db: PrismaClient;
  let orgs: OrganizationsRepository;
  let repo: OrgOnboardingRepository;
  const ana = `onb-ana-${newId()}`;
  const orgIds: string[] = [];
  const integrationIds: string[] = [];

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
    orgs = new OrganizationsRepository(db);
    repo = new OrgOnboardingRepository(db);
    await db.user.create({ data: { id: ana, email: `${ana}@test.local`, name: ana } });
  });

  afterAll(async () => {
    await db.integration.deleteMany({ where: { id: { in: integrationIds } } });
    await db.organization.deleteMany({ where: { id: { in: orgIds } } });
    await db.user.deleteMany({ where: { id: ana } });
    await db?.$disconnect();
  });

  it('starts empty, then keeps skipped steps and the governance review', async () => {
    const o = await orgs.create({ name: 'Onb', domains: [], createdBy: ana });
    orgIds.push(o.id);
    expect(await repo.state(o.id)).toEqual({ skipped: [], governance_reviewed_at: null });
    await repo.saveState(o.id, { skipped: ['people'], governance_reviewed_at: '2026-12-09T10:00:00.000Z' });
    expect(await repo.state(o.id)).toEqual({ skipped: ['people'], governance_reviewed_at: '2026-12-09T10:00:00.000Z' });
  });

  it('counts only the GitHub integrations of the organization', async () => {
    const o = await orgs.create({ name: 'Onb2', domains: [], createdBy: ana });
    orgIds.push(o.id);
    const make = async (provider: 'github' | 'linear', organizationId: string | null) => {
      const id = newId();
      integrationIds.push(id);
      await db.integration.create({ data: { id, provider, name: id, secret: 'x', ownerId: ana, organizationId } });
    };
    await make('github', o.id);
    await make('linear', o.id);
    await make('github', null);
    expect(await repo.counts(o.id)).toEqual({ ai_accounts: 0, github_integrations: 1 });
  });
});
