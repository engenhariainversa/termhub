// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiAccount, AiAccountUsage, Machine } from '../lib/types';

const listMock = vi.fn();
const usageMock = vi.fn();
const usageOfMock = vi.fn();
const createMock = vi.fn();
const updateMock = vi.fn();
const loginStatusMock = vi.fn();
const setLoginWarningMock = vi.fn();
vi.mock('../lib/api', () => {
  class ApiError extends Error {}
  return {
    ApiError,
    api: {
      aiAccounts: {
        list: (...a: unknown[]) => listMock(...a),
        usage: (...a: unknown[]) => usageMock(...a),
        usageOf: (...a: unknown[]) => usageOfMock(...a),
        create: (...a: unknown[]) => createMock(...a),
        update: (...a: unknown[]) => updateMock(...a),
        loginStatus: (...a: unknown[]) => loginStatusMock(...a),
        setLoginWarning: (...a: unknown[]) => setLoginWarningMock(...a),
      },
    },
  };
});
const machines = [
  { id: 'm1', name: 'mac', subtitle: null },
  { id: 'm2', name: 'jarvis', subtitle: 'servidor de casa' },
  { id: 'm3', name: 'hulk', subtitle: null },
] as Machine[];
const projects = [{ id: 'p9', name: 'DR Horton' }, { id: 'p1', name: 'termhub' }];
vi.mock('../lib/data', () => ({ useData: () => ({ machines, projects, statuses: { m1: 'online', m2: 'offline' } }) }));
// TER-1247: the person, with the `organizations` flag and memberships when a test sets them
const authState: { user: { id: string; features?: Record<string, boolean>; organizations?: { id: string; name: string; role: string }[] } } = { user: { id: 'u1' } };
vi.mock('../lib/auth', () => ({ useAuth: () => authState }));
vi.mock('./AutoSwapSettings', () => ({ AutoSwapSettings: () => null }));
vi.mock('./AiUsageQueryCard', () => ({ AiUsageQuerySettings: () => null }));

import { AiAccountsView } from './AiAccountsView';
import { resetAiLoginStatusForTests } from '../lib/ai-login-status';

const account = (over: Partial<AiAccount> & { id: string }): AiAccount => ({ provider: 'claude', label: over.id, machine_id: 'm1', config_dir: null, created_at: '', ...over });

beforeEach(() => {
  localStorage.clear();
  authState.user = { id: 'u1' };
  listMock.mockResolvedValue({ accounts: [] });
  usageMock.mockResolvedValue({ usage: [] });
  loginStatusMock.mockResolvedValue({ accounts: [] });
  usageOfMock.mockResolvedValue({ usage: { account_id: 'x', ok: false, windows: [], error: null, hint: null, plan: null, fetched_at: '', stale: false } });
  createMock.mockImplementation(async (input: Partial<AiAccount>) => ({ account: account({ id: 'new', ...input }) }));
  updateMock.mockImplementation(async (id: string, input: Partial<AiAccount>) => ({ account: account({ id, ...input }) }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  resetAiLoginStatusForTests();
});

async function openNew() {
  render(<AiAccountsView />);
  await waitFor(() => expect(listMock).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('button', { name: '+ conta' }));
  return within(screen.getByRole('dialog'));
}

/** The list opens over the page, outside the dialog. */
function pickExclusive(form: ReturnType<typeof within>) {
  fireEvent.click(form.getByLabelText('Exclusiva de um projeto'));
  fireEvent.click(screen.getByRole('option', { name: 'DR Horton' }));
}

describe('AiAccountsView: which login an account is (TER-499)', () => {
  it("adds the machine's default login when nothing else is chosen", async () => {
    const form = await openNew();
    expect(form.getByRole('radio', { name: /Conta padrão da máquina/ })).toBeChecked();
    expect(form.queryByLabelText('Diretório de config')).not.toBeInTheDocument();
    fireEvent.click(form.getByRole('button', { name: 'Adicionar' }));
    await waitFor(() => expect(createMock).toHaveBeenCalledWith({ provider: 'claude', label: 'Claude', machine_id: 'm1', config_dir: null }));
  });

  it('asks for the directory of another login and sends it', async () => {
    const form = await openNew();
    fireEvent.click(form.getByRole('radio', { name: /Outro diretório de config/ }));
    expect(form.getByRole('button', { name: 'Adicionar' })).toBeDisabled();
    fireEvent.change(form.getByLabelText('Diretório de config'), { target: { value: ' ~/.claude-work ' } });
    fireEvent.click(form.getByRole('button', { name: 'Adicionar' }));
    await waitFor(() => expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ config_dir: '~/.claude-work' })));
  });

  it('opens an account on the login it has, and can turn it into the default one', async () => {
    listMock.mockResolvedValue({ accounts: [account({ id: 'work', config_dir: '~/.claude-work' })] });
    render(<AiAccountsView />);
    fireEvent.click(await screen.findByTitle('Editar'));
    const form = within(screen.getByRole('dialog'));
    expect(form.getByRole('radio', { name: /Outro diretório de config/ })).toBeChecked();
    expect(form.getByLabelText('Diretório de config')).toHaveValue('~/.claude-work');
    fireEvent.click(form.getByRole('radio', { name: /Conta padrão da máquina/ }));
    fireEvent.click(form.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(updateMock).toHaveBeenCalledWith('work', { label: 'work', machine_id: 'm1', config_dir: null }));
  });

  it('says on the card which account is the default login, and shows the directory of the others', async () => {
    listMock.mockResolvedValue({ accounts: [account({ id: 'home' }), account({ id: 'work', config_dir: '~/.claude-work' })] });
    render(<AiAccountsView />);
    const [home, work] = await screen.findAllByRole('listitem');
    expect(home).toHaveTextContent('login padrão');
    expect(work).toHaveTextContent('~/.claude-work');
    expect(work).not.toHaveTextContent('login padrão');
  });
});

describe('AiAccountsView: accounts grouped by machine (TER-640)', () => {
  const sections = () => screen.getAllByRole('region');
  // the section's header is the button that says whether it is expanded (the other one adds an account)
  const toggleOf = (name: string) => within(screen.getByRole('region', { name })).getAllByRole('button').find((b) => b.hasAttribute('aria-expanded'))!;

  it('shows one section per machine with accounts, in the order of the Máquinas page', async () => {
    listMock.mockResolvedValue({
      accounts: [account({ id: 'a', machine_id: 'm3' }), account({ id: 'b', machine_id: 'm1' }), account({ id: 'c', machine_id: 'm3', provider: 'chatgpt' })],
    });
    render(<AiAccountsView />);
    await screen.findAllByRole('listitem');
    expect(sections().map((s) => s.getAttribute('aria-label'))).toEqual(['mac', 'hulk']);
    const hulk = within(screen.getByRole('region', { name: 'hulk' }));
    expect(hulk.getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('a'), expect.stringContaining('c')]);
    expect(hulk.getByText('2 contas')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'mac' })).getByText('1 conta')).toBeInTheDocument();
  });

  it("shows the machine's subtitle and whether it is online", async () => {
    listMock.mockResolvedValue({ accounts: [account({ id: 'a', machine_id: 'm2' }), account({ id: 'b', machine_id: 'm1' })] });
    render(<AiAccountsView />);
    await screen.findAllByRole('listitem');
    const jarvis = within(screen.getByRole('region', { name: 'jarvis' }));
    expect(jarvis.getByText('servidor de casa')).toBeInTheDocument();
    expect(jarvis.getByTitle('offline')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'mac' })).getByTitle('online')).toBeInTheDocument();
  });

  it('puts accounts of a machine outside the list in a last section', async () => {
    listMock.mockResolvedValue({ accounts: [account({ id: 'gone', machine_id: 'mx' }), account({ id: 'b', machine_id: 'm1' })] });
    render(<AiAccountsView />);
    await screen.findAllByRole('listitem');
    expect(sections().map((s) => s.getAttribute('aria-label'))).toEqual(['mac', 'Máquina desconhecida']);
  });

  it('starts open, collapses on click and remembers it per machine', async () => {
    listMock.mockResolvedValue({ accounts: [account({ id: 'a', machine_id: 'm1' }), account({ id: 'b', machine_id: 'm3' })] });
    render(<AiAccountsView />);
    await screen.findAllByRole('listitem');
    const toggle = toggleOf('mac');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(screen.getByRole('region', { name: 'mac' })).queryByRole('listitem')).not.toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'hulk' })).getAllByRole('listitem')).toHaveLength(1);

    cleanup();
    render(<AiAccountsView />);
    await screen.findAllByRole('listitem');
    expect(toggleOf('mac')).toHaveAttribute('aria-expanded', 'false');
    expect(toggleOf('hulk')).toHaveAttribute('aria-expanded', 'true');
  });

  it("adds an account from a section with that section's machine already chosen", async () => {
    listMock.mockResolvedValue({ accounts: [account({ id: 'a', machine_id: 'm1' }), account({ id: 'b', machine_id: 'm3' })] });
    render(<AiAccountsView />);
    await screen.findAllByRole('listitem');
    fireEvent.click(within(screen.getByRole('region', { name: 'hulk' })).getByRole('button', { name: 'Adicionar conta em hulk' }));
    const form = within(screen.getByRole('dialog'));
    expect(form.getByLabelText('Máquina onde o CLI está logado')).toHaveTextContent('hulk');
    fireEvent.click(form.getByRole('button', { name: 'Adicionar' }));
    await waitFor(() => expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ machine_id: 'm3' })));
  });

  it('still edits an account from inside its section', async () => {
    listMock.mockResolvedValue({ accounts: [account({ id: 'b', machine_id: 'm3' })] });
    render(<AiAccountsView />);
    fireEvent.click(await within(await screen.findByRole('region', { name: 'hulk' })).findByTitle('Editar'));
    expect(within(screen.getByRole('dialog')).getByLabelText('Máquina onde o CLI está logado')).toHaveTextContent('hulk');
  });
});

describe('AiAccountsView: accounts exclusive to a project (TER-990)', () => {
  it('shows the badge on the card', async () => {
    listMock.mockResolvedValue({ accounts: [account({ id: 'drh', exclusive_project: { id: 'p9', name: 'DR Horton' } }), account({ id: 'free' })] });
    render(<AiAccountsView />);
    const [drh, free] = await screen.findAllByRole('listitem');
    expect(within(drh).getByText('Exclusiva: DR Horton')).toBeInTheDocument();
    expect(free).not.toHaveTextContent('Exclusiva');
  });

  it('marks an account exclusive from its form, and only sends the field when it changed', async () => {
    listMock.mockResolvedValue({ accounts: [account({ id: 'drh' })] });
    render(<AiAccountsView />);
    fireEvent.click(await screen.findByTitle('Editar'));
    let form = within(screen.getByRole('dialog'));
    expect(form.getByLabelText('Exclusiva de um projeto')).toHaveTextContent('Não: qualquer projeto pode usar');
    fireEvent.click(form.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(updateMock).toHaveBeenCalledWith('drh', { label: 'drh', machine_id: 'm1', config_dir: null }));
    fireEvent.click(await screen.findByTitle('Editar'));
    form = within(screen.getByRole('dialog'));
    pickExclusive(form);
    fireEvent.click(form.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(updateMock).toHaveBeenLastCalledWith('drh', { label: 'drh', machine_id: 'm1', config_dir: null, exclusive_project_id: 'p9' }));
  });

  it('a new account is created free, then marked exclusive', async () => {
    const form = await openNew();
    pickExclusive(form);
    fireEvent.click(form.getByRole('button', { name: 'Adicionar' }));
    await waitFor(() => expect(updateMock).toHaveBeenCalledWith('new', { exclusive_project_id: 'p9' }));
    expect(createMock).toHaveBeenCalledWith({ provider: 'claude', label: 'Claude', machine_id: 'm1', config_dir: null });
  });
});

describe('AiAccountsView: accounts exclusive to an organization (TER-1247)', () => {
  const orgs = [
    { id: 'o1', name: 'Acme', role: 'admin' },
    { id: 'o2', name: 'Beta', role: 'collaborator' },
  ];

  it('offers only the organizations the person admins, with the flag on, and sends the organization', async () => {
    authState.user = { id: 'u1', features: { organizations: true }, organizations: orgs };
    listMock.mockResolvedValue({ accounts: [account({ id: 'drh', exclusive_project: { id: 'p9', name: 'DR Horton' } })] });
    render(<AiAccountsView />);
    fireEvent.click(await screen.findByTitle('Editar'));
    const form = within(screen.getByRole('dialog'));
    fireEvent.click(form.getByLabelText('Exclusiva de um projeto ou organização'));
    expect(screen.queryByRole('option', { name: 'Organização: Beta' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'Organização: Acme' }));
    fireEvent.click(form.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(updateMock).toHaveBeenLastCalledWith('drh', { label: 'drh', machine_id: 'm1', config_dir: null, exclusive_organization_id: 'o1' }));
  });

  it('shows no organization with the flag off, and the badge of an organization account', async () => {
    authState.user = { id: 'u1', organizations: orgs };
    listMock.mockResolvedValue({ accounts: [account({ id: 'acme', exclusive_organization: { id: 'o1', name: 'Acme' } })] });
    render(<AiAccountsView />);
    const [card] = await screen.findAllByRole('listitem');
    expect(within(card).getByText('Exclusiva: Acme')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Editar'));
    const form = within(screen.getByRole('dialog'));
    // the account keeps showing where it is held, even without the flag, and freeing it clears the organization
    expect(form.getByLabelText('Exclusiva de um projeto ou organização')).toHaveTextContent('Organização: Acme');
    fireEvent.click(form.getByLabelText('Exclusiva de um projeto ou organização'));
    fireEvent.click(screen.getByRole('option', { name: 'Não: qualquer projeto pode usar' }));
    fireEvent.click(form.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(updateMock).toHaveBeenLastCalledWith('acme', { label: 'acme', machine_id: 'm1', config_dir: null, exclusive_project_id: null }));
  });
});

describe('AiAccountsView: usage that is off or needs a newer agent (TER-735)', () => {
  const reading = (account_id: string, over: Partial<AiAccountUsage>): AiAccountUsage => ({
    account_id, ok: false, windows: [], error: null, hint: null, plan: null, fetched_at: new Date().toISOString(), ...over,
  });

  it('shows a neutral note instead of the error box, pointing to the machine when the query is off', async () => {
    listMock.mockResolvedValue({ accounts: [account({ id: 'off' }), account({ id: 'old', machine_id: 'm3' }), account({ id: 'bad', machine_id: 'm2' })] });
    usageMock.mockResolvedValue({
      usage: [
        reading('off', { reason: 'disabled', error: 'disabled' }),
        reading('old', { reason: 'agent_outdated', error: 'outdated' }),
        reading('bad', { error: 'Token expirado' }),
      ],
    });
    render(<AiAccountsView />);
    const off = await screen.findByText('Consulta de uso desligada nesta máquina');
    expect(screen.getByText('Ligue em Máquinas › mac')).toBeInTheDocument();
    expect(off.closest('div')).not.toHaveClass('text-danger');
    expect(screen.getByText('Atualize o agente desta máquina para ver o uso')).toBeInTheDocument();
    expect(screen.queryByText('disabled')).not.toBeInTheDocument();
    expect(screen.queryByText('outdated')).not.toBeInTheDocument();
    expect(screen.getByText('Token expirado')).toHaveClass('text-danger');
  });
});

describe('AiAccountsView: expired CLI login (TER-1047)', () => {
  const row = (account_id: string, state: 'ok' | 'login_required' | 'unknown', supported = true) => ({
    account_id,
    label: account_id,
    provider: 'claude' as const,
    machine_id: 'm1',
    machine_name: 'mac',
    state,
    checked_at: null,
    supported,
  });

  it('marks the account whose login expired and offers to log in again', async () => {
    listMock.mockResolvedValue({ accounts: [account({ id: 'home' }), account({ id: 'work', config_dir: '~/.claude-work' })] });
    loginStatusMock.mockResolvedValue({ accounts: [row('home', 'ok'), row('work', 'login_required')] });
    render(<AiAccountsView />);
    await waitFor(() => expect(screen.getByText('Login necessário')).toBeInTheDocument());
    const [home, work] = screen.getAllByRole('listitem');
    expect(within(work!).getByText('Login necessário')).toBeInTheDocument();
    expect(within(work!).getByRole('button', { name: 'Refazer login' })).toBeInTheDocument();
    expect(within(home!).queryByText('Login necessário')).not.toBeInTheDocument();
    // a logged-in account keeps a small way to log in again
    expect(within(home!).getByRole('button', { name: 'Refazer login' })).toBeInTheDocument();
  });

  it('offers nothing where the login cannot be redone from here', async () => {
    listMock.mockResolvedValue({ accounts: [account({ id: 'home' })] });
    loginStatusMock.mockResolvedValue({ accounts: [row('home', 'unknown', false)] });
    render(<AiAccountsView />);
    await screen.findAllByRole('listitem');
    await waitFor(() => expect(loginStatusMock).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Refazer login' })).not.toBeInTheDocument();
  });

  it('TER-1079: marks the account whose login is about to expire, with the days left and the way to redo it', async () => {
    listMock.mockResolvedValue({ accounts: [account({ id: 'home' }), account({ id: 'work', config_dir: '~/.claude-work' }), account({ id: 'far', config_dir: '~/.claude-far' })] });
    loginStatusMock.mockResolvedValue({
      warn_days: 3,
      accounts: [
        row('home', 'ok'),
        { ...row('work', 'ok'), login_expires_at: '2026-10-15T12:00:00.000Z', expires_soon: true, expires_in_days: 2 },
        { ...row('far', 'ok'), login_expires_at: '2026-10-30T12:00:00.000Z', expires_soon: false, expires_in_days: 17 },
      ],
    });
    render(<AiAccountsView />);
    await waitFor(() => expect(screen.getByText('Expira em 2 dias')).toBeInTheDocument());
    const [home, work, far] = screen.getAllByRole('listitem');
    expect(within(work!).getByText('O login do CLI expira em 2 dias nesta máquina. Refaça agora para os agentes não pararem.')).toBeInTheDocument();
    expect(within(work!).getAllByRole('button', { name: 'Refazer login' })).toHaveLength(2);
    expect(within(home!).queryByText(/Expira em/)).not.toBeInTheDocument();
    expect(within(far!).queryByText(/Expira em/)).not.toBeInTheDocument();
  });

  it('TER-1079: shows the person\'s warning window and saves another', async () => {
    loginStatusMock.mockResolvedValue({ warn_days: 3, accounts: [] });
    setLoginWarningMock.mockResolvedValue({ warn_days: 1 });
    render(<AiAccountsView />);
    const select = (await screen.findByLabelText('Avisar antes de o login expirar')) as HTMLSelectElement;
    await waitFor(() => expect(loginStatusMock).toHaveBeenCalled());
    expect(select.value).toBe('3');
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Não avisar', '1 dia antes', '2 dias antes', '3 dias antes']);
    loginStatusMock.mockResolvedValue({ warn_days: 1, accounts: [] });
    fireEvent.change(select, { target: { value: '1' } });
    expect(setLoginWarningMock).toHaveBeenCalledWith(1);
    await waitFor(() => expect(select.value).toBe('1'));
  });
});
