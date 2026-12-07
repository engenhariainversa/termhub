import { orgCan, type OrgRole } from './permissions.js';

/**
 * TER-1247: an organization's e-mail domains. Only collaborators must belong to one (admins and approvers may
 * be a consultant or a supplier). A domain is never verified and never lets anyone in by itself: an admin
 * always adds the person, so two organizations may list the same domain.
 */

const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** "Acme.COM " → "acme.com"; "@acme.com" → "acme.com"; anything that is not a hostname → null. */
export function normalizeDomain(raw: string): string | null {
  const d = raw.trim().toLowerCase().replace(/^@/, '');
  return HOSTNAME.test(d) ? d : null;
}

export function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1).trim().toLowerCase();
}

/** Exact match on the part after "@": a subdomain is another domain. */
export function emailInDomains(email: string, domains: readonly string[]): boolean {
  return domains.includes(emailDomain(email));
}

/** Whether the e-mail may hold that role: the domain rule binds only those who can do nothing but open tickets. */
export function memberDomainOk(role: OrgRole, email: string, domains: readonly string[]): boolean {
  return orgCan(role, 'approve_tickets') || emailInDomains(email, domains);
}
