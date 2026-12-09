// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const orgsApi = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  members: vi.fn(),
  addMember: vi.fn(),
  setRole: vi.fn(),
  removeMember: vi.fn(),
  projects: vi.fn(),
  attachProject: vi.fn(),
  detachProject: vi.fn(),
  setSupport: vi.fn(),
  withoutAdmin: vi.fn(),
  appointAdmin: vi.fn(),
  removeWithoutAdmin: vi.fn(),
  onboarding: vi.fn(),
  supportRules: vi.fn(),
  saveSupportRules: vi.fn(),
  resendInvite: vi.fn(),
}));
vi.mock('../../lib/api', () => {
  class ApiError extends Error {}
  return { ApiError, api: { orgs: orgsApi } };
});
const { refresh, grants, refreshData, projects } = vi.hoisted(() => ({
  refresh: vi.fn(async () => {}),
  grants: new Set<string>(),
  refreshData: vi.fn(async () => {}),
  projects: [
    { id: 'p1', name: 'meu', owner_id: 'me', organization_id: null, status: 'active' },
    { id: 'p2', name: 'de outra', owner_id: 'me', organization_id: 'o9', status: 'active' },
    { id: 'p3', name: 'alheio', owner_id: 'u2', organization_id: null, status: 'active' },
  ],
}));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: { id: 'me' }, refresh, can: (r: string, a = 'read') => grants.has(`${r}:${a}`) }) }));
vi.mock('../../lib/data', () => ({ useData: () => ({ projects, refresh: refreshData }) }));

import { ApiError } from '../../lib/api';
import { OrganizationsView } from './OrganizationsView';

const render = (ui: ReactElement) => rtlRender(<MemoryRouter>{ui}</MemoryRouter>);

const acme = { id: 'o1', name: 'Acme', domains: ['acme.com'], created_by: 'me', created_at: '', role: 'admin' };
const beta = { id: 'o2', name: 'Beta', domains: [], created_by: 'u2', created_at: '', role: 'collaborator' };

beforeEach(() => {
  orgsApi.supportRules.mockResolvedValue({ rules: { actions: { low: 'auto', medium: 'pr', critical: 'pr' }, guidance: '' } });
  localStorage.clear();
  grants.clear();
  orgsApi.list.mockResolvedValue({ organizations: [beta, acme] });
  orgsApi.members.mockResolvedValue({ members: [{ user_id: 'me', email: 'me@acme.com', name: 'Eu', role: 'admin', created_at: '', invited_at: null, last_login_at: '' }] });
  orgsApi.projects.mockResolvedValue({ projects: [] });
  // the onboarding checklist stays out of the way unless a test asks for it
  orgsApi.onboarding.mockRejectedValue(new Error('off'));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('OrganizationsView (TER-1247)', () => {
  it('lists the memberships by name with the role, opens the first, and remembers the choice', async () => {
    render(<OrganizationsView />);
    const select = await screen.findByLabelText('Organização');
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Acme · Admin', 'Beta · Colaborador']);
    expect(screen.getByRole('tab', { name: 'Membros' })).toBeInTheDocument();
    fireEvent.change(select, { target: { value: 'o2' } });
    expect(await screen.findByText('Você é colaborador desta organização.')).toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    cleanup();
    render(<OrganizationsView />);
    expect(await screen.findByText('Você é colaborador desta organização.')).toBeInTheDocument();
  });

  it('with no membership says so, and offers creating one only with organizations:create', async () => {
    orgsApi.list.mockResolvedValue({ organizations: [] });
    render(<OrganizationsView />);
    expect(await screen.findByText('Você não faz parte de nenhuma organização.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nova organização' })).not.toBeInTheDocument();
    cleanup();
    grants.add('organizations:create');
    orgsApi.create.mockResolvedValue({ organization: { ...acme } });
    render(<OrganizationsView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Nova organização' }));
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Acme' } });
    fireEvent.change(screen.getByLabelText('Domínios de e-mail'), { target: { value: 'acme.com, acme.com.br' } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar organização' }));
    await waitFor(() => expect(orgsApi.create).toHaveBeenCalledWith({ name: 'Acme', domains: ['acme.com', 'acme.com.br'] }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('adds a member and shows the server refusal for a collaborator out of the domains', async () => {
    orgsApi.addMember.mockRejectedValueOnce(new ApiError('Só e-mails de acme.com podem entrar como colaborador'));
    render(<OrganizationsView />);
    fireEvent.change(await screen.findByLabelText('E-mail'), { target: { value: 'x@gmail.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar' }));
    expect(await screen.findByText('Só e-mails de acme.com podem entrar como colaborador')).toBeInTheDocument();
    expect(orgsApi.addMember).toHaveBeenCalledWith('o1', { email: 'x@gmail.com', role: 'collaborator' });
    orgsApi.addMember.mockResolvedValueOnce({ member: { user_id: 'u5', email: 'bia@acme.com', name: 'bia', role: 'collaborator' }, new_account: true, mail: { sent: true } });
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'bia@acme.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar' }));
    expect(await screen.findByText('Convite enviado para bia@acme.com.')).toBeInTheDocument();
  });

  it('projects: offers only my personal projects to bring in, with projects:update, and switches tickets', async () => {
    grants.add('projects:update');
    orgsApi.projects.mockResolvedValue({ projects: [{ id: 'p7', name: 'portal', key: 'POR', owner_id: 'me', support_enabled: false }] });
    render(<OrganizationsView />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Projetos' }));
    const pick = await screen.findByLabelText('Trazer um projeto pessoal');
    expect([...pick.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Escolha um projeto', 'meu']);
    fireEvent.change(pick, { target: { value: 'p1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Trazer para a organização' }));
    await waitFor(() => expect(orgsApi.attachProject).toHaveBeenCalledWith('o1', 'p1'));
    await waitFor(() => expect(refreshData).toHaveBeenCalled());
    fireEvent.click(within(screen.getByRole('listitem')).getByLabelText('Recebe chamados'));
    await waitFor(() => expect(orgsApi.setSupport).toHaveBeenCalledWith('o1', 'p7', true));
  });

  it('projects: without projects:update, no moving in or out', async () => {
    orgsApi.projects.mockResolvedValue({ projects: [{ id: 'p7', name: 'portal', key: 'POR', owner_id: 'me', support_enabled: true }] });
    render(<OrganizationsView />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Projetos' }));
    expect(await screen.findByText('portal')).toBeInTheDocument();
    expect(screen.queryByLabelText('Trazer um projeto pessoal')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tirar da organização' })).not.toBeInTheDocument();
  });

  it('shows the admin the onboarding checklist with a way back into the walkthrough (TER-1269)', async () => {
    orgsApi.onboarding.mockResolvedValue({
      organization: acme,
      state: { skipped: [], governance_reviewed_at: null },
      checklist: {
        items: [
          { key: 'domains', step: 'organization', status: 'done' },
          { key: 'project', step: 'project', status: 'missing' },
          { key: 'triage', step: 'governance', status: 'available' },
          { key: 'portal', step: 'governance', status: 'available' },
          { key: 'dashboard', step: 'governance', status: 'available' },
        ],
        ready: false,
        next_step: 'project',
      },
      members: { total: 1, admins: 1, approvers: 0, collaborators: 0, pending: 0 },
      projects: [],
      ai_accounts: 0,
      github_integrations: 0,
    });
    render(<OrganizationsView />);
    expect(await screen.findByText('Falta pouco para a organização ficar pronta')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Continuar o passo a passo' })).toHaveAttribute('href', '/organizations/o1/start?step=project');
    expect(screen.getByRole('link', { name: 'Um projeto na organização' })).toHaveAttribute('href', '/organizations/o1/start?step=project');
    // the ticket screens exist (TER-1248/1249/1250): they link to the real pages, never «Em breve»
    expect(screen.getByRole('link', { name: 'Portal de chamados para os colaboradores' })).toHaveAttribute('href', '/portal/o1');
    expect(screen.getByRole('link', { name: 'Painel de chamados para quem aprova' })).toHaveAttribute('href', '/support/o1');
    expect(screen.getByRole('link', { name: 'Regras de triagem dos chamados' })).toHaveAttribute('href', '/settings/organizations?org=o1&tab=triage');
    expect(screen.getAllByText('Disponível')).toHaveLength(3);
    expect(screen.queryByText('Em breve')).not.toBeInTheDocument();
  });

  it('a link opens one organization on one tab (?org=…&tab=triage), over the remembered choice', async () => {
    localStorage.setItem('termhub.settings.org', 'o2');
    rtlRender(
      <MemoryRouter initialEntries={['/settings/organizations?org=o1&tab=triage']}>
        <OrganizationsView />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('tab', { name: 'Triagem dos chamados', selected: true })).toBeInTheDocument();
    expect(screen.getByLabelText('Organização')).toHaveValue('o1');
  });

  it('members: a pending invite can be sent again, and filtered (TER-1269)', async () => {
    orgsApi.members.mockResolvedValue({
      members: [
        { user_id: 'me', email: 'me@acme.com', name: 'Eu', role: 'admin', created_at: '', invited_at: null, last_login_at: '' },
        { user_id: 'u5', email: 'bia@acme.com', name: 'bia', role: 'collaborator', created_at: '', invited_at: '2026-12-08', last_login_at: null },
      ],
    });
    orgsApi.resendInvite.mockResolvedValue({ ok: true, mail: { sent: true } });
    render(<OrganizationsView />);
    fireEvent.click(await screen.findByLabelText('Só convites pendentes (1)'));
    expect(screen.queryByText('Eu')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reenviar convite' }));
    await waitFor(() => expect(orgsApi.resendInvite).toHaveBeenCalledWith('o1', 'u5'));
    expect(await screen.findByText('Convite enviado de novo para bia@acme.com.')).toBeInTheDocument();
  });

  it('offers the walkthrough next to "Nova organização" (TER-1269)', async () => {
    grants.add('organizations:create');
    render(<OrganizationsView />);
    expect(await screen.findByRole('link', { name: 'Criar com o passo a passo' })).toHaveAttribute('href', '/organizations/start');
  });

  describe('organizations without an admin (TER-1265)', () => {
    const orphan = {
      id: 'o5',
      name: 'Órfã',
      domains: ['orfa.com'],
      created_by: null,
      created_at: '',
      projects: 1,
      members: [
        { user_id: 'u7', name: 'Caio', email: 'caio@orfa.com', role: 'collaborator' },
        { user_id: 'u8', name: 'Duda', email: 'duda@orfa.com', role: 'collaborator' },
      ],
    };

    it('stay hidden without organizations:update', async () => {
      orgsApi.withoutAdmin.mockResolvedValue({ organizations: [orphan] });
      render(<OrganizationsView />);
      await screen.findByRole('tab', { name: 'Membros' });
      expect(orgsApi.withoutAdmin).not.toHaveBeenCalled();
      expect(screen.queryByText('Organizações sem admin')).not.toBeInTheDocument();
    });

    it('let the instance admin name a member admin; deleting waits for the projects to leave', async () => {
      grants.add('organizations:update');
      orgsApi.withoutAdmin.mockResolvedValueOnce({ organizations: [orphan] }).mockResolvedValue({ organizations: [] });
      orgsApi.appointAdmin.mockResolvedValue({ ok: true });
      render(<OrganizationsView />);
      const section = await screen.findByRole('region', { name: 'Organizações sem admin' });
      expect(within(section).getByRole('button', { name: 'Apagar organização' })).toBeDisabled();
      fireEvent.change(within(section).getByLabelText('Novo admin'), { target: { value: 'u8' } });
      fireEvent.click(within(section).getByRole('button', { name: 'Nomear admin' }));
      await waitFor(() => expect(orgsApi.appointAdmin).toHaveBeenCalledWith('o5', 'u8'));
      await waitFor(() => expect(screen.queryByText('Organizações sem admin')).not.toBeInTheDocument());
    });

    it('let the instance admin delete one without projects, after confirming', async () => {
      grants.add('organizations:update');
      orgsApi.withoutAdmin.mockResolvedValueOnce({ organizations: [{ ...orphan, projects: 0, members: [] }] }).mockResolvedValue({ organizations: [] });
      orgsApi.removeWithoutAdmin.mockResolvedValue(undefined);
      render(<OrganizationsView />);
      const section = await screen.findByRole('region', { name: 'Organizações sem admin' });
      expect(within(section).queryByLabelText('Novo admin')).not.toBeInTheDocument();
      fireEvent.click(within(section).getByRole('button', { name: 'Apagar organização' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Apagar' }));
      await waitFor(() => expect(orgsApi.removeWithoutAdmin).toHaveBeenCalledWith('o5'));
    });
  });
});
