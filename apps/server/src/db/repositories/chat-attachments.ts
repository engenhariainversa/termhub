import type { AttachmentKind, ChatAttachment } from '@termhub/mobile-api';
import type { PrismaClient } from '../prisma.js';
import { Prisma, type ChatAttachment as PrismaAttachment } from '../../generated/prisma/client.js';

/** The whole row. `extracted_text` never leaves the server except through `read_attachment` — and, for
 * an audio attachment, as its `transcript` (TER-1036): what the person said, shown back to them. */
export interface AttachmentRow extends ChatAttachment {
  user_id: string;
  conversation_id: string;
  message_id: string | null;
  sha256: string;
  extracted_text: string | null;
}

/** `meta.source` of a row `share_file` created (TER-1086): counted against the daily limit, never swept as unsent. */
export const SHARED_SOURCE = 'machine';

/** A video `share_file` published is evidence to be watched (TER-1362): never transcribed, unlike one the person sent. */
export const isSharedVideo = (row: { kind: AttachmentKind; meta?: Record<string, unknown> | null }): boolean => row.kind === 'video' && row.meta?.source === SHARED_SOURCE;

export interface CreateAttachmentInput {
  id: string;
  user_id: string;
  conversation_id: string;
  name: string;
  mime: string;
  kind: AttachmentKind;
  bytes: number;
  sha256: string;
  meta: Record<string, unknown> | null;
}

export interface ChatAttachmentsRepo {
  create(row: CreateAttachmentInput): Promise<AttachmentRow>;
  /** By id alone — for the extraction queue, which holds no user. Routes use `findForUser`. */
  findById(id: string): Promise<AttachmentRow | null>;
  findForUser(id: string, userId: string): Promise<AttachmentRow | null>;
  listForMessages(messageIds: string[]): Promise<AttachmentRow[]>;
  /** Binds the ids that are this user's, this conversation's, unsent and not an invalid file. Answers how many it bound. */
  attach(ids: string[], messageId: string, userId: string, conversationId: string): Promise<number>;
  /** Unbinds every attachment of one message (back to unsent), for the send that is about to delete that
   *  message on a race: `message_id` cascades on delete, and an upload the composer still shows must not
   *  go with it. Answers how many it unbound. */
  detach(messageId: string): Promise<number>;
  /** Null when the row is gone (deleted while its file was being parsed). */
  setExtracted(id: string, text: string | null, meta: Record<string, unknown> | null): Promise<AttachmentRow | null>;
  /** `reason` (a transcription's `TranscriptionReason`) lands in `meta.reason`, next to what meta already holds. */
  setFailed(id: string, code: string, reason?: string): Promise<AttachmentRow | null>;
  /**
   * A failed transcription of this user's goes back to pending, its attempt count and reason cleared,
   * for the person's "try again" (TER-1035). Null when the row is not theirs, not failed, or failed
   * for a reason a retry cannot change (an invalid file, audio whisper could not decode).
   */
  retryTranscription(id: string, userId: string): Promise<AttachmentRow | null>;
  deleteUnsent(id: string, userId: string): Promise<boolean>;
  usageBytes(userId: string): Promise<number>;
  /** How many files `share_file` published for this user since `since`, and their bytes (TER-1086). */
  sharedSince(userId: string, since: Date): Promise<{ files: number; bytes: number }>;
  /** Bumps `meta.attempts` of a pending row and answers the new count; null when the row is gone or no longer pending. */
  markAttempt(id: string): Promise<number | null>;
  /** Every pending row, or only the ones created before `olderThan`. */
  listPending(olderThan?: Date): Promise<AttachmentRow[]>;
  listStaleUnsent(olderThan: Date): Promise<AttachmentRow[]>;
  existingIds(ids: string[]): Promise<Set<string>>;
}

export const mapAttachment = (a: PrismaAttachment): AttachmentRow => ({
  id: a.id,
  user_id: a.userId,
  conversation_id: a.conversationId,
  message_id: a.messageId,
  name: a.name,
  mime: a.mime,
  kind: a.kind as AttachmentKind,
  bytes: a.bytes,
  sha256: a.sha256,
  status: a.status as AttachmentRow['status'],
  error_code: a.errorCode,
  extracted_text: a.extractedText,
  meta: (a.meta as Record<string, unknown> | null) ?? null,
  created_at: a.createdAt.toISOString(),
});

/** What a client sees: never the owner, the hash, the extracted text of a document, the queue's attempt
 * counter (`markAttempt`) or the transcription's language hints. An audio clip carries its `transcript` once it is ready, so the bubble can show
 * what was heard under the player; the other kinds go without the field. */
export function toPublicAttachment(row: AttachmentRow): ChatAttachment {
  const base = { id: row.id, name: row.name, mime: row.mime, kind: row.kind, bytes: row.bytes, status: row.status, error_code: row.error_code, meta: publicMeta(row.meta), created_at: row.created_at };
  return row.kind === 'audio' ? { ...base, transcript: row.status === 'ready' ? row.extracted_text : null } : base;
}

function publicMeta(meta: Record<string, unknown> | null): Record<string, unknown> | null {
  if (meta === null || !('attempts' in meta || 'language_hints' in meta)) return meta;
  const { attempts: _attempts, language_hints: _hints, ...rest } = meta;
  return rest;
}

/** The rule `attach` enforces in SQL, for the service's read-only pre-check (spec 2026-09-26 §5.5). */
export function isAttachable(row: AttachmentRow, conversationId: string): boolean {
  return row.conversation_id === conversationId && row.message_id === null && !(row.status === 'failed' && row.error_code === 'ATTACHMENT_INVALID');
}

const json = (meta: Record<string, unknown> | null) => (meta === null ? Prisma.DbNull : (meta as Prisma.InputJsonValue));
const ORDER = [{ createdAt: 'asc' as const }, { id: 'asc' as const }];

export class ChatAttachmentsRepository implements ChatAttachmentsRepo {
  constructor(private db: PrismaClient) {}

  async create(row: CreateAttachmentInput): Promise<AttachmentRow> {
    return mapAttachment(
      await this.db.chatAttachment.create({
        data: { id: row.id, userId: row.user_id, conversationId: row.conversation_id, name: row.name, mime: row.mime, kind: row.kind, bytes: row.bytes, sha256: row.sha256, meta: json(row.meta) },
      }),
    );
  }

  async findById(id: string): Promise<AttachmentRow | null> {
    const a = await this.db.chatAttachment.findUnique({ where: { id } });
    return a ? mapAttachment(a) : null;
  }

  async findForUser(id: string, userId: string): Promise<AttachmentRow | null> {
    const a = await this.db.chatAttachment.findFirst({ where: { id, userId } });
    return a ? mapAttachment(a) : null;
  }

  async listForMessages(messageIds: string[]): Promise<AttachmentRow[]> {
    if (messageIds.length === 0) return [];
    return (await this.db.chatAttachment.findMany({ where: { messageId: { in: messageIds } }, orderBy: ORDER })).map(mapAttachment);
  }

  async attach(ids: string[], messageId: string, userId: string, conversationId: string): Promise<number> {
    const r = await this.db.chatAttachment.updateMany({
      where: { id: { in: ids }, userId, conversationId, messageId: null, OR: [{ status: { not: 'failed' } }, { errorCode: null }, { errorCode: { not: 'ATTACHMENT_INVALID' } }] },
      data: { messageId },
    });
    return r.count;
  }

  async detach(messageId: string): Promise<number> {
    const r = await this.db.chatAttachment.updateMany({ where: { messageId }, data: { messageId: null } });
    return r.count;
  }

  async setExtracted(id: string, text: string | null, meta: Record<string, unknown> | null): Promise<AttachmentRow | null> {
    const r = await this.db.chatAttachment.updateMany({ where: { id }, data: { status: 'ready', extractedText: text, errorCode: null, meta: json(meta) } });
    return r.count === 0 ? null : this.findById(id);
  }

  async setFailed(id: string, code: string, reason?: string): Promise<AttachmentRow | null> {
    if (reason === undefined) {
      const r = await this.db.chatAttachment.updateMany({ where: { id }, data: { status: 'failed', errorCode: code } });
      return r.count === 0 ? null : this.findById(id);
    }
    const n = await this.db.$executeRaw`
      UPDATE "chat_attachments"
      SET status = 'failed', error_code = ${code}, meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('reason', ${reason}::text)
      WHERE id = ${id}`;
    return n === 0 ? null : this.findById(id);
  }

  async retryTranscription(id: string, userId: string): Promise<AttachmentRow | null> {
    // One statement: two taps (or two devices) re-queue it once; the queue's attempt cap starts over.
    const n = await this.db.$executeRaw`
      UPDATE "chat_attachments"
      SET status = 'pending', error_code = NULL, meta = NULLIF(COALESCE(meta, '{}'::jsonb) - 'attempts' - 'reason', '{}'::jsonb)
      WHERE id = ${id} AND user_id = ${userId} AND status = 'failed' AND error_code = 'TRANSCRIPTION_UNAVAILABLE' AND kind IN ('audio', 'video')`;
    return n === 0 ? null : this.findById(id);
  }

  async deleteUnsent(id: string, userId: string): Promise<boolean> {
    const r = await this.db.chatAttachment.deleteMany({ where: { id, userId, messageId: null } });
    return r.count > 0;
  }

  async usageBytes(userId: string): Promise<number> {
    const r = await this.db.chatAttachment.aggregate({ where: { userId }, _sum: { bytes: true } });
    return r._sum.bytes ?? 0;
  }

  async sharedSince(userId: string, since: Date): Promise<{ files: number; bytes: number }> {
    const r = await this.db.chatAttachment.aggregate({ where: { userId, createdAt: { gte: since }, meta: { path: ['source'], equals: SHARED_SOURCE } }, _sum: { bytes: true }, _count: { _all: true } });
    return { files: r._count._all, bytes: r._sum.bytes ?? 0 };
  }

  async markAttempt(id: string): Promise<number | null> {
    // One statement, so the count is right whatever else runs; written before the parse so a file that
    // kills the process still carries its attempt (the queue reads it on the next boot).
    const rows = await this.db.$queryRaw<{ attempts: number }[]>`
      UPDATE "chat_attachments"
      SET meta = jsonb_set(COALESCE(meta, '{}'::jsonb), '{attempts}', to_jsonb(COALESCE((meta->>'attempts')::int, 0) + 1))
      WHERE id = ${id} AND status = 'pending'
      RETURNING (meta->>'attempts')::int AS attempts`;
    return rows[0]?.attempts ?? null;
  }

  async listPending(olderThan?: Date): Promise<AttachmentRow[]> {
    return (await this.db.chatAttachment.findMany({ where: { status: 'pending', ...(olderThan ? { createdAt: { lt: olderThan } } : {}) }, orderBy: ORDER })).map(mapAttachment);
  }

  async listStaleUnsent(olderThan: Date): Promise<AttachmentRow[]> {
    return (await this.db.chatAttachment.findMany({ where: { messageId: null, createdAt: { lt: olderThan } }, orderBy: ORDER })).map(mapAttachment);
  }

  async existingIds(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.db.chatAttachment.findMany({ where: { id: { in: ids } }, select: { id: true } });
    return new Set(rows.map((r) => r.id));
  }
}
