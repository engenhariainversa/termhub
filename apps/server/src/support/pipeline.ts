import type { Repositories } from '../db/repositories/index.js';
import type { SupportTicketRow, TicketTriage } from '../db/repositories/support-tickets.js';
import { localeOf, t, tk, type Locale } from '../i18n/index.js';
import type { SupportHooks } from './hooks.js';
import type { Severity, TriageAction } from './rules.js';
import { triageTicket, type TriageClassifier } from './triage.js';

/**
 * TER-1249: what happens to a ticket after the portal answered (spec 2026-12-09-support-ticket-pipeline-design.md).
 * `onTicketCreated` queues the triage and returns: the severity is written on the ticket, the card gets the
 * triage block in its description, and — unless the organization's rules say `manual` — the card is tagged for
 * automatic work. A `pr` ticket's PR is then held by `support/hold.ts` until it is approved (TER-1250).
 * Logged with ids only; a ticket's text never reaches the log.
 */

type Log = { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };

export interface SupportPipelineDeps {
  repos: Repositories;
  /** Null: the rules alone classify (no AI). */
  classify: TriageClassifier | null;
  log: Log;
  now?: () => Date;
}

/** A ticket still untriaged this long after it was opened is the sweep's (a restart in the middle of a triage). */
export const TRIAGE_RETRY_AFTER_MS = 5 * 60_000;
/** Past this the sweep gives up on a ticket: a person sees it untriaged on the board. */
export const TRIAGE_RETRY_WINDOW_MS = 24 * 60 * 60_000;

const SEVERITY_LABEL: Record<Severity, string> = { low: tk('baixa'), medium: tk('média'), critical: tk('crítica') };
const SOURCE_LABEL = { ai: tk('IA'), rules: tk('regras fixas') } as const;
const ACTION_TEXT: Record<TriageAction, string> = {
  auto: tk('Entra no trabalho automático e vai até onde o nível de autonomia do projeto permite.'),
  pr: tk('Entra no trabalho automático até o PR: abra o PR, avise com report_card e pare. O merge espera a aprovação do chamado.'),
  manual: tk('Não entra no trabalho automático: uma pessoa assume o card.'),
};

/** The block appended to the card's description: what the agent that takes the card reads first. */
export function triageBlock(triage: TicketTriage, locale: Locale): string {
  return [
    '---',
    t(locale, 'Triagem do chamado: gravidade {{severity}} ({{source}}).', { severity: t(locale, SEVERITY_LABEL[triage.severity]), source: t(locale, SOURCE_LABEL[triage.source]) }),
    triage.reason,
    t(locale, ACTION_TEXT[triage.action]),
  ].join('\n');
}

export interface SupportPipeline {
  hooks: SupportHooks;
  /** Triages one ticket now; false when there was nothing to do (gone, already triaged, in flight). */
  triage(ticket: SupportTicketRow): Promise<boolean>;
  /** The retry sweep: tickets untriaged for `TRIAGE_RETRY_AFTER_MS`, up to `TRIAGE_RETRY_WINDOW_MS`. */
  sweep(): Promise<void>;
}

export function createSupportPipeline(deps: SupportPipelineDeps): SupportPipeline {
  const { repos, log } = deps;
  const now = () => deps.now?.() ?? new Date();
  const inFlight = new Set<string>();

  async function run(ticket: SupportTicketRow): Promise<boolean> {
    if (ticket.triaged_at || !ticket.task_id || !ticket.project_id) return false;
    const [card, project] = await Promise.all([repos.tasks.findById(ticket.task_id), repos.projects.findById(ticket.project_id)]);
    if (!card || !project?.owner_id) return false;
    const owner = await repos.users.findById(project.owner_id);
    const locale = localeOf(owner?.locale);
    const [rules, attachmentNames] = await Promise.all([repos.supportTickets.rules(ticket.organization_id), repos.supportTickets.attachmentNames(ticket.id)]);
    const triage = await triageTicket({ classify: deps.classify }, { ownerId: project.owner_id, projectId: project.id, locale, rules }, { title: ticket.title, description: ticket.description, attachmentNames });
    // written once: a racing pass (the hook and the sweep) does not tag the card twice
    if (!(await repos.supportTickets.setTriage(ticket.id, triage, now()))) return false;
    const description = [card.description?.trim() ?? '', triageBlock(triage, locale)].filter(Boolean).join('\n\n').slice(0, 20000);
    await repos.tasks.update(card.id, { description });
    if (triage.action !== 'manual') await repos.tasks.setAuto(card.id, true);
    log.info({ ticketId: ticket.id, taskId: card.id, orgId: ticket.organization_id, severity: triage.severity, source: triage.source, action: triage.action }, 'support: ticket triaged');
    return true;
  }

  async function triage(ticket: SupportTicketRow): Promise<boolean> {
    if (inFlight.has(ticket.id)) return false;
    inFlight.add(ticket.id);
    try {
      return await run(ticket);
    } catch (err) {
      log.warn({ ticketId: ticket.id, orgId: ticket.organization_id, err: err instanceof Error ? err.name : typeof err }, 'support: triage failed');
      return false;
    } finally {
      inFlight.delete(ticket.id);
    }
  }

  return {
    triage,
    hooks: {
      // the portal already answered when this returns: the triage runs on its own
      async onTicketCreated({ ticket }) {
        void triage(ticket);
      },
    },
    async sweep() {
      const at = now().getTime();
      const due = await repos.supportTickets.listUntriaged(new Date(at - TRIAGE_RETRY_WINDOW_MS), new Date(at - TRIAGE_RETRY_AFTER_MS));
      for (const ticket of due) await triage(ticket);
    },
  };
}
