import type { PrismaClient } from '../prisma.js';
import { isBlockKind, type BlockKind } from '../../chat/open-permissions.js';

/** The person's own hourly quotas of the open model (TER-1215). Keyed by the server-derived user id only; a
 *  row whose `kind` the code no longer knows is ignored. Ceilings are checked by the callers. */
export class ChatOpenQuotasRepository {
  constructor(private db: PrismaClient) {}

  /** The kinds this person set, with their value. */
  async listForUser(userId: string): Promise<Map<BlockKind, number>> {
    const rows = await this.db.chatOpenQuota.findMany({ where: { userId }, select: { kind: true, perHour: true } });
    return new Map(rows.flatMap((r) => (isBlockKind(r.kind) ? [[r.kind, r.perHour] as const] : [])));
  }

  /** Sets one kind's quota, or (null) goes back to the default. Idempotent. */
  async set(userId: string, kind: BlockKind, perHour: number | null): Promise<void> {
    if (perHour === null) await this.db.chatOpenQuota.deleteMany({ where: { userId, kind } });
    else await this.db.chatOpenQuota.upsert({ where: { userId_kind: { userId, kind } }, create: { userId, kind, perHour }, update: { perHour } });
  }
}
