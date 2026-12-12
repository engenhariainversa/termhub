// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useEffect } from 'react';
import { Link, MemoryRouter, Route, Routes, useSearchParams } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Machine, Project, User } from '../lib/types';

// vi.mock factories are hoisted above every other top-level statement, including this file's own
// `import { ProjectPage } from './ProjectPage'` below — everything a factory needs must come through
// vi.hoisted(), not a plain top-level const.
const { patchMock, dataState, authState } = vi.hoisted(() => {
  const patchMock = vi.fn(async (_id: string, input: Record<string, unknown>) => ({ ...input }));
  const dataState = {
    current: {
      projects: [] as Project[],
      machines: [] as Machine[],
      statuses: {} as Record<string, 'checking' | 'online' | 'offline'>,
      loading: false,
      updateProject: (id: string, input: Record<string, unknown>) => patchMock(id, input),
      machinesOf: (p: Project): Machine[] => p.machines.flatMap((l) => dataState.current.machines.filter((m) => m.id === l.machine_id)),
      refresh: async () => {},
    },
  };
  const authState = { current: { user: null as User | null, can: undefined as ((r: string, a?: string) => boolean) | undefined } };
  return { patchMock, dataState, authState };
});

const chatScope = vi.hoisted(() => ({ calls: [] as (string | null)[] }));
vi.mock('../lib/project-chat', () => ({
  useChatScope: (id: string | null) => void chatScope.calls.push(id),
  useProjectChat: () => ({ pref: () => ({ open: false, width: 420, maximized: false }), toggle: () => {}, status: () => ({ busy: false, pending: 0 }) }),
}));

vi.mock('../lib/data', () => ({ useData: () => dataState.current }));
vi.mock('../lib/auth', () => ({ useAuth: () => authState.current }));
// The rest of the page (terminals, tasks, tickets, notes, setup) is heavy — sockets, xterm, its own
// API calls — and none of it is this task's concern. Stubbed out so only the header and the publish
// control, which this test is about, render for real.
vi.mock('../components/TerminalsView', () => ({ TerminalsView: () => null }));
const boardMounts = vi.hoisted(() => ({ count: 0 }));
vi.mock('../components/TasksBoard', () => ({
  // counts its mounts and shows the card in the URL, with a way to open one as the board does
  TasksBoard: ({ projectId }: { projectId: string }) => {
    const [params, setParams] = useSearchParams();
    useEffect(() => void (boardMounts.count += 1), []);
    return (
      <div>
        board {projectId} {params.get('card') ?? ''}
        <button onClick={() => setParams({ card: 'MEU-3' })}>abrir MEU-3</button>
        <button onClick={() => setParams({})}>fechar card</button>
      </div>
    );
  },
}));
vi.mock('../components/BacklogView', () => ({ BacklogView: () => null }));
vi.mock('../components/ProgressPanel', () => ({ ProgressPanel: () => <div>progress-panel</div> }));
vi.mock('../components/PipelineView', () => ({ PipelineView: ({ projectId }: { projectId: string }) => <div>pipeline-view {projectId}</div> }));
vi.mock('../components/PauseAutomationButton', () => ({ PauseAutomationButton: () => null }));
vi.mock('../components/TicketsView', () => ({ TicketsView: () => null }));
vi.mock('../components/NotesEditor', () => ({ NotesEditor: () => null }));
vi.mock('../components/RecentFiles', () => ({ RecentFiles: ({ projectId }: { projectId: string }) => <div>recent-files {projectId}</div> }));
vi.mock('../components/ProjectSettings', () => ({ ProjectSettings: () => null }));

import { ProjectPage } from './ProjectPage';

function machine(id: string, name: string): Machine {
  return {
    id,
    name,
    host: null,
    ssh_user: null,
    ssh_port: 22,
    type: 'agent',
    os: 'macos',
    capabilities: [],
    checked_at: null,
    agent_version: null,
    agent_last_seen_at: null,
    agent_auto_update: false,
    claude_auto_swap: false, ai_usage_query: true,
    is_local: false,
    owner_id: 'u1',
    owner_name: 'pedro',
    created_at: '2026-01-01T00:00:00Z',
  };
}

function project(over: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    owner_id: 'u1',
    key: 'MEU',
    next_task_number: 1,
    name: 'meu-projeto',
    status: 'active',
    description: null,
    last_terminal_at: null,
    created_at: '2026-01-01T00:00:00Z',
    machines: [{ machine_id: 'm1', cwd: '/home/pedro/meu-projeto', position: 0 }],
    is_public: false,
    ...over,
  };
}

function renderPage(proj: Project) {
  return render(
    <MemoryRouter initialEntries={[`/projects/${proj.id}`]}>
      <Routes>
        <Route path="/projects/:id" element={<ProjectPage />} />
        <Route path="/projects/:id/:section" element={<ProjectPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  patchMock.mockReset();
  patchMock.mockImplementation(async (_id, input) => ({ ...input }));
  dataState.current = { ...dataState.current, machines: [machine('m1', 'jarvis')] };
  authState.current = {
    user: { id: 'u1', email: 'a@b.c', name: 'Pedro', avatar_url: null, role: 'owner', role_info: null, permissions: [], has_password: true, has_google: false, invited_at: null, last_login_at: null, nickname: 'pedro' },
    can: () => true,
  };
});

afterEach(() => {
  cleanup();
});

describe('ProjectPage publish switch', () => {
  it('says what publishing makes readable before it flips', async () => {
    const proj = project();
    dataState.current = { ...dataState.current, projects: [proj] };
    renderPage(proj);

    fireEvent.click(screen.getByRole('switch', { name: /publicar/i }));
    expect(screen.getByText(/o nome do projeto e cada agente \(aba\) dele que roda nas suas máquinas/i)).toBeTruthy();
    // city-by-project §5: an agent on somebody else's machine never shows, and the panel says so
    expect(screen.getByText(/agentes em máquinas de outras pessoas não aparecem/i)).toBeTruthy();
    // the owner's display name and nickname become public too
    expect(screen.getByText(/além do seu nome e apelido/i)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /publicar/i }));
    });
    expect(patchMock).toHaveBeenCalledWith(proj.id, expect.objectContaining({ is_public: true }));
  });

  it('asks for the nickname when the server says it is missing', async () => {
    const proj = project();
    dataState.current = { ...dataState.current, projects: [proj] };
    patchMock.mockRejectedValueOnce({ code: 'NICKNAME_REQUIRED' });
    renderPage(proj);

    fireEvent.click(screen.getByRole('switch', { name: /publicar/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /publicar/i }));
    });

    // The account here already has a nickname on the client, so the dialog opens in its read-only
    // form (a set nickname is never changed); what matters is that the refusal opens it at all.
    expect((await screen.findAllByText(/apelido/i)).length).toBeGreaterThan(0);
  });

  it('opens the nickname dialog straight away when the account has none yet, without asking the server', async () => {
    const proj = project();
    dataState.current = { ...dataState.current, projects: [proj] };
    authState.current = { ...authState.current, user: { ...authState.current.user!, nickname: null } };
    renderPage(proj);

    fireEvent.click(screen.getByRole('switch', { name: /publicar/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /publicar/i }));
    });

    // exact 'Apelido' (not /apelido/i): the dialog's own title, "Escolha seu apelido", is now also
    // findable by label text (TER-199 gave the container an aria-label), and a loose regex would match both.
    expect(await screen.findByLabelText('Apelido')).toBeTruthy();
    expect(patchMock).not.toHaveBeenCalled();
  });

  it('unpublishes immediately, without the confirmation panel', async () => {
    const proj = project({ is_public: true });
    dataState.current = { ...dataState.current, projects: [proj] };
    renderPage(proj);

    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: /publicar/i }));
    });

    expect(patchMock).toHaveBeenCalledWith(proj.id, expect.objectContaining({ is_public: false }));
    expect(screen.queryByText(/o nome do projeto e cada agente \(aba\) dele que roda nas suas máquinas/i)).toBeNull();
  });

  it('says so when unpublishing fails, on the same path that bypasses the confirmation panel', async () => {
    const proj = project({ is_public: true });
    dataState.current = { ...dataState.current, projects: [proj] };
    patchMock.mockRejectedValueOnce(new Error('network down'));
    renderPage(proj);

    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: /publicar/i }));
    });

    expect(screen.getByText('Erro ao despublicar')).toBeTruthy();
  });

  it('keeps the switch reading "off" to a screen reader while the confirmation is still pending', async () => {
    const proj = project();
    dataState.current = { ...dataState.current, projects: [proj] };
    renderPage(proj);

    fireEvent.click(screen.getByRole('switch', { name: /publicar/i }));

    // the warning is up, but nothing has actually published yet — aria-checked must say so too
    expect(screen.getByRole('switch', { name: /publicar/i }).getAttribute('aria-checked')).toBe('false');
  });
});

describe('ProjectPage header', () => {
  it('is the shared page header: the name as the only title, its sections as tabs, publish among the actions', () => {
    const proj = project({ open_tasks: 3 });
    dataState.current = { ...dataState.current, projects: [proj] };
    renderPage(proj);
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['meu-projeto']);
    expect(screen.getByText('MEU · jarvis')).toBeTruthy();
    // the machines' working directories, which the old header showed on hover
    expect(screen.getByText('MEU · jarvis').getAttribute('title')).toContain('/home/pedro/meu-projeto');
    const tabs = screen.getByRole('navigation', { name: 'Seções de meu-projeto' });
    expect(within(tabs).getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual([
      '/projects/p1',
      '/projects/p1/tasks',
      '/projects/p1/backlog',
      '/projects/p1/progress',
      '/projects/p1/tickets',
      '/projects/p1/notes',
      '/projects/p1/files',
      '/projects/p1/settings',
    ]);
    expect(within(tabs).getByRole('link', { name: /Board/ }).textContent).toBe('Board3');
    expect(within(tabs).getByRole('link', { name: 'Terminais' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('switch', { name: /publicar/i }).closest('header')).not.toBeNull();
  });
});

describe('ProjectPage progress section', () => {
  it('shows the Progresso panel at its own route, with a nav link to it', () => {
    const proj = project();
    dataState.current = { ...dataState.current, projects: [proj] };
    render(
      <MemoryRouter initialEntries={[`/projects/${proj.id}/progress`]}>
        <Routes>
          <Route path="/projects/:id/:section" element={<ProjectPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText('progress-panel')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Progresso' }).getAttribute('href')).toBe('/projects/p1/progress');
  });
});

describe('ProjectPage pipeline section (TER-1344)', () => {
  const at = (url: string) =>
    render(
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/projects/:id/:section" element={<ProjectPage />} />
        </Routes>
      </MemoryRouter>,
    );

  it('shows the Pipeline tab right after Terminais only with the pipeline_monitor flag', () => {
    dataState.current = { ...dataState.current, projects: [project()] };
    authState.current = { ...authState.current, user: { ...authState.current.user!, features: { pipeline_monitor: true } } as User };
    at('/projects/p1/pipeline');
    expect(screen.getByText('pipeline-view p1')).toBeTruthy();
    const tabs = screen.getAllByRole('link').map((l) => l.textContent);
    expect(tabs.slice(tabs.indexOf('Terminais'), tabs.indexOf('Terminais') + 2)).toEqual(['Terminais', 'Pipeline']);
  });

  it('has no Pipeline tab while the flag is off, and its URL falls back to Terminais', () => {
    dataState.current = { ...dataState.current, projects: [project()] };
    at('/projects/p1/pipeline');
    expect(screen.queryByText(/pipeline-view/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Pipeline' })).toBeNull();
  });
});

describe('ProjectPage files section', () => {
  it('shows the recent Markdown files at their own route, with a nav link to it', () => {
    const proj = project();
    dataState.current = { ...dataState.current, projects: [proj] };
    render(
      <MemoryRouter initialEntries={[`/projects/${proj.id}/files`]}>
        <Routes>
          <Route path="/projects/:id/:section" element={<ProjectPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText('recent-files p1')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Arquivos' }).getAttribute('href')).toBe('/projects/p1/files');
  });
});

// TER-976: opening a card used to change route (/project/:ref), which unmounted the whole page —
// board and terminals — and showed "Carregando…" in between: the flash.
describe('ProjectPage — a card opened on the Board', () => {
  it('opening and closing ?card= keeps the same board mounted', () => {
    dataState.current = { ...dataState.current, projects: [project()] };
    boardMounts.count = 0;
    render(
      <MemoryRouter initialEntries={['/projects/p1/tasks']}>
        <Routes>
          <Route path="/projects/:id/:section" element={<ProjectPage />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'abrir MEU-3' }));
    expect(screen.getByText('board p1 MEU-3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'fechar card' }));
    expect(screen.queryByText('board p1 MEU-3')).toBeNull();
    expect(screen.queryByText('Carregando…')).toBeNull();
    expect(boardMounts.count).toBe(1);
  });
});

describe('ProjectPage chat', () => {
  it('says its project is on screen and has the 💬 in the header', () => {
    const proj = project();
    dataState.current = { ...dataState.current, projects: [proj] };
    chatScope.calls = [];
    renderPage(proj);
    expect(chatScope.calls).toContain('p1');
    expect(screen.getByRole('button', { name: 'Chat do projeto' }).closest('header')).not.toBeNull();
  });
});

describe('ProjectPage with a project the list does not have yet', () => {
  it('reads the list again before giving up, and shows the project it brings', async () => {
    const fresh = project({ id: 'new1', name: 'iptransporte' });
    const refresh = vi.fn(async () => {
      dataState.current = { ...dataState.current, projects: [fresh] };
    });
    dataState.current = { ...dataState.current, projects: [], refresh };
    renderPage(fresh);
    expect(screen.getByText('Carregando…')).toBeTruthy();
    // the re-read settles and the page renders again, now finding the project
    await act(async () => {});
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Projeto não encontrado.')).toBeNull();
    expect(screen.getAllByText('iptransporte').length).toBeGreaterThan(0);
  });

  it('says it is not there only after that one re-read', async () => {
    const refresh = vi.fn(async () => {});
    dataState.current = { ...dataState.current, projects: [], refresh };
    renderPage(project({ id: 'gone' }));
    expect(screen.getByText('Carregando…')).toBeTruthy();
    await act(async () => {});
    expect(await screen.findByText('Projeto não encontrado.')).toBeTruthy();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe('ProjectPage browser tab title', () => {
  it('shows the open project, follows a switch without reloading, and goes back to "termhub" on leaving', () => {
    const a = project();
    const b = project({ id: 'p2', key: 'OUT', name: 'Opa Pingou' });
    dataState.current = { ...dataState.current, projects: [a, b] };
    const { unmount } = render(
      <MemoryRouter initialEntries={['/projects/p1']}>
        <Link to="/projects/p2">ir para p2</Link>
        <Routes>
          <Route path="/projects/:id" element={<ProjectPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(document.title).toBe('termhub - meu-projeto');
    fireEvent.click(screen.getByText('ir para p2'));
    expect(document.title).toBe('termhub - Opa Pingou');
    unmount();
    expect(document.title).toBe('termhub');
  });
});
