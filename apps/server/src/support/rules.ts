import { z } from 'zod';

/**
 * TER-1249: how an organization's tickets are triaged (spec 2026-12-09-support-ticket-pipeline-design.md, "Rules").
 * Decisions of note:1lbz8gkb6fie: a low ticket is fixed and goes as far as the project's autonomy allows; medium and
 * critical stop at the PR until the ticket is approved. Admins change both later.
 */

export const SEVERITIES = ['low', 'medium', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];

/**
 * `auto`: tagged for automatic work, as far as the project's level goes; `pr`: tagged, but its PR waits for the
 * ticket's approval (`support/hold.ts`); `manual`: not tagged, a person takes the card.
 */
export const TRIAGE_ACTIONS = ['auto', 'pr', 'manual'] as const;
export type TriageAction = (typeof TRIAGE_ACTIONS)[number];

export const GUIDANCE_MAX = 2000;

export const supportRulesSchema = z.object({
  actions: z.object({ low: z.enum(TRIAGE_ACTIONS), medium: z.enum(TRIAGE_ACTIONS), critical: z.enum(TRIAGE_ACTIONS) }),
  guidance: z.string().trim().max(GUIDANCE_MAX),
});
export type SupportRules = z.infer<typeof supportRulesSchema>;

export const DEFAULT_SUPPORT_RULES: SupportRules = { actions: { low: 'auto', medium: 'pr', critical: 'pr' }, guidance: '' };

/** The stored column as rules: null or anything unreadable is the defaults; a missing field takes its default. */
export function readSupportRules(raw: unknown): SupportRules {
  if (!raw || typeof raw !== 'object') return DEFAULT_SUPPORT_RULES;
  const r = raw as { actions?: Record<string, unknown>; guidance?: unknown };
  const action = (s: Severity): TriageAction => {
    const v = r.actions?.[s];
    return typeof v === 'string' && (TRIAGE_ACTIONS as readonly string[]).includes(v) ? (v as TriageAction) : DEFAULT_SUPPORT_RULES.actions[s];
  };
  return {
    actions: { low: action('low'), medium: action('medium'), critical: action('critical') },
    guidance: typeof r.guidance === 'string' ? r.guidance.slice(0, GUIDANCE_MAX) : '',
  };
}

export const isSeverity = (v: unknown): v is Severity => typeof v === 'string' && (SEVERITIES as readonly string[]).includes(v);

const RANK: Record<Severity, number> = { low: 0, medium: 1, critical: 2 };
export const maxSeverity = (a: Severity, b: Severity): Severity => (RANK[a] >= RANK[b] ? a : b);
