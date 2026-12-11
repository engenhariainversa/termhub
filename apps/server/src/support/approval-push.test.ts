import { beforeEach, describe, expect, it } from 'vitest';
import type { ApprovalPushRow, SupportTicketRow } from '../db/repositories/support-tickets.js';
import type { OrgRole } from '../orgs/permissions.js';
import { DEFAULT_NOTICE_SETTINGS, type NoticeSettings } from '../chat/notices/rules.js';
import { approvalPushPass, type ApprovalPush, type ApprovalPushDeps } from './approval-push.js';

const ORG = 'org1';

/** The repositories' guarantees, in memory: a ticket is claimed once, a push is sent once. */
class World {
  tickets = new Map<string, { row: SupportTicketRow; awaiting: boolean; notified: boolean }>();
  pushes: Array<ApprovalPushRow & { status: 'pending' | 'sent' | 'dropped'; reason: string | null; sent_at: Date | null }> = [];
  members = new Map<string, OrgRole>();
  devices = new Map<string, number>();
  settings = new Map<string, NoticeSettings>();
  flagOff = new Set<string>();
  private n = 0;

  ticket(id: string, title = `t ${id}`) {
    const row = { id, organization_id: ORG, title } as SupportTicketRow;
    this.tickets.set(id, { row, awaiting: true, notified: false });
  }

  repos(): ApprovalPushDeps['repos'] {
    const w = this;
    return {
      supportTickets: {
        async claimAwaitingApproval() {
          const out = [...w.tickets.values()].filter((t) => t.awaiting && !t.notified);
          for (const t of out) t.notified = true;
          return out.map((t) => t.row);
        },
        async stillAwaitingApproval(ids: string[]) {
          return new Set(ids.filter((id) => w.tickets.get(id)?.awaiting));
        },
        async queueApprovalPushes(ticketId: string, userIds: string[]) {
          const t = w.tickets.get(ticketId)!.row;
          for (const user_id of userIds) w.pushes.push({ id: `p${++w.n}`, ticket_id: ticketId, user_id, organization_id: ORG, organization_name: 'Acme', title: t.title, created_at: '', status: 'pending', reason: null, sent_at: null });
          return userIds.length;
        },
        async pendingApprovalPushes() {
          return w.pushes.filter((p) => p.status === 'pending').map((p) => ({ ...p }));
        },
        async claimApprovalPushesSent(ids: string[], at: Date) {
          return ids.filter((id) => {
            const p = w.pushes.find((x) => x.id === id)!;
            if (p.status !== 'pending') return false;
            Object.assign(p, { status: 'sent', sent_at: at });
            return true;
          });
        },
        async dropApprovalPushes(ids: string[], reason: string) {
          for (const p of w.pushes) if (ids.includes(p.id) && p.status === 'pending') Object.assign(p, { status: 'dropped', reason });
        },
        async noteApprovalPushesHeld(ids: string[], reason: string) {
          for (const p of w.pushes) if (ids.includes(p.id)) p.reason = reason;
        },
        async approvalPushesSentSince(userId: string, since: Date) {
          return w.pushes.filter((p) => p.user_id === userId && p.sent_at && p.sent_at >= since).map((p) => p.sent_at!);
        },
      },
      organizations: {
        async members() {
          return [...w.members].map(([user_id, role]) => ({ user_id, role }));
        },
        async membership(_org: string, userId: string) {
          return w.members.get(userId) ?? null;
        },
      },
      devices: {
        async listActiveWithPush(userId: string) {
          return Array.from({ length: w.devices.get(userId) ?? 0 }, (_, i) => ({ id: `${userId}-d${i}`, push_token: 'tok' }));
        },
      },
      users: {
        async conciergePush(userId: string) {
          return w.settings.get(userId) ?? DEFAULT_NOTICE_SETTINGS;
        },
        async timeZone() {
          return 'America/Sao_Paulo';
        },
      },
      featureFlags: {
        async overrideFor(_flag: string, userId: string) {
          return w.flagOff.has(userId) ? false : true;
        },
        async instanceValue() {
          return null;
        },
      },
    } as unknown as ApprovalPushDeps['repos'];
  }
}

describe('approvalPushPass (TER-1306)', () => {
  let world: World;
  let sent: ApprovalPush[];
  let now: Date;
  const pass = () => approvalPushPass({ repos: world.repos(), send: async (p) => void sent.push(p), log: { info: () => {}, warn: () => {} }, now: () => now });

  beforeEach(() => {
    world = new World();
    sent = [];
    now = new Date('2026-12-11T15:00:00Z'); // 12:00 in São Paulo
    world.members.set('admin', 'admin');
    world.members.set('approver', 'approver');
    world.members.set('collab', 'collaborator');
    for (const u of ['admin', 'approver', 'collab']) world.devices.set(u, 1);
  });

  it('pushes the admins and approvers with a paired phone, never a collaborator, once per ticket', async () => {
    world.devices.set('approver', 0);
    world.ticket('t1', 'Login quebrado');
    await pass();
    expect(sent).toEqual([{ userId: 'admin', tickets: [{ ticket_id: 't1', organization_id: ORG, organization_name: 'Acme', title: 'Login quebrado' }] }]);
    await pass();
    expect(sent).toHaveLength(1);
  });

  it('leaves out an approver with the organizations flag off', async () => {
    world.flagOff.add('approver');
    world.ticket('t1');
    await pass();
    expect(sent.map((p) => p.userId)).toEqual(['admin']);
  });

  it('drops the push when the person turned needs_you off', async () => {
    world.settings.set('admin', { ...DEFAULT_NOTICE_SETTINGS, needs_you: false });
    world.ticket('t1');
    await pass();
    expect(sent.map((p) => p.userId)).toEqual(['approver']);
    expect(world.pushes.find((p) => p.user_id === 'admin')).toMatchObject({ status: 'dropped', reason: 'level_off' });
  });

  it('holds through quiet hours and sends grouped when they end', async () => {
    world.settings.set('admin', { ...DEFAULT_NOTICE_SETTINGS, quiet_start: '11:00', quiet_end: '13:00' });
    world.ticket('t1');
    world.ticket('t2');
    await pass();
    expect(sent.map((p) => p.userId)).toEqual(['approver']);
    expect(world.pushes.filter((p) => p.user_id === 'admin').map((p) => [p.status, p.reason])).toEqual([
      ['pending', 'quiet'],
      ['pending', 'quiet'],
    ]);
    now = new Date('2026-12-11T16:01:00Z');
    await pass();
    expect(sent.find((p) => p.userId === 'admin')?.tickets.map((t) => t.ticket_id)).toEqual(['t1', 't2']);
  });

  it('drops a waiting push once the ticket was decided, or the person no longer approves', async () => {
    world.settings.set('admin', { ...DEFAULT_NOTICE_SETTINGS, quiet_start: '11:00', quiet_end: '13:00' });
    world.settings.set('approver', { ...DEFAULT_NOTICE_SETTINGS, quiet_start: '11:00', quiet_end: '13:00' });
    world.ticket('t1');
    world.ticket('t2');
    await pass();
    expect(sent).toEqual([]);
    world.tickets.get('t1')!.awaiting = false;
    world.members.set('approver', 'collaborator');
    now = new Date('2026-12-11T16:01:00Z');
    await pass();
    expect(sent).toEqual([{ userId: 'admin', tickets: [expect.objectContaining({ ticket_id: 't2' })] }]);
    expect(world.pushes.filter((p) => p.ticket_id === 't1').map((p) => p.reason)).toEqual(['decided', 'decided']);
    expect(world.pushes.find((p) => p.ticket_id === 't2' && p.user_id === 'approver')).toMatchObject({ status: 'dropped', reason: 'not_approver' });
  });

  it('sends nothing while this colour drains', async () => {
    world.ticket('t1');
    await approvalPushPass({ repos: world.repos(), send: async (p) => void sent.push(p), log: { info: () => {}, warn: () => {} }, active: () => false });
    expect(sent).toEqual([]);
    expect(world.tickets.get('t1')!.notified).toBe(false);
  });
});
