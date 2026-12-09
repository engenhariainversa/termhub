import type { User } from './types';

/**
 * TER-1248: a person whose only access is an organization (invited as a collaborator, instance role ORG_MEMBER,
 * no grant in the main app) sees the support portal and their own account settings, nothing else. Someone with
 * any of the main app's core grants keeps the app, and reaches the portal from Configurações → Organizações.
 */
export function portalOnly(user: Pick<User, 'organizations'> | null, can: (resource: string) => boolean): boolean {
  if (!user?.organizations?.length) return false;
  return !can('projects') && !can('machines') && !can('chat');
}

/**
 * Paths a portal-only person may still open: the portal itself, the ticket dashboard (TER-1250: an approver may have
 * no grant in the main app; the page sends anyone else back to the portal) and their account.
 */
export function portalAllows(pathname: string): boolean {
  return ['/portal', '/support', '/settings'].some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
