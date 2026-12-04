import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '../../generated/prisma/client.js';
import { newId } from '../../lib/ids.js';
import { monitorBus, type BoardChange } from '../../monitor/bus.js';
import { TaskColumnsRepository } from './task-columns.js';
import { TasksRepository } from './tasks.js';

const keyOf = (id: string) => 'K' + id.replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase();

// TER-1233: every board write tells the monitor subscribers, so Progresso and the dashboard re-read without a refresh.
// Needs a migrated Postgres: TERMHUB_DB_TESTS=1 DATABASE_URL=… (CI sets both).
describe.skipIf(process.env.TERMHUB_DB_TESTS !== '1')('board change events (Postgres)', () => {
  let db: PrismaClient;
  let tasks: TasksRepository;
  let columns: TaskColumnsRepository;
  let ownerId: string;
  let projectId: string;
  let changes: BoardChange[];
  let off: () => void;

  beforeAll(() => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
    tasks = new TasksRepository(db);
    columns = new TaskColumnsRepository(db);
  });

  beforeEach(async () => {
    ownerId = newId();
    projectId = newId();
    await db.user.create({ data: { id: ownerId, email: `${ownerId}@example.test`, name: 'o' } });
    await db.project.create({ data: { id: projectId, key: keyOf(projectId), name: 'p', ownerId } });
    changes = [];
    off = monitorBus.subscribeBoard((c) => {
      if (c.project_id === projectId) changes.push(c);
    });
    return async () => {
      off();
      await db.project.deleteMany({ where: { id: projectId } });
      await db.user.deleteMany({ where: { id: ownerId } });
    };
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  /** The publish reads the owner after the write: waits until `n` changes arrived (or fails after 2 s). */
  const expectChanges = async (n: number) => {
    await expect.poll(() => changes.length, { timeout: 2000 }).toBe(n);
    expect(changes.every((c) => c.owner_id === ownerId)).toBe(true);
  };

  it('publishes one change per card write: create, edit, move, link a tab, subtasks, delete', async () => {
    const card = await tasks.create(projectId, { title: 'a' });
    await expectChanges(1);
    await tasks.update(card.id, { title: 'b' });
    await expectChanges(2);
    await tasks.move(card.id, { status: 'doing' }, 0);
    await expectChanges(3);
    await tasks.setTab(card.id, null);
    await expectChanges(4);
    await tasks.createSubtasks(card.id, [{ title: 's' }]);
    await expectChanges(5);
    await tasks.setAuto(card.id, true);
    await expectChanges(6);
    await tasks.delete(card.id);
    await expectChanges(7);
  });

  it('publishes nothing for a write that changed nothing or did not happen', async () => {
    const card = await tasks.create(projectId, { title: 'a' });
    await expectChanges(1);
    await tasks.setAuto(card.id, false); // already untagged
    await tasks.delete(newId());
    await expect(tasks.update(card.id, { epic_id: newId() })).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 200));
    expect(changes).toHaveLength(1);
  });

  it('publishes a change when a column with cards is deleted', async () => {
    await columns.ensureDefaults(projectId);
    const extra = await columns.create(projectId, { name: 'Revisão', category: 'doing' });
    await expectChanges(0);
    await tasks.create(projectId, { title: 'a', column_id: extra.id });
    await expectChanges(1);
    await columns.delete(extra.id);
    await expectChanges(2);
  });
});
