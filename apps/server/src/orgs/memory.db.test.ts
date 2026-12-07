import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '../generated/prisma/client.js';
import { newId } from '../lib/ids.js';
import { ChatDecisionsRepository } from '../db/repositories/chat-decisions.js';
import { MemoryItemsRepository, type NewMemoryItem } from '../db/repositories/memory-items.js';

const DIM = 384;
const vec = (i: number): number[] => Array.from({ length: DIM }, (_, k) => (k === i ? 1 : 0));
const key = (id: string, p: string) => `${p}${id.slice(-5).toUpperCase().replace(/[^A-Z0-9]/g, 'X')}`;

/**
 * TER-1247: memory never crosses an organization line. One person, a personal project, two projects of
 * org A and one of org B; a note and a decision scoped `user` in each, plus one with no project.
 */
describe.skipIf(process.env.TERMHUB_DB_TESTS !== '1')('memory held to the organization group (Postgres)', () => {
  let db: PrismaClient;
  let items: MemoryItemsRepository;
  let decisions: ChatDecisionsRepository;
  const userId = newId();
  const orgA = newId();
  const orgB = newId();
  const p = { personal: newId(), personal2: newId(), a1: newId(), a2: newId(), b: newId() };
  const word = `grp${userId.slice(-6)}`;
  const noteIds: Record<string, string> = {};
  const decisionIds: Record<string, string> = {};

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
    items = new MemoryItemsRepository(db);
    decisions = new ChatDecisionsRepository(db);
    await db.user.create({ data: { id: userId, email: `${userId}@test.local`, name: 'test' } });
    await db.organization.create({ data: { id: orgA, name: 'A' } });
    await db.organization.create({ data: { id: orgB, name: 'B' } });
    const org: Record<string, string | null> = { personal: null, personal2: null, a1: orgA, a2: orgA, b: orgB };
    for (const [name, id] of Object.entries(p)) {
      await db.project.create({ data: { id, key: key(id, name[0]!.toUpperCase()), name, ownerId: userId, organizationId: org[name] } });
    }
    const where = { ...p, global: null as string | null };
    for (const [i, [name, projectId]] of Object.entries(where).entries()) {
      const item: NewMemoryItem = { owner_id: userId, project_id: projectId, kind: 'note', source_id: newId(), chunk_index: 0, title: `${word} ${name}`, text: word, trust: 'person', scope: 'user', source_at: new Date() };
      const [row] = await items.upsertMany([item]);
      noteIds[name] = row!.id;
      const [d] = await decisions.insertMany([{ user_id: userId, project_id: projectId, conversation_id: null, tab_question_id: null, question_index: i, header: word, question: `${word} ${name}?`, options: [{ label: 'Sim', description: '' }], multi_select: false, answer: { labels: ['Sim'] } }]);
      await db.chatDecision.update({ where: { id: d!.id }, data: { scope: 'user' } });
      await decisions.setEmbedding(d!.id, vec(1), 'm#t');
      decisionIds[name] = d!.id;
    }
  });

  afterAll(async () => {
    await db.project.deleteMany({ where: { id: { in: Object.values(p) } } });
    await db.organization.deleteMany({ where: { id: { in: [orgA, orgB] } } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
  });

  const names = (ids: Record<string, string>, found: { id: string }[]) => new Set(found.map((r) => Object.keys(ids).find((k) => ids[k] === r.id)).filter(Boolean));

  it('a search held to a project reads its group and the rows with no project, even reaching every other project', async () => {
    const search = (projectId: string) =>
      items.textSearch({ ownerId: userId, projectId, place: { projectId, conversationId: null }, otherProjects: { notes: true, lessons: 'all' } }, word, 50);
    expect(names(noteIds, await search(p.personal))).toEqual(new Set(['personal', 'personal2', 'global']));
    expect(names(noteIds, await search(p.a1))).toEqual(new Set(['a1', 'a2', 'global']));
    expect(names(noteIds, await search(p.b))).toEqual(new Set(['b', 'global']));
  });

  it('a project rules (currentNotes) take user-scoped notes of the same group only', async () => {
    expect(names(noteIds, await items.currentNotes(userId, p.a2, 50))).toEqual(new Set(['a1', 'a2', 'global']));
    expect(names(noteIds, await items.currentNotes(userId, p.personal, 50))).toEqual(new Set(['personal', 'personal2', 'global']));
  });

  it('a note precedent read at a place follows the place group; with no place, everything', async () => {
    const near = (projectId?: string) => items.textSearch({ ownerId: userId, kinds: ['note'], place: { projectId, conversationId: null } }, word, 50);
    expect(names(noteIds, await near(p.b))).toEqual(new Set(['b', 'global']));
    expect(names(noteIds, await near(undefined)).size).toBe(6);
  });

  it('decisions: the precedent read (nearest) and the search, the thin reach through `group` included', async () => {
    const nearest = (projectId: string) => decisions.nearest(userId, vec(1), { multiSelect: false, k: 50, embedModel: 'm#t', place: { projectId, conversationId: null } });
    expect(names(decisionIds, await nearest(p.a1))).toEqual(new Set(['a1', 'a2', 'global']));
    expect(names(decisionIds, await nearest(p.personal))).toEqual(new Set(['personal', 'personal2', 'global']));
    const thin = await decisions.textSearch(userId, word, 50, undefined, { projectId: undefined, conversationId: null, group: p.b });
    expect(names(decisionIds, thin)).toEqual(new Set(['b', 'global']));
    const any = await decisions.nearestAny(userId, vec(1), 50, 'm#t', undefined, { projectId: undefined, conversationId: null, group: p.a2 });
    expect(names(decisionIds, any)).toEqual(new Set(['a1', 'a2', 'global']));
    // the account-wide chat, with no project, still reads them all
    expect((await decisions.textSearch(userId, word, 50, undefined, {})).length).toBe(6);
  });
});
