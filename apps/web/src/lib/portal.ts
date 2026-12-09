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

/** Paths a portal-only person may still open: the portal itself and their account (profile, security, leaving an org). */
export function portalAllows(pathname: string): boolean {
  return pathname === '/portal' || pathname.startsWith('/portal/') || pathname === '/settings' || pathname.startsWith('/settings/');
}
