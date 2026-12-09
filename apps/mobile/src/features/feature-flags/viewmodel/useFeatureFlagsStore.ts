// The app's one feature-flags store, over the real API singleton and the session store, and the hook
// a screen behind a flag reads (TER-1040): `if (!useFeatureFlag('subscriptions')) return null`.
import { api } from '@/services/api';
import { useSessionStore } from '@/features/session/viewmodel/useSessionStore';
import { mayApprove, portalOnly } from '@/features/support/model/portal';
import type { TMeOrganization } from '@/services/api/contract';
import { createFeatureFlagsStore, type FeatureFlag } from './createFeatureFlagsStore';

const NO_ORGS: TMeOrganization[] = [];

export const useFeatureFlagsStore = createFeatureFlagsStore({ api, session: () => useSessionStore.getState() });

/** Whether `flag` is on for the signed-in person; off until the server says otherwise. */
export function useFeatureFlag(flag: FeatureFlag): boolean {
  return useFeatureFlagsStore((s) => s.flags[flag]);
}

/** TER-1281: the person's organizations while `organizations` is on for them, else none. */
export function useOrganizations() {
  return useFeatureFlagsStore((s) => (s.flags.organizations ? s.organizations : NO_ORGS));
}

/** TER-1281: whether the person only has the support portal (a collaborator with no grant in the main app). */
export function usePortalOnly(): boolean {
  return useFeatureFlagsStore((s) => s.loaded && s.flags.organizations && portalOnly(s.organizations, s.permissions));
}

/** TER-1294: whether the person approves tickets (admin or approver) in any of their organizations. */
export function useApprovesTickets(): boolean {
  return useFeatureFlagsStore((s) => s.flags.organizations && s.organizations.some(mayApprove));
}
