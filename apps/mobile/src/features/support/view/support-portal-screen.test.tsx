import { fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }) }));
const mockApi = {
  supportProjects: jest.fn(),
  supportTickets: jest.fn(),
  uploadSupportAttachment: jest.fn(),
  deleteSupportAttachment: jest.fn(),
  createSupportTicket: jest.fn(),
};
jest.mock('@/services/api', () => ({
  get api() {
    return mockApi;
  },
}));
jest.mock('@/services/storage', () => ({ mmkv: { getString: () => undefined, set: jest.fn() } }));
jest.mock('@/features/session/viewmodel/useSessionStore', () => ({
  useSessionStore: { getState: () => ({ auth: () => ({ accessToken: 't' }), handleApiError: () => false }) },
}));
let mockOrgs: { id: string; name: string; role: string }[] = [];
jest.mock('@/features/feature-flags/viewmodel/useFeatureFlagsStore', () => ({ useOrganizations: () => mockOrgs }));
// The pickers and the microphone are native: the menu is not opened here.
jest.mock('./support-attachment-menu', () => ({ SupportAttachmentMenu: () => null }));

import { SupportPortalScreen } from './support-portal-screen';

const ticket = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  project: { id: 'p1', name: 'App Acme' },
  title: 'Botão não salva',
  description: 'Nada acontece',
  status: 'open',
  card_ref: 'ACME-7',
  refusal_reason: null,
  created_at: '2026-12-09T12:00:00.000Z',
  attachments: [],
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockOrgs = [{ id: 'o1', name: 'Acme', role: 'collaborator' }];
  mockApi.supportProjects.mockResolvedValue([{ id: 'p1', name: 'App Acme' }]);
  mockApi.supportTickets.mockResolvedValue([]);
});

describe('SupportPortalScreen (TER-1281)', () => {
  it('lists the person’s tickets with the new statuses and the refusal reason', async () => {
    mockApi.supportTickets.mockResolvedValue([
      ticket({ id: 't1', status: 'awaiting_approval', title: 'Login quebrado' }),
      ticket({ id: 't2', status: 'refused', title: 'Mudar cor', refusal_reason: 'Fora do escopo' }),
    ]);
    await render(<SupportPortalScreen />);
    expect(await screen.findByText('Login quebrado')).toBeTruthy();
    expect(screen.getByText('Aguardando aprovação')).toBeTruthy();
    expect(screen.getByText('Recusado')).toBeTruthy();
    expect(screen.getByText('Motivo da recusa: Fora do escopo')).toBeTruthy();
    expect(mockApi.supportTickets).toHaveBeenCalledWith({ accessToken: 't' }, 'o1');
  });

  it('sends a ticket to the only project and shows it on top', async () => {
    mockApi.createSupportTicket.mockResolvedValue(ticket({ id: 't9', title: 'Tela branca', card_ref: 'ACME-9' }));
    await render(<SupportPortalScreen />);
    await screen.findByText('Você ainda não abriu nenhum chamado nesta organização.');
    await fireEvent.changeText(screen.getByTestId('support-title'), 'Tela branca');
    await fireEvent.changeText(screen.getByTestId('support-description'), 'Ao abrir o app');
    await fireEvent.press(screen.getByRole('button', { name: 'Enviar chamado' }));
    expect(await screen.findByText('Chamado enviado (ACME-9).')).toBeTruthy();
    expect(mockApi.createSupportTicket).toHaveBeenCalledWith({ accessToken: 't' }, 'o1', { project_id: 'p1', title: 'Tela branca', description: 'Ao abrir o app', attachment_ids: [] });
    expect(screen.getByText('Tela branca')).toBeTruthy();
  });

  it('switches organization with the chips when the person is in several', async () => {
    mockOrgs = [
      { id: 'o2', name: 'Beta', role: 'collaborator' },
      { id: 'o1', name: 'Acme', role: 'collaborator' },
    ];
    await render(<SupportPortalScreen />);
    await screen.findByText('Você ainda não abriu nenhum chamado nesta organização.');
    expect(mockApi.supportProjects).toHaveBeenLastCalledWith({ accessToken: 't' }, 'o1');
    await fireEvent.press(screen.getByRole('radio', { name: 'Beta' }));
    await screen.findByText('Você ainda não abriu nenhum chamado nesta organização.');
    expect(mockApi.supportProjects).toHaveBeenLastCalledWith({ accessToken: 't' }, 'o2');
  });

  it('says when no project takes tickets, and when the person is in no organization', async () => {
    mockApi.supportProjects.mockResolvedValue([]);
    await render(<SupportPortalScreen />);
    expect(await screen.findByText('Nenhum projeto desta organização recebe chamados ainda. Fale com o admin da organização.')).toBeTruthy();
    mockOrgs = [];
    await render(<SupportPortalScreen />);
    expect(screen.getByText('Você não faz parte de nenhuma organização.')).toBeTruthy();
  });
});
