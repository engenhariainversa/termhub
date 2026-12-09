import { describe, expect, it } from 'vitest';
import { memberCounts, onboardingChecklist, readOnboardingState, type OnboardingFacts } from './onboarding.js';

const empty: OnboardingFacts = {
  domains: 0,
  members: { total: 1, admins: 1, approvers: 0, collaborators: 0, pending: 0 },
  projects: [],
  ai_accounts: 0,
  github_integrations: 0,
};
const state = { skipped: [], governance_reviewed_at: null };
const status = (c: ReturnType<typeof onboardingChecklist>) => Object.fromEntries(c.items.map((i) => [i.key, i.status]));

describe('onboarding checklist', () => {
  it('starts with everything missing; the ticket screens are always available', () => {
    const c = onboardingChecklist(empty, state);
    expect(status(c)).toEqual({ domains: 'missing', project: 'missing', support: 'missing', ai_account: 'missing', github: 'missing', people: 'missing', governance: 'missing', triage: 'available', portal: 'available', dashboard: 'available' });
    expect(c.ready).toBe(false);
    expect(c.next_step).toBe('organization');
  });

  it('points at the first step that still misses something', () => {
    const c = onboardingChecklist({ ...empty, domains: 1, projects: [{ support_enabled: true }] }, state);
    expect(c.next_step).toBe('accounts');
  });

  it('a skipped step no longer blocks, but what was done there still counts as done', () => {
    const c = onboardingChecklist({ ...empty, domains: 1, projects: [{ support_enabled: false }], ai_accounts: 1 }, { skipped: ['project', 'accounts', 'people', 'governance'], governance_reviewed_at: null });
    expect(status(c)).toMatchObject({ project: 'done', support: 'skipped', ai_account: 'done', github: 'skipped', people: 'skipped', governance: 'skipped' });
    expect(c.ready).toBe(true);
    expect(c.next_step).toBeNull();
  });

  it('is ready once every item is done', () => {
    const c = onboardingChecklist(
      { domains: 2, members: { total: 3, admins: 1, approvers: 1, collaborators: 1, pending: 1 }, projects: [{ support_enabled: true }], ai_accounts: 1, github_integrations: 1 },
      { skipped: [], governance_reviewed_at: '2026-12-09T10:00:00.000Z' },
    );
    expect(c.ready).toBe(true);
    expect(c.items.every((i) => i.status === 'done' || i.status === 'available')).toBe(true);
  });
});

describe('onboarding state', () => {
  it('reads null, junk and duplicates as a clean state', () => {
    expect(readOnboardingState(null)).toEqual({ skipped: [], governance_reviewed_at: null });
    expect(readOnboardingState({ skipped: 'x' })).toEqual({ skipped: [], governance_reviewed_at: null });
    expect(readOnboardingState({ skipped: ['people', 'people'], governance_reviewed_at: '2026-12-09T10:00:00.000Z' })).toEqual({ skipped: ['people'], governance_reviewed_at: '2026-12-09T10:00:00.000Z' });
  });

  it('never lets the organization step be skipped', () => {
    expect(readOnboardingState({ skipped: ['organization'] }).skipped).toEqual([]);
  });
});

describe('member counts', () => {
  it('counts roles and the invites nobody accepted yet', () => {
    expect(
      memberCounts([
        { role: 'admin', invited_at: null, last_login_at: '2026-12-01' },
        { role: 'collaborator', invited_at: '2026-12-02', last_login_at: null },
        { role: 'approver', invited_at: '2026-12-02', last_login_at: '2026-12-03' },
      ]),
    ).toEqual({ total: 3, admins: 1, approvers: 1, collaborators: 1, pending: 1 });
  });
});
