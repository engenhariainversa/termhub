// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrgOnboarding } from '../../../lib/types';

const orgsApi = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  members: vi.fn(),
  addMember: vi.fn(),
  setRole: vi.fn(),
  removeMember: vi.fn(),
  attachProject: vi.fn(),
  setSupport: vi.fn(),
  onboarding: vi.fn(),
  saveOnboarding: vi.fn(),
  supportRules: vi.fn(),
  saveSupportRules: vi.fn(),
  resendInvite: vi.fn(),
}));
const aiApi = vi.hoisted(() => ({ list: vi.fn(), update: vi.fn() }));
const integrationsApi = vi.hoisted(() => ({ list: vi.fn(), update: vi.fn() }));
vi.mock('../../../lib/api', () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
    }
  }
  return { ApiError, api: { orgs: orgsApi, aiAccounts: aiApi, integrations: integrationsApi } };
});
const { flags, grants, refresh, refreshData } = vi.hoisted(() => ({
  flags: { organizations: true },
  grants: new Set<string>(),
  refresh: vi.fn(async () => {}),
  refreshData: vi.fn(async () => {}),
}));
vi.mock('../../../lib/auth', () => ({ useAuth: () => ({ user: { id: 'me' }, refresh, can: (r: string, a = 'read') => grants.has(`${r}:${a}`) }) }));
vi.mock('../../../lib/feature-flags', () => ({ useFeatureFlag: (f: keyof typeof flags) => flags[f] === true }));
vi.mock('../../../lib/data', () => ({
  useData: () => ({ projects: [{ id: 'p1', name: 'meu app', owner_id: 'me', organization_id: null, status: 'active' }], refresh: refreshData }),
}));
// the new-project modal has its own tests; here it only hands back a project
vi.mock('../../ProjectForm', () => ({
  ProjectForm: ({ onCreated }: { onCreated: (p: { id: string; name: string }) => void }) => (
    <button type="button" onClick={() => onCreated({ id: 'p9', name: 'novo' })}>
      criar fake
    </button>
  ),
}));

import { ApiError } from '../../../lib/api';
import { OrgOnboardingPage } from './OrgOnboardingPage';

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

function show(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/organizations/start" element={<OrgOnboardingPage />} />
        <Route path="/organizations/:id/start" element={<OrgOnboardingPage />} />
        <Route path="*" element={null} />
      </Routes>
      <Where />
    </MemoryRouter>,
  );
}

const acme = { id: 'o1', name: 'Acme', domains: ['acme.com'], created_by: 'me', created_at: '' };

function view(patch: Partial<OrgOnboarding> = {}): OrgOnboarding {
  return {
    organization: acme,
    state: { skipped: [], governance_reviewed_at: null },
    checklist: {
      items: [
        { key: 'domains', step: 'organization', status: 'done' },
        { key: 'project', step: 'project', status: 'done' },
        { key: 'support', step: 'project', status: 'done' },
        { key: 'ai_account', step: 'accounts', status: 'missing' },
        { key: 'github', step: 'accounts', status: 'missing' },
        { key: 'people', step: 'people', status: 'missing' },
        { key: 'governance', step: 'governance', status: 'missing' },
        { key: 'triage', step: 'governance', status: 'available' },
        { key: 'portal', step: 'governance', status: 'available' },
        { key: 'dashboard', step: 'governance', status: 'available' },
      ],
      ready: false,
      next_step: 'accounts',
    },
    members: { total: 1, admins: 1, approvers: 0, collaborators: 0, pending: 0 },
    projects: [{ id: 'p1', key: 'ACM', name: 'App', owner_id: 'me', support_enabled: true, repo: 'acme/app', automation_enabled: false, autonomy: 'pr' }],
    ai_accounts: 0,
    github_integrations: 0,
    ...patch,
  };
}

beforeEach(() => {
  orgsApi.supportRules.mockResolvedValue({ rules: { actions: { low: 'auto', medium: 'pr', critical: 'pr' }, guidance: '' } });
  flags.organizations = true;
  grants.clear();
  orgsApi.onboarding.mockResolvedValue(view());
  orgsApi.saveOnboarding.mockImplementation(async (_id: string, input: { skipped?: string[] }) => view({ state: { skipped: (input.skipped ?? []) as never, governance_reviewed_at: null } }));
  orgsApi.members.mockResolvedValue({ members: [{ user_id: 'me', email: 'me@acme.com', name: 'Eu', role: 'admin', created_at: '', invited_at: null, last_login_at: '' }] });
  aiApi.list.mockResolvedValue({ accounts: [{ id: 'a1', provider: 'claude', label: 'Claude da Acme', machine_id: 'm1', config_dir: null, exclusive_project: null, exclusive_organization: null, created_at: '' }] });
  integrationsApi.list.mockResolvedValue({ integrations: [{ id: 'g1', provider: 'github', name: 'GitHub Acme', config: {}, owner_id: 'me', organization_id: null, created_at: '', updated_at: '' }] });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('OrgOnboardingPage (TER-1269)', () => {
  it('says the feature is in early access while the flag is off', () => {
    flags.organizations = false;
    show('/organizations/start');
    expect(screen.getByText(/acesso antecipado/)).toBeInTheDocument();
    expect(orgsApi.onboarding).not.toHaveBeenCalled();
  });

  it('creates the organization and goes on to the project step', async () => {
    grants.add('organizations:create');
    orgsApi.create.mockResolvedValue({ organization: { ...acme, role: 'admin' } });
    show('/organizations/start');
    expect(screen.getByText('Admin')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nome da organização'), { target: { value: 'Acme' } });
    fireEvent.change(screen.getByLabelText('Domínios de e-mail'), { target: { value: 'acme.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar organização' }));
    await waitFor(() => expect(orgsApi.create).toHaveBeenCalledWith({ name: 'Acme', domains: ['acme.com'] }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/organizations/o1/start?step=project'));
    expect(refresh).toHaveBeenCalled();
  });

  it('without the create grant explains how to get in instead of a form', () => {
    show('/organizations/start');
    expect(screen.getByText(/ainda não pode criar organizações/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Criar organização' })).not.toBeInTheDocument();
  });

  it('resumes at the first step with something missing', async () => {
    show('/organizations/o1/start');
    expect(await screen.findByRole('heading', { name: 'Contas da organização' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Passos' })).toBeInTheDocument();
    expect(await screen.findByText('Claude da Acme')).toBeInTheDocument();
  });

  it('marks an AI account and a GitHub integration as the organization’s', async () => {
    aiApi.update.mockResolvedValue({});
    integrationsApi.update.mockResolvedValue({});
    show('/organizations/o1/start?step=accounts');
    const account = (await screen.findByText('Claude da Acme')).closest('li')!;
    fireEvent.click(within(account).getByRole('button', { name: 'Usar só nesta organização' }));
    await waitFor(() => expect(aiApi.update).toHaveBeenCalledWith('a1', { exclusive_organization_id: 'o1' }));
    const github = (await screen.findByText('GitHub Acme')).closest('li')!;
    fireEvent.click(within(github).getByRole('button', { name: 'Usar só nesta organização' }));
    await waitFor(() => expect(integrationsApi.update).toHaveBeenCalledWith('g1', { organization_id: 'o1' }));
  });

  it('skips a step, saving it, and moves on', async () => {
    show('/organizations/o1/start?step=accounts');
    fireEvent.click(await screen.findByRole('button', { name: 'Pular este passo' }));
    await waitFor(() => expect(orgsApi.saveOnboarding).toHaveBeenCalledWith('o1', { skipped: ['accounts'] }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/organizations/o1/start?step=people'));
  });

  it('project step: creates a project and moves it into the organization, and shows the repository', async () => {
    grants.add('projects:create');
    grants.add('projects:update');
    orgsApi.attachProject.mockResolvedValue(undefined);
    show('/organizations/o1/start?step=project');
    expect(await screen.findByText(/acme\/app/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Criar projeto novo' }));
    fireEvent.click(screen.getByRole('button', { name: 'criar fake' }));
    await waitFor(() => expect(orgsApi.attachProject).toHaveBeenCalledWith('o1', 'p9'));
    expect(screen.getByLabelText('ou traga um projeto pessoal')).toBeInTheDocument();
  });

  it('people step: invites several people at once, a role each, and keeps the refusals', async () => {
    orgsApi.addMember
      .mockResolvedValueOnce({ member: { user_id: 'u1', email: 'ana@acme.com', name: 'ana', role: 'collaborator' }, new_account: true, mail: { sent: true } })
      .mockRejectedValueOnce(new ApiError(400, 'Só e-mails de acme.com podem entrar como colaborador'));
    show('/organizations/o1/start?step=people');
    fireEvent.change(await screen.findByLabelText('E-mails (separados por vírgula ou um por linha)'), { target: { value: 'ana@acme.com, Bob@gmail.com\nana@acme.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar à lista' }));
    fireEvent.change(screen.getByLabelText('Papel de bob@gmail.com'), { target: { value: 'collaborator' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar convites' }));
    await waitFor(() => expect(orgsApi.addMember).toHaveBeenCalledTimes(2));
    expect(orgsApi.addMember).toHaveBeenNthCalledWith(1, 'o1', { email: 'ana@acme.com', role: 'collaborator' });
    expect(orgsApi.addMember).toHaveBeenNthCalledWith(2, 'o1', { email: 'bob@gmail.com', role: 'collaborator' });
    expect(await screen.findByText('Convite enviado.')).toBeInTheDocument();
    expect(screen.getByText('Só e-mails de acme.com podem entrar como colaborador')).toBeInTheDocument();
  });

  it('governance: continuing marks it reviewed and opens the checklist', async () => {
    orgsApi.saveOnboarding.mockResolvedValue(view({ state: { skipped: [], governance_reviewed_at: '2026-12-09T10:00:00.000Z' } }));
    show('/organizations/o1/start?step=governance');
    expect(await screen.findByText(/Colaboradores só com e-mail de: acme.com/)).toBeInTheDocument();
    expect(screen.queryByText('Em breve')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Abrir portal de suporte' })).toHaveAttribute('href', '/portal/o1');
    expect(screen.getByRole('link', { name: 'Abrir painel de chamados' })).toHaveAttribute('href', '/support/o1');
    // TER-1249: the triage rules are read (and editable) right in the step
    expect(await screen.findByRole('combobox', { name: 'O que fazer com um chamado de gravidade Média' })).toHaveValue('pr');
    fireEvent.click(screen.getByRole('button', { name: 'Revisei, continuar' }));
    await waitFor(() => expect(orgsApi.saveOnboarding).toHaveBeenCalledWith('o1', { skipped: [], governance_reviewed: true }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/organizations/o1/start?step=done'));
    expect(screen.getByRole('link', { name: 'Uma conta de IA da organização' })).toHaveAttribute('href', '/organizations/o1/start?step=accounts');
  });

  it('tells a member who is not an admin that the walkthrough is for admins', async () => {
    orgsApi.onboarding.mockRejectedValue(new ApiError(403, 'Sem permissão nesta organização'));
    show('/organizations/o1/start');
    expect(await screen.findByText('Só os admins da organização fazem a configuração guiada.')).toBeInTheDocument();
  });
});
