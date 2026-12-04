import type { PrismaClient } from '../prisma.js';
import { monitorBus } from '../../monitor/bus.js';

/**
 * Tells the monitor subscribers (web `/ws/monitor`, app `/ws/m/chat`) that a project's board changed,
 * after the write committed. Fire and forget: the owner lookup only runs when someone listens, and a
 * failure is dropped — the screens still resync on their own timer.
 */
export function publishBoardChanged(db: PrismaClient, projectId: string | null | undefined): void {
  if (!projectId || !monitorBus.hasBoardListeners()) return;
  void db.project
    .findUnique({ where: { id: projectId }, select: { ownerId: true } })
    .then((p) => {
      if (p) monitorBus.publishBoard({ project_id: projectId, owner_id: p.ownerId });
    })
    .catch(() => {});
}

/** Runs `write`, then publishes the board change of the project `projectOf` reads from its result (nothing on a throw). */
export async function withBoardChange<T>(db: PrismaClient, write: () => Promise<T>, projectOf: (result: T) => string | null | undefined): Promise<T> {
  const result = await write();
  publishBoardChanged(db, projectOf(result));
  return result;
}
