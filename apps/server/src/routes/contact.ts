import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Repositories } from '../db/repositories/index.js';
import { maskEmail, type Mailer } from '../email/mailer.js';
import { contactRequestMail } from '../email/templates.js';
import { localeOf } from '../i18n/index.js';
import { forbidden, HttpError, notFound } from '../lib/errors.js';
import { isAdmin } from '../auth/permissions.js';
import { SlidingWindow } from '../mobile/rate-limit.js';

/**
 * Contact form of the landing's /enterprise page (TER-1268). POST is public: termhub.dev posts here
 * through the proxy (nginx forwards termhub.dev/api/contact to the app, with its own per-IP budget),
 * like the waitlist. The message is stored first, then e-mailed to CONTACT_EMAIL_TO (or the
 * instance's first admin), with the sender as Reply-To; a failed e-mail never loses the message.
 * GET/DELETE list and remove the stored messages (Configurações → Contatos de empresas). They sit under
 * the "waitlist" guard, but only instance admins pass: a role granted waitlist:read still gets 403,
 * since these are sales leads with free-text messages, not sign-ups.
 */

export const TEAM_SIZES = ['1-10', '11-50', '51-200', '201-1000', '1000+'] as const;

/** Exported for the unit test: the public form's payload contract. */
export const contactBody = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().email().max(200),
  company: z.string().trim().min(1).max(160),
  team_size: z.enum(TEAM_SIZES),
  message: z.string().trim().min(1).max(4000),
  locale: z.enum(['pt', 'en', 'es']).default('pt'),
  /** honeypot: real people never fill it */
  website: z.string().max(0).optional(),
});

const idParam = z.object({ id: z.string().min(1).max(64) });

/** Per IP per hour: raw attempts (typos included) and stored messages, counted apart. */
const HOUR_MS = 60 * 60 * 1000;
const attempts = new SlidingWindow(HOUR_MS, 30);
const sent = new SlidingWindow(HOUR_MS, 5);

/** Test hook: the windows are module state. */
export function resetContactLimits() {
  attempts.reset();
  sent.reset();
}

export interface ContactDeps {
  mailer: Mailer;
  /** CONTACT_EMAIL_TO; empty = the instance's first admin */
  to: string[];
}

export async function contactRoutes(app: FastifyInstance, repos: Repositories, deps: ContactDeps) {
  app.post('/', { config: { public: true } }, async (request, reply) => {
    const tooMany = () => new HttpError(429, 'Muitos pedidos deste endereço. Tente de novo mais tarde.', 'RATE_LIMITED');
    if (!attempts.take(request.ip)) throw tooMany();
    const b = contactBody.parse(request.body);
    if (!sent.take(request.ip)) throw tooMany();
    const row = await repos.contactRequests.create({
      name: b.name, email: b.email, company: b.company, team_size: b.team_size, message: b.message, locale: b.locale,
    });
    request.log.info({ contact_request_id: row.id, locale: b.locale, team_size: b.team_size }, 'enterprise contact request');

    // after the answer: the person sees the confirmation whether or not SMTP is slow or down
    void (async () => {
      const configured = deps.to;
      const owner = configured.length ? null : await repos.users.findFirstOwner();
      const recipients = configured.length ? configured.map((email) => ({ email, locale: null as unknown })) : owner ? [{ email: owner.email, locale: owner.locale as unknown }] : [];
      for (const r of recipients) {
        await deps.mailer.send(
          contactRequestMail(r.email, { name: b.name, email: b.email, company: b.company, teamSize: b.team_size, message: b.message, locale: b.locale }, localeOf(r.locale)),
        );
      }
      if (recipients.length) await repos.contactRequests.markNotified(row.id);
      else request.log.warn({ contact_request_id: row.id }, 'enterprise contact request: no recipient');
    })().catch((err: unknown) =>
      request.log.error({ contact_request_id: row.id, err: err instanceof Error ? err.message : String(err), to: deps.to.map(maskEmail) }, 'enterprise contact e-mail failed'),
    );

    return reply.code(201).send({ ok: true });
  });

  const adminOnly = async (request: FastifyRequest) => {
    if (!(await isAdmin(repos, request.user))) throw forbidden();
  };

  app.get('/', { preHandler: adminOnly }, async () => ({ requests: await repos.contactRequests.list() }));

  app.delete('/:id', { preHandler: adminOnly }, async (request) => {
    const { id } = idParam.parse(request.params);
    if (!(await repos.contactRequests.delete(id))) throw notFound('Pedido não encontrado');
    return { ok: true };
  });
}
