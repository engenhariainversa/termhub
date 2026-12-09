import { mayApprove, pickOrg, portalOnly, sortOrgs } from './portal';

const acme = { id: 'o1', name: 'Acme', role: 'collaborator' as const };
const beta = { id: 'o2', name: 'Beta', role: 'approver' as const };

describe('portalOnly (TER-1281)', () => {
  it('a member with no core grant has only the portal', () => {
    expect(portalOnly([acme], [])).toBe(true);
    expect(portalOnly([acme], ['devices:read', 'devices:update'])).toBe(true);
  });

  it('a core grant keeps the main app, and no organization means no portal', () => {
    expect(portalOnly([acme], ['chat:read'])).toBe(false);
    expect(portalOnly([acme], ['projects:read'])).toBe(false);
    expect(portalOnly([acme], ['machines:read'])).toBe(false);
    expect(portalOnly([], [])).toBe(false);
  });
});

describe('organizations', () => {
  it('opens the last one picked while the person is still in it, else the first by name', () => {
    expect(pickOrg([beta, acme], 'o2')).toBe(beta);
    expect(pickOrg([beta, acme], 'gone')).toBe(acme);
    expect(pickOrg([beta, acme], null)).toBe(acme);
    expect(pickOrg([], null)).toBeNull();
    expect(sortOrgs([beta, acme]).map((o) => o.id)).toEqual(['o1', 'o2']);
  });

  it('admins and approvers may approve, collaborators may not', () => {
    expect(mayApprove(beta)).toBe(true);
    expect(mayApprove({ role: 'admin' })).toBe(true);
    expect(mayApprove(acme)).toBe(false);
  });
});
