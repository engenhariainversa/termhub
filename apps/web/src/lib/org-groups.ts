import type { OrgMembership } from './types';

export interface OrgGroup<T> {
  /** null for the person's personal projects */
  organization_id: string | null;
  /** the organization's name; null for the personal group, or an organization the person is not a member of */
  name: string | null;
  items: T[];
}

/**
 * TER-1247: projects grouped by organization: the personal ones first, then one group per organization by
 * name (an organization the person left still gets its own group, unnamed, at the end). Order inside a group
 * is kept. With no membership there is nothing to group: one personal group with everything.
 */
export function groupByOrganization<T>(items: T[], orgOf: (item: T) => string | null | undefined, memberships: OrgMembership[]): OrgGroup<T>[] {
  if (memberships.length === 0) return [{ organization_id: null, name: null, items }];
  const byOrg = new Map<string | null, T[]>();
  for (const item of items) {
    const key = orgOf(item) ?? null;
    byOrg.set(key, [...(byOrg.get(key) ?? []), item]);
  }
  const named = (id: string) => memberships.find((m) => m.id === id)?.name ?? null;
  const groups: OrgGroup<T>[] = [...byOrg.entries()].map(([id, list]) => ({ organization_id: id, name: id ? named(id) : null, items: list }));
  const rank = (g: OrgGroup<T>) => (g.organization_id === null ? 0 : g.name === null ? 2 : 1);
  return groups.sort((a, b) => rank(a) - rank(b) || (a.name ?? '').localeCompare(b.name ?? ''));
}
