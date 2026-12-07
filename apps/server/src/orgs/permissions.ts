/**
 * TER-1247: what a member can do inside an organization. Independent of the instance permission matrix
 * (`auth/permissions.ts`): joining an organization never changes a person's instance role. Handlers ask
 * `orgCan(role, action)` and never compare role names.
 */

export const ORG_ROLES = ['admin', 'approver', 'collaborator'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const ORG_ACTIONS = ['manage_members', 'manage_projects', 'manage_accounts', 'manage_rules', 'approve_tickets', 'open_tickets'] as const;
export type OrgAction = (typeof ORG_ACTIONS)[number];

const GRANTS: Record<OrgAction, readonly OrgRole[]> = {
  manage_members: ['admin'],
  manage_projects: ['admin'],
  manage_accounts: ['admin'],
  manage_rules: ['admin'],
  approve_tickets: ['admin', 'approver'],
  open_tickets: ['admin', 'approver', 'collaborator'],
};

export const isOrgRole = (v: string): v is OrgRole => (ORG_ROLES as readonly string[]).includes(v);

export function orgCan(role: OrgRole, action: OrgAction): boolean {
  return GRANTS[action].includes(role);
}
