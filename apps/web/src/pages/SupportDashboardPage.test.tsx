// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const supportApi = vi.hoisted(() => ({
  dashboard: vi.fn(),
  approve: vi.fn(),
  refuse: vi.fn(),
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
const auth = vi.hoisted(() => ({ user: null as null | Record<string, unknown>, logout: vi.fn(async () => {}) }));
vi.mock('../lib/auth', () => ({
  useAuth: () => ({ user: auth.user, loading: false, legal: { pending: [], upcoming: [] }, logout: auth.logout, can: () => false }),
}));

import { SupportDashboardPage } from './SupportDashboardPage';

const acme = { id: 'o1', name: 'Acme', role: 'approver' };
const beta = { id: 'o2', name: 'Beta', role: 'collaborator' };
const held = (extra: object = {}) => ({
  id: 't1',
  project: { id: 'p1', name: 'App Acme' },
  title: 'Datas trocadas no relatório',
  description: 'Exporta errado',
  severity: 'medium',
  severity_reason: 'Afeta parte dos usuários',
  triage_source: 'ai',
  triage_action: 'pr',
  triaged_at: '2026-12-09T10:01:00.000Z',
  status: 'awaiting_approval',
  card_ref: 'ACME-3',
  created_by: { id: 'u1', name: 'Bia', email: 'bia@acme.com' },
  pull: { repo: 'acme/app', number: 42, url: 'https://github.com/acme/app/pull/42', state: 'open', draft: false, ci_state: 'passed', ci_summary: { total: 3, passed: 3, failed: 0, running: 0, failing: [] } },
  decision: null,
  decided_by: null,
  decided_at: null,
  refusal_reason: null,
  created_at: '2026-12-09T10:00:00.000Z',
  attachments: [],
  ...extra,
});
const low = held({ id: 't2', title: 'Erro de digitação', severity: 'low', triage_action: 'auto', status: 'in_progress', pull: null, severity_reason: null });

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}
function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/support" element={<SupportDashboardPage />} />
        <Route path="/support/:orgId" element={<SupportDashboardPage />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  auth.user = { id: 'me', features: { organizations: true }, organizations: [acme, beta], deletion_scheduled_at: null };
  supportApi.dashboard.mockResolvedValue({ tickets: [low, held()] });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SupportDashboardPage (TER-1250)', () => {
  it('sends a collaborator to the portal and never opens an organization where the person does not approve', async () => {
    auth.user = { ...auth.user, organizations: [beta] };
    renderAt('/support/o2');
    expect(screen.getByTestId('where')).toHaveTextContent('/portal');
    cleanup();
    auth.user = { ...auth.user, organizations: [acme, beta] };
    renderAt('/support/o2');
    await screen.findByText('Datas trocadas no relatório');
    expect(supportApi.dashboard).toHaveBeenCalledWith('o1');
    expect(supportApi.dashboard).not.toHaveBeenCalledWith('o2');
  });

  it('lists severity, project, status, PR with CI and who opened it, waiting ones first', async () => {
    renderAt('/support/o1');
    const titles = (await screen.findAllByText(/Datas trocadas|Erro de digitação/)).map((e) => e.textContent);
    expect(titles).toEqual(['Datas trocadas no relatório', 'Erro de digitação']);
    expect(screen.getByText('Aguardando aprovação')).toBeInTheDocument();
    expect(screen.getByText('Média', { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'PR #42' })).toHaveAttribute('href', 'https://github.com/acme/app/pull/42');
    expect(screen.getByText('CI verde (3/3)')).toBeInTheDocument();
    expect(screen.getAllByText(/aberto por Bia \(bia@acme\.com\)/)).toHaveLength(2);
    expect(screen.getByText('Afeta parte dos usuários')).toBeInTheDocument();
    // only the held one can be approved; both can be refused
    expect(screen.getAllByRole('button', { name: 'Aprovar' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Recusar' })).toHaveLength(2);
  });

  it('filters by status', async () => {
    renderAt('/support/o1');
    await screen.findByText('Erro de digitação');
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'awaiting_approval' } });
    expect(screen.queryByText('Erro de digitação')).toBeNull();
    expect(screen.getByText('Datas trocadas no relatório')).toBeInTheDocument();
  });

  it('approves after a confirmation and shows who approved', async () => {
    supportApi.approve.mockResolvedValue({ ticket: held({ status: 'in_progress', decision: 'approved', decided_by: { id: 'me', name: 'Ana' }, decided_at: '2026-12-09T11:00:00.000Z' }) });
    renderAt('/support/o1');
    fireEvent.click(await screen.findByRole('button', { name: 'Aprovar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar aprovação' }));
    await waitFor(() => expect(supportApi.approve).toHaveBeenCalledWith('o1', 't1'));
    expect(await screen.findByText(/Aprovado por Ana/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Aprovar' })).toBeNull();
  });

  it('refuses with a reason and warns about a PR it could not close', async () => {
    supportApi.refuse.mockResolvedValue({
      ticket: held({ status: 'refused', decision: 'refused', decided_by: { id: 'me', name: 'Ana' }, refusal_reason: 'Comportamento esperado' }),
      pulls_not_closed: [{ repo: 'acme/app', number: 42, url: 'https://github.com/acme/app/pull/42' }],
    });
    renderAt('/support/o1');
    await screen.findByText('Datas trocadas no relatório');
    fireEvent.click(screen.getAllByRole('button', { name: 'Recusar' })[0]!);
    const submit = screen.getByRole('button', { name: 'Recusar chamado' });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Motivo da recusa/), { target: { value: 'Comportamento esperado' } });
    fireEvent.click(submit);
    await waitFor(() => expect(supportApi.refuse).toHaveBeenCalledWith('o1', 't1', 'Comportamento esperado'));
    expect(await screen.findByText('Recusado por Ana: Comportamento esperado')).toBeInTheDocument();
    expect(screen.getByText(/Não consegui fechar o PR #42 no GitHub/)).toBeInTheDocument();
  });
});
