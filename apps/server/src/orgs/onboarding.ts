import { z } from 'zod';

/**
 * TER-1269: the guided onboarding of an organization. The checklist is always computed from what exists (members,
 * projects, accounts), so the walkthrough can be left and resumed anywhere; the only state kept is what the admins
 * chose to skip and when they reviewed the governance step (`organizations.onboarding`).
 */

export const ONBOARDING_STEPS = ['organization', 'project', 'accounts', 'people', 'governance'] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];
/** The organization itself exists once the walkthrough has an id: nothing to skip there. */
export const SKIPPABLE_STEPS = ['project', 'accounts', 'people', 'governance'] as const satisfies readonly OnboardingStep[];

export interface OnboardingState {
  skipped: OnboardingStep[];
  governance_reviewed_at: string | null;
}

const stateSchema = z.object({
  skipped: z.array(z.enum(SKIPPABLE_STEPS)).max(ONBOARDING_STEPS.length).default([]),
  governance_reviewed_at: z.string().datetime().nullable().default(null),
});

const EMPTY: OnboardingState = { skipped: [], governance_reviewed_at: null };

/** The stored JSON, or an empty state when it is missing or does not parse (never throws on old data). */
export function readOnboardingState(raw: unknown): OnboardingState {
  const parsed = stateSchema.safeParse(raw ?? {});
  if (!parsed.success) return { ...EMPTY, skipped: [] };
  return { skipped: [...new Set(parsed.data.skipped)], governance_reviewed_at: parsed.data.governance_reviewed_at };
}

export interface OnboardingFacts {
  domains: number;
  members: { total: number; admins: number; approvers: number; collaborators: number; pending: number };
  projects: { support_enabled: boolean }[];
  ai_accounts: number;
  github_integrations: number;
}

export const CHECKLIST_KEYS = ['domains', 'project', 'support', 'ai_account', 'github', 'people', 'governance', 'portal', 'triage', 'dashboard'] as const;
export type ChecklistKey = (typeof CHECKLIST_KEYS)[number];
/**
 * available: a screen of the organization that is there to be used, not something to set up (the support portal,
 * TER-1248; the triage rules, TER-1249; the ticket dashboard, TER-1250). The client links it; never blocks "ready".
 */
export type ChecklistStatus = 'done' | 'missing' | 'skipped' | 'available';

export interface ChecklistItem {
  key: ChecklistKey;
  step: OnboardingStep;
  status: ChecklistStatus;
}

export interface Checklist {
  items: ChecklistItem[];
  /** every item done, skipped or available */
  ready: boolean;
  /** the first step with something missing; null when ready */
  next_step: OnboardingStep | null;
}

export function onboardingChecklist(facts: OnboardingFacts, state: OnboardingState): Checklist {
  const raw: { key: ChecklistKey; step: OnboardingStep; done: boolean | 'available' }[] = [
    { key: 'domains', step: 'organization', done: facts.domains > 0 },
    { key: 'project', step: 'project', done: facts.projects.length > 0 },
    { key: 'support', step: 'project', done: facts.projects.some((p) => p.support_enabled) },
    { key: 'ai_account', step: 'accounts', done: facts.ai_accounts > 0 },
    { key: 'github', step: 'accounts', done: facts.github_integrations > 0 },
    { key: 'people', step: 'people', done: facts.members.total > 1 },
    { key: 'governance', step: 'governance', done: state.governance_reviewed_at !== null },
    { key: 'triage', step: 'governance', done: 'available' },
    { key: 'portal', step: 'governance', done: 'available' },
    { key: 'dashboard', step: 'governance', done: 'available' },
  ];
  const skipped = new Set<OnboardingStep>(state.skipped);
  const items = raw.map(({ key, step, done }): ChecklistItem => ({
    key,
    step,
    status: done === 'available' ? 'available' : done ? 'done' : skipped.has(step) ? 'skipped' : 'missing',
  }));
  const missing = items.filter((i) => i.status === 'missing');
  const next = ONBOARDING_STEPS.find((s) => missing.some((i) => i.step === s)) ?? null;
  return { items, ready: missing.length === 0, next_step: next };
}

/** Counts of the member list the onboarding shows; pending = invited and never signed in. */
export function memberCounts(members: { role: string; invited_at: string | null; last_login_at: string | null }[]): OnboardingFacts['members'] {
  return {
    total: members.length,
    admins: members.filter((m) => m.role === 'admin').length,
    approvers: members.filter((m) => m.role === 'approver').length,
    collaborators: members.filter((m) => m.role === 'collaborator').length,
    pending: members.filter((m) => m.invited_at !== null && m.last_login_at === null).length,
  };
}
