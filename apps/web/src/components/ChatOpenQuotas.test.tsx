// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatOpenQuota } from '../lib/types';

const listMock = vi.fn();
const setMock = vi.fn();
vi.mock('../lib/api', () => {
  class ApiError extends Error {
    constructor(public status: number, message: string) {
      super(message);
    }
  }
  return { ApiError, api: { listChatOpenQuotas: () => listMock(), setChatOpenQuota: (kind: string, perHour: number | null) => setMock(kind, perHour) } };
});

import { ChatOpenQuotas } from './ChatOpenQuotas';

const quota = (o: Partial<ChatOpenQuota> & Pick<ChatOpenQuota, 'kind'>): ChatOpenQuota => ({ label: o.kind, per_hour: 10, default_per_hour: 10, max_per_hour: 200, custom: false, ...o });

beforeEach(() => {
  listMock.mockReset().mockResolvedValue({ quotas: [quota({ kind: 'start_agent' }), quota({ kind: 'board', per_hour: 50, default_per_hour: 200, max_per_hour: 1000, custom: true })] });
  setMock.mockReset().mockImplementation(async (kind: string, perHour: number | null) => ({ quotas: [quota({ kind: 'start_agent', per_hour: kind === 'start_agent' ? (perHour ?? 10) : 10, custom: kind === 'start_agent' && perHour !== null })] }));
});
afterEach(() => cleanup());

it('shows each quota with its default and ceiling, and saves a new value', async () => {
  const onError = vi.fn();
  render(<ChatOpenQuotas onError={onError} />);
  const field = await screen.findByLabelText('Cota por hora de Iniciar agentes');
  expect(field).toHaveValue(10);
  expect(screen.getByText('Padrão 10 · máximo 200')).toBeInTheDocument();
  expect(screen.getByText('Padrão 200 · máximo 1.000 · alterada por você')).toBeInTheDocument();
  fireEvent.change(field, { target: { value: '80' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Salvar' })[0]!);
  await waitFor(() => expect(setMock).toHaveBeenCalledWith('start_agent', 80));
  await waitFor(() => expect(screen.getByLabelText('Cota por hora de Iniciar agentes')).toHaveValue(80));
});

it('refuses a value past the ceiling before sending it, and resets a custom quota', async () => {
  render(<ChatOpenQuotas onError={vi.fn()} />);
  const field = await screen.findByLabelText('Cota por hora de Iniciar agentes');
  fireEvent.change(field, { target: { value: '500' } });
  expect(screen.getByText('Use um número inteiro de 0 a 200.')).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Salvar' })[0]).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Padrão' }));
  await waitFor(() => expect(setMock).toHaveBeenCalledWith('board', null));
});
