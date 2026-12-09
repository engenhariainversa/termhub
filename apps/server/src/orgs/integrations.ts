import { projectRef, type ProjectRef } from '../ai/exclusive.js';
import type { Repositories } from '../db/repositories/index.js';
import type { Integration } from '../db/repositories/integrations.js';
import type { User } from '../db/repositories/types.js';
import { isEnabled } from '../features/flags.js';
import { msg } from '../i18n/index.js';
import { forbidden, HttpError, notFound } from '../lib/errors.js';
import { orgFor } from './scope.js';

/**
 * TER-1247: an integration of an organization (its GitHub, its Linear) serves only that organization's
 * projects, never a personal project nor another organization's. Checked when a setup names it and again by
 * every job that reads its secret, so one made exclusive after the setup was saved stops being used.
 */
export function integrationUsableIn(integration: Pick<Integration, 'organization_id'>, project: ProjectRef | null): boolean {
  return !integration.organization_id || (!!project && project.organization_id === integration.organization_id);
}

export const integrationExclusiveError = (integration: Pick<Integration, 'name'>) =>
  new HttpError(400, msg('A integração {{integration}} é de uma organização e só serve para os projetos dela', { integration: integration.name }), 'INTEGRATION_EXCLUSIVE');

/** Whether the integration may serve that project (looked up when only its id is at hand); logs a refusal, ids only. */
export async function integrationServes(
  repos: Partial<Pick<Repositories, 'projects'>>,
  integration: Pick<Integration, 'id' | 'organization_id'>,
  project: ProjectRef | string | null,
  log?: { warn: (obj: object, msg: string) => void },
): Promise<boolean> {
  if (!integration.organization_id) return true;
  const ref = await projectRef(repos, project);
  if (integrationUsableIn(integration, ref)) return true;
  (log ?? { warn: (o: object, m: string) => console.warn(m, o) }).warn({ integrationId: integration.id, organizationId: integration.organization_id, projectId: ref?.id ?? null }, 'org integration: use refused');
  return false;
}

/**
 * Makes the integration exclusive to an organization, or frees it (null). The person must own it and be an
 * admin of the organization (`manage_accounts`), with the `organizations` flag on: never through "view as".
 * Freeing it from an organization with no admin left takes only being its owner.
 */
export async function setIntegrationOrganization(repos: Repositories, user: User, integration: Integration, organizationId: string | null): Promise<Integration> {
  if (!(await isEnabled('organizations', { repos, userId: user.id }))) throw notFound('Organização não encontrada');
  if (integration.owner_id !== user.id) throw forbidden(msg('Só quem é dono da integração {{integration}} a deixa exclusiva de uma organização', { integration: integration.name }));
  if (organizationId !== null) await orgFor(repos, user, organizationId, 'manage_accounts');
  // Freeing it from an organization left without an admin (TER-1265): its owner alone may, no one else could.
  else if (integration.organization_id && (await repos.organizations.hasAdmin(integration.organization_id))) await orgFor(repos, user, integration.organization_id, 'manage_accounts');
  return (await repos.integrations.update(integration.id, { organization_id: organizationId }))!;
}
