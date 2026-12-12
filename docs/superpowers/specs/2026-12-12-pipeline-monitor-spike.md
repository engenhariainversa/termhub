# Spike: a pipeline monitor per project (CI, deploy, OTA, releases) — TER-1331

Written on 2026-12-12 against `main` at `b145d7ce`. Research only, no code changes. It asks whether
termhub can give each project a monitor of its delivery pipeline: runs in progress and queued, what is
in production, OTA and package releases, failures with their cause, and alerts. It also asks whether
one server-side follower per commit can replace the `gh` polling every agent tab does today. It lists
what exists, compares the options, recommends one, sketches the screen and estimates the work.

**CLIs covered:** Claude Code ✅ · Codex ✅ · Cursor ⚠️ · Gemini ⚠️. The monitor itself is server-side
and works for every project, whatever CLI its tabs run. The part that touches agents is the "single
follower" (section 7): a tab waits on a commit and is woken when its pipeline ends. Claude Code and
Codex get a tab MCP tool (`wait_for_pipeline`) because they have the tab MCP (`termhub_tab`). Cursor
and Gemini have no tab MCP (`docs/agent-cli-parity.md`, row "Tab memory MCP"), so they are woken by a
line termhub types into the tab, which works for any CLI, but they cannot register the wait themselves:
the chat or the card's run registers it for them. A card for the missing tab MCP will be opened with
the implementation.

**Impact on other users:** nothing changes until a project turns the monitor on. It ships behind the
`pipeline_monitor` flag, then becomes a per-project switch in Setup that is off for existing projects.
The new health signs are opt-in per project, like the TER-1121 signs. The machine metrics (load,
memory, disk) are opt-in per machine. Webhooks are optional, and polling works without them. Nothing
assumes jarvis, blue/green or xprem. Those are the maintainer's setup, and the design reads them
through generic hooks: a deploy workflow, an optional version URL, and release workflows.

## 1. Summary

- **Most of the data plumbing already exists**, but it is built around *PRs of cards*, not around the
  *pipeline*. The CI sync (`ci/sync.ts`, every 60 s) lists PRs with an ETag, reads the Actions runs of
  each watched head, and follows the merge commit's deploy and release workflows (`automation/release.ts`).
  Watches (`chat/watches`) fire `deploy_ok`, `deploy_failed`, `release_ok` and `release_failed`. Health
  alerts (`health/signals.ts`) raise `base_red` and `delivery_failed`. termhub never looks at a run
  that no card's PR caused, never at the queue, never at runners, and never at what is actually in
  production.
- **Recommendation (option C, hybrid):** poll first, webhooks later. A new *pipeline read model* (one
  table of workflow runs and jobs per repository) is fed by a polling pass on each repository's base
  branch, with ETags. That works for every user with no setup, on the token the project already has.
  Webhooks come later as a *doorbell*: a delivery only says "repository X changed, sync it now", and
  the state is always read back from the API. A lost delivery then costs at most one poll interval,
  and a forged one costs one sync.
- **One follower per commit (watch kind `commit`)** replaces `gh run watch` and `gh pr checks --watch`
  in tabs. Those commands poll every few seconds on the person's own token, and they are the most
  likely reason the GitHub rate limit runs out. The server already reads these runs once a minute, so
  a tab can wait on the server instead.
- **No jarvis-specific code.** "What is in production" is the last successful run of the deploy
  workflow, cross-checked against an optional `version_url` the app serves (termhub would serve its
  build sha at `/api/health`). Runner state comes from the `workflow_job` data (`runner_name`, queued
  time). Machine load comes from an opt-in metric in the agent's heartbeat, which works on any machine.
- **Estimate:** 20–28 working days for everything, in five phases that each ship on their own. The
  first useful slice (read model + web screen + the four alerts) is **9–12 days**.

## 2. Why now (what the last days showed)

| Observed | What a monitor would have shown or done |
|---|---|
| Deploys queued on an overloaded jarvis (load ~36) and reaching the 30 min `timeout-minutes` | Queue time vs. run time per run, machine load next to the runner, a "fila longa" alert before the timeout |
| Deploys cancelled when another merge enters the queue (`deploy-fila-cancela-pendente`); an old re-run almost shipped code older than what was live (TER-1308/1309) | "superseded" shown as such, not as a failure; a "re-run de commit antigo" alert when a deploy starts on a sha that is an ancestor of the one in production |
| `npm ci` and `pip` network failures | The failed step and the tail of its log, plus a "falha repetida" tag when the same step fails on several commits |
| Agents waiting "em segundo plano" never woke, and the chat had to nudge them | The tab waits on the server's follower and is woken when the run ends (section 7) |
| GitHub API rate limit exhausted by agents | One reader per repository instead of N tabs polling; the remaining budget shown on the screen |

## 3. What already exists

| Piece | Where | What it does | Limit for a pipeline monitor |
|---|---|---|---|
| GitHub CI client | `integrations/github-ci.ts` | pulls (ETag), runs by `head_sha`, jobs of a run (with `runner_name`), re-run, compare, file at ref; typed errors incl. primary and secondary rate limit | No "runs of a branch/queue" call, no logs, no runners |
| CI sync scheduler | `ci/scheduler.ts`, `ci/sync.ts` | every 60 s, per project with a card in doing or a watched PR: links PRs to cards, reads CI of open heads, follows merged PRs' delivery; rate limit pauses the project until reset | Only projects with work in flight; only runs of watched PR heads |
| Delivery follower | `automation/release.ts`, `automation/delivery.ts` | deploy and release workflows on the merge commit; a cancelled deploy follows the newer run that contains it; GitHub-side failures are retried (TER-1025) | Bound to a merged PR of a card; nothing for a push without a PR or a manual `workflow_dispatch` |
| GitHub status | `integrations/github-status.ts` | githubstatus.com, cached 60 s | Reusable as is |
| Rules | `ci/rules.ts` | `latestPerWorkflow`, `ciOf`, `deployOf` (cancelled = superseded for deploys) | Reusable |
| Watches | `chat/watches/*` | kinds `tab`, `card`, `pr`, `machine`, `agent_release`, `reminder`; PR events include `deploy_ok/failed`, `release_ok/failed`; limits per scope and per hour | Only the chat registers them; no `commit` kind; tabs cannot use them |
| Health watcher | `health/*` | per-project signs with minutes and levels; `base_red`, `delivery_failed`, `machine_offline`, `agent_outdated`…; push + chat wake | No queue, runner, superseded or stale-rerun signs |
| Automation events | `db/repositories/automation-events.ts` | feed of `pr_opened`, `merged`, `deploy_ok`, `deploy_failed`, `deploy_retried`, `release_ok`, `release_failed`… (30 days) | Only for automatic work; a history per card, not per pipeline |
| Progress panel | `apps/web/src/components/ProgressPanel.tsx`, mobile `features/progress` | CI/deploy/release badges per card PR, health panel, feed | Card-centric; no view of the pipeline as a whole |
| Build sha | `Dockerfile` `VITE_BUILD_SHA`, set by `deploy/blue-green.sh` | the web bundle knows its commit | The server does not expose it; `/api/health` answers `{ ok: true }` only |
| Integration token | `integrations` (provider `github`) | a personal token per integration, owner-scoped | Webhook creation needs admin on the repo; shares the person's rate limit with their `gh` |

What is **missing** for a real monitor:

1. A read model of **runs per repository**, whatever started them (push, PR, dispatch, schedule,
   re-run), with `run_attempt`, queued/started/finished times, jobs and runner.
2. **Production truth**: which commit is live per environment, and whether a newer deploy is behind.
3. **Failure cause**: the failed job and step and a short log tail, on demand.
4. **Alerts on the pipeline itself**: long queue, superseded or overlapping deploys, stale re-runs,
   runner offline, repeated failures.
5. A way for **tabs to wait on the server** instead of polling `gh`.
6. Optional **machine context** next to a self-hosted runner (load, memory, disk).

## 4. Data sources

### 4.1 GitHub REST, polled

- `GET /repos/{r}/actions/runs?branch={base}&per_page=30` and `?status=queued` / `?status=in_progress`
  give everything the screen needs at run level: `status`, `conclusion`, `event`, `head_sha`,
  `run_attempt`, `run_started_at`, `created_at`, `updated_at`, `actor`, `triggering_actor`.
- `GET /repos/{r}/actions/runs/{id}/jobs?filter=latest` (already in the client) gives each job's
  `created_at`, `started_at`, `completed_at`, `runner_name`, `labels` and steps. That is the queue time
  (`started_at - created_at`) and the runner.
- `GET /repos/{r}/actions/jobs/{job_id}/logs` gives a redirect to the plain-text log. It is read only
  when someone opens a failure, and only its tail is kept, in memory (section 6.3).
- `GET /repos/{r}/actions/runners` lists self-hosted runners with `status` and `busy`, but it needs
  admin on the repository. It is optional: when the token cannot read it, runner state is inferred from
  jobs (a job queued on labels that no recent job ran on → "nenhum runner pegou").
- Cost: conditional requests (`If-None-Match`) that answer 304 do not count against the primary rate
  limit. With one runs list per active repository per minute, plus jobs for runs in progress, an
  active repository costs roughly **60–200 requests/hour**, and an idle one close to zero (all 304).
  The person's budget is 5,000/hour. Every response also carries `x-ratelimit-remaining`, which the
  screen shows.

### 4.2 GitHub webhooks

- Relevant events: `workflow_run` (requested, in_progress, completed), `workflow_job` (queued,
  in_progress, completed, with `runner_name` and `labels`), `check_suite`, `deployment_status`,
  `push`, `pull_request`.
- Where they come from:
  - **Repository webhook** created with the integration's token. That needs admin on the repo
    (classic scope `admin:repo_hook`, or the fine-grained "Webhooks: write" permission). Each project
    gets its own secret. It is simple, but one hook per repo, and a token without admin cannot create
    it.
  - **GitHub App** "termhub" that the person installs on repositories. Its events arrive at one URL,
    and installation tokens have **their own rate limit**, separate from the person's `gh`. It is the
    cleanest option, but it is a product decision: the app has to be registered and kept up, its
    private key is a new secret to rotate, the install flow is new, and self-hosted termhub users need
    to register their own app.
- Caveats:
  - GitHub does **not** retry a failed delivery automatically. Missed deliveries must be redelivered
    through the API (`GET/POST /hooks/{id}/deliveries`), or covered by a reconciling poll.
  - `app.termhub.dev` sits behind Cloudflare Access, so the webhook path needs an Access bypass with
    HMAC verification (`X-Hub-Signature-256`), as `/agent/ws` had.
  - During a blue/green switch both colors can receive deliveries. The doorbell design (sync the repo)
    is idempotent, so that is harmless.

### 4.3 Local state of the runner machine

The card mentions jarvis's runner, its blue/green containers and its load. Read generically:

- **Runner busy/offline:** from GitHub (jobs and runners), not from the machine. termhub then works
  for a runner on any host, including one with no termhub agent.
- **Load, memory, disk:** a small opt-in metric in the agent's heartbeat (`os.loadavg()`, CPU count,
  free memory, free disk on the work dir). It works on Linux and macOS, and it helps more than CI:
  the machine panel and the "máquina sobrecarregada" context for stuck tabs can use it too. It needs
  an agent release (version bump, published by CI).
- **Which color is live:** never read from Docker. "What is in production" =
  1. the head sha of the last successful run of the repo's `deploy_workflow` on the base branch (generic);
  2. optionally confirmed by a **`version_url`** in the repo's setup entry. termhub GETs it and reads
     `sha` (or `version`) from the JSON. termhub itself would serve
     `{ ok: true, sha, color? }` at `/api/health`: `VITE_BUILD_SHA` is already built in, and
     `blue-green.sh` can pass the color as an env var. A mismatch between 1 and 2 is itself an alert
     ("o deploy diz X, a produção responde Y"), and that is exactly the case of an old re-run winning.

### 4.4 OTA and releases

OTA (`publish-mobile-ota.yml`), the agent npm publish (`publish-agent.yml`) and TestFlight
(`mobile-testflight.yml`) are workflows. The setup already lists them as `release_workflows`. The
monitor shows their last run and the version it published, which `versionAt` already reads from
`package.json` or `app.json`. A link to the OTA server's dashboard, such as xprem, can be an optional
URL in the setup. Querying xprem itself stays out of scope: it is the maintainer's service.

## 5. Options

| | A. Polling only | B. Webhooks only | **C. Hybrid: polling + webhook doorbell** |
|---|---|---|---|
| Setup for the user | none (existing integration) | admin token or GitHub App install | none to start; webhook optional |
| Latency | ≤ 60 s (≤ 15 s while a run is in progress, see below) | seconds | seconds with hook, ≤ 60 s without |
| Rate limit | 60–200 req/h per active repo (304s are free) | ~0 (App: its own budget) | as A, then near 0 with hook |
| Lost events | none (state is re-read) | lost unless redelivered | none (poll reconciles every 10 min with hook) |
| Trust | API only | must verify HMAC, payload is input | payload ignored, API is the source of truth |
| Exposure | none | public path past Cloudflare Access | public path, only when turned on |
| Works for self-hosted termhub | yes | only with public URL | yes |
| Effort | lowest | highest | A + 4–6 d |

Variants considered and dropped:

- **Reading the runner's `_diag` logs or `docker ps` on the machine** through `runOnMachine`. It is
  specific to one setup, runs commands on someone's computer for monitoring, and duplicates what
  GitHub already reports.
- **Each tab keeps its own `gh` but with a longer interval.** It still multiplies requests by the
  number of tabs, and it does not fix the "nobody woke the tab" problem.
- **GitHub App first.** It is the right end state for rate limits, but it blocks the whole feature
  on a registration and install flow. Phase 5 makes it an option behind the same doorbell.

## 6. Recommended design (option C)

### 6.1 Read model

A new table `pipeline_runs`, per project and repository (multi-repo aware through `loadRepoEntries`):

- id = GitHub run id
- `repo`, `workflow_path`, `workflow_name`, `event`, `head_branch`, `head_sha`, `run_attempt`
- `status`, `conclusion`, `created_at`, `started_at`, `updated_at`, `html_url`, `actor`
- `queue_ms`, `run_ms` (from jobs)
- `runner_names[]`, `failed_job`, `failed_step`
- `superseded_by` (a cancelled run whose newer run contains its sha)
- `stale` (started on an ancestor of what is live)

Plus a `pipeline_jobs` child table for the runs on screen (latest 30 per repo). Retention: 30 days,
like automation events. Ids, names, shas, times and states only. Log text is never stored (6.3).

The CI sync keeps owning PR CI and delivery. The new **pipeline pass** runs in the same scheduler. It
reuses the same client, the same per-project rate-limit pause and the same ETag map, and it runs only
for projects with the monitor on:

- each active repo's base branch runs list (ETag), plus `status=queued|in_progress` across branches;
- jobs only for runs that are queued, running, or just finished;
- **adaptive pace**: every 15 s while a run of that repo is queued or running and someone has the
  screen open or a `commit` watch is waiting, every 60 s otherwise, and nothing when the last list
  answered 304 and nothing is in flight;
- **production truth**: the last successful deploy run per repo, plus the `version_url` read at most
  every 60 s while the screen is open or right after a deploy run completes.

### 6.2 Screen "Pipeline" (web and app)

A new project section `pipeline` between Progresso and Tickets, shown when the flag and the project
switch are on. It uses the full page width, per the layout rule.

```
Pipeline · termhub                                             GitHub: 4.812/5.000 req · Actions ✅
┌ Em produção ─────────────────────────────────────────────────────────────────────────────────────┐
│ app.termhub.dev   b145d7c  "Merge #650 TER-1319"  há 12 min  · deploy #1893 ✅ 6m40s (fila 1m02s) │
│   version_url ✅ responde b145d7c · cor green                                                      │
│ OTA production    0.3.4 · update 7f2a… há 2 h (publish-mobile-ota #211 ✅)                          │
│ @termhub/agent    0.31.2 publicado há 1 dia                                                         │
└───────────────────────────────────────────────────────────────────────────────────────────────────┘
┌ Agora ───────────────────────────────────────────────────────────────────────────────────────────┐
│ ⏳ CI e Deploy  #1895  main  3aa9a3c  TER-1309   na fila 4m10s   runner: [self-hosted, termhub] ocupado com #1894 │
│ ▶ CI e Deploy  #1894  main  5d48df2  TER-1307   deploy · passo "Deploy blue-green" 3m20s / média 6m │
│ ▶ check        #1896  PR #651 TER-1331          typecheck 1m05s                                     │
└───────────────────────────────────────────────────────────────────────────────────────────────────┘
┌ Alertas ──────────────────────────────────────────────────────────────────────────────────────────┐
│ ⚠ Fila longa: #1895 esperando há 4 min (limite 3 min) · jarvis load 31/16 núcleos                   │
└───────────────────────────────────────────────────────────────────────────────────────────────────┘
┌ Histórico ─── filtro: [workflow ▾] [branch ▾] [só falhas ☐] ─────────────────────────────────────────┐
│ ✅ #1893 CI e Deploy  main b145d7c  fila 1m02s · execução 6m40s · há 12 min                         │
│ ⤼ #1891 CI e Deploy  main 848d387  cancelado: substituído por #1893                                │
│ ❌ #1889 CI e Deploy  main 44624fa  job deploy › "npm ci" · ECONNRESET registry.npmjs.org [ver log] │
│     falha repetida: 2 dos últimos 5 neste passo                                                     │
│ ✅ #210  Publish mobile OTA  main 44624fa  0.3.4 · 3m12s                                             │
└───────────────────────────────────────────────────────────────────────────────────────────────────┘
  Gráfico: fila × execução das últimas 30 execuções do deploy (barras empilhadas)
```

- A row links to the run on GitHub, to the card (refs in the commit message or the PR, via
  `refsIn`) and to the PR.
- "ver log" fetches the failed job's log on demand, keeps the last 60 lines in memory for 10 min and
  shows them. GitHub has already masked the secrets. It is never persisted nor logged. The step name
  and the error line are kept as the cause (`failed_step`, plus a one-line `cause` matched by a small
  table of known patterns: `ECONNRESET`, `ETIMEDOUT`, `429`, `No space left`, `exit code 137`).
- Mobile (`apps/mobile/src/features/pipeline`): the same three blocks (Em produção, Agora, Alertas)
  and a history list. Same contract in `packages/mobile-api`, read-only, no PIN needed.
- Live updates go through the existing project live-reload channel when a pipeline row changes.
  There is no client polling beyond the usual refresh.

### 6.3 Alerts (new health signs)

Four new signs, all in the existing TER-1121 machinery (minutes, level, push, chat wake, auto-close),
off by default and turned on with the monitor:

| Sign | Fires when | Level | Default |
|---|---|---|---|
| `pipeline_queue_long` | a run or job queued for longer than N min (or > 50 % of the workflow's `timeout-minutes`) | `needs_you` | 10 min |
| `deploy_stale` | a deploy run starts or succeeds on a sha that is an **ancestor** of the sha in production, or `version_url` answers a sha other than the last successful deploy's | `needs_you` | at once |
| `runner_offline` | jobs queued on labels with no runner online (runners API), or no job on those labels started in N min while one waits | `needs_you` | 10 min |
| `pipeline_failing_repeatedly` | the same workflow + step failed on ≥ 2 of the last 5 runs on the base branch | `concierge` | at once |

A cancelled deploy that was superseded is never an alert. It shows as ⤼ in the history, which keeps
`deployOf`'s rule. `base_red` and `delivery_failed` stay as they are, and the pipeline screen links to
them.

Separately, and only for termhub's own repository: `deploy/blue-green.sh` should refuse to deploy a
sha that is an ancestor of the active color's sha. The monitor only *sees* a stale re-run, and the
guard belongs in the deploy itself. That is a small card of its own (0.5 d) and needs none of this
spec.

## 7. One follower per commit

- New watch kind **`commit`** (`repo`, `sha`, optional `workflow`), with events `ci_passed`,
  `ci_failed`, `deploy_ok`, `deploy_failed`, `release_ok`, `release_failed`, `superseded` and
  `queued_long`. The probe reads `pipeline_runs`, which costs no extra GitHub calls. The watch limits
  (open per scope, wakes per hour, `maxFires`) apply as they are.
- **Who can register it:**
  - the chat (`watch`), as today;
  - a tab, through a new tab MCP tool `wait_for_pipeline({ sha?, workflow? })` (default: the tab's
    branch head);
  - the automatic run of a card, implicitly after `pr_opened` and after a merge.
- **How the tab is woken:** the watch fires a *tab wake*, a short line typed into the tab ("Pipeline
  de 3aa9a3c: CI e Deploy ✅ deploy ok em 6m40s"), through the same path as the existing nudges. That
  works for every CLI. The tab is woken only when it is idle or waiting in the background, never in the
  middle of a turn.
- **The agent instructions and the guard:** the tab's instructions say to call `wait_for_pipeline`
  instead of `gh run watch` / `gh pr checks --watch`. The automatic mode's guard can then refuse those
  two commands with a pointer to the tool, as it does for `gh pr merge`. Single `gh run view` calls stay
  allowed.
- This is the part that saves the rate limit: today each waiting tab polls every 3–10 s, which is
  360–1,200 requests/hour per tab on the person's token. With the follower, a repository costs the
  same whether 0 or 10 tabs are waiting.

## 8. Phases and estimate

| Phase | Contents | Days |
|---|---|---|
| 1. Read model + pass | `pipeline_runs`/`pipeline_jobs` migration (backward compatible), repository, pipeline pass in the CI scheduler with adaptive pace, production truth (deploy run + `version_url`), `/api/health` with `sha`, flag `pipeline_monitor`, project switch in Setup, tests | 4–5 |
| 2. Web screen | section `pipeline`, blocks, history with filters, on-demand log tail, queue × run chart, i18n (pt-BR/en/es) | 3–4 |
| 3. Alerts | four health signs, texts (server `t`), push, settings in the health panel, tests | 2–3 |
| 4. Follower + app | watch kind `commit`, tab MCP `wait_for_pipeline`, tab wake line, automatic run registers it, guard rule for `gh run watch`, `docs/agent-cli-parity.md` row; mobile screen + mobile-api contract | 5–7 |
| 5. Optional extras | webhook doorbell (Access bypass, HMAC, per-project secret, repo hook created when the token allows it, reconciling poll every 10 min) 4–6 d; agent heartbeat metrics (opt-in, agent release) 2–3 d | 6–9 |
| | **Total** | **20–28** (phases 1–3: **9–12**) |

Separate small card: the stale-sha guard in `deploy/blue-green.sh` (0.5 d).

## 9. Risks

- **Rate limit while polling many projects of one person.** The adaptive pace, the 304s and the
  existing per-project pause keep it bounded. The screen shows the remaining budget, so a person
  sees the problem before the agents hit it. The real fix is the follower (phase 4), and later the
  GitHub App's separate budget.
- **Log tails can hold sensitive output** (a secret printed in a way that escapes GitHub's masking).
  Mitigation: on demand only, in memory, 10 min, owner-scoped, never logged nor persisted.
- **Wrong card links.** Commit messages without refs fall back to the PR's card, then to the
  automatic run's branch (`taskOfBranch`), as the CI sync does today.
- **Waking a tab at the wrong time.** The wake is only typed when the tab is idle or waiting in the
  background, otherwise it is queued for the next stop. The text is short and fixed, so it can never
  answer a question by accident.
- **Webhook path exposure.** It only exists once a project turns webhooks on. It is HMAC-verified,
  rate-limited, and the payload is ignored except for the repository name.

## 10. Decisions for Pedro

1. Go with option C (polling first, webhooks optional later)? The other choice is to put the GitHub App
   first and accept a longer start.
2. Should the follower's guard block `gh run watch` / `gh pr checks --watch` in **automatic** tabs only
   (proposed), or also nudge manual tabs?
3. Phase order: 1 → 2 → 3, then 4 before or after the mobile screen? (Proposed: the follower before
   the mobile screen, since it fixes the rate limit and the tabs that never wake.)
4. Should the agent heartbeat metrics (load/memory/disk) ship with this or as a separate card for the
   Máquinas page?

## 11. Follow-up cards (to create once the direction is approved)

- Phase 1 to 5 as stories with subtasks.
- `deploy/blue-green.sh`: refuse a sha that is an ancestor of the active color (termhub repo only).
- Tab MCP for Cursor and Gemini (needed for `wait_for_pipeline`; they are woken by the typed line meanwhile).
