# Spike: a pipeline tab per project (CI, deploy, OTA, releases) — TER-1331

Written on 2026-12-12 against `main` at `b145d7ce`. Research only, no code changes.

**Scope, in Pedro's words (2026-12-12):** "uma aba ali ao lado de Terminals e ao abrir mostra um
painel parecido com o do github. não precisa ser real time e nem mostrar logs, mas de forma que eu
consiga ver os PRs que estão com o CI CD rodando e ver o detalhe de cada pipeline."

So **phase 1** is a read-only *Pipeline* tab, placed right after *Terminais* in the project. It lists
the PRs whose CI/CD is running, plus the recent ones. Opening one shows its pipeline: workflow runs,
their jobs, and each job's steps, with status and duration, laid out like GitHub Actions' run page.
It is not real time and shows no logs. **Phase 2** adds what the first draft of this spike proposed
on top of that: pipeline alerts, a single per-commit follower that replaces `gh` polling in tabs, a
persisted read model, production truth, webhooks and machine metrics.

**CLIs covered:** phase 1 does not touch any agent: it reads GitHub for a project, whatever CLI its
tabs run. N/A. Phase 2's follower does (section 8): Claude Code ✅ · Codex ✅ · Cursor ⚠️ · Gemini ⚠️.
Cursor and Gemini have no tab MCP (`docs/agent-cli-parity.md`), so they would be woken by a typed line
but could not register the wait themselves. A card for that gap will be opened with phase 2.

**Impact on other users:** nothing changes for anyone until the tab is released. It ships behind the
`pipeline_monitor` flag. Once released, the tab shows only in projects with a GitHub repository in
Setup. It reads with the token the project already has, and only while someone has the tab open,
so a person who never opens it spends no GitHub requests. Nothing assumes jarvis, blue/green or xprem.

## 1. Summary

- **What exists:** termhub already reads GitHub Actions, but only for *PRs of cards* and only to drive
  automation. The CI sync (`ci/sync.ts`, every 60 s) lists PRs with an ETag, reads the runs of watched
  heads, and follows the merge commit's deploy and release workflows (`automation/release.ts`). The
  Progress panel shows a one-word CI/deploy badge per card PR. There is no screen of the pipeline
  itself, and no jobs or steps are shown anywhere.
- **Phase 1 recommendation:** read GitHub **on demand** when the tab is opened (and on the refresh
  button), behind a short per-repository server cache. No new table, no background job, no webhook.
  Two server routes: the PR list and one PR's pipeline. Two web views: list and detail.
- **Cost:** opening the tab costs 2–4 GitHub requests per repository. Opening a PR's detail costs
  1 + (number of runs) requests. Both are cached 30 s, so ten people (or ten reloads) cost the same as
  one.
- **Estimate, phase 1:** **5–7 working days** for server and web, plus **3–4 days** for the same tab in
  the mobile app if wanted. Phase 2 is 15–21 days, in independent slices.

## 2. What already exists

| Piece | Where | Reusable for the tab |
|---|---|---|
| GitHub CI client | `integrations/github-ci.ts` | pulls (ETag), runs by head sha, jobs of a run with steps and `runner_name`, typed rate-limit errors. Needs: step and job times, runs list by repo, `pull_requests` on runs |
| Repo entries | `automation/repo-entry.ts`, `setup/repos.ts` | the repositories of a project (multi-repo) and their token via `githubAccess` (`automation/merge.ts`) |
| Rules | `ci/rules.ts` | `latestPerWorkflow` (re-runs), `FAILED`, `deployOf` (cancelled deploy = superseded), `matchesWorkflow`, `refsIn` (card refs in a PR) |
| PR ↔ card links | `task_pull_requests` (CI sync) | the card chip on each PR row, when the project has the CI sync running |
| GitHub status | `integrations/github-status.ts` | a banner when Actions is degraded |
| Delivery setup | `setup/schema.ts` `deploy_workflow`, `automation.release_workflows` | tag the deploy and release runs (OTA, agent publish, TestFlight) in the detail |
| Progress panel | `apps/web/src/components/ProgressPanel.tsx`, `lib/progress.ts` | status labels and colors to keep both screens consistent |

What the tab needs that does not exist: a route that lists PRs with their runs regardless of cards, a
route for one PR's runs → jobs → steps with durations, and the two views.

## 3. Phase 1 data: options

| | **A. On demand + 30 s cache** | B. Persisted read model, background pass | C. Webhooks |
|---|---|---|---|
| Fits "not real time" | yes: refresh on open and on a button | more than needed | far more than needed |
| GitHub cost | only while someone looks | every minute for every enabled project | ~0, but setup per repo or a GitHub App |
| New infra | none | 2 tables, migration, retention, scheduler pass | public path past Cloudflare Access, HMAC, secrets |
| History beyond GitHub's | no (GitHub keeps 90 days anyway) | yes | yes |
| Effort | lowest | +4–5 d | +4–6 d on top of B |

**Recommendation: A.** It answers exactly what was asked, and costs nothing for projects nobody looks
at. B and C stay in phase 2, where alerts need data that is there even when nobody has the tab open.

## 4. Phase 1 design

### 4.1 GitHub calls (per repository of the project)

1. `GET /repos/{r}/pulls?state=open&per_page=30` with ETag (already `listPulls`, which today lists
   `state=all`; the same call can serve: it is sorted by `updated`, so it holds the open PRs and the
   recently merged or closed ones).
2. `GET /repos/{r}/actions/runs?per_page=100&created=>={now-7d}` — one call returns the recent runs of
   the whole repository, each with `head_sha`, `head_branch`, `event`, `status`, `conclusion`,
   `run_attempt`, `run_started_at`, `updated_at`, `html_url` and `pull_requests[]` (number, head and
   base). Runs are grouped by PR:
   - by `pull_requests[].number`, which is filled for runs of PRs in the same repository;
   - by `head_sha` = the PR's head, for PRs from forks, where `pull_requests` comes back empty;
   - by `head_sha` = the PR's `merge_commit_sha`, for the `push` runs on the base branch after the
     merge: the deploy, OTA and release workflows. This way a merged PR shows its CI *and* its CD in
     the same pipeline, which is the "CI CD" Pedro asked for.

   Runs that belong to no PR (a manual dispatch, a schedule, a push straight to main) go in an "Outras
   execuções" group, so nothing running is hidden.
3. Detail only: `GET /repos/{r}/actions/runs/{id}/jobs?filter=latest&per_page=100` per run of the PR
   (already `runJobs`). Extend it to keep `started_at`/`completed_at` of jobs and steps, plus `number`
   and `html_url`. A run with more than 100 jobs (matrix) shows the first 100 and a link to GitHub.

The cache key is (repository, call, params), the TTL 30 s. A refresh in the UI skips the cache once
per 10 s at most, so a person mashing the button costs one call. Rate limit and auth errors reuse
`GithubCiError` and `ci/sync.ts`'s pt-BR messages. A rate-limited repository answers with the reset
time and the last cached data.

### 4.2 Server routes

A route plugin `pipeline`, registered through `guarded('projects', …)` and loaded through
`scoped(repos, request).project(id)`. Inputs are validated with zod.

- `GET /api/projects/:id/pipeline?repo=&state=running|recent|all` returns
  `{ repos: [{ repo, error? }], prs: [...], others: [...], fetched_at, github_degraded }`.
  Each PR has `number`, `title`, `url`, `author`, `head_ref`, `head_sha`, `base_ref`, `state`,
  `merged_at`, `card` (`ref` and url, from `task_pull_requests` or `refsIn`) and `status`
  (queued | running | passed | failed | cancelled). Each of its workflow runs has `id`, `name`,
  `event`, `kind` (ci | deploy | release, from the setup), `status`, `conclusion`, `attempt`,
  `started_at`, `duration_ms` and `url`.
  - "running": PRs with any run queued or in progress, and merged PRs whose deploy or release is
    still running.
  - "recent": PRs updated in the last 7 days, at most 30.
- `GET /api/projects/:id/pipeline/:repo/pr/:number` returns the PR with its runs (latest attempt per
  workflow, plus older attempts collapsed), each with jobs `{ name, status, conclusion, started_at,
  duration_ms, runner_name, url, steps: [{ number, name, status, conclusion, duration_ms }] }`.

No log text is read or returned. "Ver no GitHub" links open the run or job page for that.

### 4.3 Screen (web)

A new section `pipeline` in `ProjectPage`'s `SECTIONS`, right after `terminals`, labelled
`tk('Pipeline')`. It uses the full page width, per the layout rule. The list and the detail use
GitHub's status vocabulary (queued, in progress, success, failure, cancelled, skipped) with the same
icons and colors as the Progress badges.

**List** (`/projects/:id/pipeline`):

```
Pipeline                        [repo: termhub ▾]  [Rodando | Recentes | Todos]   atualizado há 20 s ⟳
──────────────────────────────────────────────────────────────────────────────────────────────────────
● Rodando
  🟡 #651  Docs: spike for a per-project pipeline monitor   TER-1331   pedro → main   check ▶ 2m10s
  🟡 #648  Chat: proposed reply …  (mesclado)                TER-1309   main 3aa9a3c
             CI e Deploy ⏳ na fila 4m · Publish mobile OTA ▶ 1m30s
○ Recentes
  ✅ #650  Owner profile: cross-project precedent           TER-1319   check ✅ 3m · deploy ✅ 6m40s
  ❌ #646  Mobile: ticket dashboard …                       TER-1294   check ❌ typecheck
  ⤼ #645  Docs: CarPlay voice mode spike                    TER-1316   deploy cancelado (substituído)
○ Outras execuções
  ✅ DB backup (schedule)  há 3 h  4m12s
```

**Detail** (`/projects/:id/pipeline/:repo/:number`), GitHub's run summary laid out one PR at a time:

```
← Pipeline   #648  Chat: proposed reply the person sends with one tap    TER-1309   ver PR ↗
mesclado em main · 3aa9a3c · há 25 min
┌ CI ──────────────────────────────┐   ┌ CD (main, 3aa9a3c) ─────────────────────────────────────┐
│ ✅ CI e Deploy #1890  (pull_request) │   │ ⏳ CI e Deploy #1895  (push)   na fila 4m · tentativa 1    │
│    ✅ check / check        3m02s  │   │    ✅ check / check            2m55s                        │
│ ✅ ci-base-change #771     0m12s  │   │    ⏳ deploy                   aguardando runner              │
└──────────────────────────────────┘   │ ▶ Publish mobile OTA #212      1m30s                         │
                                       └──────────────────────────────────────────────────────────┘
▼ check / check   ✅ 3m02s   runner: GitHub Actions 12   ver job ↗
    ✅ Set up job                      2s
    ✅ actions/checkout@v4             4s
    ✅ npm ci                         48s
    ✅ prisma generate                 9s
    ✅ typecheck server             1m21s
    ✅ build web                      34s
    ⏭ Post cache                      skipped
▶ deploy   ⏳ queued 4m
```

- Each run shows a header with workflow, run number, event, attempt and total duration. Older
  attempts of the same workflow collapse under "tentativas anteriores".
- Jobs are rows that open their steps. A failed step is highlighted, and the failed job opens by
  default.
- Durations are `completed_at - started_at`. For a job in progress the duration is "até agora", and
  for a queued job it is the time in queue (`now - created_at`).
- A refresh button and "atualizado há N s". While the page is open, it refreshes on its own every
  60 s, but only if something is still queued or running. That is not real time, and it is cheap
  thanks to the cache.
- Dates and durations go through `apps/web/src/lib/format.ts`, and copy through `t()` with en/es
  entries.

### 4.4 Mobile app (optional in phase 1)

The same two views in `apps/mobile/src/features/pipeline`, with the contract in `packages/mobile-api`
and a mobile route under `/api/m/v1/projects/:id/pipeline…`. It is read-only, so no PIN. It can ship
after the web as a separate card.

## 5. Phase 1 estimate

| Item | Days |
|---|---|
| Client extensions (runs list by repo with `pull_requests`, job/step times), 30 s cache, grouping (PR, fork head, merge commit, others), routes + zod + scope, tests | 2–3 |
| Web: section after Terminais, list with filters and repo picker, detail with runs → jobs → steps, empty/error/rate-limit states, i18n pt-BR/en/es, tests | 3–4 |
| **Phase 1, web** | **5–7** |
| Mobile app (contract, route, two screens, tests) | 3–4 |

## 6. Phase 2 (after the tab is in use)

Ordered by value. Each slice ships on its own.

| Slice | Contents | Days |
|---|---|---|
| 2a. Read model | `pipeline_runs`/`pipeline_jobs` tables (backward compatible migration, 30-day retention), filled by a pass in the CI scheduler for projects that turn alerts on: the base branch runs list (ETag; 304s do not count against the rate limit), jobs only for runs in flight, every 15 s while something runs, 60 s otherwise. The tab reads from it when present, otherwise on demand | 4–5 |
| 2b. Production truth | "Em produção" block: the last successful deploy run's sha, cross-checked against an optional `version_url` per repo entry; termhub serves `{ ok, sha }` at `/api/health` (it already builds `VITE_BUILD_SHA`) | 1–2 |
| 2c. Alerts | new TER-1121 health signs, opt-in per project: `pipeline_queue_long` (queued > N min or > 50 % of `timeout-minutes`), `deploy_stale` (a deploy on an ancestor of the live sha, or `version_url` ≠ last deploy), `runner_offline` (jobs queued on labels no runner takes), `pipeline_failing_repeatedly` (same workflow + step on ≥ 2 of the last 5 runs); push + chat wake. A superseded deploy is never an alert | 2–3 |
| 2d. Single follower per commit | watch kind `commit` (`ci_passed/failed`, `deploy_ok/failed`, `release_ok/failed`, `superseded`, `queued_long`) read from 2a, at no GitHub cost; tab MCP tool `wait_for_pipeline` (Claude Code, Codex); the automatic run registers it after `pr_opened` and after a merge; the wake is a short typed line, sent only when the tab is idle or waiting in the background (works for any CLI); the automatic guard refuses `gh run watch` / `gh pr checks --watch` with a pointer to the tool. Today each waiting tab polls every 3–10 s on the person's token (360–1,200 req/h each), which is the likely cause of the exhausted rate limit | 4–5 |
| 2e. Webhook doorbell | optional per project: a repo webhook (`workflow_run`, `workflow_job`) created when the token has admin, HMAC-verified, past Cloudflare Access by a bypass path; a delivery only triggers a sync of that repo, and the state is always read back from the API, so lost or duplicated deliveries are harmless (GitHub does not retry failed deliveries). A GitHub App, with its own rate limit, is the later end state | 4–6 |
| 2f. Machine metrics | opt-in load/memory/disk in the agent heartbeat (agent release), shown next to a self-hosted runner's queued jobs and on the Máquinas page | 2–3 |
| | **Phase 2 total** | **17–24** |

Separate, small, and only for termhub's own repository: `deploy/blue-green.sh` should refuse to deploy
a sha that is an ancestor of the active color's sha (the re-run seen in TER-1308/1309). The tab only
*shows* such a run, and the guard belongs in the deploy itself (0.5 d).

## 7. Risks

- **Rate limit.** Phase 1 reads only while someone looks, with a 30 s cache and a throttled refresh.
  The response shows the token's remaining budget (`x-ratelimit-remaining`), so the person sees it
  before agents run it out. Phase 2d is the real fix.
- **Grouping misses.** A run whose `pull_requests` is empty and whose sha matches no PR head nor merge
  commit (a squash done outside GitHub, a force-push) lands in "Outras execuções", never hidden.
- **Large repositories.** 100 runs in 7 days may not cover a busy repo. The list says "mostrando as
  últimas 100 execuções" and links to GitHub. Phase 2a removes the cap.
- **Phase 2 only:** waking a tab at the wrong time (typed only when idle or waiting in the background),
  and the webhook path's exposure (only when turned on, HMAC, payload ignored).

## 8. Decisions for Pedro

1. Phase 1 on the web first and the app as a following card, or both together?
2. "Recentes" window: 7 days / 30 PRs (proposed), or another cut?
3. Phase 2 order: proposed 2d (follower, which fixes the rate limit and the tabs that never wake) →
   2a → 2c → 2b → 2e → 2f.

## 9. Follow-up cards (to create once the direction is approved)

- Phase 1: server routes + web tab (story with subtasks); mobile tab (story).
- Phase 2: one story per slice 2a–2f.
- `deploy/blue-green.sh`: refuse a sha that is an ancestor of the active color.
- Tab MCP for Cursor and Gemini (for `wait_for_pipeline`; meanwhile they are woken by the typed line).
