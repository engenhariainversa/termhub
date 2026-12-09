// The approvers' dashboard store (TER-1294), over the real `HttpMobileApi` + `MockTransport` with an enrolled
// session: approving goes through the session's PIN prompt and a real decision proof.
import { enrol, PIN, setupSession } from '../../../../test/helpers/enrolled-session';
import { createSupportDashboardStore } from './createSupportDashboardStore';

const base = {
  organization_id: 'o1',
  project: { id: 'p1', name: 'App Acme' },
  description: 'd',
  card_ref: 'ACME-1',
  refusal_reason: null,
  created_at: '2026-12-09T12:00:00.000Z',
  attachments: [],
};
const HELD = { ...base, id: 't1', title: 'Login quebrado', status: 'awaiting_approval' as const, severity: 'medium' as const, severity_reason: 'Afeta o login', triage_source: 'ai' as const, triage_action: 'pr' as const };
const AUTO = {
  ...base,
  id: 't2',
  title: 'Texto errado',
  status: 'in_progress' as const,
  severity: 'low' as const,
  triage_action: 'auto' as const,
  pull: { repo: 'acme/app', number: 7, url: 'https://github.com/acme/app/pull/7', state: 'open' as const, draft: false, ci_state: 'passed' as const, ci_summary: { total: 2, passed: 2 } },
};

async function setup(role: 'approver' | 'collaborator' = 'approver') {
  const ctx = setupSession();
  await enrol(ctx);
  ctx.controls.seedOrganizations([{ id: 'o1', name: 'Acme', role, projects: [{ id: 'p1', name: 'App Acme' }] }], { portalOnly: true });
  ctx.controls.seedSupportTickets([AUTO, HELD]);
  const dash = createSupportDashboardStore({ api: ctx.api, session: () => ctx.store.getState(), orgId: 'o1' });
  return { ...ctx, dash };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('lists the organization’s tickets with triage, PR and CI', async () => {
  const { dash } = await setup();
  await dash.getState().load();
  const s = dash.getState();
  expect(s.tickets.phase).toBe('ok');
  if (s.tickets.phase !== 'ok') return;
  expect(s.tickets.data.map((t) => t.id)).toEqual(['t2', 't1']);
  expect(s.tickets.data[1]).toMatchObject({ severity: 'medium', severity_reason: 'Afeta o login', triage_action: 'pr' });
  expect(s.tickets.data[0]!.pull).toMatchObject({ number: 7, ci_state: 'passed' });
});

it('approving asks for the PIN and sends a proof for this ticket', async () => {
  const ctx = await setup();
  await ctx.dash.getState().load();
  const approving = ctx.dash.getState().approve('t1');
  await jest.advanceTimersByTimeAsync(0);
  expect(ctx.store.getState().pinPrompt).toMatchObject({ decision: 'support_approve', title: 'Aprovar chamado' });
  await ctx.store.getState().resolvePinPrompt(PIN);
  const ok = await approving;
  expect(ctx.dash.getState().notice).toBeNull();
  expect(ok).toBe(true);
  const s = ctx.dash.getState();
  expect(s.tickets.phase === 'ok' && s.tickets.data.find((t) => t.id === 't1')).toMatchObject({ decision: 'approved', decided_by: { name: 'Pedro' } });
  expect(s.busyId).toBeNull();
});

it('closing the PIN sheet approves nothing and says nothing', async () => {
  const ctx = await setup();
  await ctx.dash.getState().load();
  const approving = ctx.dash.getState().approve('t1');
  await jest.advanceTimersByTimeAsync(0);
  ctx.store.getState().cancelPinPrompt();
  await expect(approving).resolves.toBe(false);
  const s = ctx.dash.getState();
  expect(s.notice).toBeNull();
  expect(s.tickets.phase === 'ok' && s.tickets.data.find((t) => t.id === 't1')?.decision).toBeNull();
});

it('refusing needs no PIN and tells about a PR termhub could not close', async () => {
  const ctx = await setup();
  await ctx.dash.getState().load();
  await expect(ctx.dash.getState().refuse('t2', '  Fora do escopo  ')).resolves.toBe(true);
  expect(ctx.store.getState().pinPrompt).toBeNull();
  const s = ctx.dash.getState();
  expect(s.tickets.phase === 'ok' && s.tickets.data.find((t) => t.id === 't2')).toMatchObject({ decision: 'refused', status: 'refused', refusal_reason: 'Fora do escopo' });
  expect(s.notice).toEqual({ tone: 'info', text: 'Não consegui fechar o PR #7 no GitHub; feche por lá.' });
});

it('a collaborator gets the server’s refusal, not a list', async () => {
  const { dash } = await setup('collaborator');
  await dash.getState().load();
  expect(dash.getState().tickets).toEqual({ phase: 'error', text: 'Sem permissão nesta organização' });
});
