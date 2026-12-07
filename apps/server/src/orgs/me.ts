import type { Repositories } from '../db/repositories/index.js';
import type { OrgRole } from './permissions.js';

export interface MeOrganization {
  id: string;
  name: string;
  role: OrgRole;
}

/**
 * TER-1247: the memberships `/auth/me` and the mobile `/me` carry, so a client can take a collaborator to the
 * portal (TER-1248). Empty while the `organizations` flag is off for the person.
 */
export async function organizationsFor(repos: Pick<Repositories, 'organizations'>, userId: string, enabled: boolean): Promise<MeOrganization[]> {
  if (!enabled) return [];
  return (await repos.organizations.listForUser(userId)).map((m) => ({ id: m.organization.id, name: m.organization.name, role: m.role }));
}
