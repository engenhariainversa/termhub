// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContactRequestsView } from './ContactRequestsView';
import type { ContactRequest } from '../lib/types';

const listMock = vi.fn();
const removeMock = vi.fn();

vi.mock('../lib/api', () => {
  class ApiError extends Error {}
  return {
    ApiError,
    api: { contactRequests: { list: (...a: unknown[]) => listMock(...a), remove: (...a: unknown[]) => removeMock(...a) } },
  };
});

const req = (over: Partial<ContactRequest> & { id: string }): ContactRequest => ({
  name: 'Ana Lima',
  email: 'ana@empresa.com',
  company: 'Empresa SA',
  team_size: '11-50',
  message: 'Queremos o portal.\nPodemos conversar?',
  locale: 'pt',
  source: 'enterprise',
  notified_at: '2026-12-10T12:00:01.000Z',
  created_at: '2026-12-10T12:00:00.000Z',
  ...over,
});

beforeEach(() => {
  listMock.mockReset();
  removeMock.mockReset();
});
afterEach(cleanup);

describe('ContactRequestsView', () => {
  it('lists every field of each request in the order the server sends (most recent first)', async () => {
    listMock.mockResolvedValue({ requests: [req({ id: 'b', name: 'Bruno', company: 'Nova', created_at: '2026-12-11T09:00:00.000Z', notified_at: null }), req({ id: 'a' })] });
    render(<ContactRequestsView />);
    const rows = await screen.findAllByRole('row');
    expect(rows).toHaveLength(3); // header + 2
    expect(rows[1]!.textContent).toContain('Bruno');
    expect(rows[1]!.textContent).toContain('Nova');
    expect(rows[1]!.textContent).toContain('e-mail não enviado');
    expect(rows[2]!.textContent).toContain('Ana Lima');
    expect(rows[2]!.textContent).toContain('ana@empresa.com');
    expect(rows[2]!.textContent).toContain('Empresa SA');
    expect(rows[2]!.textContent).toContain('11-50');
    expect(rows[2]!.textContent).toContain('Podemos conversar?');
    expect(rows[2]!.textContent).not.toContain('e-mail não enviado');
  });

  it('deletes one request after confirming', async () => {
    listMock.mockResolvedValue({ requests: [req({ id: 'a' }), req({ id: 'b', email: 'bruno@nova.com' })] });
    removeMock.mockResolvedValue({ ok: true });
    render(<ContactRequestsView />);
    fireEvent.click(await screen.findByLabelText('Apagar mensagem de ana@empresa.com'));
    fireEvent.click(screen.getByRole('button', { name: 'Apagar' }));
    await waitFor(() => expect(removeMock).toHaveBeenCalledWith('a'));
    await waitFor(() => expect(screen.queryByText('ana@empresa.com')).toBeNull());
    expect(screen.getByText('bruno@nova.com')).toBeTruthy();
  });

  it('says so when there is nothing yet', async () => {
    listMock.mockResolvedValue({ requests: [] });
    render(<ContactRequestsView />);
    expect(await screen.findByText(/Nenhuma mensagem ainda/)).toBeTruthy();
  });
});
