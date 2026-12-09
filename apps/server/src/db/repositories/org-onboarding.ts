import type { PrismaClient } from '../prisma.js';
import { readOnboardingState, type OnboardingState } from '../../orgs/onboarding.js';

/**
 * TER-1269: what the guided onboarding of an organization reads and keeps. Members and projects come from
 * `OrganizationsRepository`; this one adds the stored state and the accounts and integrations of every member
 * that were made exclusive to the organization (an admin sees the count, never the rows of another owner).
 */
export class OrgOnboardingRepository {
  constructor(private db: PrismaClient) {}

  async state(orgId: string): Promise<OnboardingState> {
    const row = await this.db.organization.findUnique({ where: { id: orgId }, select: { onboarding: true } });
    return readOnboardingState(row?.onboarding);
  }

  async saveState(orgId: string, state: OnboardingState): Promise<OnboardingState> {
    await this.db.organization.update({ where: { id: orgId }, data: { onboarding: state as object } });
    return state;
  }

  async counts(orgId: string): Promise<{ ai_accounts: number; github_integrations: number }> {
    const [ai, github] = await Promise.all([
      this.db.aiAccount.count({ where: { exclusiveOrganizationId: orgId } }),
      this.db.integration.count({ where: { organizationId: orgId, provider: 'github' } }),
    ]);
    return { ai_accounts: ai, github_integrations: github };
  }
}
