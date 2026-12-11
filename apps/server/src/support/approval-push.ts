import type { Repositories } from '../db/repositories/index.js';
import type { ApprovalPushRow } from '../db/repositories/support-tickets.js';
import { isEnabled } from '../features/flags.js';
import { zoneOrUtc } from '../lib/local-time.js';
import { planNotices } from '../chat/notices/rules.js';
import { orgCan } from '../orgs/permissions.js';

/**
 * TER-1306 (spec 2026-12-09-support-dashboard-design.md, "Push to approvers"): when a support ticket enters
 * "Aguardando aprovação" (`support/status.ts`: held at the PR by `support/hold.ts`, no decision yet, the card has an
 * open PR of its own), its organization's admins and approvers get a push on their paired phones. Collaborators
 * do not.
 *
 * The status is derived, never stored, so a sweep finds the tickets that entered it and claims each once
 * (`approval_notified_at`): both colours run it and only one queues. Then one push per recipient waits in
 * `support_approval_pushes` and leaves by the person's notification rules, the same ones as the concierge's
 * notices (`chat/notices/rules.ts`, level `needs_you`): dropped when that level is off, held through quiet hours
 * and past the hourly cap, then sent grouped. A push whose ticket was decided meanwhile, or whose recipient no
 * longer approves in the organization, is dropped. Everything behind the `organizations` flag, per recipient.
 * Logs carry ids and counts only, never a ticket's text.
 */

type Log = { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };

export const APPROVAL_PUSH_SWEEP_MS = 60_000;
const HOUR_MS = 3600_000;
/** Queued pushes are kept this long (the hourly cap reads the last hour), then purged. */
export const APPROVAL_PUSH_KEPT_MS = 7 * 24 * HOUR_MS;

/** One push: the tickets it carries (oldest first), all for one person. */
export interface ApprovalPush {
  userId: string;
  tickets: Array<Pick<ApprovalPushRow, 'ticket_id' | 'organization_id' | 'organization_name' | 'title'>>;
}

export interface ApprovalPushDeps {
  repos: Pick<Repositories, 'supportTickets' | 'organizations' | 'devices' | 'users' | 'featureFlags'>;
  /** The push to the person's phones. */
  send: (p: ApprovalPush) => Promise<void>;
  log: Log;
  /** False while this colour drains: the new colour sends. */
  active?: () => boolean;
  now?: () => Date;
}

const codeOf = (e: unknown) => (e instanceof Error ? e.name : typeof e);

async function approves(repos: ApprovalPushDeps['repos'], orgId: string, userId: string): Promise<boolean> {
  const role = await repos.organizations.membership(orgId, userId);
  return role !== null && orgCan(role, 'approve_tickets');
}

/** Queues the pushes of the tickets that entered "Aguardando aprovação" since the last pass. */
async function queueEntered(deps: ApprovalPushDeps, at: Date): Promise<void> {
  const { repos, log } = deps;
  for (const ticket of await repos.supportTickets.claimAwaitingApproval(at)) {
    const members = (await repos.organizations.members(ticket.organization_id)).filter((m) => orgCan(m.role, 'approve_tickets'));
    const to: string[] = [];
    for (const m of members) {
      if (!(await isEnabled('organizations', { repos, userId: m.user_id }))) continue;
      // "com aparelho pareado": someone without the app has nothing to receive it on
      if ((await repos.devices.listActiveWithPush(m.user_id)).length > 0) to.push(m.user_id);
    }
    const queued = await repos.supportTickets.queueApprovalPushes(ticket.id, to);
    log.info({ ticketId: ticket.id, orgId: ticket.organization_id, approvers: members.length, queued }, 'support: ticket awaiting approval');
  }
}

/** One person's queued pushes against their rules: sent together, dropped, or left waiting. */
async function person(deps: ApprovalPushDeps, userId: string, rows: ApprovalPushRow[], at: Date): Promise<void> {
  const { repos, log } = deps;
  const awaiting = await repos.supportTickets.stillAwaitingApproval([...new Set(rows.map((r) => r.ticket_id))]);
  const decided = rows.filter((r) => !awaiting.has(r.ticket_id));
  const gone: ApprovalPushRow[] = [];
  for (const r of rows) if (awaiting.has(r.ticket_id) && !(await approves(repos, r.organization_id, userId))) gone.push(r);
  if (!(await isEnabled('organizations', { repos, userId }))) gone.push(...rows.filter((r) => awaiting.has(r.ticket_id) && !gone.includes(r)));
  await repos.supportTickets.dropApprovalPushes(decided.map((r) => r.id), 'decided');
  await repos.supportTickets.dropApprovalPushes(gone.map((r) => r.id), 'not_approver');
  const live = rows.filter((r) => awaiting.has(r.ticket_id) && !gone.includes(r));
  if (live.length === 0) return;

  const settings = await repos.users.conciergePush(userId);
  const zone = zoneOrUtc(await repos.users.timeZone(userId));
  const sent = await repos.supportTickets.approvalPushesSentSince(userId, new Date(at.getTime() - HOUR_MS));
  const plan = planNotices(
    live.map((r) => ({ ...r, level: 'needs_you' as const })),
    settings,
    zone,
    sent,
    at,
  );
  if (plan.drop.length) {
    await repos.supportTickets.dropApprovalPushes(plan.drop.map((r) => r.id), 'level_off');
    log.info({ userId, dropped: plan.drop.length }, 'support: approval push level off');
  }
  if (plan.kind === 'wait') await repos.supportTickets.noteApprovalPushesHeld(live.filter((r) => !plan.drop.some((d) => d.id === r.id)).map((r) => r.id), plan.reason);
  if (plan.kind !== 'send') return;
  const won = new Set(await repos.supportTickets.claimApprovalPushesSent(plan.notices.map((r) => r.id), at));
  const mine = plan.notices.filter((r) => won.has(r.id));
  if (mine.length === 0) return;
  // one push per ticket at most, even when two queued rows named it
  const tickets = [...new Map(mine.map((r) => [r.ticket_id, { ticket_id: r.ticket_id, organization_id: r.organization_id, organization_name: r.organization_name, title: r.title }])).values()];
  try {
    await deps.send({ userId, tickets });
    log.info({ userId, tickets: tickets.length }, 'support: approval push sent');
  } catch (e) {
    log.warn({ userId, code: codeOf(e) }, 'support: approval push failed');
  }
}

/** One pass: queue what entered "Aguardando aprovação", then send what the rules let leave. */
export async function approvalPushPass(deps: ApprovalPushDeps): Promise<void> {
  if (deps.active && !deps.active()) return;
  const at = deps.now?.() ?? new Date();
  await queueEntered(deps, at);
  const byUser = new Map<string, ApprovalPushRow[]>();
  for (const r of await deps.repos.supportTickets.pendingApprovalPushes()) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r]);
  for (const [userId, rows] of byUser) {
    try {
      await person(deps, userId, rows, at);
    } catch (e) {
      deps.log.warn({ userId, code: codeOf(e) }, 'support: approval pushes of a person failed');
    }
  }
}

/** Every `APPROVAL_PUSH_SWEEP_MS`, one pass at a time per process; an hourly purge of old rows. */
export function startApprovalPushes(deps: ApprovalPushDeps & { sweepMs?: number }): () => void {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void approvalPushPass(deps)
      .catch((e: unknown) => deps.log.warn({ code: codeOf(e) }, 'support: approval push pass failed'))
      .finally(() => (running = false));
  };
  const timer = setInterval(tick, deps.sweepMs ?? APPROVAL_PUSH_SWEEP_MS);
  const purge = setInterval(() => {
    void deps.repos.supportTickets.purgeApprovalPushes(new Date(Date.now() - APPROVAL_PUSH_KEPT_MS)).catch((e: unknown) => deps.log.warn({ code: codeOf(e) }, 'support: approval push purge failed'));
  }, HOUR_MS);
  timer.unref();
  purge.unref();
  return () => {
    clearInterval(timer);
    clearInterval(purge);
  };
}
