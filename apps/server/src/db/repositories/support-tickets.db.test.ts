import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '../../generated/prisma/client.js';
import { newId } from '../../lib/ids.js';
import { SupportTicketsRepository } from './support-tickets.js';

// Needs a migrated Postgres: TERMHUB_DB_TESTS=1 DATABASE_URL=… (see README → Development).
describe.skipIf(process.env.TERMHUB_DB_TESTS !== '1')('SupportTicketsRepository (Postgres)', () => {
  let db: PrismaClient;
  let repo: SupportTicketsRepository;
  const run = newId().slice(0, 5).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
  const [owner, bia] = ['owner', 'bia'].map((n) => `sup-${n}-${newId()}`);
  const [orgA, orgB] = [newId(), newId()];
  const ids = { pA: newId(), pB: newId(), pOff: newId() };

  const attachment = (org: string, by: string) => repo.createAttachment({ id: newId(), organization_id: org, uploaded_by: by, name: 'a.png', mime: 'image/png', kind: 'image', bytes: 100, sha256: 'x' });
  const card = async (projectId: string) => {
    const id = newId();
    await db.task.create({ data: { id, projectId, title: 'c', type: 'bug' } });
    return id;
  };

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
    repo = new SupportTicketsRepository(db);
    for (const id of [owner, bia]) await db.user.create({ data: { id, email: `${id}@test.local`, name: id } });
    await db.organization.create({ data: { id: orgA, name: 'A' } });
    await db.organization.create({ data: { id: orgB, name: 'B' } });
    await db.project.create({ data: { id: ids.pA, ownerId: owner, key: `SA${run}`, name: 'Zeta', organizationId: orgA, supportEnabled: true } });
    await db.project.create({ data: { id: ids.pB, ownerId: owner, key: `SB${run}`, name: 'B app', organizationId: orgB, supportEnabled: true } });
    await db.project.create({ data: { id: ids.pOff, ownerId: owner, key: `SC${run}`, name: 'Off', organizationId: orgA, supportEnabled: false } });
  });

  afterAll(async () => {
    await db.project.deleteMany({ where: { id: { in: Object.values(ids) } } });
    await db.organization.deleteMany({ where: { id: { in: [orgA, orgB] } } });
    await db.user.deleteMany({ where: { id: { in: [owner, bia] } } });
    await db?.$disconnect();
  });

  it('offers only the organization projects that take tickets', async () => {
    expect((await repo.supportProjects(orgA)).map((p) => p.id)).toEqual([ids.pA]);
    expect(await repo.supportProject(orgA, ids.pB)).toBeNull();
    expect(await repo.supportProject(orgA, ids.pOff)).toBeNull();
    expect((await repo.supportProject(orgA, ids.pA))?.owner_id).toBe(owner);
  });

  it('binds only the person unbound uploads of the same organization, all or nothing', async () => {
    const mine = await attachment(orgA, bia);
    const otherOrg = await attachment(orgB, bia);
    const cardId = await card(ids.pA);
    await expect(repo.createTicket({ id: newId(), organization_id: orgA, project_id: ids.pA, task_id: cardId, created_by: bia, title: 't', description: 'd', attachment_ids: [mine.id, otherOrg.id] })).rejects.toMatchObject({ code: 'SUPPORT_ATTACHMENT' });
    expect((await repo.findAttachment(mine.id))?.ticket_id).toBeNull();
    expect(await repo.findByTask(cardId)).toBeNull();

    const t = await repo.createTicket({ id: newId(), organization_id: orgA, project_id: ids.pA, task_id: cardId, created_by: bia, title: 't', description: 'd', attachment_ids: [mine.id] });
    expect((await repo.findAttachment(mine.id))?.ticket_id).toBe(t.id);
    expect((await repo.findByTask(cardId))?.id).toBe(t.id);
    expect(await repo.deleteUnbound(mine.id, orgA, bia)).toBe(false);
  });

  it('lists the person own tickets with the status of their card, closed once the card is gone', async () => {
    const cardId = await card(ids.pA);
    const t = await repo.createTicket({ id: newId(), organization_id: orgA, project_id: ids.pA, task_id: cardId, created_by: bia, title: 'listed', description: 'd', attachment_ids: [] });
    let mine = await repo.listForCreator(orgA, bia);
    expect(mine.find((x) => x.id === t.id)).toMatchObject({ status: 'open', card_ref: `SA${run}-${(await db.task.findUnique({ where: { id: cardId } }))!.number}`, project: { id: ids.pA, name: 'Zeta' } });
    expect(await repo.listForCreator(orgB, bia)).toEqual([]);
    expect(await repo.listForCreator(orgA, owner)).toEqual([]);
    await db.task.delete({ where: { id: cardId } });
    mine = await repo.listForCreator(orgA, bia);
    expect(mine.find((x) => x.id === t.id)).toMatchObject({ status: 'closed', card_ref: null });
  });

  it('counts usage per organization and finds stale unbound uploads for the sweep', async () => {
    const before = await repo.usageBytes(orgB);
    const a = await attachment(orgB, bia);
    expect(await repo.usageBytes(orgB)).toBe(before + 100);
    expect((await repo.listStaleUnbound(new Date(Date.now() + 1000))).find((r) => r.id === a.id)).toEqual({ id: a.id, user_id: orgB });
    expect(await repo.existingAttachmentIds([a.id, 'nope'])).toEqual(new Set([a.id]));
  });

  it('TER-1249: writes the triage once, lists the untriaged by age, keeps the organization rules', async () => {
    const cardId = await card(ids.pA);
    const t = await repo.createTicket({ id: newId(), organization_id: orgA, project_id: ids.pA, task_id: cardId, created_by: bia, title: 'triage', description: 'd', attachment_ids: [] });
    const created = new Date(t.created_at);
    const window = (await repo.listUntriaged(new Date(created.getTime() - 1000), new Date(created.getTime() + 1000), 500)).map((x) => x.id);
    expect(window).toContain(t.id);
    expect(await repo.setTriage(t.id, { severity: 'medium', reason: 'r', source: 'ai', action: 'pr' })).toBe(true);
    expect(await repo.setTriage(t.id, { severity: 'low', reason: 'x', source: 'rules', action: 'auto' })).toBe(false);
    expect(await repo.findByTask(cardId)).toMatchObject({ severity: 'medium', severity_reason: 'r', triage_source: 'ai', triage_action: 'pr', triaged_at: expect.any(String) });
    expect((await repo.listUntriaged(new Date(created.getTime() - 1000), new Date(created.getTime() + 1000), 500)).map((x) => x.id)).not.toContain(t.id);
    expect(await repo.attachmentNames(t.id)).toEqual([]);

    expect((await repo.rules(orgA)).actions).toEqual({ low: 'auto', medium: 'pr', critical: 'pr' });
    await repo.setRules(orgA, { actions: { low: 'manual', medium: 'auto', critical: 'pr' }, guidance: 'g' });
    expect(await repo.rules(orgA)).toEqual({ actions: { low: 'manual', medium: 'auto', critical: 'pr' }, guidance: 'g' });
    expect((await repo.rules(orgB)).actions.low).toBe('auto');
  });

  it('TER-1250: the dashboard lists the organization tickets with PR, CI and who opened them; approve and refuse are decided once', async () => {
    const cardId = await card(ids.pA);
    const t = await repo.createTicket({ id: newId(), organization_id: orgA, project_id: ids.pA, task_id: cardId, created_by: bia, title: 'dash', description: 'd', attachment_ids: [] });
    await repo.setTriage(t.id, { severity: 'medium', reason: 'why', source: 'ai', action: 'pr' });
    await db.taskPullRequest.create({ data: { id: newId(), projectId: ids.pA, taskId: cardId, repo: 'acme/app', number: 42, url: 'https://github.com/acme/app/pull/42', title: 'fix', headRef: 'TER-1', headSha: 'abc', state: 'open', ciState: 'passed', ciSummary: { total: 2, passed: 2 } } });
    // a PR that only cites the card is not its PR
    await db.taskPullRequest.create({ data: { id: newId(), projectId: ids.pA, taskId: cardId, repo: 'acme/app', number: 43, url: 'u', title: 'cites', headRef: 'x', headSha: 'y', state: 'open', mentionOnly: true } });

    const row = (await repo.listForOrg(orgA)).find((x) => x.id === t.id);
    expect(row).toMatchObject({ status: 'awaiting_approval', severity: 'medium', severity_reason: 'why', triage_action: 'pr', created_by: { id: bia, name: bia }, pull: { number: 42, state: 'open', ci_state: 'passed', ci_summary: { total: 2, passed: 2, failed: 0 } }, decision: null });
    expect((await repo.listForOrg(orgB)).find((x) => x.id === t.id)).toBeUndefined();
    expect(await repo.dashboardTicket(orgB, t.id)).toBeNull();
    expect(await repo.findInOrg(orgB, t.id)).toBeNull();
    // the portal never carries the triage justification
    const portal = (await repo.listForCreator(orgA, bia)).find((x) => x.id === t.id)!;
    expect(portal.status).toBe('awaiting_approval');
    expect(JSON.stringify(portal)).not.toContain('why');

    expect(await repo.approve(orgB, t.id, owner)).toBe(false);
    expect(await repo.approve(orgA, t.id, owner)).toBe(true);
    expect(await repo.approve(orgA, t.id, owner)).toBe(false);
    expect(await repo.dashboardTicket(orgA, t.id)).toMatchObject({ status: 'in_progress', decision: 'approved', decided_by: { id: owner } });

    expect(await repo.refuse(orgA, t.id, owner, 'não é bug')).toBe(true);
    expect(await repo.refuse(orgA, t.id, owner, 'de novo')).toBe(false);
    expect(await repo.dashboardTicket(orgA, t.id)).toMatchObject({ status: 'refused', decision: 'refused', refusal_reason: 'não é bug' });
    expect((await repo.listForCreator(orgA, bia)).find((x) => x.id === t.id)).toMatchObject({ status: 'refused', refusal_reason: 'não é bug' });
  });

  it('TER-1306: claims a ticket that entered awaiting approval once, queues one push per approver, drops and sends once', async () => {
    const cardId = await card(ids.pA);
    const t = await repo.createTicket({ id: newId(), organization_id: orgA, project_id: ids.pA, task_id: cardId, created_by: bia, title: 'push me', description: 'd', attachment_ids: [] });
    await repo.setTriage(t.id, { severity: 'critical', reason: 'r', source: 'ai', action: 'pr' });
    // held, but no PR yet: not awaiting approval
    expect((await repo.claimAwaitingApproval(new Date(), 500)).map((x) => x.id)).not.toContain(t.id);
    // a PR that only cites the card does not count
    await db.taskPullRequest.create({ data: { id: newId(), projectId: ids.pA, taskId: cardId, repo: 'acme/app', number: 70, url: 'u', title: 'cites', headRef: 'x', headSha: 'y', state: 'open', mentionOnly: true } });
    expect((await repo.claimAwaitingApproval(new Date(), 500)).map((x) => x.id)).not.toContain(t.id);
    await db.taskPullRequest.create({ data: { id: newId(), projectId: ids.pA, taskId: cardId, repo: 'acme/app', number: 71, url: 'u', title: 'fix', headRef: 'f', headSha: 'z', state: 'open' } });
    expect((await repo.claimAwaitingApproval(new Date(), 500)).map((x) => x.id)).toContain(t.id);
    expect((await repo.claimAwaitingApproval(new Date(), 500)).map((x) => x.id)).not.toContain(t.id);
    expect(await repo.stillAwaitingApproval([t.id])).toEqual(new Set([t.id]));

    expect(await repo.queueApprovalPushes(t.id, [owner, bia])).toBe(2);
    expect(await repo.queueApprovalPushes(t.id, [owner])).toBe(0);
    const pending = (await repo.pendingApprovalPushes(5000)).filter((r) => r.ticket_id === t.id);
    expect(pending.map((r) => r.user_id).sort()).toEqual([owner, bia].sort());
    expect(pending[0]).toMatchObject({ organization_id: orgA, organization_name: 'A', title: 'push me' });
    const mine = pending.find((r) => r.user_id === owner)!;
    const hers = pending.find((r) => r.user_id === bia)!;

    await repo.noteApprovalPushesHeld([mine.id], 'quiet');
    const at = new Date();
    expect(await repo.claimApprovalPushesSent([mine.id], at)).toEqual([mine.id]);
    expect(await repo.claimApprovalPushesSent([mine.id], at)).toEqual([]);
    expect((await repo.approvalPushesSentSince(owner, new Date(at.getTime() - 1000))).length).toBeGreaterThanOrEqual(1);
    await repo.dropApprovalPushes([hers.id], 'decided');
    expect((await repo.pendingApprovalPushes(5000)).filter((r) => r.ticket_id === t.id)).toEqual([]);

    // a decision takes it out of awaiting approval
    await repo.approve(orgA, t.id, owner);
    expect(await repo.stillAwaitingApproval([t.id])).toEqual(new Set());
  });
});
