import type { FastifyBaseLogger } from 'fastify';
import type { AccessAllowlist } from '../cloudflare/access.js';
import { config } from '../config.js';
import type { Role } from '../db/repositories/roles.js';
import type { User } from '../db/repositories/types.js';
import type { Mail, Mailer } from '../email/mailer.js';
import { inviteMail } from '../email/templates.js';
import { localeOf } from '../i18n/index.js';

/** Outcome of the two side effects of an invite; the user row itself is never rolled back. */
export interface InviteSideEffects {
  access: { configured: boolean; synced: boolean; error?: string };
  mail: { sent: boolean; error?: string };
}

export interface InviteDeps {
  mailer: Mailer;
  access: AccessAllowlist;
}

export function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Allowlists the e-mail (Cloudflare Access, when configured) and sends the invite; failures are reported,
 * not thrown (the user already exists). Shared by Settings → Usuários and the organizations (TER-1247).
 */
export async function sendInvite(deps: InviteDeps, user: User, role: Role, invitedBy: string, log: FastifyBaseLogger, mail?: (accessAllowlisted: boolean) => Mail): Promise<InviteSideEffects> {
  const out: InviteSideEffects = { access: { configured: !!config.cloudflareAccess, synced: false }, mail: { sent: false } };
  if (config.cloudflareAccess) {
    try {
      await deps.access.add(user.email);
      out.access.synced = true;
    } catch (err) {
      out.access.error = errMessage(err);
      log.warn({ err, userId: user.id }, 'invite: cloudflare access allowlist failed');
    }
  }
  try {
    await deps.mailer.send(mail ? mail(out.access.synced) : inviteMail(user.email, { invitedBy, appUrl: config.publicUrl, roleLabel: role.label, accessAllowlisted: out.access.synced }, localeOf(user.locale)));
    out.mail.sent = true;
  } catch (err) {
    out.mail.error = errMessage(err);
    log.warn({ err, userId: user.id }, 'invite: e-mail failed');
  }
  return out;
}
