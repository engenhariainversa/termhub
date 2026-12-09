// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const supportApi = vi.hoisted(() => ({
  projects: vi.fn(),
  tickets: vi.fn(),
  createTicket: vi.fn(),
  upload: vi.fn(),
  removeUpload: vi.fn(),
  attachmentUrl: (id: string) => `/api/support/attachments/${id}`,
}));
vi.mock('../lib/api', () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
      public code?: string,
    ) {
      super(message);
    }
  }
  return { ApiError, api: { support: supportApi } };
});
const auth = vi.hoisted(() => ({
  user: null as null | Record<string, unknown>,
  grants: new Set<string>(),
  logout: vi.fn(async () => {}),
}));
vi.mock('../lib/auth', () => ({
  useAuth: () => ({ user: auth.user, loading: false, legal: { pending: [], upcoming: [] }, logout: auth.logout, can: (r: string) => auth.grants.has(r) }),
}));

import { PortalPage } from './PortalPage';

const acme = { id: 'o1', name: 'Acme', role: 'collaborator' };
const beta = { id: 'o2', name: 'Beta', role: 'collaborator' };
const ticket = (extra: object = {}) => ({
  id: 't1',
  organization_id: 'o1',
  project: { id: 'p1', name: 'App Acme' },
  title: 'Botão quebrado',
  description: 'Não salva',
  severity: null,
  status: 'in_progress',
  card_ref: 'ACME-3',
  created_at: '2026-12-09T10:00:00.000Z',
  attachments: [{ id: 'a1', name: 'tela.png', kind: 'image', mime: 'image/png', bytes: 2048 }],
  ...extra,
});

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/portal" element={<PortalPage />} />
        <Route path="/portal/:orgId" element={<PortalPage />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  auth.grants.clear();
  auth.user = { id: 'me', features: { organizations: true }, organizations: [beta, acme], deletion_scheduled_at: null };
  supportApi.projects.mockResolvedValue({ projects: [{ id: 'p1', name: 'App Acme' }] });
  supportApi.tickets.mockResolvedValue({ tickets: [ticket()] });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PortalPage (TER-1248)', () => {
  it('sends to the home page while the flag is off', () => {
    auth.user = { ...auth.user, features: {} };
    renderAt('/portal/o1');
    expect(screen.getByTestId('where')).toHaveTextContent('/');
  });

  it('opens the first organization by name, with a selector across memberships, and only the person own tickets', async () => {
    renderAt('/portal');
    const select = await screen.findByLabelText('Organização');
    expect(select).toHaveValue('o1');
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Acme', 'Beta']);
    expect(await screen.findByText('Botão quebrado')).toBeInTheDocument();
    expect(screen.getByText('Em andamento')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /tela\.png/ })).toHaveAttribute('href', '/api/support/attachments/a1');
    expect(supportApi.tickets).toHaveBeenCalledWith('o1');
  });

  it('never opens an organization the person is not a member of', async () => {
    renderAt('/portal/o-stranger');
    await screen.findByLabelText('Organização');
    expect(supportApi.tickets).not.toHaveBeenCalledWith('o-stranger');
    expect(supportApi.tickets).toHaveBeenCalledWith('o1');
  });

  it('hides the way back to the app from a portal-only person', async () => {
    renderAt('/portal/o1');
    await screen.findByText('Botão quebrado');
    expect(screen.queryByText('Voltar ao termhub')).toBeNull();
    cleanup();
    auth.grants.add('projects');
    renderAt('/portal/o1');
    expect(await screen.findByText('Voltar ao termhub')).toBeInTheDocument();
  });

  it('uploads the files, then sends the ticket with them and lists it on top', async () => {
    supportApi.tickets.mockResolvedValue({ tickets: [] });
    supportApi.upload.mockResolvedValue({ attachment: { id: 'up1', name: 'log.txt', kind: 'text', mime: 'text/plain', bytes: 10 } });
    supportApi.createTicket.mockResolvedValue({ ticket: ticket({ id: 't2', title: 'Novo', status: 'open', card_ref: 'ACME-9', attachments: [] }) });
    renderAt('/portal/o1');
    fireEvent.change(await screen.findByLabelText('Título'), { target: { value: 'Novo' } });
    fireEvent.change(screen.getByLabelText('Descrição'), { target: { value: 'Detalhes' } });
    const file = new File(['hello'], 'log.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByLabelText('Anexar arquivos', { selector: 'input' }), { target: { files: [file] } });
    expect(await screen.findByText('Pronto')).toBeInTheDocument();
    expect(supportApi.upload).toHaveBeenCalledWith('o1', file, expect.any(Function), expect.any(AbortSignal));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar chamado' }));
    await waitFor(() => expect(supportApi.createTicket).toHaveBeenCalledWith('o1', { project_id: 'p1', title: 'Novo', description: 'Detalhes', attachment_ids: ['up1'] }));
    expect(await screen.findByText('Chamado enviado (ACME-9).')).toBeInTheDocument();
    expect(screen.getByText('Novo')).toBeInTheDocument();
    expect(screen.getByText('Aberto')).toBeInTheDocument();
  });

  it('says so when no project of the organization takes tickets', async () => {
    supportApi.projects.mockResolvedValue({ projects: [] });
    renderAt('/portal/o1');
    expect(await screen.findByText(/Nenhum projeto desta organização recebe chamados/)).toBeInTheDocument();
  });

  it('TER-1250: shows awaiting approval and a refusal with the approver reason, and links an approver to the dashboard', async () => {
    supportApi.tickets.mockResolvedValue({ tickets: [ticket({ status: 'refused', refusal_reason: 'Comportamento esperado' }), ticket({ id: 't2', title: 'Outro', status: 'awaiting_approval' })] });
    renderAt('/portal/o1');
    expect(await screen.findByText('Motivo da recusa: Comportamento esperado')).toBeInTheDocument();
    expect(screen.getByText('Recusado')).toBeInTheDocument();
    expect(screen.getByText('Aguardando aprovação')).toBeInTheDocument();
    // a collaborator has no dashboard
    expect(screen.queryByText('Painel de chamados')).toBeNull();
    cleanup();
    auth.user = { ...auth.user, organizations: [{ ...acme, role: 'approver' }] };
    renderAt('/portal/o1');
    expect(await screen.findByRole('link', { name: 'Painel de chamados' })).toHaveAttribute('href', '/support/o1');
  });
});
