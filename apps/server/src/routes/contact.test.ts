import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import type { Mail } from '../email/mailer.js';
import { applyErrorHandler } from '../lib/errors.js';
import { contactBody, contactRoutes, resetContactLimits } from './contact.js';

const base = {
  name: 'Ana Lima',
  email: 'Ana@Empresa.com ',
  company: 'Empresa SA',
  team_size: '11-50',
  message: 'Queremos o portal de suporte.\nPodemos conversar?',
  locale: 'pt',
};

function buildApp(opts: { to?: string[]; send?: (mail: Mail) => Promise<void>; owner?: { email: string; locale: string | null } | null } = {}) {
  const app = Fastify();
  applyErrorHandler(app);
  const created: unknown[] = [];
  const notified: string[] = [];
  const sent: Mail[] = [];
  const repos = {
    contactRequests: {
      create: vi.fn(async (input: Record<string, unknown>) => {
        created.push(input);
        return { id: 'c1', ...input };
      }),
      markNotified: vi.fn(async (id: string) => {
        notified.push(id);
      }),
      list: async () => [],
      delete: async () => true,
    },
    users: { findFirstOwner: async () => (opts.owner === undefined ? { email: 'dono@exemplo.com', locale: 'en' } : opts.owner) },
  } as unknown as Repositories;
  const mailer = { send: opts.send ?? (async (mail: Mail) => void sent.push(mail)) };
  app.register((instance) => contactRoutes(instance, repos, { mailer, to: opts.to ?? [] }), { prefix: '/api/contact' });
  return { app, created, notified, sent, repos };
}

/** The e-mail goes out after the answer; let the pending promise chain run. */
const settle = () => new Promise((r) => setTimeout(r, 10));

beforeEach(() => resetContactLimits());

describe('contactBody', () => {
  it('trims and lowercases the e-mail', () => {
    expect(contactBody.parse(base).email).toBe('ana@empresa.com');
  });

  it('accepts any domain, not only Gmail', () => {
    expect(contactBody.safeParse({ ...base, email: 'ti@corp.com.br' }).success).toBe(true);
  });

  it('rejects an unknown team size, an empty message and a filled honeypot', () => {
    expect(contactBody.safeParse({ ...base, team_size: '7' }).success).toBe(false);
    expect(contactBody.safeParse({ ...base, message: '   ' }).success).toBe(false);
    expect(contactBody.safeParse({ ...base, website: 'http://spam' }).success).toBe(false);
  });
});

describe('POST /api/contact', () => {
  it('stores the request, answers 201 and e-mails the configured address with Reply-To', async () => {
    const { app, created, notified, sent } = buildApp({ to: ['vendas@exemplo.com'] });
    const res = await app.inject({ method: 'POST', url: '/api/contact', payload: base });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ ok: true });
    expect(created).toEqual([{ name: 'Ana Lima', email: 'ana@empresa.com', company: 'Empresa SA', team_size: '11-50', message: base.message, locale: 'pt' }]);
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('vendas@exemplo.com');
    expect(sent[0].replyTo).toBe('ana@empresa.com');
    expect(sent[0].subject).toContain('Empresa SA');
    expect(sent[0].text).toContain('Podemos conversar?');
    expect(notified).toEqual(['c1']);
  });

  it('falls back to the first admin, in their language', async () => {
    const { app, sent } = buildApp();
    await app.inject({ method: 'POST', url: '/api/contact', payload: base });
    await settle();
    expect(sent.map((m) => m.to)).toEqual(['dono@exemplo.com']);
    expect(sent[0].subject).toBe('New termhub for teams contact: Empresa SA');
  });

  it('keeps the request when the e-mail fails', async () => {
    const { app, created, notified } = buildApp({ to: ['vendas@exemplo.com'], send: async () => { throw new Error('smtp down'); } });
    const res = await app.inject({ method: 'POST', url: '/api/contact', payload: base });
    expect(res.statusCode).toBe(201);
    await settle();
    expect(created).toHaveLength(1);
    expect(notified).toEqual([]);
  });

  it('answers 400 and stores nothing when the honeypot is filled', async () => {
    const { app, created } = buildApp();
    const res = await app.inject({ method: 'POST', url: '/api/contact', payload: { ...base, website: 'x' } });
    expect(res.statusCode).toBe(400);
    expect(created).toEqual([]);
  });

  it('answers 429 after five messages from the same address in an hour', async () => {
    const { app } = buildApp();
    for (let i = 0; i < 5; i++) expect((await app.inject({ method: 'POST', url: '/api/contact', payload: base })).statusCode).toBe(201);
    const res = await app.inject({ method: 'POST', url: '/api/contact', payload: base });
    expect(res.statusCode).toBe(429);
  });
});
