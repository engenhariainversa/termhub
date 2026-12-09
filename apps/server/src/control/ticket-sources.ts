import type { Integration } from '../db/repositories/integrations.js';
import type { Project } from '../db/repositories/types.js';
import { getProvider, type IntegrationProvider } from '../integrations/index.js';
import type { SourceProblem } from '../integrations/types.js';
import { msg } from '../i18n/index.js';
import { integrationExclusiveError, integrationUsableIn } from '../orgs/integrations.js';
import { setupInputSchema, sourceIdentity, ticketSourceSchema, type TicketSource } from '../setup/schema.js';
import { forgetSync, lastSync, syncProjectTickets, type SourceSyncResult } from '../setup/tickets-sync.js';
import { ControlError, type ControlContext } from './context.js';

/**
 * The project's ticket sources through MCP (TER-1307): the same `ticket_sources` block Setup › Tickets
 * saves (PUT /projects/:id/setup), one source at a time. A change is checked against the provider before
 * it is saved, and the project syncs right after.
 */

/** Tickets of the preview's sample, so the person sees what the filter brings. */
export const PREVIEW_SAMPLE = 5;
/** Names an `unknown_names` refusal lists of what the scope has. */
const AVAILABLE_MAX = 30;

const PROVIDER_NAME: Record<IntegrationProvider, string> = { jira: 'Jira', linear: 'Linear', github: 'GitHub' };

export interface TicketSourceView {
  provider: IntegrationProvider;
  integration: { id: string; name: string } | null;
  /** Jira: project key; Linear: team key; GitHub: owner/repo */
  scope: string;
  /** Jira: extra JQL; Linear: state names; GitHub: labels */
  filter: string | null;
  /** automatic sync every N minutes; 0 = only on demand */
  sync_minutes: number;
}

export interface TicketSourceOut extends TicketSourceView {
  /** tickets of this source in the project's list now, and how many of them are cards */
  tickets: number;
  imported: number;
  /** this source in the project's last sync (kept in memory: null after a restart) */
  last_sync: { at: string; fetched: number | null; truncated: boolean; error: string | null } | null;
}

function view(source: TicketSource, integrations: Map<string, Integration>): TicketSourceView {
  const i = integrations.get(source.integration_id);
  return {
    provider: source.provider,
    integration: i ? { id: i.id, name: i.name } : null,
    scope: source.scope,
    filter: source.filter,
    sync_minutes: source.sync_minutes,
  };
}

/** The owner's integrations a list of sources names, scoped: one another owner holds reads as gone. */
async function integrationsOf(ctx: ControlContext, sources: TicketSource[]): Promise<Map<string, Integration>> {
  const out = new Map<string, Integration>();
  for (const id of new Set(sources.map((s) => s.integration_id))) {
    const i = await ctx.scoped.integration(id).catch(() => null);
    if (i) out.set(id, i);
  }
  return out;
}

export async function listTicketSources(ctx: ControlContext, input: { project_id: string }): Promise<{ project_id: string; sources: TicketSourceOut[] }> {
  const { project } = await ctx.scoped.project(input.project_id);
  const sources = (await ctx.repos.projectSetup.get(project.id)).data.ticket_sources;
  const integrations = await integrationsOf(ctx, sources);
  const tickets = await ctx.repos.tickets.listByProject(project.id);
  const last = lastSync(project.id);
  return {
    project_id: project.id,
    sources: sources.map((s) => {
      const own = tickets.filter((t) => t.integration_id === s.integration_id && t.scope === s.scope && !t.left_source_at);
      const run = last?.sources.find((r) => sourceIdentity(r) === sourceIdentity(s));
      return {
        ...view(s, integrations),
        tickets: own.length,
        imported: own.filter((t) => t.task_id !== null).length,
        last_sync: run && last ? { at: last.synced_at, fetched: run.fetched ?? null, truncated: run.truncated ?? false, error: run.error ?? null } : null,
      };
    }),
  };
}

export interface SetTicketSourceInput {
  project_id: string;
  integration_id: string;
  scope: string;
  /** renames the scope of an existing source (Jira project, Linear team, GitHub repository) */
  new_scope?: string;
  /** null clears it; left out keeps the current one */
  filter?: string | null;
  sync_minutes?: number;
  remove?: boolean;
  confirm?: boolean;
}

export type SourceChange = 'add' | 'update' | 'remove';

export interface SourcePreview {
  tickets: number;
  truncated: boolean;
  sample: { key: string; title: string }[];
}

function problemError(provider: IntegrationProvider, scope: string, p: SourceProblem): ControlError {
  const name = PROVIDER_NAME[provider];
  if (p.kind === 'filter_invalid') return new ControlError('INVALID_FILTER', msg('O {{provider}} recusou o filtro: {{errors}}. Nada foi salvo.', { provider: name, errors: p.errors.join(' · ') }));
  if (p.kind === 'scope_not_found') {
    return provider === 'linear'
      ? new ControlError('SCOPE_NOT_FOUND', msg('O time {{scope}} não existe no Linear para esta integração. Nada foi salvo.', { scope }))
      : new ControlError('SCOPE_NOT_FOUND', msg('O repositório {{scope}} não existe no GitHub ou esta integração não tem acesso a ele. Nada foi salvo.', { scope }));
  }
  const unknown = p.unknown.join(', ');
  const available = p.available.slice(0, AVAILABLE_MAX).join(', ') || '—';
  return provider === 'linear'
    ? new ControlError('UNKNOWN_FILTER_NAMES', msg('O time {{scope}} não tem os estados {{unknown}}. Os dele: {{available}}. Nada foi salvo.', { scope, unknown, available }))
    : new ControlError('UNKNOWN_FILTER_NAMES', msg('O repositório {{scope}} não tem as labels {{unknown}}. As dele: {{available}}. Nada foi salvo.', { scope, unknown, available }));
}

const providerError = (provider: IntegrationProvider, e: unknown) =>
  new ControlError('PROVIDER_ERROR', msg('Falha ao consultar o {{provider}}: {{error}}. Nada foi salvo.', { provider: PROVIDER_NAME[provider], error: (e as Error).message }));

/** Checks the source with the provider (filter, scope) and lists what it would bring. Throws a ControlError. */
async function checkSource(ctx: ControlContext, integration: Integration, source: TicketSource): Promise<SourcePreview> {
  const secret = await ctx.repos.integrations.getSecret(integration.id);
  if (!secret) throw new ControlError('NO_SECRET', msg('A integração {{integration}} está sem credencial: refaça-a na tela Integrações', { integration: integration.name }));
  const provider = getProvider(source.provider);
  let problem: SourceProblem | null = null;
  try {
    problem = provider.validateSource ? await provider.validateSource(secret, integration.config, source) : null;
  } catch (e) {
    throw providerError(source.provider, e);
  }
  if (problem) throw problemError(source.provider, source.scope, problem);
  try {
    const page = await provider.listTickets(secret, integration.config, source);
    return { tickets: page.tickets.length, truncated: page.truncated, sample: page.tickets.slice(0, PREVIEW_SAMPLE).map((t) => ({ key: t.key, title: t.title })) };
  } catch (e) {
    throw providerError(source.provider, e);
  }
}

/** The integration a source names: the caller's, usable in this project, and a ticket provider. */
async function sourceIntegration(ctx: ControlContext, project: Project, integrationId: string): Promise<Integration> {
  const integration = await ctx.scoped.integration(integrationId);
  if (!integrationUsableIn(integration, project)) throw new ControlError('INTEGRATION_EXCLUSIVE', integrationExclusiveError(integration).localized);
  return integration;
}

type SyncCounts = Omit<SourceSyncResult, 'provider' | 'integration_id' | 'scope'>;

type SetResult =
  | { confirm_required: true; project_id: string; change: SourceChange; before: TicketSourceView | null; after: TicketSourceView | null; preview: SourcePreview | null; text: string }
  | { confirm_required: false; unchanged: true; project_id: string; source: TicketSourceView; text: string }
  | {
      confirm_required: false;
      saved: true;
      project_id: string;
      change: SourceChange;
      source: TicketSourceView | null;
      preview: SourcePreview | null;
      sync: SyncCounts | null;
      text: string;
    };

/**
 * Adds, changes or removes one ticket source of a project (TER-1307). Without `confirm` nothing is saved:
 * the answer has the before, the after and what the provider lists with it. With `confirm` (the person's
 * card in the chat) the source is checked again, saved, the tickets of a removed or renamed source leave the
 * list (cards stay), and the project syncs.
 */
export async function setTicketSource(ctx: ControlContext, input: SetTicketSourceInput): Promise<SetResult> {
  const { project } = await ctx.scoped.project(input.project_id);
  const current = (await ctx.repos.projectSetup.get(project.id)).data;
  const scope = input.scope.trim();
  const id = sourceIdentity({ integration_id: input.integration_id, scope });
  const index = current.ticket_sources.findIndex((s) => sourceIdentity(s) === id);
  const existing = index >= 0 ? current.ticket_sources[index] : null;
  const integrations = await integrationsOf(ctx, current.ticket_sources);

  let change: SourceChange;
  let next: TicketSource | null;
  if (input.remove) {
    if (!existing) throw new ControlError('SOURCE_NOT_FOUND', msg('O projeto {{project}} não tem a fonte {{scope}} nessa integração: veja list_ticket_sources', { project: project.name, scope }));
    change = 'remove';
    next = null;
  } else {
    const integration = await sourceIntegration(ctx, project, input.integration_id);
    integrations.set(integration.id, integration);
    if (!existing && input.new_scope !== undefined) throw new ControlError('SOURCE_NOT_FOUND', msg('O projeto {{project}} não tem a fonte {{scope}} nessa integração: veja list_ticket_sources', { project: project.name, scope }));
    const parsed = ticketSourceSchema.safeParse({
      provider: integration.provider,
      integration_id: integration.id,
      scope: input.new_scope ?? scope,
      filter: input.filter !== undefined ? input.filter || null : (existing?.filter ?? null),
      sync_minutes: input.sync_minutes ?? existing?.sync_minutes ?? 0,
    });
    if (!parsed.success) throw new ControlError('INVALID_SOURCE', msg('Fonte de tickets inválida: escopo de até 200 caracteres, filtro de até 500 e sync de 0 a 1440 minutos'));
    next = parsed.data;
    change = existing ? 'update' : 'add';
    const nextId = sourceIdentity(next);
    if (nextId !== id && current.ticket_sources.some((s) => sourceIdentity(s) === nextId)) {
      throw new ControlError('DUPLICATE_SOURCE', msg('O projeto {{project}} já tem a fonte {{scope}} nessa integração', { project: project.name, scope: next.scope }));
    }
    if (existing && JSON.stringify(existing) === JSON.stringify(next)) {
      return { confirm_required: false, unchanged: true, project_id: project.id, source: view(existing, integrations), text: 'Nada muda: a fonte já está assim.' };
    }
  }

  const before = existing ? view(existing, integrations) : null;
  const after = next ? view(next, integrations) : null;
  const sources = next
    ? existing
      ? current.ticket_sources.map((s, i) => (i === index ? next! : s))
      : [...current.ticket_sources, next]
    : current.ticket_sources.filter((_, i) => i !== index);
  const saveable = setupInputSchema.safeParse({ ...current, ticket_sources: sources });
  if (!saveable.success) {
    const tooMany = saveable.error.issues.some((i) => i.path[0] === 'ticket_sources' && i.code === 'too_big');
    throw tooMany
      ? new ControlError('TOO_MANY_SOURCES', msg('Um projeto tem no máximo 20 fontes de tickets'))
      : new ControlError('INVALID_SETUP', msg('O setup salvo do projeto {{project}} está inválido; abra-o na tela Setup e salve de novo', { project: project.name }));
  }

  // The provider reads it before anything is shown or saved: a wrong filter never reaches the card.
  const preview = next ? await checkSource(ctx, integrations.get(next.integration_id)!, next) : null;
  if (input.confirm !== true) {
    return {
      confirm_required: true,
      project_id: project.id,
      change,
      before,
      after,
      preview,
      text: 'Nada foi salvo. Mostre à pessoa o antes, o depois e quantos tickets o filtro traz; depois repita a mesma chamada com confirm: true, que pede a confirmação dela.',
    };
  }

  await ctx.repos.projectSetup.save(project.id, saveable.data);
  // A removed or renamed source takes its tickets out of the list; imported ones keep their cards.
  if (existing && (!next || sourceIdentity(next) !== id)) await ctx.repos.tickets.pruneSource(project.id, { integration_id: existing.integration_id, scope: existing.scope });
  forgetSync(project.id);
  ctx.log?.info(
    { projectId: project.id, provider: (next ?? existing)!.provider, integrationId: (next ?? existing)!.integration_id, change, actionId: ctx.approval?.actionId ?? null, via: ctx.token?.gated ? 'chat' : 'mcp' },
    'ticket source changed',
  );

  let sync: SyncCounts | null = null;
  if (sources.length > 0) {
    const result = await syncProjectTickets(ctx.repos, project.id, sources);
    const own = next ? result.sources.find((r) => sourceIdentity(r) === sourceIdentity(next!)) : undefined;
    if (own) {
      const { provider: _p, integration_id: _i, scope: _s, ...counts } = own;
      sync = counts;
    }
  }
  return {
    confirm_required: false,
    saved: true,
    project_id: project.id,
    change,
    source: after,
    preview,
    sync,
    text: next ? 'Fonte salva e tickets sincronizados: diga à pessoa quantos tickets vieram.' : 'Fonte removida: os tickets dela saíram da lista; os cards já importados continuam.',
  };
}
