import type { TSupportDashboardTicket } from '@/services/api/contract';
import { canApprove, canRefuse, NO_FILTERS, projectsOf, visibleTickets } from './dashboard';

const ticket = (over: Partial<TSupportDashboardTicket> = {}): TSupportDashboardTicket => ({
  id: 't',
  project: { id: 'p1', name: 'App Acme' },
  title: 'x',
  description: 'y',
  status: 'in_progress',
  card_ref: 'ACME-1',
  refusal_reason: null,
  created_at: '2026-12-09T12:00:00.000Z',
  attachments: [],
  severity: 'medium',
  severity_reason: 'r',
  triage_source: 'ai',
  triage_action: 'pr',
  created_by: null,
  pull: null,
  decision: null,
  decided_by: null,
  decided_at: null,
  ...over,
});

describe('decisions (TER-1294, the web’s rules)', () => {
  it('approves only a ticket held at the PR, undecided and not over', () => {
    expect(canApprove(ticket())).toBe(true);
    expect(canApprove(ticket({ triage_action: 'auto' }))).toBe(false);
    expect(canApprove(ticket({ decision: 'approved' }))).toBe(false);
    expect(canApprove(ticket({ status: 'resolved' }))).toBe(false);
  });

  it('refuses anything not refused nor over, while the PR is not merged', () => {
    expect(canRefuse(ticket({ decision: 'approved' }))).toBe(true);
    expect(canRefuse(ticket({ triage_action: 'auto' }))).toBe(true);
    expect(canRefuse(ticket({ decision: 'refused' }))).toBe(false);
    expect(canRefuse(ticket({ status: 'closed' }))).toBe(false);
    expect(canRefuse(ticket({ pull: { repo: 'a/b', number: 1, url: 'u', state: 'merged', draft: false, ci_state: 'passed', ci_summary: { total: 1, passed: 1 } } }))).toBe(false);
  });
});

describe('list', () => {
  const list = [
    ticket({ id: 'a', status: 'open', severity: 'low', project: { id: 'p2', name: 'Beta' } }),
    ticket({ id: 'b', status: 'awaiting_approval', severity: 'critical' }),
    ticket({ id: 'c', status: 'resolved', severity: 'low' }),
  ];

  it('puts the tickets awaiting approval on top, then keeps the server order', () => {
    expect(visibleTickets(list, NO_FILTERS).map((t) => t.id)).toEqual(['b', 'a', 'c']);
  });

  it('filters by status, severity and project', () => {
    expect(visibleTickets(list, { ...NO_FILTERS, status: 'open' }).map((t) => t.id)).toEqual(['a']);
    expect(visibleTickets(list, { ...NO_FILTERS, severity: 'low' }).map((t) => t.id)).toEqual(['a', 'c']);
    expect(visibleTickets(list, { ...NO_FILTERS, projectId: 'p1' }).map((t) => t.id)).toEqual(['b', 'c']);
    expect(projectsOf(list)).toEqual([
      { id: 'p1', name: 'App Acme' },
      { id: 'p2', name: 'Beta' },
    ]);
  });
});
