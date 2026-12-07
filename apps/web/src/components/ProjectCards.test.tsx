// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DashboardItem, Machine, Task } from '../lib/types';

const authState: { user: { id: string; features?: Record<string, boolean>; organizations?: { id: string; name: string; role: string }[] } } = { user: { id: 'u1' } };
vi.mock('../lib/auth', () => ({ useAuth: () => authState }));

import { ProjectCards } from './ProjectCards';

afterEach(() => {
  cleanup();
  authState.user = { id: 'u1' };
});

const machine = (id: string, name: string) => ({ id, name, type: 'agent', capabilities: [], owner_id: 'u1' }) as unknown as Machine;
const item = (id: string, name: string, machines: Machine[], doing = 0, open = 0): DashboardItem => ({
  project: { id, key: id.toUpperCase(), owner_id: 'u1', next_task_number: 1, name, status: 'active', description: null, last_terminal_at: null, created_at: '2026-01-01T00:00:00Z', machines: machines.map((m, i) => ({ machine_id: m.id, cwd: `/p/${name}`, position: i })) },
  machines,
  doing: Array.from({ length: doing }, (_, n) => ({ id: `${id}-t${n}`, project_id: id, title: `task ${n}` }) as Task),
  open_tasks: open,
});

describe('ProjectCards', () => {
  it('renders one card per project with its key, machines and tasks in progress', () => {
    const mini = machine('m1', 'mac mini');
    const jarvis = machine('m2', 'jarvis');
    render(
      <MemoryRouter>
        <ProjectCards items={[item('p1', 'hub', [mini, jarvis], 2, 5), item('p2', 'solo', [], 0, 0)]} statuses={{ m1: 'online', m2: 'offline' }} />
      </MemoryRouter>,
    );
    expect(screen.getByText('P1')).toBeInTheDocument();
    expect(screen.getByText('mac mini')).toBeInTheDocument();
    expect(screen.getByText('jarvis')).toBeInTheDocument();
    expect(screen.getByText('task 0')).toBeInTheDocument();
    expect(screen.getByText('5 abertas →')).toBeInTheDocument();
    expect(screen.getByText('sem máquina')).toBeInTheDocument();
  });

  it('groups by organization for a member, personal first, then each organization by name (TER-1247)', () => {
    authState.user = { id: 'u1', features: { organizations: true }, organizations: [{ id: 'oz', name: 'Zeta', role: 'admin' }, { id: 'oa', name: 'Acme', role: 'approver' }] };
    const inOrg = (it: DashboardItem, org: string | null) => ({ ...it, project: { ...it.project, organization_id: org } });
    render(
      <MemoryRouter>
        <ProjectCards items={[inOrg(item('p1', 'zz', []), 'oz'), inOrg(item('p2', 'mine', []), null), inOrg(item('p3', 'aa', []), 'oa')]} statuses={{}} />
      </MemoryRouter>,
    );
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Projetos pessoais', 'Acme', 'Zeta']);
  });

  it('does not group without the flag or without a membership', () => {
    authState.user = { id: 'u1', organizations: [{ id: 'oa', name: 'Acme', role: 'admin' }] };
    render(
      <MemoryRouter>
        <ProjectCards items={[item('p1', 'hub', [])]} statuses={{}} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
  });
});
