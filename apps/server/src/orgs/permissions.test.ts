import { describe, expect, it } from 'vitest';
import { ORG_ACTIONS, orgCan } from './permissions.js';

describe('orgCan', () => {
  it('lets an admin do everything', () => {
    for (const a of ORG_ACTIONS) expect(orgCan('admin', a)).toBe(true);
  });

  it('lets an approver approve and open tickets only', () => {
    expect(ORG_ACTIONS.filter((a) => orgCan('approver', a))).toEqual(['approve_tickets', 'open_tickets']);
  });

  it('lets a collaborator open tickets only', () => {
    expect(ORG_ACTIONS.filter((a) => orgCan('collaborator', a))).toEqual(['open_tickets']);
  });
});
