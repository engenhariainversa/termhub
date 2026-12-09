import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import type { SupportTicketRow } from '../db/repositories/support-tickets.js';
import { DEFAULT_SUPPORT_RULES } from './rules.js';
import { createSupportPipeline, TRIAGE_RETRY_AFTER_MS, TRIAGE_RETRY_WINDOW_MS } from './pipeline.js';
import { TriageDeferredError } from './triage.js';

const ticket = (over: Partial<SupportTicketRow> = {}): SupportTicketRow => ({
  id: 't1', organization_id: 'o1', project_id: 'p1', task_id: 'c1', created_by: 'bia', title: 'Datas trocadas no relatório', description: 'O relatório mostra as datas trocadas.',
  severity: null, severity_reason: null, triage_source: null, triage_action: null, triaged_at: null, created_at: '2026-12-09T12:00:00Z', ...over,
});

function world(o: { rules?: typeof DEFAULT_SUPPORT_RULES; triaged?: boolean; card?: boolean } = {}) {
  const triages: unknown[] = [];
  const repos = {
    tasks: {
      findById: vi.fn(async (id: string) => (o.card === false ? undefined : { id, description: 'O relatório mostra as datas trocadas.\n\n---\nChamado de suporte aberto por Bia.' })),
      update: vi.fn(async () => ({})),
      setAuto: vi.fn(async () => ({ changed: 1 })),
    },
    projects: { findById: vi.fn(async (id: string) => ({ id, owner_id: 'adm' })) },
    users: { findById: vi.fn(async () => ({ id: 'adm', locale: 'pt-BR' })) },
    supportTickets: {
      rules: vi.fn(async () => o.rules ?? DEFAULT_SUPPORT_RULES),
      attachmentNames: vi.fn(async () => ['tela.png']),
      setTriage: vi.fn(async (_id: string, t: unknown) => {
        if (o.triaged) return false;
        triages.push(t);
        return true;
      }),
      listUntriaged: vi.fn(async () => [ticket()]),
    },
  } as unknown as Repositories;
  const log = { info: vi.fn(), warn: vi.fn() };
  return { repos, log, triages };
}

describe('support pipeline (TER-1249)', () => {
  it('a medium ticket: severity written, triage block on the card, tagged for automatic work but held at the PR', async () => {
    const w = world();
    const classify = vi.fn(async () => '{"severity":"medium","reason":"Afeta quem exporta o relatório; há contorno."}');
    const p = createSupportPipeline({ repos: w.repos, classify, log: w.log });
    expect(await p.triage(ticket())).toBe(true);
    expect(w.triages).toEqual([{ severity: 'medium', reason: 'Afeta quem exporta o relatório; há contorno.', source: 'ai', action: 'pr' }]);
    const description = vi.mocked(w.repos.tasks.update).mock.calls[0]![1].description!;
    expect(description).toContain('Chamado de suporte aberto por Bia.');
    expect(description).toContain('Triagem do chamado: gravidade média (IA).');
    expect(description).toContain('abra o PR, avise com report_card e pare');
    expect(w.repos.tasks.setAuto).toHaveBeenCalledWith('c1', true);
    expect(classify).toHaveBeenCalledWith(expect.objectContaining({ ownerId: 'adm', projectId: 'p1', prompt: expect.stringContaining('tela.png') }));
    // ids only in the log
    expect(JSON.stringify(w.log.info.mock.calls)).not.toContain('relatório');
  });

  it('manual: the card gets the triage but is not tagged', async () => {
    const w = world({ rules: { ...DEFAULT_SUPPORT_RULES, actions: { low: 'manual', medium: 'manual', critical: 'manual' } } });
    await createSupportPipeline({ repos: w.repos, classify: null, log: w.log }).triage(ticket());
    expect(w.repos.tasks.update).toHaveBeenCalled();
    expect(w.repos.tasks.setAuto).not.toHaveBeenCalled();
  });

  it('a ticket already triaged (by the other pass) leaves the card alone', async () => {
    const w = world({ triaged: true });
    expect(await createSupportPipeline({ repos: w.repos, classify: null, log: w.log }).triage(ticket())).toBe(false);
    expect(w.repos.tasks.update).not.toHaveBeenCalled();
    expect(w.repos.tasks.setAuto).not.toHaveBeenCalled();
  });

  it('nothing to do for a triaged ticket or a card that is gone', async () => {
    const w = world({ card: false });
    const p = createSupportPipeline({ repos: w.repos, classify: null, log: w.log });
    expect(await p.triage(ticket())).toBe(false);
    expect(await p.triage(ticket({ triaged_at: '2026-12-09T12:01:00Z' }))).toBe(false);
    expect(w.repos.supportTickets.setTriage).not.toHaveBeenCalled();
  });

  it('a deferred classification leaves the ticket untriaged and logs ids only', async () => {
    const w = world();
    const p = createSupportPipeline({ repos: w.repos, classify: async () => Promise.reject(new TriageDeferredError()), log: w.log });
    expect(await p.triage(ticket())).toBe(false);
    expect(w.repos.supportTickets.setTriage).not.toHaveBeenCalled();
    expect(w.log.warn).toHaveBeenCalledWith({ ticketId: 't1', orgId: 'o1', err: 'TriageDeferredError' }, 'support: triage failed');
  });

  it('the hook returns before the triage ends, so the portal never waits for it', async () => {
    const w = world();
    let release!: (v: string) => void;
    const classify = vi.fn(() => new Promise<string>((r) => (release = r)));
    const p = createSupportPipeline({ repos: w.repos, classify, log: w.log });
    await p.hooks.onTicketCreated!({ ticket: ticket(), card: {} as never });
    expect(w.repos.supportTickets.setTriage).not.toHaveBeenCalled();
    // a second pass while the first is in flight does nothing
    expect(await p.triage(ticket())).toBe(false);
    await vi.waitFor(() => expect(classify).toHaveBeenCalled());
    release('{"severity":"low","reason":"r"}');
    await vi.waitFor(() => expect(w.repos.tasks.setAuto).toHaveBeenCalledWith('c1', true));
  });

  it('the sweep takes tickets untriaged for 5 min, up to a day', async () => {
    const w = world();
    const now = new Date('2026-12-09T13:00:00Z');
    await createSupportPipeline({ repos: w.repos, classify: null, log: w.log, now: () => now }).sweep();
    expect(w.repos.supportTickets.listUntriaged).toHaveBeenCalledWith(new Date(now.getTime() - TRIAGE_RETRY_WINDOW_MS), new Date(now.getTime() - TRIAGE_RETRY_AFTER_MS));
    expect(w.triages).toHaveLength(1);
  });
});
