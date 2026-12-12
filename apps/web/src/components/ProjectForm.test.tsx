// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { createProject, keyAvailable, data } = vi.hoisted(() => ({
  createProject: vi.fn(),
  keyAvailable: vi.fn(),
  data: { projects: [] as Array<Record<string, unknown>> },
}));
const PROJECTS = [
  { id: 'p1', name: 'Opa Pingou', status: 'active', organization_id: null, last_terminal_at: null, created_at: '2026-01-01T00:00:00Z' },
  { id: 'p2', name: 'Velho', status: 'archived', organization_id: null, last_terminal_at: '2026-12-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z' },
];
vi.mock('../lib/data', () => ({
  useData: () => ({
    createProject,
    machines: [
      { id: 'm1', name: 'mac', type: 'agent', capabilities: [] },
      { id: 'm2', name: 'jarvis', type: 'agent', capabilities: [] },
    ],
    statuses: {},
    projects: data.projects,
  }),
}));
vi.mock('../lib/api', async (orig) => ({ ...(await orig<typeof import('../lib/api')>()), api: { projects: { keyAvailable } } }));
vi.mock('./DirectoryBrowser', () => ({ DirectoryBrowser: () => null }));
const perms = vi.hoisted(() => ({ machinesCreate: true }));
vi.mock('../lib/auth', () => ({
  useAuth: () => ({ can: (res: string, act?: string) => !(res === 'machines' && act === 'create') || perms.machinesCreate }),
}));
vi.mock('./MachineForm', () => ({ MachineForm: () => null }));

import { defaultInheritFrom, ProjectForm } from './ProjectForm';
import type { Project } from '../lib/types';

beforeEach(() => {
  data.projects = PROJECTS;
});

afterEach(() => {
  cleanup();
  perms.machinesCreate = true;
  vi.clearAllMocks();
});

const mount = (machineId?: string, onCreated?: (p: { id: string; name: string }) => void) =>
  render(
    <MemoryRouter>
      <ProjectForm open onClose={() => {}} machineId={machineId} onCreated={onCreated} />
    </MemoryRouter>,
  );

const fillStep1 = async (name: string) => {
  fireEvent.change(screen.getByLabelText('Nome'), { target: { value: name } });
  await screen.findByText('disponível');
};

describe('ProjectForm', () => {
  it('step 1: suggests a key from the name and checks its availability', async () => {
    keyAvailable.mockResolvedValue({ available: true });
    mount();
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Hub Community' } });
    expect((screen.getByLabelText('Chave') as HTMLInputElement).value).toBe('HC');
    await waitFor(() => expect(keyAvailable).toHaveBeenCalledWith('HC'));
    await screen.findByText('disponível');
    expect(screen.getByRole('button', { name: 'Continuar' })).not.toBeDisabled();
  });

  it('step 1: "Continuar" is disabled while the key is taken', async () => {
    keyAvailable.mockResolvedValue({ available: false, reason: 'taken' });
    mount();
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Hub Community' } });
    await screen.findByText('já em uso');
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeDisabled();
  });

  it('step 2: "Pular por enquanto" creates the project right away with no machine', async () => {
    keyAvailable.mockResolvedValue({ available: true });
    createProject.mockResolvedValue({ id: 'new' });
    mount();
    await fillStep1('Novo');
    // "Nenhum projeto" is one click away from the pre-selected project (TER-1319).
    fireEvent.change(screen.getByLabelText('Herdar regras de'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByText('Passo 2 de 3');
    fireEvent.click(screen.getByRole('button', { name: 'Pular por enquanto' }));
    await waitFor(() => expect(createProject).toHaveBeenCalledWith({ name: 'Novo', key: 'NOV', description: null }));
  });

  it('step 2: "Cadastrar nova máquina" shows only to who can create machines', async () => {
    keyAvailable.mockResolvedValue({ available: true });
    perms.machinesCreate = false;
    mount();
    await fillStep1('Novo');
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByText('Passo 2 de 3');
    expect(screen.queryByRole('button', { name: 'Cadastrar nova máquina' })).toBeNull();
  });

  it('step 1: "Herdar regras de" lists the active projects and sends the one picked (TER-1169)', async () => {
    keyAvailable.mockResolvedValue({ available: true });
    createProject.mockResolvedValue({ id: 'new' });
    data.projects = [...PROJECTS, { id: 'p3', name: 'Outro', status: 'active', organization_id: null, last_terminal_at: '2026-12-10T00:00:00Z', created_at: '2026-01-01T00:00:00Z' }];
    mount();
    await fillStep1('Novo');
    const select = screen.getByLabelText('Herdar regras de') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Nenhum projeto', 'Opa Pingou', 'Outro']);
    expect(select.value).toBe('p3');
    fireEvent.change(select, { target: { value: 'p1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByText('Passo 2 de 3');
    fireEvent.click(screen.getByRole('button', { name: 'Pular por enquanto' }));
    await waitFor(() => expect(createProject).toHaveBeenCalledWith({ name: 'Novo', key: 'NOV', description: null, inherit_rules_from: 'p1' }));
  });

  it('step 2 → 3: picking a machine and a directory creates the project with machine_id/cwd/create_dir', async () => {
    keyAvailable.mockResolvedValue({ available: true });
    createProject.mockResolvedValue({ id: 'new' });
    mount();
    await fillStep1('Outro');
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByText('Passo 2 de 3');
    fireEvent.click(screen.getByLabelText('mac'));
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByText('Passo 3 de 3');
    fireEvent.change(screen.getByLabelText('Diretório (caminho absoluto na máquina)'), { target: { value: '/src/outro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar projeto' }));
    // The default inheritance (TER-1319) goes along without the person touching it.
    await waitFor(() =>
      expect(createProject).toHaveBeenCalledWith({ name: 'Outro', key: 'OUT', description: null, machine_id: 'm1', cwd: '/src/outro', create_dir: true, inherit_rules_from: 'p1' }),
    );
  });

  it('the machineId prop preselects the machine so "Continuar" is enabled on step 2', async () => {
    keyAvailable.mockResolvedValue({ available: true });
    mount('m2');
    await fillStep1('Terceiro');
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByText('Passo 2 de 3');
    expect(screen.getByRole('button', { name: 'Continuar' })).not.toBeDisabled();
  });

  it('"Herdar regras de" starts empty in the organization onboarding (onCreated) (TER-1319)', async () => {
    keyAvailable.mockResolvedValue({ available: true });
    createProject.mockResolvedValue({ id: 'new', name: 'Novo' });
    const onCreated = vi.fn();
    mount(undefined, onCreated);
    await fillStep1('Novo');
    expect((screen.getByLabelText('Herdar regras de') as HTMLSelectElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByText('Passo 2 de 3');
    fireEvent.click(screen.getByRole('button', { name: 'Pular por enquanto' }));
    await waitFor(() => expect(createProject).toHaveBeenCalledWith({ name: 'Novo', key: 'NOV', description: null }));
  });
});

describe('defaultInheritFrom (TER-1319)', () => {
  const p = (id: string, over: Partial<Project> = {}) => ({ id, name: id, status: 'active', organization_id: null, last_terminal_at: null, created_at: '2026-01-01T00:00:00Z', ...over }) as Project;

  it('picks the personal project with the newest terminal, never an archived or an organization one', () => {
    expect(
      defaultInheritFrom([
        p('old', { last_terminal_at: '2026-11-01T00:00:00Z' }),
        p('new', { last_terminal_at: '2026-12-01T00:00:00Z' }),
        p('archived', { status: 'archived', last_terminal_at: '2026-12-10T00:00:00Z' }),
        p('org', { organization_id: 'o1', last_terminal_at: '2026-12-10T00:00:00Z' }),
      ]),
    ).toBe('new');
  });

  it('puts never-used projects last, newest created first among them, and is null with none', () => {
    expect(defaultInheritFrom([p('a', { created_at: '2026-03-01T00:00:00Z' }), p('b', { created_at: '2026-05-01T00:00:00Z' })])).toBe('b');
    expect(defaultInheritFrom([p('fresh', { created_at: '2026-12-01T00:00:00Z' }), p('used', { last_terminal_at: '2026-02-01T00:00:00Z' })])).toBe('used');
    expect(defaultInheritFrom([p('org', { organization_id: 'o1' })])).toBeNull();
  });
});
