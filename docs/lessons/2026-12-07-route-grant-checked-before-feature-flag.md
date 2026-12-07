---
symptom: "A route behind requireFeature answers 403 'Sem permissão' instead of 404 while the flag is off"
tags: [server, feature-flags, permissions, fastify]
evidence: fixed
card: TER-1247
pr: https://github.com/engenhariainversa/termhub/pull/627
agent: claude
date: 2026-12-07
---
## Cause

`requireFeature(flag)` was added as a `preHandler` hook of the route plugin (`app.addHook` inside
`orgRoutes`), and `POST /orgs` declared its grant through route `config: { resource: 'organizations', action: 'create' }`.
That `config.resource` is read by the **global** auth hook registered in `app.ts`, which runs before any
hook of the plugin. So, with the flag off, a person without the grant got 403 from the auth hook before
the feature gate could answer 404: the route's existence leaked, and the test "404 everywhere while the
flag is off" failed only for the routes that declared a resource.

## Fix

Do not declare `config.resource` on a route that must stay hidden behind a flag. Check the grant in a
route-level `preHandler` instead, which runs after the plugin's hooks (so after `requireFeature`):
`requireGrant(repos, resource, action)` in `apps/server/src/routes/orgs.ts`, built on `canAccess`.
Routes registered through `guarded(resource, plugin, prefix)` have the same order problem if the flag
gate lives inside the plugin.

## How to check

With the flag off, every route of the plugin answers 404, with or without the grant:
`npx vitest run src/routes/orgs.test.ts -t "404 everywhere"` in `apps/server`.
