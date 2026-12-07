import type { Repositories } from '../db/repositories/index.js';
import type { Organization } from '../db/repositories/organizations.js';
import type { User } from '../db/repositories/types.js';
import { forbidden, notFound } from '../lib/errors.js';
import { orgCan, type OrgAction, type OrgRole } from './permissions.js';

/**
 * TER-1247: an organization as the signed-in person sees it. Not a member → 404, like an organization that
 * does not exist (a member of A never learns that B exists); a member whose role lacks `action` → 403.
 * Always the real signed-in user: the instance admin's "view as" never opens an organization.
 */
export async function orgFor(repos: Pick<Repositories, 'organizations'>, user: Pick<User, 'id'>, orgId: string, action?: OrgAction): Promise<{ org: Organization; role: OrgRole }> {
  const role = await repos.organizations.membership(orgId, user.id);
  const org = role ? await repos.organizations.findById(orgId) : undefined;
  if (!role || !org) throw notFound('Organização não encontrada');
  if (action && !orgCan(role, action)) throw forbidden('Sem permissão nesta organização');
  return { org, role };
}
