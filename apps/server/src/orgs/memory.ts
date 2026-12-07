import type { Repositories } from '../db/repositories/index.js';

/**
 * TER-1247: whether every row with a project sits in the same organization group as `anchor` (personal with
 * personal, org A with org A). A row with no project is global and always passes. With no anchor (an
 * account-wide card) nothing is held. A project that cannot be read fails closed: not the same group.
 */
export async function sameOrgGroup(
  repos: Partial<Pick<Repositories, 'projects'>>,
  anchor: string | null | undefined,
  rows: { project_id: string | null }[],
): Promise<boolean> {
  if (!anchor) return true;
  const others = [...new Set(rows.flatMap((r) => (r.project_id && r.project_id !== anchor ? [r.project_id] : [])))];
  if (others.length === 0) return true;
  if (!repos.projects) return false;
  try {
    const orgOf = async (id: string) => {
      const p = await repos.projects!.findById(id);
      return p ? (p.organization_id ?? null) : undefined;
    };
    const home = await orgOf(anchor);
    if (home === undefined) return false;
    for (const id of others) if ((await orgOf(id)) !== home) return false;
    return true;
  } catch {
    return false;
  }
}
