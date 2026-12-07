// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const createMock = vi.fn(async () => ({ integration: { id: 'i-new' } }));
const updateMock = vi.fn(async () => ({}));
vi.mock('../lib/api', () => ({
  ApiError: class extends Error {},
  api: { integrations: { list: () => Promise.resolve({ integrations: [] }), create: (...a: unknown[]) => createMock(...(a as [])), update: (...a: unknown[]) => updateMock(...(a as [])) } },
}));
const authState: { user: { id: string; features?: Record<string, boolean>; organizations?: { id: string; name: string; role: string }[] } } = { user: { id: 'u1' } };
vi.mock('../lib/auth', () => ({ useAuth: () => authState }));

import { IntegrationsView } from './IntegrationsView';

const mount = () =>
  render(
    <MemoryRouter>
      <IntegrationsView />
    </MemoryRouter>,
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  authState.user = { id: 'u1' };
});

describe('IntegrationsView', () => {
  it('sits under the shared header, "+ integração" among its actions and the explanation in the content', async () => {
    mount();
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Integrações']);
    expect(screen.getByRole('button', { name: '+ integração' }).closest('header')).not.toBeNull();
    expect(screen.getByText(/Credenciais de GitHub, Linear e Jira/).closest('header')).toBeNull();
    expect(await screen.findByText('Nenhuma integração ainda.')).toBeInTheDocument();
  });

  it('"+ integração" opens the form', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: '+ integração' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByLabelText('Organização')).not.toBeInTheDocument();
  });

  it('lets an admin of an organization make a new integration serve only it (TER-1247)', async () => {
    authState.user = { id: 'u1', features: { organizations: true }, organizations: [{ id: 'o1', name: 'Acme', role: 'admin' }, { id: 'o2', name: 'Beta', role: 'approver' }] };
    mount();
    fireEvent.click(screen.getByRole('button', { name: '+ integração' }));
    const select = screen.getByLabelText('Organização');
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Nenhuma: qualquer projeto meu pode usar', 'Acme']);
    fireEvent.change(select, { target: { value: 'o1' } });
    fireEvent.change(screen.getByRole('dialog').querySelector('input[type="password"]')!, { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    await vi.waitFor(() => expect(updateMock).toHaveBeenCalledWith('i-new', { organization_id: 'o1' }));
  });
});
