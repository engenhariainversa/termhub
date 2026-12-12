import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db/repositories/index.js';
import { applyErrorHandler } from '../lib/errors.js';
import { PipelineNotFound, type PipelineService } from '../pipeline/service.js';
import { pipelineRoutes } from './pipeline.js';

function build(opts: { flag?: boolean } = {}) {
  const app = Fastify();
  applyErrorHandler(app);
  const user = { id: 'me', name: 'Bia', email: 'b@x.com', role_id: 'role_admin', locale: null };
  app.addHook('preHandler', async (request) => {
    request.user = user as never;
    request.scope = { user: user as never, viewAs: { kind: 'self' }, ownerId: 'me', createAs: 'me' };
  });
  const projects = { p1: { id: 'p1', key: 'TER', owner_id: 'me' }, p2: { id: 'p2', key: 'OTH', owner_id: 'other' } } as Record<string, unknown>;
  const repos = {
    projects: { findById: vi.fn(async (id: string) => projects[id]) },
    featureFlags: { overrideFor: vi.fn(async () => null), instanceValue: vi.fn(async () => opts.flag ?? true) },
  } as unknown as Repositories;
  const service = {
    list: vi.fn(async (_p: unknown, o: { repo?: string }) => {
      if (o.repo === 'x/y') throw new PipelineNotFound();
      return { repos: [], repo: null, prs: [], others: [], fetched_at: null, rate_limit_remaining: null };
    }),
    detail: vi.fn(async (_p: unknown, o: { number: number }) => {
      if (o.number === 404) throw new PipelineNotFound();
      return { ok: o.number };
    }),
  } as unknown as PipelineService;
  void app.register((a) => pipelineRoutes(a, repos, { service }), { prefix: '/projects' });
  return { app, service };
}

describe('pipeline routes (TER-1344)', () => {
  it('answer 404 while the flag is off', async () => {
    const { app, service } = build({ flag: false });
    expect((await app.inject({ url: '/projects/p1/pipeline' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/projects/p1/pipeline/pr?repo=o/r&number=1' })).statusCode).toBe(404);
    expect(service.list).not.toHaveBeenCalled();
  });

  it('lists a project in scope, passing the repo and the refresh', async () => {
    const { app, service } = build();
    const res = await app.inject({ url: '/projects/p1/pipeline?repo=o/r&refresh=1' });
    expect(res.statusCode).toBe(200);
    expect(service.list).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), { repo: 'o/r', refresh: true });
  });

  it('404s a project outside the scope and an unknown repository; 400s a bad repo name', async () => {
    const { app, service } = build();
    expect((await app.inject({ url: '/projects/p2/pipeline' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/projects/p1/pipeline?repo=x/y' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/projects/p1/pipeline?repo=../../etc' })).statusCode).toBe(400);
    expect(service.list).toHaveBeenCalledTimes(1);
  });

  it('opens one PR, and 404s one GitHub does not list', async () => {
    const { app } = build();
    expect((await app.inject({ url: '/projects/p1/pipeline/pr?repo=o/r&number=7' })).json()).toEqual({ ok: 7 });
    expect((await app.inject({ url: '/projects/p1/pipeline/pr?repo=o/r&number=404' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/projects/p1/pipeline/pr?repo=o/r' })).statusCode).toBe(400);
  });
});
