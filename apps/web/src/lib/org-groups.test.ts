import { describe, expect, it } from 'vitest';
import { groupByOrganization } from './org-groups';

const m = (id: string, name: string) => ({ id, name, role: 'admin' as const });

describe('groupByOrganization (TER-1247)', () => {
  const items = [
    { id: 'a', org: 'oz' },
    { id: 'b', org: null },
    { id: 'c', org: 'oa' },
    { id: 'd', org: 'gone' },
    { id: 'e', org: 'oa' },
  ];

  it('puts personal first, then organizations by name, then one the person left, keeping the order inside', () => {
    const groups = groupByOrganization(items, (i) => i.org, [m('oz', 'Zeta'), m('oa', 'Acme')]);
    expect(groups.map((g) => [g.organization_id, g.name, g.items.map((i) => i.id)])).toEqual([
      [null, null, ['b']],
      ['oa', 'Acme', ['c', 'e']],
      ['oz', 'Zeta', ['a']],
      ['gone', null, ['d']],
    ]);
  });

  it('with no membership is one group with everything', () => {
    expect(groupByOrganization(items, (i) => i.org, [])).toEqual([{ organization_id: null, name: null, items }]);
  });
});
