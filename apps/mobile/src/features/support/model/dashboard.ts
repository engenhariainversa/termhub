// The approvers' dashboard rules (TER-1294), the same as the web's `SupportDashboardPage` (TER-1250): who can still be
// approved or refused, the order and the filters, and the labels. No react-native import: the `logic` project.
import { tk } from '@/i18n';
import type { SupportSeverity, SupportTicketStatus, TSupportDashboardTicket, TSupportPull } from '@/services/api/contract';
import type { StatusTone } from './portal';

/** Approve a ticket held at the PR with no decision yet, while it is not over. */
export const canApprove = (t: TSupportDashboardTicket): boolean => t.triage_action === 'pr' && t.decision === null && t.status !== 'resolved' && t.status !== 'closed';
/** Refuse anything not refused nor over yet, while its PR is not merged. */
export const canRefuse = (t: TSupportDashboardTicket): boolean => t.decision !== 'refused' && t.status !== 'resolved' && t.status !== 'closed' && t.pull?.state !== 'merged';

/** The status filter's order; tickets waiting for an approver come first in the list. */
export const STATUS_ORDER: SupportTicketStatus[] = ['awaiting_approval', 'open', 'in_progress', 'resolved', 'refused', 'closed'];
export const SEVERITY_ORDER: SupportSeverity[] = ['critical', 'medium', 'low'];

export interface DashboardFilters {
  status: SupportTicketStatus | null;
  severity: SupportSeverity | null;
  projectId: string | null;
}
export const NO_FILTERS: DashboardFilters = { status: null, severity: null, projectId: null };

/** Awaiting approval on top, then newest first (the server's order); then the filters. */
export function visibleTickets(tickets: readonly TSupportDashboardTicket[], f: DashboardFilters): TSupportDashboardTicket[] {
  const waiting = (t: TSupportDashboardTicket) => (t.status === 'awaiting_approval' ? 0 : 1);
  return tickets
    .map((t, i) => [t, i] as const)
    .sort(([a, i], [b, j]) => waiting(a) - waiting(b) || i - j)
    .map(([t]) => t)
    .filter((t) => (f.status === null || t.status === f.status) && (f.severity === null || t.severity === f.severity) && (f.projectId === null || t.project?.id === f.projectId));
}

/** The projects of the tickets, by name, for the project filter. */
export function projectsOf(tickets: readonly TSupportDashboardTicket[]): { id: string; name: string }[] {
  const byId = new Map<string, string>();
  for (const t of tickets) if (t.project) byId.set(t.project.id, t.project.name);
  return [...byId].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

export const SEVERITY_LABEL: Record<SupportSeverity, string> = { low: tk('Baixa'), medium: tk('Média'), critical: tk('Crítica') };
export const SEVERITY_TONE: Record<SupportSeverity, StatusTone> = { low: 'muted', medium: 'warning', critical: 'danger' };
export const SOURCE_LABEL = { ai: tk('IA'), rules: tk('regras fixas') } as const;
export const CI_LABEL: Record<TSupportPull['ci_state'], string> = { passed: tk('CI verde'), failed: tk('CI vermelho'), running: tk('CI rodando'), none: tk('Sem CI') };
export const CI_TONE: Record<TSupportPull['ci_state'], StatusTone> = { passed: 'ok', failed: 'danger', running: 'accent', none: 'muted' };
export const PR_STATE_LABEL: Record<TSupportPull['state'], string> = { open: tk('aberto'), merged: tk('mesclado'), closed: tk('fechado') };
