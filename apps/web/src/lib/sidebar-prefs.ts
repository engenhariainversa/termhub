/**
 * Sidebar view preferences, per browser: which project rows have their agent list collapsed and which
 * sections (groups, Outros) are collapsed. Storage can be missing or throw (private mode, blocked
 * site data), so every access is guarded and the default (everything expanded) applies when it does.
 */

/**
 * A project can show in several sections (Em execução, Favoritos, a group, Outros), and each row keeps its
 * own expanded state (TER-1360): the key is section + project. `legacy` holds the project ids saved before
 * that, which still mean "collapsed in every section" until the person touches one of its rows.
 */
export interface CollapsedRows {
  rows: Set<string>;
  legacy: Set<string>;
}
export interface RowRef {
  section: string;
  project: string;
}

const ROWS_KEY = 'termhub:sidebar:collapsed-rows';
/** before TER-1360: bare project ids, collapsed in every section */
const LEGACY_KEY = 'termhub:sidebar:collapsed-projects';

export const rowKey = (section: string, project: string) => `${section}:${project}`;

function readIds(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key);
    const ids: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export function loadCollapsedRows(): CollapsedRows {
  return { rows: readIds(ROWS_KEY), legacy: readIds(LEGACY_KEY) };
}

export function saveCollapsedRows(state: CollapsedRows): void {
  try {
    localStorage.setItem(ROWS_KEY, JSON.stringify([...state.rows]));
    if (state.legacy.size) localStorage.setItem(LEGACY_KEY, JSON.stringify([...state.legacy]));
    else localStorage.removeItem(LEGACY_KEY);
  } catch {
    /* not persisted: the in-memory state still works */
  }
}

export function isRowCollapsed(state: CollapsedRows, { section, project }: RowRef): boolean {
  return state.rows.has(rowKey(section, project)) || state.legacy.has(project);
}

/**
 * Sets `targets` collapsed or expanded, touching no other row. A project still in `legacy` is first turned
 * into one collapsed row per section it shows in (`sectionsOf`), so its other rows stay as they looked.
 */
export function setRowsCollapsed(state: CollapsedRows, targets: RowRef[], collapsed: boolean, sectionsOf: (project: string) => string[]): CollapsedRows {
  const rows = new Set(state.rows);
  const legacy = new Set(state.legacy);
  for (const { project } of targets) {
    if (!legacy.delete(project)) continue;
    for (const section of sectionsOf(project)) rows.add(rowKey(section, project));
  }
  for (const { section, project } of targets) {
    if (collapsed) rows.add(rowKey(section, project));
    else rows.delete(rowKey(section, project));
  }
  return { rows, legacy };
}

export function toggleRow(state: CollapsedRows, target: RowRef, sectionsOf: (project: string) => string[]): CollapsedRows {
  return setRowsCollapsed(state, [target], !isRowCollapsed(state, target), sectionsOf);
}

/** Sidebar sections (group ids, and 'others' for Outros) the user collapsed. */
const GROUPS_KEY = 'termhub:sidebar:collapsed-groups';

export function loadCollapsedGroups(): Set<string> {
  return readIds(GROUPS_KEY);
}

export function saveCollapsedGroups(ids: Set<string>): void {
  try {
    localStorage.setItem(GROUPS_KEY, JSON.stringify([...ids]));
  } catch {
    /* not persisted: the in-memory state still works */
  }
}
