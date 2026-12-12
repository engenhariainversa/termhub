import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '../../generated/prisma/client.js';
import { newId } from '../../lib/ids.js';
import { TasksRepository } from './tasks.js';

const keyOf = (id: string) => 'C' + id.replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase();

// TER-1333: when a card entered its column, and the cards the worktree collector looks at.
// Needs a migrated Postgres: TERMHUB_DB_TESTS=1 DATABASE_URL=… (CI sets both).
describe.skipIf(process.env.TERMHUB_DB_TESTS !== '1')('tasks column_since trigger and finished cards (Postgres)', () => {
  let db: PrismaClient;
  let repo: TasksRepository;
  let projectId: string;
  let cols: { doing: string; waiting: string; done: string };

  beforeAll(() => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
    repo = new TasksRepository(db);
  });
  afterAll(async () => db.$disconnect());

  beforeEach(async () => {
    projectId = newId();
    await db.project.create({ data: { id: projectId, key: keyOf(projectId), name: 'p' } });
    const col = async (name: string, category: 'doing' | 'done', waiting: boolean, position: number) =>
      (await db.taskColumn.create({ data: { id: newId(), projectId, name, category, waiting, position: 100 + position } })).id;
    cols = { doing: await col('Fazendo', 'doing', false, 1), waiting: await col('Esperando validação', 'doing', true, 2), done: await col('Feito', 'done', false, 3) };
    return async () => {
      await db.project.delete({ where: { id: projectId } });
    };
  });

  const card = (columnId: string | null, status: 'backlog' | 'doing' | 'done') => db.task.create({ data: { id: newId(), projectId, title: 't', type: 'task', status, columnId } });
  const ids = (rows: Array<{ id: string; project_id: string }>) => rows.filter((r) => r.project_id === projectId).map((r) => r.id);

  it('stamps column_since when a card enters a column, keeps it on other writes, clears it in the backlog', async () => {
    const t = await card(cols.doing, 'doing');
    expect(t.columnSince).toBeInstanceOf(Date);
    await db.$executeRaw`UPDATE "tasks" SET "column_since" = '2026-01-01T00:00:00Z' WHERE "id" = ${t.id}`;
    const same = await db.task.update({ where: { id: t.id }, data: { title: 'renamed', columnId: cols.doing } });
    expect(same.columnSince?.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    const moved = await db.task.update({ where: { id: t.id }, data: { columnId: cols.waiting } });
    expect(moved.columnSince!.getTime()).toBeGreaterThan(Date.parse('2026-06-01'));
    const backlog = await db.task.update({ where: { id: t.id }, data: { columnId: null, status: 'backlog' } });
    expect(backlog.columnSince).toBeNull();
  });

  it('lists the cards that just went to done or to an "aguardando" column, and those back in progress', async () => {
    const since = new Date(Date.now() - 60_000);
    const waiting = await card(cols.waiting, 'doing');
    const done = await card(cols.done, 'done');
    const doing = await card(cols.doing, 'doing');
    expect(ids(await repo.listFinishedSince(since)).sort()).toEqual([waiting.id, done.id].sort());
    expect(ids(await repo.listReopenedSince(since))).toEqual([doing.id]);
    // an old move is out of the window
    await db.$executeRaw`UPDATE "tasks" SET "column_since" = '2026-01-01T00:00:00Z' WHERE "id" = ${waiting.id}`;
    expect(ids(await repo.listFinishedSince(since))).toEqual([done.id]);
  });
});
