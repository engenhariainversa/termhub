import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Repositories } from '../db/repositories/index.js';
import { toPublicAttachment, type AttachmentRow } from '../db/repositories/chat-attachments.js';
import type { ChatService } from '../chat/service.js';
import type { ExtractionQueue } from '../chat/attachments/queue.js';
import type { AttachmentStore } from '../chat/attachments/store.js';
import { UPLOAD_BODY_LIMIT, downloadHeaders, parseRange, storeUpload, type UploadDeps } from '../chat/attachments/upload.js';
import { conflict, notFound } from '../lib/errors.js';

export interface ChatAttachmentDeps {
  service: Pick<ChatService, 'conversationFor'>;
  store: AttachmentStore;
  queue: Pick<ExtractionQueue, 'enqueue'>;
  quotaBytes: number;
  /** A row "try again" put back to pending, for every open screen (`attachment_status`). */
  onRetry?: (row: AttachmentRow) => void;
}

export const uploadQuery = z.object({ name: z.string().min(1).max(200), project_id: z.string().min(1).max(64).optional() });
/** Id-shaped or nothing: this is also the guard that keeps a param out of any path. */
export const attachmentIdParam = z.object({ id: z.string().regex(/^[a-z0-9]{1,64}$/) });
const attachmentNotFound = () => notFound('Anexo não encontrado');

/**
 * Every content type becomes a Buffer, in this plugin only: an upload is bytes, whatever the client
 * labels them. The inherited `text/plain` and JSON parsers are dropped here (plugin-scoped): the
 * first would hand a `.txt` upload over as a string, the second would JSON.parse up to 64 MB of a
 * body that is then only sniffed. `storeUpload` still refuses anything that is not a Buffer.
 */
export function registerRawBody(app: FastifyInstance): void {
  app.removeContentTypeParser(['text/plain', 'application/json']);
  app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: UPLOAD_BODY_LIMIT }, (_req, body, done) => done(null, body));
}

export function uploadDepsOf(repos: Repositories, deps: ChatAttachmentDeps): UploadDeps {
  return { repo: repos.chatAttachments, store: deps.store, queue: deps.queue, quotaBytes: deps.quotaBytes, conversationFor: (u, p) => deps.service.conversationFor(u, p) };
}

/**
 * Download, status and delete — shared by the web and the mobile plugin. Every lookup is by id and
 * the request's own user (spec §5.3): a miss, a stranger's row and another conversation's row all
 * answer the same 404.
 */
export function registerAttachmentReadRoutes(app: FastifyInstance, repos: Repositories, deps: Pick<ChatAttachmentDeps, 'store' | 'queue' | 'onRetry'>): void {
  const { store } = deps;
  app.get('/:id', async (request, reply) => {
    const { id } = attachmentIdParam.parse(request.params);
    const row = await repos.chatAttachments.findForUser(id, request.scope.user.id);
    if (!row) throw attachmentNotFound();
    let file: Buffer;
    try {
      file = await store.read(row.user_id, row.id);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw notFound('O arquivo deste anexo não está mais disponível');
      throw err;
    }
    reply.headers({ ...downloadHeaders(row), 'accept-ranges': 'bytes' });
    const range = parseRange(request.headers.range, file.length);
    if (range === 'unsatisfiable') return reply.code(416).header('content-range', `bytes */${file.length}`).send(Buffer.alloc(0));
    if (range) return reply.code(206).header('content-range', `bytes ${range.start}-${range.end}/${file.length}`).send(file.subarray(range.start, range.end + 1));
    return reply.send(file);
  });

  app.get('/:id/status', async (request) => {
    const { id } = attachmentIdParam.parse(request.params);
    const row = await repos.chatAttachments.findForUser(id, request.scope.user.id);
    if (!row) throw attachmentNotFound();
    return { attachment: toPublicAttachment(row) };
  });

  /**
   * "Try again" on a transcription whisper could not do (TER-1035): sent or not, the row goes back to
   * pending and into the queue; its `attachment_status` arrives when whisper is done. `create`, like the upload.
   */
  app.post('/:id/retry', { config: { action: 'create' } }, async (request) => {
    const { id } = attachmentIdParam.parse(request.params);
    const user = request.scope.user;
    const row = await repos.chatAttachments.retryTranscription(id, user.id);
    if (!row) {
      const existing = await repos.chatAttachments.findForUser(id, user.id);
      throw existing ? conflict('Este anexo não pode ser processado de novo') : attachmentNotFound();
    }
    deps.onRetry?.(row);
    deps.queue.enqueue(row.id);
    return { attachment: toPublicAttachment(row) };
  });

  /** Only while unsent. `create`, the permission uploading needs: whoever can attach can remove the chip. */
  app.delete('/:id', { config: { action: 'create' } }, async (request) => {
    const { id } = attachmentIdParam.parse(request.params);
    const user = request.scope.user;
    const removed = await repos.chatAttachments.deleteUnsent(id, user.id);
    if (!removed) {
      const existing = await repos.chatAttachments.findForUser(id, user.id);
      throw existing ? conflict('Este anexo já foi enviado') : attachmentNotFound();
    }
    await store.remove(user.id, id);
    return { ok: true };
  });
}

/** `/api/chat/attachments` (spec 2026-09-26 §5.3), registered under the `chat` resource. */
export async function chatAttachmentRoutes(app: FastifyInstance, repos: Repositories, deps: ChatAttachmentDeps) {
  registerRawBody(app);
  const uploadDeps = uploadDepsOf(repos, deps);

  app.post('/', { bodyLimit: UPLOAD_BODY_LIMIT, config: { action: 'create' } }, async (request, reply) => {
    const { name, project_id } = uploadQuery.parse(request.query);
    const attachment = await storeUpload(uploadDeps, request.scope.user, { name, projectId: project_id ?? null, body: request.body, log: request.log, acceptLanguage: request.headers['accept-language'] });
    return reply.code(201).send({ attachment });
  });

  registerAttachmentReadRoutes(app, repos, deps);
}
