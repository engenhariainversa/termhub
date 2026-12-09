// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const orgsApi = vi.hoisted(() => ({ supportRules: vi.fn(), saveSupportRules: vi.fn() }));
vi.mock('../../lib/api', () => {
  class ApiError extends Error {}
  return { ApiError, api: { orgs: orgsApi } };
});

import { ApiError } from '../../lib/api';
import { SupportRulesPanel } from './SupportRulesPanel';

const DEFAULTS = { actions: { low: 'auto', medium: 'pr', critical: 'pr' }, guidance: '' };

beforeEach(() => {
  orgsApi.supportRules.mockResolvedValue({ rules: DEFAULTS });
  orgsApi.saveSupportRules.mockImplementation(async (_id: string, rules: unknown) => ({ rules }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SupportRulesPanel (TER-1249)', () => {
  it('an admin changes what a severity does and the criteria, then saves', async () => {
    render(<SupportRulesPanel orgId="o1" canEdit />);
    const medium = await screen.findByRole('combobox', { name: 'O que fazer com um chamado de gravidade Média' });
    expect(medium).toHaveValue('pr');
    const save = screen.getByRole('button', { name: 'Salvar regras' });
    expect(save).toBeDisabled();
    fireEvent.change(medium, { target: { value: 'auto' } });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Faturamento é crítico.' } });
    fireEvent.click(save);
    await waitFor(() => expect(orgsApi.saveSupportRules).toHaveBeenCalledWith('o1', { actions: { low: 'auto', medium: 'auto', critical: 'pr' }, guidance: 'Faturamento é crítico.' }));
    expect(await screen.findByText('Regras salvas.')).toBeInTheDocument();
  });

  it('shows the server error when saving fails', async () => {
    orgsApi.saveSupportRules.mockRejectedValue(new ApiError('Sem permissão nesta organização'));
    render(<SupportRulesPanel orgId="o1" canEdit />);
    fireEvent.change(await screen.findByRole('combobox', { name: 'O que fazer com um chamado de gravidade Baixa' }), { target: { value: 'manual' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar regras' }));
    expect(await screen.findByText('Sem permissão nesta organização')).toBeInTheDocument();
  });

  it('a member who is not an admin reads the rules, with nothing to change', async () => {
    render(<SupportRulesPanel orgId="o1" canEdit={false} />);
    expect(await screen.findByText('Corrigir sozinho, até onde a autonomia do projeto permite')).toBeInTheDocument();
    expect(screen.getAllByText('Corrigir até o PR e esperar a aprovação do chamado')).toHaveLength(2);
    expect(screen.getByText('Nenhum critério próprio.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Salvar regras' })).not.toBeInTheDocument();
  });
});
