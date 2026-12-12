import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Repositories } from '../db/repositories/index.js';
import { scoped } from '../auth/scope.js';
import { requireFeature } from '../features/flags.js';
import { HttpError } from '../lib/errors.js';
import { tk } from '../i18n/index.js';
import { createPipelineService, PipelineNotFound, type PipelineService } from '../pipeline/service.js';

const params = z.object({ id: z.string().min(1).max(64) });
const repoName = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).max(200);
const refresh = z.enum(['1', 'true']).optional().transform((v) => !!v);
const listQuery = z.object({ repo: repoName.optional(), refresh });
const detailQuery = z.object({ repo: repoName, number: z.coerce.number().int().positive().max(10_000_000), refresh });

/**
 * TER-1344: the project's Pipeline tab (spec 2026-12-12-pipeline-monitor-spike §4.2), mounted under
 * /api/projects behind the `pipeline_monitor` flag. Read-only; GitHub is read on demand with the project
 * integration's token, behind the service's short cache.
 */
export async function pipelineRoutes(app: FastifyInstance, repos: Repositories, deps: { service?: PipelineService } = {}) {
  const service = deps.service ?? createPipelineService({ repos });
  const gate = { preHandler: requireFeature('pipeline_monitor', repos) };
  const notFound = () => new HttpError(404, tk('Pull request não encontrado'), 'NOT_FOUND');

  app.get('/:id/pipeline', gate, async (request) => {
    const { id } = params.parse(request.params);
    const q = listQuery.parse(request.query ?? {});
    const { project } = await scoped(repos, request).project(id);
    try {
      return await service.list(project, { repo: q.repo, refresh: q.refresh });
    } catch (e) {
      if (e instanceof PipelineNotFound) throw new HttpError(404, tk('Repositório não encontrado'), 'NOT_FOUND');
      throw e;
    }
  });

  app.get('/:id/pipeline/pr', gate, async (request) => {
    const { id } = params.parse(request.params);
    const q = detailQuery.parse(request.query ?? {});
    const { project } = await scoped(repos, request).project(id);
    try {
      return await service.detail(project, { repo: q.repo, number: q.number, refresh: q.refresh });
    } catch (e) {
      if (e instanceof PipelineNotFound) throw notFound();
      throw e;
    }
  });
}
