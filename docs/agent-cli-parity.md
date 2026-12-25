# Agent CLI parity

What each agent-tab feature does in each CLI termhub users run: Claude Code, Codex, Cursor CLI and Gemini CLI.
The rule (CLAUDE.md, "Every agent CLI termhub supports"): a feature that involves the tab's agent covers all four,
or its PR says why not and opens a card for the rest. Keep this table current when a feature changes it.

First written for TER-1122 (2026-10-27) from a read of the code on `main` plus that branch. ✅ works · ⚠️ partial ·
❌ missing · — does not apply. Paths are under `apps/server/src/` unless they name a package or another app.

| Feature | Claude Code | Codex | Cursor | Gemini | Where | Card |
|---|---|---|---|---|---|---|
| Folder trust dialog answered in the project's folder, else `trust_prompt` + push + chat woken | ✅ | ✅ | ✅ (after its `sessionStart`, or by the sweep) | ✅ (by the sweep of tabs with no state) | `monitor/trust-dialogs.ts`, `monitor/folder-trust.ts` | TER-1117, TER-1122; real Cursor/Gemini captures: TER-1131 |
| Folder trusted in the CLI's config before it opens (start, account swap, resume) | ✅ every Claude account of the machine, agent 0.38.0 | ❌ screen answer only | ❌ screen answer only | ❌ screen answer only | `monitor/folder-trust.ts` `pretrustFolder`, agent `claude.trustFolder` | TER-1148; Codex/Cursor/Gemini: TER-1149 |
| Modal CLI dialog ("Teach auto mode", "Hooks need review"…) read from the screen: `cli_dialog`, send_input refuses (`CLI_DIALOG_OPEN`), health alert after 2 min | ✅ | ✅ | ❌ no capture of its dialogs yet | ❌ | `monitor/cli-dialogs.ts`, `monitor/stale-working.ts` `sweepDialogs` | TER-1166 |
| Agent that exited: send_input/send_key refuse (`AGENT_NOT_RUNNING`), delivery confirmed (`delivered`), tab watches woken (`gone`, `agent_exited` / `not_delivered`), health `agent_exited` | ✅ | ✅ (no SessionEnd hook: the exit is read by the sweeps) | ⚠️ refusal, delivery and its `sessionEnd`; a kill at rest is not swept (`listResting` reads Claude and Codex) | ❌ no hooks: not known as an agent tab | `monitor/agent-gone.ts`, `control/terminals.ts`, `chat/watches/evaluate.ts`, `monitor/stale-working.ts` `sweepDialogs` | TER-1168 |
| Events of a CLI the tab's agent runs itself (`claude mcp list`, `claude -p`, `codex exec`) are not the tab's (TER-1366) | ✅ also a `SessionEnd` of another session, on the server | ✅ in the pane (one attached to the shared daemon follows the daemon's own rule) | ✅ | — no hooks of its own; one that runs another CLI is recognised | `packages/machine-ops/src/hooks.ts` `nested`, `monitor/ingest.ts` `endsOtherSession` | |
| `start_agent` / "Iniciar sessão" | ✅ | ✅ | ❌ not an account provider | ❌ `PROVIDER_UNSUPPORTED` | `control/agents.ts` `LAUNCH` | TER-1124 (Gemini), TER-1125 (Cursor) |
| AI account | ✅ | ✅ | ❌ no account type | ⚠️ registered and usage read; cannot be listed in a project or started | `routes/ai-accounts.ts`, `ai/project-accounts.ts` | TER-1124, TER-1125 |
| AI account exclusive to a project (TER-990) or to an organization (TER-1247): runs only there, every path refuses it elsewhere | ✅ | ✅ | — no account type | ⚠️ the rule holds on its row, but a Gemini account never starts an agent | `ai/exclusive.ts` `usableIn` | TER-1124, TER-1125 |
| Project AI Setup through MCP (`get_project_ai_setup`, `set_project_ai_setup`, `unstick_project_chat`) | ✅ accounts, model, the project chat's account | ✅ accounts and model (the chat runs on Claude only) | ❌ not an account provider | ❌ cannot be listed in a project | `control/project-ai.ts` | TER-1147; TER-1124, TER-1125 |
| Tab conversation / history | ✅ | ✅ | ❌ screen only | ❌ and it reads as a Claude tab with no session | `tab-chat/reader.ts` `transcriptToolOf` | TER-1130 (Cursor), TER-1124 (Gemini) |
| State and "pensando…" | ✅ state, activity, verb | ⚠️ state and activity, no verb; only with its hooks trusted | ⚠️ state from hooks, no activity | ❌ | `monitor/state.ts` | |
| Question and permission cards | ✅ | ✅ (hooks trusted) | ❌ Cursor has no approval hook | ❌ | `monitor/state.ts`, `chat/tab-question-keys.ts` | |
| Auto mode dialog of a manual tab answered under the hard lock, for a person on "liberado por padrão" (TER-1210) | ✅ Bash dialogs with the auto mode countdown | ❌ no auto mode, so no unattended dialog to tell apart; approvals stay cards | ❌ no approval hook | ❌ | `chat/auto-mode-permission.ts`, `chat/auto-mode-answer.ts` | TER-1211 (Codex) |
| Hooks install / status | ✅ every account's config dir | ⚠️ only `~/.codex`, not an account's own `CODEX_HOME` | ✅ `~/.cursor/hooks.json` | ❌ | `monitor/machine-hooks.ts`, `packages/machine-ops/src/hooks.ts` | TER-1127 (Codex), TER-1124 (Gemini) |
| Login expiring warning (TER-1079) | ✅ | ❌ | ❌ | ❌ | `ai/login-expiry.ts` | TER-1128 (Codex) |
| Login again from the screen (TER-1047/1078) | ✅ | ✅ | ❌ | ❌ | `ai/login.ts` `AI_LOGIN_PROVIDERS` | |
| Login warning dismissed per account, none for an account nothing uses (TER-1212) | ✅ | ✅ | — no account type | ⚠️ dismiss works; never left aside as unused (a Setup cannot list it, so nothing tells) | `ai/account-use.ts`, `control/ai-login.ts` | |
| Model per project (TER-1097) | ✅ aliases and ids | ⚠️ free id only | ❌ | ❌ | `setup/schema.ts` `models` | |
| ai-memory (TER-1020) | ✅ | ⚠️ MCP and hint, no run prep | ❌ | ❌ | `memory/ai-memory-runs.ts` | |
| Command rules for `run_command` (TER-1081) | — | — | ⚠️ see the risk below | ⚠️ see the risk below | `chat/gate-runtime.ts` `commandRuleCovering` | TER-1123 |
| Automatic runs (guard, permission mode, follower) | ✅ | ❌ | ❌ | ❌ | `automation/placement.ts`, `packages/machine-ops/src/guard-script.ts` | TER-1129 |
| Attachments into the session (TER-1105) | ✅ | ✅ | ⚠️ path typed, no history | ⚠️ same | `routes/m-tabs.ts` | |
| Origin note on typed messages (TER-851; quotes transcribed voice messages too, TER-1308) | ✅ | ❌ | ❌ | ❌ | `monitor/ingest.ts` `originNoteFor` | TER-952 (Codex) |
| Tab memory MCP (`termhub_tab`) | ✅ | ✅ | ❌ | ❌ | `control/agents.ts` `tabMcp` | |
| Owner profile: "Vale para todos os projetos" on question cards, first-prompt reminder to search the memory before asking (TER-1319) | ✅ | ✅ | ❌ no question cards, not started by termhub | ❌ same | `chat/owner-profile.ts`, `control/agents.ts` `PROFILE_REMINDER` | |
| WhatsApp from the tab MCP (`list_whatsapp_groups`, `send_whatsapp` through the project chat's gate) | ✅ card, standing switch or `on_behalf_of` from the origin note | ⚠️ card or standing switch; no `on_behalf_of` (no origin note) | ❌ no tab MCP | ❌ no tab MCP | `chat/gate-runtime.ts` `applyTabGate` | TER-1231; TER-952 (Codex note), TER-1125, TER-1124 |
| Run without approval prompts, per project (Setup "Codex roda sem pedir permissão") | — permission modes of its own | ✅ `-a never -s workspace-write` on start, "Iniciar sessão" and resume | ❌ not started by termhub | ❌ not started by termhub | `control/agents.ts` `CODEX_AUTO_APPROVE_FLAGS` | TER-1231; TER-1125, TER-1124 |
| Stuck `working` read from the screen | ✅ | ⚠️ agent exited and trust dialog only | ❌ left out of the sweep | ❌ | `db/repositories/tabs.ts` `listStaleWorking` | TER-1126 (Cursor) |
| Agent exited → resume card | ✅ | ✅ `codex resume --last` | ❌ never seen; the line would be `claude --continue` | ❌ | `chat/agent-exited.ts` | TER-1126 (Cursor) |
| Account swap and usage-limit resume | ✅ | ❌ no limit detection | ❌ | ❌ | `control/account-swap.ts`, `monitor/state.ts` `isRateLimit` | TER-1128 (Codex) |
| Token metering on the board | ✅ | ⚠️ shows "—" | ❌ | ❌ | `automation/usage.ts` | TER-1128 (Codex) |
| Idle tabs closed by themselves (TER-1138) | ✅ state from hooks + screen at its prompt | ✅ state from hooks (trusted), last hook a turn end | ⚠️ state from hooks only, no screen check | ❌ reports no state, so never closed | `monitor/idle-tabs.ts` | TER-1124 (Gemini) |
| Agent tab collector: idle/error tabs closed after a warning, a tab at rest with its card still in doing flagged (`card_stale`, health `tab_stale_card`) or closed when the project opts in (`close_stale_card`) (TER-1171, TER-1232) | ✅ state from hooks + screen at its prompt | ✅ state from hooks (trusted) | ⚠️ state from hooks only, no screen check | ❌ reports no state, so never an agent tab | `monitor/tab-gc/`, `health/signals.ts` | TER-1124 (Gemini) |
| Closing an agent tab ends what its agent started in the background, not only the tmux session (TER-1232) | ✅ | ✅ | ✅ | ❌ no state, so its tab closes as a plain shell (session only) | `packages/machine-ops/src/kill-tree-script.ts`, agent `tmux.kill` `tree` (0.41.0) | TER-1124 (Gemini) |
| Reply card in the chat when a turn ends | ❌ by choice: its next-prompt suggestion card was retired (TER-1222), the concierge sums the tabs up | ⚠️ opt-in reply card when the turn ends in a question | ❌ | ❌ | `chat/tab-suggestions.ts` | |
| Permission mode toggle | ✅ | ❌ | ❌ | ❌ | `routes/m-tabs.ts` | |
| Headless API run on the machine (agent `run` channel of the personal runs API; server side in TER-1181) | ✅ `claude -p` stream-json, closed tool list, no MCP | ✅ `codex exec --json --ephemeral`, sandbox per capability | ❌ not an account provider | ❌ cannot be listed in a project | `apps/agent/src/run/headless.ts`, `packages/claude-cli/src/index.ts` | TER-1178; TER-1184 (Cursor, Gemini) |
| Support ticket triage (TER-1249): one read-only headless run on the ticket's project classifies its severity; the fix is the automatic work | ✅ through the runs service | ✅ through the runs service | ❌ not an account provider: the fixed rules classify | ❌ cannot be listed in a project: the fixed rules classify | `support/triage.ts`, `support/pipeline.ts`, `runs/service.ts` `runAsSystem` | TER-1184 (Cursor, Gemini) |

Antigravity (`agy`) is like Gemini, minus the trust dialog (its screen has no rule yet): accounts and usage only.

## Risk found while auditing

`commandRuleCovering` (`chat/gate-runtime.ts`) treats a tab as a shell when its state is `null` or `idle` and
`claudeScreenState` does not recognise the screen. A Cursor tab right after `sessionStart` is `idle`, and a Gemini
tab never reports a state; neither screen is Claude's. A `run_command` covered by a rule could then be typed into
the agent as a prompt with no confirmation card. Read from the code, not reproduced: TER-1123.

Also seen: Codex can stop before its prompt on its own daemon and update dialogs, with no hook (TER-1132).
