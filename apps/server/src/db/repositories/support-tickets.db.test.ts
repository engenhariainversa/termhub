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
});
