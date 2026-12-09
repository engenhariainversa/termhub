import type { SweepDeps } from '../chat/attachments/sweep.js';
import type { SupportTicketsRepository } from '../db/repositories/support-tickets.js';

/**
 * TER-1248: the chat's hourly sweep (`sweepAttachments`) run over the support files. Its rows carry `user_id`, the
 * first path segment of the store; here that segment is the organization, so the adapter maps one onto the other.
 */
export function supportSweepRepo(repo: Pick<SupportTicketsRepository, 'existingAttachmentIds' | 'listStaleUnbound' | 'deleteUnbound'>): SweepDeps['repo'] {
  return {
    existingIds: (ids) => repo.existingAttachmentIds(ids),
    listStaleUnsent: (olderThan) => repo.listStaleUnbound(olderThan),
    deleteUnsent: (id, orgId) => repo.deleteUnbound(id, orgId),
  };
}
