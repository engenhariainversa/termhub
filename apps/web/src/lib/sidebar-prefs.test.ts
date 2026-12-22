// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { highlightedSection, isRowCollapsed, loadCollapsedRows, loadSelectedRow, rowKey, saveCollapsedRows, saveSelectedRow, setRowsCollapsed, toggleRow, type CollapsedRows } from './sidebar-prefs';

const empty = (): CollapsedRows => ({ rows: new Set(), legacy: new Set() });
const sectionsOf = (project: string) => (project === 'p1' ? ['running', 'fav', 'g1'] : ['others']);

beforeEach(() => localStorage.clear());

describe('sidebar collapsed rows (TER-1360)', () => {
  it('toggles one section + project row only', () => {
    const next = toggleRow(empty(), { section: 'g1', project: 'p1' }, sectionsOf);
    expect(isRowCollapsed(next, { section: 'g1', project: 'p1' })).toBe(true);
    expect(isRowCollapsed(next, { section: 'fav', project: 'p1' })).toBe(false);
    expect(isRowCollapsed(toggleRow(next, { section: 'g1', project: 'p1' }, sectionsOf), { section: 'g1', project: 'p1' })).toBe(false);
  });

  it('turns a legacy project id into one collapsed row per section before changing the target', () => {
    const state: CollapsedRows = { rows: new Set(), legacy: new Set(['p1']) };
    expect(isRowCollapsed(state, { section: 'fav', project: 'p1' })).toBe(true);
    const next = toggleRow(state, { section: 'fav', project: 'p1' }, sectionsOf);
    expect(next.legacy.size).toBe(0);
    expect(isRowCollapsed(next, { section: 'fav', project: 'p1' })).toBe(false);
    expect(isRowCollapsed(next, { section: 'running', project: 'p1' })).toBe(true);
    expect(isRowCollapsed(next, { section: 'g1', project: 'p1' })).toBe(true);
  });

  it('sets many rows at once', () => {
    const targets = sectionsOf('p1').map((section) => ({ section, project: 'p1' }));
    const all = setRowsCollapsed(empty(), targets, true, sectionsOf);
    expect(targets.every((t) => isRowCollapsed(all, t))).toBe(true);
    expect(setRowsCollapsed(all, targets, false, sectionsOf).rows.size).toBe(0);
  });

  it('round-trips through storage and drops the legacy key once it is empty', () => {
    localStorage.setItem('termhub:sidebar:collapsed-projects', JSON.stringify(['p1']));
    const loaded = loadCollapsedRows();
    expect([...loaded.legacy]).toEqual(['p1']);
    saveCollapsedRows(toggleRow(loaded, { section: 'fav', project: 'p1' }, sectionsOf));
    expect(localStorage.getItem('termhub:sidebar:collapsed-projects')).toBeNull();
    const again = loadCollapsedRows();
    expect([...again.rows].sort()).toEqual([rowKey('g1', 'p1'), rowKey('running', 'p1')]);
  });

  it('ignores garbage in storage', () => {
    localStorage.setItem('termhub:sidebar:collapsed-rows', '{not json');
    expect(loadCollapsedRows().rows.size).toBe(0);
  });
});

describe('sidebar selected row (TER-1363)', () => {
  beforeEach(() => sessionStorage.clear());

  it('round-trips through storage and ignores garbage', () => {
    expect(loadSelectedRow()).toBeNull();
    saveSelectedRow({ section: 'g1', project: 'p1' });
    expect(loadSelectedRow()).toEqual({ section: 'g1', project: 'p1' });
    for (const bad of ['{not json', '"g1"', '{"section":"g1"}']) {
      sessionStorage.setItem('termhub:sidebar:selected-row', bad);
      expect(loadSelectedRow()).toBeNull();
    }
  });

  it('picks the clicked section, else the first open one, else the first', () => {
    const sections = ['running', 'fav', 'g1'];
    const open = (...ids: string[]) => (id: string) => ids.includes(id);
    expect(highlightedSection({ section: 'g1', project: 'p1' }, 'p1', sections, open('running'))).toBe('g1');
    expect(highlightedSection({ section: 'g1', project: 'p2' }, 'p1', sections, open(...sections))).toBe('running');
    expect(highlightedSection({ section: 'gone', project: 'p1' }, 'p1', sections, open('fav', 'g1'))).toBe('fav');
    expect(highlightedSection(null, 'p1', sections, open())).toBe('running');
  });
});
