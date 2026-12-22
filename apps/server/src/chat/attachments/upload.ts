import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { ATTACHMENT_LIMITS, type AttachmentKind, type ChatAttachment } from '@termhub/mobile-api';
import { toPublicAttachment, type ChatAttachmentsRepo } from '../../db/repositories/chat-attachments.js';
import type { ChatConversation } from '../../db/repositories/chat.js';
import type { User } from '../../db/repositories/types.js';
import { HttpError, badRequest } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { languageHints } from '../../lib/whisper.js';
import type { ExtractionQueue } from './queue.js';
import { sniff } from './sniff.js';
import type { AttachmentStore } from './store.js';
import { msg, tk } from '../../i18n/index.js';

/** The largest accepted kind (audio/video, 64 MB): the per-route body limit for both upload routes. */
export const UPLOAD_BODY_LIMIT = 64 * 1024 * 1024;

export interface UploadDeps {
  repo: Pick<ChatAttachmentsRepo, 'create' | 'usageBytes'>;
  store: Pick<AttachmentStore, 'write' | 'remove'>;
  queue: Pick<ExtractionQueue, 'enqueue'>;
  quotaBytes: number;
  /** `ChatService.conversationFor`: the project's conversation or the user's general one (404 for a project not theirs). */
  conversationFor(user: User, projectId: string | null): Promise<ChatConversation>;
}

export interface UploadInput {
  name: string;
  projectId: string | null;
  body: unknown;
  log: Pick<FastifyBaseLogger, 'info'>;
  /** The request's `Accept-Language`: the language the client shows, the first hint for a clip's transcription (TER-1096). */
  acceptLanguage?: string | string[];
}

const KIND_LABEL: Record<AttachmentKind, string> = {
  image: tk('imagem'),
  pdf: tk('PDF'),
  docx: tk('documento Word'),
  xlsx: tk('planilha Excel'),
  audio: tk('áudio'),
  video: tk('vídeo'),
  text: tk('texto'),
};
/** "10 MB", "2 GB": whole units, GB from 1024 MB up. */
const mb = (n: number): string => {
  const inMb = n / (1024 * 1024);
  return inMb >= 1024 ? `${Math.round(inMb / 1024)} GB` : `${Math.round(inMb)} MB`;
};

/** The original name, for display only: control characters and path separators become "_". Never part of a path. */
export function sanitiseFileName(name: string): string {
  const cleaned = name.replace(/[\x00-\x1f\x7f/\\]/g, '_').trim().slice(0, 200);
  return cleaned.length > 0 ? cleaned : 'arquivo';
}

/**
 * The upload, in the spec's order of checks (§5.3), stopping at the first failure: kind by magic
 * bytes, per-kind limit, quota, the file (temp + rename), the row, the queue. A row that cannot be
 * inserted takes its file with it. Logs metadata only.
 */
export async function storeUpload(deps: UploadDeps, user: User, input: UploadInput): Promise<ChatAttachment> {
  if (!Buffer.isBuffer(input.body)) throw badRequest('Envie o arquivo como corpo binário');
  const body = input.body;
  if (body.length === 0) throw badRequest('Arquivo vazio');
  const name = sanitiseFileName(input.name);
  const conversation = await deps.conversationFor(user, input.projectId);

  const sniffed = sniff(body, name);
  if (sniffed === null) throw new HttpError(415, 'Tipo de arquivo não suportado', 'ATTACHMENT_TYPE');
  if ('refused' in sniffed) throw new HttpError(415, 'Envie como .docx/.xlsx', 'ATTACHMENT_TYPE');
  const limit = ATTACHMENT_LIMITS[sniffed.kind];
  if (body.length > limit) throw new HttpError(413, msg('Arquivo maior que o limite de {{size}} para {{kind}}', { size: mb(limit), kind: msg(KIND_LABEL[sniffed.kind]) }), 'ATTACHMENT_TOO_LARGE');
  const used = await deps.repo.usageBytes(user.id);
  if (used + body.length > deps.quotaBytes) throw new HttpError(413, msg('Espaço de anexos esgotado (limite de {{size}})', { size: mb(deps.quotaBytes) }), 'ATTACHMENT_QUOTA');

  const id = newId();
  // Kept until the transcription replaces the meta: the queue (and a retry) reads them off the row.
  const hints = sniffed.kind === 'audio' || sniffed.kind === 'video' ? languageHints(input.acceptLanguage, user.locale) : [];
  const sha256 = createHash('sha256').update(body).digest('hex');
  await deps.store.write(user.id, id, body);
  let row;
  try {
    row = await deps.repo.create({ id, user_id: user.id, conversation_id: conversation.id, name, mime: sniffed.mime, kind: sniffed.kind, bytes: body.length, sha256, meta: hints.length > 0 ? { language_hints: hints } : null });
  } catch (err) {
    // No row, no file: a file nobody can reach must not sit on the volume until the sweep finds it.
    await deps.store.remove(user.id, id).catch(() => undefined);
    throw err;
  }
  deps.queue.enqueue(id);
  input.log.info({ attachmentId: id, conversationId: conversation.id, kind: sniffed.kind, bytes: body.length }, 'chat attachment stored');
  return toPublicAttachment(row);
}

/**
 * Download headers (spec §3): images preview inline (they are the only kinds ever served inline),
 * everything else downloads; nothing is sniffed by the browser and nothing in it can run.
 */
export function downloadHeaders(row: { name: string; mime: string; kind: AttachmentKind | 'file' }): Record<string, string> {
  const ascii = row.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const disposition = row.kind === 'image' ? 'inline' : 'attachment';
  return {
    'content-type': row.mime,
    'content-disposition': `${disposition}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(row.name)}`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': 'sandbox',
    'cache-control': 'private, max-age=3600',
  };
}

/**
 * The one byte range a `Range` header asks of a file of `size` bytes (TER-1362): Safari plays a video only
 * from a server that answers ranges. Null when there is none to honour (absent, malformed, several):
 * the whole file is then a valid answer. Ends are inclusive.
 */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') {
    const last = Number(m[2]);
    return last === 0 || size === 0 ? 'unsatisfiable' : { start: Math.max(0, size - last), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (m[2] !== '' && Number(m[2]) < start) return null;
  return start >= size ? 'unsatisfiable' : { start, end };
}
