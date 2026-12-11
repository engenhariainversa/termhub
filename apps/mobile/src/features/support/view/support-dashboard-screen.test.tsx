import { fireEvent, render, screen, within } from '@testing-library/react-native';

let mockParams: Record<string, string> = {};
const mockSetParams = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true, setParams: mockSetParams }), useLocalSearchParams: () => mockParams }));
const mockApi = { supportDashboard: jest.fn(), approveSupportTicket: jest.fn(), refuseSupportTicket: jest.fn() };
jest.mock('@/services/api', () => ({
  get api() {
    return mockApi;
  },
}));
jest.mock('@/services/storage', () => ({ mmkv: { getString: () => undefined, set: jest.fn() } }));
const mockRequestPinProof = jest.fn(async (_id: string, perform: (p: { challenge: string; pin_proof: string }) => Promise<void>) => perform({ challenge: 'c', pin_proof: 'p' }));
jest.mock('@/features/session/viewmodel/useSessionStore', () => ({
  useSessionStore: { getState: () => ({ auth: () => ({ accessToken: 't' }), handleApiError: () => false, requestPinProof: mockRequestPinProof }) },
}));
let mockOrgs: { id: string; name: string; role: string }[] = [];
jest.mock('@/features/feature-flags/viewmodel/useFeatureFlagsStore', () => ({ useOrganizations: () => mockOrgs }));

import { SupportDashboardScreen } from './support-dashboard-screen';

const ticket = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  project: { id: 'p1', name: 'App Acme' },
  title: 'Login quebrado',
  description: 'd',
  status: 'awaiting_approval',
  card_ref: 'ACME-7',
  refusal_reason: null,
  created_at: '2026-12-09T12:00:00.000Z',
  attachments: [],
  severity: 'critical',
  severity_reason: 'Ninguém entra no app',
  triage_source: 'ai',
  triage_action: 'pr',
  created_by: { id: 'u2', name: 'Bia', email: 'bia@acme.com' },
  pull: { repo: 'acme/app', number: 12, url: 'u', state: 'open', draft: false, ci_state: 'passed', ci_summary: { total: 3, passed: 3 } },
  decision: null,
  decided_by: null,
  decided_at: null,
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  mockOrgs = [
    { id: 'o1', name: 'Acme', role: 'approver' },
    { id: 'o2', name: 'Beta', role: 'collaborator' },
  ];
});

describe('SupportDashboardScreen (TER-1294)', () => {
  it('shows a ticket with severity, who opened it, the PR and CI; the justification folded', async () => {
    mockApi.supportDashboard.mockResolvedValue([ticket()]);
    await render(<SupportDashboardScreen />);
    expect(await screen.findByText('Login quebrado')).toBeTruthy();
    expect(within(screen.getByTestId('dashboard-ticket-t1')).getByText('Crítica')).toBeTruthy();
    expect(screen.getByText('aberto por Bia (bia@acme.com)')).toBeTruthy();
    expect(screen.getByText('CI verde 3/3')).toBeTruthy();
    // only the organizations the person approves in: no chips for Beta
    expect(screen.queryByRole('radio', { name: 'Beta' })).toBeNull();
    expect(screen.queryByText('Ninguém entra no app')).toBeNull();
    await fireEvent.press(screen.getByText('Justificativa da triagem (IA)'));
    expect(screen.getByText('Ninguém entra no app')).toBeTruthy();
  });

  it('approves through the PIN prompt', async () => {
    mockApi.supportDashboard.mockResolvedValue([ticket()]);
    mockApi.approveSupportTicket.mockResolvedValue(ticket({ decision: 'approved', status: 'in_progress', decided_by: { id: 'u1', name: 'Ana' }, decided_at: '2026-12-09T13:00:00.000Z' }));
    await render(<SupportDashboardScreen />);
    await screen.findByText('Login quebrado');
    await fireEvent.press(screen.getByRole('button', { name: 'Aprovar' }));
    expect(mockRequestPinProof).toHaveBeenCalledWith('support-approve:t1', expect.any(Function), 'support_approve', 'Aprovar chamado');
    expect(mockApi.approveSupportTicket).toHaveBeenCalledWith({ accessToken: 't' }, 'o1', 't1', { challenge: 'c', pin_proof: 'p' });
    expect(await screen.findByText(/^Aprovado por Ana em/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Aprovar' })).toBeNull();
  });

  it('refuses with a reason, without the PIN', async () => {
    mockApi.supportDashboard.mockResolvedValue([ticket()]);
    mockApi.refuseSupportTicket.mockResolvedValue({ ticket: ticket({ decision: 'refused', status: 'refused', refusal_reason: 'Duplicado', decided_by: { id: 'u1', name: 'Ana' } }), pulls_not_closed: [] });
    await render(<SupportDashboardScreen />);
    await screen.findByText('Login quebrado');
    await fireEvent.press(screen.getByRole('button', { name: 'Recusar' }));
    await fireEvent.changeText(screen.getByTestId('refuse-reason'), 'Duplicado');
    const buttons = screen.getAllByRole('button', { name: 'Recusar' });
    await fireEvent.press(buttons[buttons.length - 1]!);
    expect(mockApi.refuseSupportTicket).toHaveBeenCalledWith({ accessToken: 't' }, 'o1', 't1', 'Duplicado');
    expect(mockRequestPinProof).not.toHaveBeenCalled();
    expect(await screen.findByText('Recusado por Ana: Duplicado')).toBeTruthy();
  });

  it('opens on the organization and ticket a push named, that ticket first and outlined (TER-1306)', async () => {
    mockOrgs = [
      { id: 'o1', name: 'Acme', role: 'approver' },
      { id: 'o3', name: 'Gama', role: 'admin' },
    ];
    mockParams = { org: 'o3', ticket: 't9' };
    mockApi.supportDashboard.mockResolvedValue([ticket(), ticket({ id: 't9', title: 'Pagamento falha', status: 'in_progress' })]);
    await render(<SupportDashboardScreen standalone />);
    await screen.findByText('Pagamento falha');
    expect(mockApi.supportDashboard).toHaveBeenCalledWith({ accessToken: 't' }, 'o3');
    const cards = screen.getAllByTestId(/^dashboard-ticket-/);
    expect(cards[0]!.props.testID).toBe('dashboard-ticket-t9');
    expect(cards[0]!.props.className).toContain('border-app-accent');
    // picking another organization leaves the pushed one
    await fireEvent.press(screen.getByRole('radio', { name: 'Acme' }));
    expect(mockSetParams).toHaveBeenCalledWith({ org: undefined, ticket: undefined });
  });

  it('ignores a pushed organization the person does not approve in', async () => {
    mockParams = { org: 'o2', ticket: 't1' };
    mockApi.supportDashboard.mockResolvedValue([ticket()]);
    await render(<SupportDashboardScreen standalone />);
    await screen.findByText('Login quebrado');
    expect(mockApi.supportDashboard).toHaveBeenCalledWith({ accessToken: 't' }, 'o1');
    expect(screen.getByTestId('dashboard-ticket-t1').props.className).not.toContain('border-app-accent');
  });

  it('says so when the person approves in no organization', async () => {
    mockOrgs = [{ id: 'o2', name: 'Beta', role: 'collaborator' }];
    await render(<SupportDashboardScreen />);
    expect(screen.getByText('Você não aprova chamados em nenhuma organização.')).toBeTruthy();
    expect(mockApi.supportDashboard).not.toHaveBeenCalled();
  });
});
