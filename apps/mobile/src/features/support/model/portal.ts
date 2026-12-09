// The support portal's pure rules (TER-1281), shared with the approvers' dashboard (TER-1294): who only has the
// portal, which organization opens, how a ticket's status reads. No react-native import: the `logic` project.
import { tk } from '@/i18n';
import type { SupportTicketStatus, TMeOrganization } from '@/services/api/contract';

/** The main app's core grants, as the web's `lib/portal.ts` reads them. */
const MAIN_APP = ['projects', 'machines', 'chat'];

/**
 * A person whose only access is an organization (a collaborator invited with ORG_MEMBER, no grant in the main
 * app) gets the portal and Ajustes, nothing else; anyone with a core grant keeps the app and finds the portal in
 * Ajustes. Mirrors the web (`apps/web/src/lib/portal.ts`).
 */
export function portalOnly(organizations: readonly TMeOrganization[], permissions: readonly string[]): boolean {
  if (organizations.length === 0) return false;
  return !permissions.some((p) => MAIN_APP.includes(p.split(':')[0] ?? ''));
}

/** TER-1294: admins and approvers decide tickets (the server's `approve_tickets` org action). */
export const mayApprove = (org: Pick<TMeOrganization, 'role'>): boolean => org.role === 'admin' || org.role === 'approver';

/** By name, as the selector lists them. */
export const sortOrgs = (orgs: readonly TMeOrganization[]): TMeOrganization[] => [...orgs].sort((a, b) => a.name.localeCompare(b.name));

/** The organization to show: the one picked last while the person is still in it, else the first by name. */
export function pickOrg(orgs: readonly TMeOrganization[], lastId: string | null): TMeOrganization | null {
  return orgs.find((o) => o.id === lastId) ?? sortOrgs(orgs)[0] ?? null;
}

/** A ticket's status as the portal and the dashboard show it (the web's labels). */
export const TICKET_STATUS_LABEL: Record<SupportTicketStatus, string> = {
  open: tk('Aberto'),
  in_progress: tk('Em andamento'),
  awaiting_approval: tk('Aguardando aprovação'),
  refused: tk('Recusado'),
  resolved: tk('Resolvido'),
  closed: tk('Encerrado'),
};

export type StatusTone = 'muted' | 'accent' | 'warning' | 'danger' | 'ok';
export const TICKET_STATUS_TONE: Record<SupportTicketStatus, StatusTone> = {
  open: 'muted',
  in_progress: 'accent',
  awaiting_approval: 'warning',
  refused: 'danger',
  resolved: 'ok',
  closed: 'muted',
};
