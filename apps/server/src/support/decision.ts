import type { Repositories } from '../db/repositories/index.js';
import type { SupportTicketRow } from '../db/repositories/support-tickets.js';
import { localeOf, t } from '../i18n/index.js';
import type { GithubWriteClient } from '../integrations/github-write.js';
import { githubAccess } from '../automation/merge.js';
import { entryFor, legacyEntry, loadRepoEntries } from '../automation/repo-entry.js';

/**
 * TER-1250 (spec 2026-12-09-support-dashboard-design.md): what an approver's decision does besides writing it on
 * the ticket. Approving only lifts the merge hold (`support/hold.ts`); the merge pass then merges within the
 * project's level. Refusing closes the card's open PRs on GitHub, untags the card (which ends its automatic run)
 * and moves it to done with the reason in its description. Logged with ids only.
 */

type Log = { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };

export interface TicketDecisionDeps {
  repos: Repositories;
  /** Left out (or without `closePull`): the PR is not closed and the answer says so. */
  gh?: Pick<GithubWriteClient, 'closePull'>;
  /** Runs the project's merge pass now, so an approved PR does not wait for the next CI sync. */
  mergeNow?: (projectId: string) => Promise<void>;
  log: Log;
}

export interface RefusalOutcome {
  /** PRs closed on GitHub. */
  closed: number;
  /** Open PRs termhub could not close (no integration, a read-only token, GitHub down): the person closes them. */
  failed: Array<{ repo: string; number: number; url: string }>;
}

const codeOf = (e: unknown) => (e && typeof e === 'object' && 'kind' in e ? String((e as { kind: unknown }).kind) : e instanceof Error ? e.name : typeof e);

/** After an approval: the merge pass runs for the card's project, in the background. */
export function afterApproval(deps: TicketDecisionDeps, ticket: SupportTicketRow): void {
  if (!ticket.project_id || !deps.mergeNow) return;
  void deps.mergeNow(ticket.project_id).catch((e: unknown) => deps.log.warn({ ticketId: ticket.id, projectId: ticket.project_id, code: codeOf(e) }, 'support: merge pass after approval failed'));
}

/** After a refusal: closes the card's open PRs, untags the card and moves it to done with the reason. */
export async function afterRefusal(deps: TicketDecisionDeps, ticket: SupportTicketRow, i: { reason: string; approverName: string }): Promise<RefusalOutcome> {
  const { repos, log } = deps;
  const out: RefusalOutcome = { closed: 0, failed: [] };
  if (!ticket.task_id || !ticket.project_id) return out;
  const [card, project] = await Promise.all([repos.tasks.findById(ticket.task_id), repos.projects.findById(ticket.project_id)]);
  if (!card || !project) return out;

  const open = (await repos.taskPullRequests.listByTasks([card.id])).filter((r) => r.state === 'open' && !r.mention_only);
  if (open.length > 0) {
    const setup = (await repos.projectSetup.get(project.id)).data;
    const entries = await loadRepoEntries(repos, project.id, setup);
    for (const row of open) {
      try {
        const access = deps.gh?.closePull ? await githubAccess(repos, project, setup, entryFor(entries, row.repo) ?? legacyEntry(setup, row.repo)) : null;
        if (!access || !deps.gh?.closePull) throw new Error('NoAccess');
        await deps.gh.closePull(access.token, access.repo, row.number);
        out.closed++;
      } catch (e) {
        log.warn({ ticketId: ticket.id, projectId: project.id, pr: row.number, code: codeOf(e) }, 'support: PR of a refused ticket not closed');
        out.failed.push({ repo: row.repo, number: row.number, url: row.url });
      }
    }
  }

  // untagging ends the card's automatic run (follower `mayType`): the card is nobody's work any more
  if (card.auto) await repos.tasks.setAuto(card.id, false);
  const owner = project.owner_id ? await repos.users.findById(project.owner_id) : undefined;
  const locale = localeOf(owner?.locale);
  const block = ['---', t(locale, 'Chamado recusado por {{name}}.', { name: i.approverName }), t(locale, 'Motivo: {{reason}}', { reason: i.reason })].join('\n');
  const description = [card.description?.trim() ?? '', block].filter(Boolean).join('\n\n').slice(0, 20000);
  await repos.tasks.update(card.id, { description });
  if (card.parent_id === null && card.status !== 'done') await repos.tasks.move(card.id, { status: 'done' }, 0);
  log.info({ ticketId: ticket.id, taskId: card.id, orgId: ticket.organization_id, closed: out.closed, failed: out.failed.length }, 'support: ticket refused');
  return out;
}
