import { describe, expect, it } from 'vitest';
import { portalAllows, portalOnly } from './portal';

const member = { organizations: [{ id: 'o1', name: 'Acme', role: 'collaborator' as const }] };

describe('portalOnly', () => {
  it('is true only for an organization member without the main app grants', () => {
    expect(portalOnly(member, () => false)).toBe(true);
    expect(portalOnly(member, (r) => r === 'projects')).toBe(false);
    expect(portalOnly({ organizations: [] }, () => false)).toBe(false);
    expect(portalOnly(null, () => false)).toBe(false);
  });
});

describe('portalAllows', () => {
  it('keeps the portal and the account settings, nothing else', () => {
    expect(portalAllows('/portal')).toBe(true);
    expect(portalAllows('/portal/o1')).toBe(true);
    expect(portalAllows('/settings/profile')).toBe(true);
    expect(portalAllows('/')).toBe(false);
    expect(portalAllows('/chat')).toBe(false);
    expect(portalAllows('/portalx')).toBe(false);
  });
});
