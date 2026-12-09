import { createHash } from 'node:crypto';
import { ATTACHMENT_LIMITS, SUPPORT_MAX_ATTACHMENTS } from '@termhub/mobile-api';
import type { SupportAttachment, SupportAttachmentKind, SupportTicketsRepository } from '../db/repositories/support-tickets.js';
import type { AttachmentStore } from '../chat/attachments/store.js';
import { sanitiseFileName } from '../chat/attachments/upload.js';
import { sniff } from '../chat/attachments/sniff.js';
import { HttpError, badRequest } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { msg } from '../i18n/index.js';

/** Any file the chat's sniffer does not know (a .zip, a .doc, a log with an odd extension): a download only. */
export const OTHER_FILE_LIMIT = 20 * 1024 * 1024;
export const OTHER_FILE_MIME = 'application/octet-stream';
/** Attachments one ticket may carry: the contract's, so the app counts the same. */
export const MAX_TICKET_ATTACHMENTS = SUPPORT_MAX_ATTACHMENTS;

export interface SupportUploadDeps {
  repo: Pick<SupportTicketsRepository, 'createAttachment' | 'usageBytes'>;
  /** Keyed by organization: `<dir>/.support/<organization_id>/<id>`. */
  store: Pick<AttachmentStore, 'write' | 'remove'>;
  quotaBytes: number;
}

const mb = (n: number): string => `${Math.round(n / (1024 * 1024))} MB`;

/** The kind and MIME of a portal upload: the chat's sniffer, then `file` for anything else. Pure. */
export function classify(body: Uint8Array, name: string): { kind: SupportAttachmentKind; mime: string; limit: number } {
  const sniffed = sniff(body, name);
  if (sniffed && !('refused' in sniffed)) return { kind: sniffed.kind, mime: sniffed.mime, limit: ATTACHMENT_LIMITS[sniffed.kind] };
  return { kind: 'file', mime: OTHER_FILE_MIME, limit: OTHER_FILE_LIMIT };
}

/**
 * TER-1248: stores one portal upload, unbound until its ticket is sent. Limit per kind, then the
 * organization's quota, then the file (temp + rename), then the row; a row that cannot be written takes its
 * file with it. Logs nothing about the content.
 */
export async function storeSupportUpload(deps: SupportUploadDeps, input: { orgId: string; userId: string; name: string; body: unknown }): Promise<SupportAttachment> {
  if (!Buffer.isBuffer(input.body)) throw badRequest('Envie o arquivo como corpo binário');
  const body = input.body;
  if (body.length === 0) throw badRequest('Arquivo vazio');
  const name = sanitiseFileName(input.name);
  const { kind, mime, limit } = classify(body, name);
  if (body.length > limit) throw new HttpError(413, msg('Arquivo maior que o limite de {{size}}', { size: mb(limit) }), 'ATTACHMENT_TOO_LARGE');
  const used = await deps.repo.usageBytes(input.orgId);
  if (used + body.length > deps.quotaBytes) throw new HttpError(413, 'O espaço de anexos da organização acabou', 'ATTACHMENT_QUOTA');
  const id = newId();
  const sha256 = createHash('sha256').update(body).digest('hex');
  await deps.store.write(input.orgId, id, body);
  try {
    return await deps.repo.createAttachment({ id, organization_id: input.orgId, uploaded_by: input.userId, name, mime, kind, bytes: body.length, sha256 });
  } catch (err) {
    await deps.store.remove(input.orgId, id).catch(() => undefined);
    throw err;
  }
}
