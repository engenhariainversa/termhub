// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRun, ProgressResponse, Tab } from '../lib/types';

const progressMock = vi.fn();
const usageMock = vi.fn();
const live: Record<string, Tab | undefined> = {};
const runsMock = vi.fn();
const flags = { on: new Set<string>() };
vi.mock('../lib/api', () => ({ api: { progress: (...a: unknown[]) => progressMock(...a), automation: { usage: (...a: unknown[]) => usageMock(...a) }, runs: { list: (...a: unknown[]) => runsMock(...a) } } }));
vi.mock('../lib/feature-flags', () => ({ useFeatureFlag: (flag: string) => flags.on.has(flag) }));
const liveListeners = new Set<(projectId: string | null) => void>();
vi.mock('../lib/monitor', () => ({
  useMonitor: () => ({ tabState: (id: string) => live[id], onLiveChange: (l: (p: string | null) => void) => (liveListeners.add(l), () => void liveListeners.delete(l)) }),
}));
const pushLive = (projectId: string | null) => act(() => liveListeners.forEach((l) => l(projectId)));

vi.mock('./PauseAutomationButton', () => ({ PauseBanner: () => null }));

import { PROGRESS_REFRESH_MS, ProgressPanel } from './ProgressPanel';
import { LIVE_RELOAD_DEBOUNCE_MS } from '../lib/live-reload';

const response = (): ProgressResponse => ({
  generated_at: '2026-09-27T12:00:00.000Z',
  epics: [{
    id: 'e1', ref: 'TER-182', title: 'Visão gerencial', project: { id: 'p1', key: 'TER', name: 'termhub' },
    units: { done: 3, total: 6, backlog_total: 1 }, percent: 50,
    estimate: { kind: 'range', low_s: 1200, high_s: 2700, basis: 'agent_time', samples: 2 },
    cards_without_estimate: 1, agents: { working: 1, needs_you: 0, idle: 0 },
    cards: [{
      id: 'c1', ref: 'TER-183', title: 'Painel de progresso', type: 'story', status: 'doing', column_name: 'Fazendo',
      units: { done: 3, total: 5 }, percent: 60, started_at: null, done_at: null, active_seconds: 1800,
      estimate: { kind: 'range', low_s: 1200, high_s: 2700, basis: 'agent_time', samples: 3 },
      agents: [{ tab_id: 't1', tab_name: 'spec', machine_name: 'jarvis', subtask_ref: null, state: 'working', state_at: '2026-09-27T11:50:00.000Z', background: false, finished: false, needs_you: false, activity: 'coding', activity_verb: 'Coding', rate_limited: false, automatic: false }],
      pull_requests: [],
    }],
    ci: null, ci_error: null,
  }],
});

function mount() {
  render(<MemoryRouter><ProgressPanel projectId="p1" /></MemoryRouter>);
}

beforeEach(() => {
  progressMock.mockReset();
  progressMock.mockResolvedValue(response());
  usageMock.mockReset();
  usageMock.mockRejectedValue(new Error('none'));
  for (const k of Object.keys(live)) delete live[k];
  runsMock.mockReset();
  runsMock.mockResolvedValue({ runs: [] });
  flags.on.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ProgressPanel', () => {
  // TER-1150: an automatic epic says where it is in its life, with its branch and its own PR
  it('shows an automatic epic integrating, its branch and its PR', async () => {
    const r = response();
    r.epics[0]!.lifecycle = {
      phase: 'integrating', branch: 'epic/TER-182-visao', started_at: '2026-09-20T12:00:00.000Z', done_at: null, failure: null,
      pull_request: { number: 80, url: 'https://github.com/o/r/pull/80', title: 'TER-182: integrate', state: 'open', draft: false, ci_state: 'running', ci_summary: { total: 0, passed: 0, failed: 0, running: 0, failing: [] }, deploy_state: 'none', deploy_url: null },
    };
    progressMock.mockResolvedValue(r);
    mount();
    expect(await screen.findByText(/^histórias prontas · integrando · desde /)).toBeInTheDocument();
    expect(screen.getByText('epic/TER-182-visao')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'PR #80' })).toHaveAttribute('href', 'https://github.com/o/r/pull/80');
  });

  it('shows the epic and card progress, estimate and agent state', async () => {
    mount();
    expect(await screen.findByText('Visão gerencial')).toBeInTheDocument();
    expect(progressMock).toHaveBeenCalledWith({ project_id: 'p1', scope: 'active' });
    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(screen.getByText('3/6 · backlog: 1')).toBeInTheDocument();
    expect(screen.getAllByText('~20–45 min de trabalho')).toHaveLength(2);
    expect(screen.getByText('1 card sem estimativa')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /TER-183/ })).toHaveAttribute('href', '/project/TER-183');
    expect(screen.getByRole('link', { name: /spec.*trabalhando/ })).toHaveAttribute('href', '/projects/p1?tab=t1');
  });

  it('scrolls inside its own region, since the layout row clips anything that leaks past it (TER-385)', async () => {
    mount();
    const heading = await screen.findByRole('heading', { name: 'Progresso' });
    const root = heading.parentElement!.parentElement!;
    expect(root.className).toContain('h-full');
    expect(root.className).toContain('overflow-y-auto');
  });

  it('shows PR badges, the epic CI line and a sync error', async () => {
    const withPr = response();
    withPr.epics[0]!.ci = { open: 1, failed: 1, running: 0, deployed: 0 };
    withPr.epics[0]!.ci_error = 'GitHub: repositório não encontrado';
    withPr.epics[0]!.cards[0]!.pull_requests = [{
      number: 12, url: 'https://github.com/acme/app/pull/12', title: 'Painel', state: 'open', draft: true,
      ci_state: 'failed', ci_summary: { total: 2, passed: 1, failed: 1, running: 0, failing: ['lint'] }, deploy_state: 'none', deploy_url: null,
    }];
    progressMock.mockResolvedValue(withPr);
    mount();
    const link = await screen.findByRole('link', { name: /PR #12/ });
    expect(link).toHaveAttribute('href', 'https://github.com/acme/app/pull/12');
    expect(link).toHaveTextContent('rascunho');
    expect(screen.getByText('CI falhou: lint')).toBeInTheDocument();
    expect(screen.getByText('PRs: 1 aberto · 1 falhou')).toBeInTheDocument();
    expect(screen.getByText('GitHub: repositório não encontrado')).toBeInTheDocument();
  });

  it('overlays the live monitor state and lists who is waiting for the user', async () => {
    live.t1 = { id: 't1', state: 'waiting_input', state_at: '2026-09-27T12:01:00.000Z', activity: null, activity_verb: null, rate_limited_at: null } as Tab;
    mount();
    expect(await screen.findByText('1 agente esperando você')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /spec.*esperando você/ })[0]).toHaveAttribute('href', '/projects/p1?tab=t1');
  });

  it('switches to every epic', async () => {
    mount();
    await screen.findByText('Visão gerencial');
    fireEvent.click(screen.getByRole('button', { name: 'Todos' }));
    await waitFor(() => expect(progressMock).toHaveBeenLastCalledWith({ project_id: 'p1', scope: 'all' }));
  });

  it('keeps the current scope when the previous scope answers last', async () => {
    let answerActive!: (r: ProgressResponse) => void;
    progressMock.mockReturnValueOnce(new Promise<ProgressResponse>((r) => (answerActive = r)));
    const all = response();
    all.epics[0]!.title = 'Épico encerrado';
    progressMock.mockResolvedValueOnce(all);
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Todos' }));
    expect(await screen.findByText('Épico encerrado')).toBeInTheDocument();
    await act(async () => answerActive(response()));
    expect(screen.getByText('Épico encerrado')).toBeInTheDocument();
    expect(screen.queryByText('Visão gerencial')).not.toBeInTheDocument();
  });

  it('says so when nothing is running', async () => {
    progressMock.mockResolvedValue({ generated_at: '', epics: [] });
    mount();
    expect(await screen.findByText('Nenhum épico em andamento')).toBeInTheDocument();
  });

  it('refreshes every 15 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount();
    await screen.findByText('Visão gerencial');
    await act(async () => {
      vi.advanceTimersByTime(PROGRESS_REFRESH_MS);
    });
    expect(progressMock).toHaveBeenCalledTimes(2);
  });

  // TER-1233: a new agent, a state change or a card move shows up without a refresh
  it('re-reads when the monitor says this project changed, once per burst, and ignores other projects', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount();
    await screen.findByText('Visão gerencial');
    expect(progressMock).toHaveBeenCalledTimes(1);
    const r = response();
    r.epics[0]!.cards[0]!.agents!.push({ ...r.epics[0]!.cards[0]!.agents![0]!, tab_id: 't2', tab_name: 'novo-agente' });
    progressMock.mockResolvedValue(r);
    await pushLive('p2');
    await pushLive('p1');
    await pushLive('p1');
    await act(() => vi.advanceTimersByTimeAsync(LIVE_RELOAD_DEBOUNCE_MS));
    expect(progressMock).toHaveBeenCalledTimes(2);
    expect(await screen.findByText(/novo-agente/)).toBeInTheDocument();
    await pushLive(null); // the socket came back: anything may have changed
    await act(() => vi.advanceTimersByTimeAsync(LIVE_RELOAD_DEBOUNCE_MS));
    expect(progressMock).toHaveBeenCalledTimes(3);
  });

  it('shows the error when loading fails', async () => {
    progressMock.mockRejectedValue(new Error('boom'));
    mount();
    expect(await screen.findByText('Não foi possível carregar o progresso.')).toBeInTheDocument();
  });

  const ev = (over: Record<string, unknown>) => ({
    id: 'x', kind: 'run_started', created_at: '2026-09-27T11:55:00.000Z', project_id: 'p1', task_id: 'c1', run_id: 'run-abcdef123456', tab_id: 't1', ref: 'TER-183',
    epic: 'Visão gerencial', machine: 'jarvis', account: 'pessoal', branch: null, workflow: null, version: null, pr: null, url: null, until: null, reason_text: null, paused: null, ...over,
  });

  it('shows the Automático feed, newest first, with the run id and the tab link', async () => {
    progressMock.mockResolvedValue({
      ...response(),
      feed: [ev({ id: '2', kind: 'merged', branch: 'main', pr: 9, url: 'https://gh/pr/9' }), ev({ id: '1' })],
    });
    mount();
    const feed = await screen.findByRole('region', { name: 'Automático' });
    const items = within(feed).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('TER-183: merge feito na main');
    expect(items[1]).toHaveTextContent('TER-183 iniciado em jarvis (pessoal)');
    expect(within(items[0]).getByRole('link', { name: 'PR #9' })).toHaveAttribute('href', 'https://gh/pr/9');
    expect(within(items[1]).getByRole('link', { name: 'abrir aba' })).toHaveAttribute('href', '/projects/p1?tab=t1');
    expect(items[1]).toHaveTextContent('#123456');
  });

  // TER-1068: a card of a multi-repo project shows its repositories; a single-repo card ([]) shows none
  it("shows a chip per repository of a card, none for a single-repo project's card", async () => {
    const r = response();
    r.epics[0].cards[0].repo_keys = ['api', 'web'];
    progressMock.mockResolvedValue({ ...r, feed: [] });
    mount();
    const chips = await screen.findByRole('list', { name: 'Repositórios' });
    expect(within(chips).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['api', 'web']);
  });

  it('shows no repository chips for a card with none', async () => {
    progressMock.mockResolvedValue({ ...response(), feed: [] });
    mount();
    await screen.findByText('Visão gerencial');
    expect(screen.queryByRole('list', { name: 'Repositórios' })).toBeNull();
  });

  it('shows no feed section for someone with no automatic work', async () => {
    progressMock.mockResolvedValue({ ...response(), feed: [] });
    mount();
    await screen.findByText('Visão gerencial');
    expect(screen.queryByRole('region', { name: 'Automático' })).toBeNull();
    expect(usageMock).not.toHaveBeenCalled();
  });

  it('shows the estimated cost per card, epic and account, even with no feed line; "—" when nothing was priced', async () => {
    const line = (input: number, cost: number | null) => ({ input_tokens: input, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: cost });
    const r = response();
    r.epics[0].usage = { tokens: 3000, cost_usd: 1.5 };
    r.epics[0].cards[0].usage = { tokens: 1000, cost_usd: null };
    progressMock.mockResolvedValue({ ...r, feed: [] });
    usageMock.mockResolvedValue({
      from: null,
      to: null,
      total: line(3000, 1.5),
      cards: [],
      epics: [],
      accounts: [{ ...line(3000, 1.5), account_id: 'a1', label: 'pessoal' }],
    });
    mount();
    expect(await screen.findByText('custo — · 1 mil tokens')).toBeInTheDocument();
    expect(screen.getByText(/custo US\$\s1,50 · 3 mil tokens/)).toBeInTheDocument();
    expect(await screen.findByText(/Custo estimado: US\$\s1,50 · pessoal US\$\s1,50/)).toBeInTheDocument();
    expect(usageMock).toHaveBeenCalledWith('p1');
  });

  it('badges the tab of an automatic run and writes the failures and escalations in one line', async () => {
    const r = response();
    r.epics[0].cards[0].agents![0].automatic = true;
    progressMock.mockResolvedValue({
      ...r,
      feed: [ev({ id: '3', kind: 'escalated', reason_text: 'O agente parou na confirmação.' }), ev({ id: '2', kind: 'deploy_failed', paused: true }), ev({ id: '1', kind: 'release_ok', workflow: 'npm', version: '1.2.0' })],
    });
    mount();
    const feed = await screen.findByRole('region', { name: 'Automático' });
    expect(within(feed).getByText('TER-183 precisa de você: O agente parou na confirmação.')).toBeInTheDocument();
    expect(within(feed).getByText('Deploy falhou (Visão gerencial) — automático pausado no projeto')).toBeInTheDocument();
    expect(within(feed).getByText('Publicado npm 1.2.0')).toBeInTheDocument();
    expect(screen.getAllByText('automático').length).toBeGreaterThan(0);
  });

  // TER-1176: "Runs da API", only behind the runs_api flag
  describe('Runs da API', () => {
    const run = (over: Partial<ApiRun> & { id: string }): ApiRun => ({
      project_id: 'p1', status: 'succeeded', provider: 'claude', model: 'claude-sonnet-5-5', capabilities: [], machine: null, account: null,
      workspace: null, result: null, usage: null, error: null, timeout_s: 600, created_at: '2026-11-12T10:00:00.000Z',
      started_at: '2026-11-12T10:00:01.000Z', ended_at: '2026-11-12T10:00:43.000Z', events_url: `/api/v1/runs/${over.id}/events`, ...over,
    });

    it('is not there, nor asked for, while the flag is off', async () => {
      mount();
      await screen.findByText(/Visão gerencial/);
      expect(screen.queryByRole('region', { name: 'Runs da API' })).toBeNull();
      expect(runsMock).not.toHaveBeenCalled();
    });

    it('lists the project runs with status, provider, model, duration and cost', async () => {
      flags.on.add('runs_api');
      runsMock.mockResolvedValue({ runs: [
        run({ id: 'r1', usage: { input_tokens: 10, output_tokens: 20, cost_usd: 0.42 } }),
        run({ id: 'r2', status: 'failed', provider: 'codex', model: 'gpt-5', error: { code: 'TIMEOUT', message: null }, started_at: '2026-11-12T10:00:00.000Z', ended_at: '2026-11-12T10:03:00.000Z' }),
        run({ id: 'r3', status: 'running', model: null, ended_at: null }),
      ] });
      mount();
      const section = await screen.findByRole('region', { name: 'Runs da API' });
      expect(runsMock).toHaveBeenCalledWith({ project: 'p1' });
      const rows = await within(section).findAllByRole('row');
      expect(rows).toHaveLength(4);
      const [, r1, r2, r3] = rows as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
      expect(within(r1).getByText('concluída')).toBeInTheDocument();
      expect(within(r1).getByText('claude')).toBeInTheDocument();
      expect(within(r1).getByText('claude-sonnet-5-5')).toBeInTheDocument();
      expect(within(r1).getByText('42 s')).toBeInTheDocument();
      expect(within(r1).getByText(/0,42/)).toBeInTheDocument();
      expect(within(r2).getByText('falhou')).toBeInTheDocument();
      expect(within(r2).getByText('TIMEOUT')).toBeInTheDocument();
      expect(within(r2).getByText('codex')).toBeInTheDocument();
      expect(within(r2).getByText('3 min')).toBeInTheDocument();
      expect(within(r3).getByText('rodando')).toBeInTheDocument();
      expect(within(r3).getAllByText('—').length).toBeGreaterThanOrEqual(3);
    });

    it('says so when the project has no API run', async () => {
      flags.on.add('runs_api');
      mount();
      const section = await screen.findByRole('region', { name: 'Runs da API' });
      expect(await within(section).findByText('Nenhuma run da API neste projeto')).toBeInTheDocument();
    });
  });
});
