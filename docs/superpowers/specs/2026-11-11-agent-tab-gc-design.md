# Agent tab garbage collector (TER-1171)

Status: requested by Pedro on 2026-11-11 (card TER-1171). Defaults decided by Pedro on 2026-11-11 in the
tab's question card: X = 24 h, Y = 6 h, no per-machine tab cap by default, and on by default (can be turned
off) once the flag is released. Ships behind the `tab_gc` flag, in dry run (`tab_gc_live` off) for the first
week.

## Why

Agent tabs pile up: agents that finished, tmux sessions that died, CLIs at rest for days. TER-1138 added
`machines.idle_tab_close_hours`, a per-machine timer that is off on most machines and blind to the card,
the run and the person (it closes a `finished` tab whose card is still in doing, and a tab of yesterday's
work the person wanted to keep). Pedro: find and close idle agents by themselves without killing work in
progress, always with a grace period and a "manter" button.

## What already exists and is reused

| Piece | Where | Use here |
| --- | --- | --- |
| Idle sweep every 10 min, "quiet" check (run active, rate limit, foreground process, Claude screen at its prompt, last hook not a session end), no-room early close, `tab_auto_closed` event | `monitor/idle-tabs.ts` (TER-1138) | The GC is built from it: `quiet()` and the room check move to the GC unchanged. While `tab_gc_live` is on for a project's owner, the old sweep skips that owner's tabs; while it is off, the old sweep runs exactly as today. |
| Hook states incl. `cli_dialog` (TER-1166), `waiting_background`, `blocked`, `auth_required`, `trust_prompt` | `TabState` | Inputs of the classification. |
| Agent left / pane dead (`AGENT_EXITED_TEXT`, `paneForeground` → `shell`/`dead`) | `chat/agent-exited.ts`, TER-643 / TER-1168 | "Agent is gone" is not "session is gone": a tab whose agent left keeps its tmux session and follows the idle rule. |
| `probeTmuxSessions` (tells "machine unreachable" from "no such session") | `terminal/machine-exec.ts` | Detects a dead tmux session without guessing. |
| Health watcher, `tab_waiting`, `card_orphan`, `done_unmerged` | `health/*` (TER-1121) | Tabs that wait on the person are already alerted there (`tab_waiting`). PR 2 adds the GC's own lines. |
| Automation events + project feed | `automation/events.ts`, `progress/aggregate.ts` | `tab_gc_warned`, `tab_gc_kept`, `tab_collected` (with reason) go to the feed and the automation trail. |
| `close_tab` (control) | `control/terminals.ts` | Closing a tab: kills tmux and removes the row, as today. |
| Feature flags | `features/flags.ts` | `tab_gc` (runs, dry run) and `tab_gc_live` (really closes). |

## Classification

Pure function `classifyTab(facts, config, now)` → `{ action, reason }`, `action` ∈ `keep` · `candidate` ·
`remove`. Facts: state, `state_at`, last monitor event time, `gc_reset_at` (last "manter"), pinned, run active, rate limited, card status
(`backlog`/`todo`/`doing`/`done`/none), machine online, tmux session (`alive` / `gone` / `unknown`),
"quiet" (foreground check of TER-1138, read only for a would-be candidate).

Rules, first match wins:

1. Not an agent tab (never reported a state: `state_tool` null), or not a terminal tab → `keep` (`not_agent`).
   Plain shells are never touched.
2. Pinned (`tabs.gc_pinned`) → `keep` (`pinned`).
3. Machine offline (agent) or unreachable → `keep` (`machine_offline`). Nothing is closed, warned or removed.
4. tmux session `gone` (the machine answered and the session is not listed) → `remove` (`session_gone`), no
   grace: there is nothing left to lose; the folder and the agent's session on disk stay.
5. Run automatic active on the tab → `keep` (`run_active`).
6. State `working`, `waiting_background`, `blocked` → `keep` (`busy`). State `waiting_input`,
   `waiting_permission`, `auth_required`, `trust_prompt`, `cli_dialog` → `keep` (`needs_you`); the health
   watcher's `tab_waiting` already flags them as "esperando você". (TER-1138 closed a `waiting_input` whose
   last answer was a report after 3 × X; the card now says never.)
   **TER-1332:** a `waiting_input` with no question or permission card open (`tab_questions`, suggestions
   aside) and rest ≥ max(3 × X, 72 h) is no longer a wait for the person: reports misread as questions held
   tabs for weeks. It follows the idle rule with reason `stale_wait` (card in `doing` → rule 8; warned, then
   closed, its last answer archived), and its last answer is not read again in the "quiet" check. The other
   needs-you states and a usage limit still never go stale.
7. Rate limited → `keep` (`rate_limited`).
8. `finished`/`idle` with the card in `doing` → `keep` (`card_in_progress`); PR 2 raises a health line so a
   person reviews it.
9. Rest = now − max(`state_at`, last monitor event, `gc_reset_at`).
   - `finished`/`idle` (card done, backlog/todo, or no card) and rest ≥ X → `candidate` (`idle`).
   - `error` and rest ≥ Y → `candidate` (`error`).
   - Over the machine's cap (`max_agent_tabs`) or machine short of room (TER-1138), rest ≥ 2 h →
     `candidate` (`over_cap` / `no_room`), oldest first, at most 3 per machine per sweep.
   - Otherwise `keep` (`recent`).
10. A `candidate` that is not "quiet" (something else runs in front, a hook says session end while the agent
    is still in front, the Claude screen is not at its prompt) → `keep` (`not_quiet`).
    TER-1332: Claude Code draws a no-break space after `❯`; a prompt holding a suggested next prompt or a draft
    (`❯\u00a0…`) is at its prompt too. Before the fix every finished Claude tab with a suggestion read as
    `not_quiet`, on every machine (the machine's load plays no part in "quiet").

`waiting_background` covers "finished with subagents in background": the turn ended but work still runs.

## Grace period

A `candidate` is not closed at once:

1. First sweep that sees it: the tab is marked (`gc_warned_at` = now, `gc_warned_state_at` = its `state_at`)
   and `tab_gc_warned` is recorded (feed; PR 2 adds the badge "fecha em 30 min" with "manter" and the chat
   line).
2. Each later sweep re-classifies it. If it is no longer a candidate or its `state_at` moved (the agent ran
   again: the tab was reopened and used), the mark is cleared and `tab_gc_kept` is recorded (`activity`).
   Only looking at a tab is no sign (`state_seen_at` is written only while a tab waits on the person);
   "manter" is.
3. "Manter" clears the mark and sets `gc_reset_at` = now: the rest clock starts again.
4. Still a candidate, unchanged, and `now − gc_warned_at ≥ grace` (default 30 min) → collect.

Collecting: copy the agent's last answer and a short record of the tab (name, machine, tool, state, reason,
card, agent session id, folder) into `tab_gc_archive`, record `tab_collected` (ids and reason only, with the
archive id), then `close_tab` as the project's owner (forced). The archive row stays with the project
(cascade) and the card's history shows it (PR 2); the last answer was already kept in the database under
the "keep while the account exists" decision, this only keeps it past the tab.

Idempotent: every step is decided from the row (marks) and the clock, so two sweeps (blue and green during a
deploy) at worst both record the same warning; a second close of a removed tab is a no-op.

## Dry run

`tab_gc` on, `tab_gc_live` off (the first week): the sweep classifies every agent tab of the person but never
warns, closes or removes anything. Each tab it would collect (or remove) is recorded once as `tab_collected`
with `dry_run: true`, and its `gc_reset_at` is set to now, so the same tab is reported again only after
another X hours at rest rather than every 10 min. Nothing else is written; the person sees no badge.

`list_gc_candidates` and `run_gc` with `dry_run` (the default) are a third mode, **plan**: they answer what a
pass would do and write nothing at all (no mark, no event, no clock reset), so asking never changes the
scheduled pass.

## Configuration

Three levels, each a partial object `{ enabled?, idle_hours?, error_hours?, grace_minutes?, max_agent_tabs? }`:
user (`users.tab_gc`), project (`setup.tab_gc`), machine (`machines.tab_gc`). Resolution for one tab:

- `enabled`: off when any level says `false`; default on.
- numbers: machine, else project, else user, else default. A machine's TER-1138 `idle_tab_close_hours` is its
  `idle_hours` when `tab_gc.idle_hours` is unset there.
- Defaults: X `idle_hours` 24 (2–720), Y `error_hours` 6 (1–720), `grace_minutes` 30 (10–240),
  `max_agent_tabs` none (1–200).

Screens for the three levels come in PR 2; until then the defaults hold.

## Execution

A job in the server every 10 min (the TER-1138 interval), one pass at a time per process. Per project owner,
`tab_gc` off → nothing (the TER-1138 sweep keeps its job). Logs ids, states, reasons and counts only.

## MCP

- `list_gc_candidates(project_id?, machine_id?)`: every agent tab in scope with its action, reason, rest and,
  when marked, when it closes. Read only.
- `run_gc(project_id?, machine_id?, dry_run = true)`: one pass now over the scope; with `dry_run` it is a plan
  (writes nothing). `dry_run: false` needs `tab_gc_live` and, in the chat, is always the person's card
  (irreversible: no grant nor default covers it). Automatic tabs never get it.

The concierge prompt is not touched (prompt budget, docs/lessons/2026-11-06-orchestrator-prompt-budget.md):
the tools describe themselves.

## Delivery

- PR 1 (this spec): spec, plan, migration, classification, config resolution, sweep with grace and archive,
  dry run, flags, events, MCP tools, tests.
- PR 2: web — badge and "manter" on the tab, "fixar" toggle, settings at the three levels, chat line on
  warning, health/daily summary lines (`finished` with card in doing; GC counts), card history entry.

## Impact on other users

None while `tab_gc` is off (the default): the TER-1138 timer keeps working as today. With `tab_gc` on and
`tab_gc_live` off, only events are recorded. Once released (`tab_gc_live` on), the GC is **on by default
for everyone** and can be turned off per user, project or machine: agent tabs finished or idle for 24 h
(error: 6 h) are closed after a 30-minute warning, never while working, waiting on the person, running an
automatic run, with the card in doing, or pinned. A tab whose tmux session is gone is removed at once.
Plain shell tabs are never touched.

## Addendum: tabs at rest with their card still in doing (TER-1232)

Found on 2026-12-03: hulk out of memory (3 GB free, 83 tabs). 31 agent tabs had been `finished`/`idle` for
8 to 560 h, held by rule 8 because their card was still in doing (17 of one project), about 10 GB. Each Claude
Code tab at rest holds 200–430 MB, plus a ~200 MB `java` child.

**Rule 8 becomes:** `finished`/`idle` with the card in doing (not in an "aguardando" column):

- rest < `stale_card_hours` (default 24, 2–720) → `keep` (`card_in_progress`), as before;
- rest ≥ `stale_card_hours` → `keep` (`card_stale`), and the health watcher raises **`tab_stale_card`** (light
  signal, concierge level, 24 h by default, on/off and minutes in the Setup): the concierge reads the last
  answer and suggests moving the card to its "aguardando" column or to done, or closing the tab (its last
  answer is kept);
- with **`close_stale_card: true`** (opt-in, any level, usually the project) → `candidate` (`card_stale`): the
  usual warning, grace, archive of the last answer and close. A project with it on gets no
  `tab_stale_card` alert (the collector handles those tabs).

A card in an **"aguardando" column** (category doing, `waiting`) no longer holds its tab: the work waits on a
person, so the tab follows the idle rule (X).

Never collected under this rule, as everywhere: a tab working, waiting on the person, with an automatic run, or
pinned. Pressure (`over_cap` / `no_room`) never collects a tab of a card in doing.

`set_tab_gc(project_id, …)` (MCP) reads or changes the project's level: `enabled`, `idle_hours`, `error_hours`,
`grace_minutes`, `max_agent_tabs`, `stale_card_hours`, `close_stale_card`. In the chat a change is the person's
card. The Setup PUT now keeps a stored `tab_gc` when a client leaves it out (it used to wipe it).

### Processes left behind by a closed tab

`tmux kill-session` hangs up the pane: the foreground process group goes (the agent and the MCP servers in its
group — on hulk, the `java` processes are the person's `maestro mcp` server, one per Claude session, in the
agent's group, and they do die with it). What the agent started in another process group or session (a
background shell's dev server or mock backend) never gets the hangup and is reparented to init: on hulk a
`node scripts/measure/mock-backends.js` was still running two days after its tab.

Closing an **agent tab** (one with `state_tool`; the collector's closes, `close_tab`, the tab's ✕) now runs
`buildKillSessionTreeScript`: one snapshot of the process table, every descendant of the session's pane pids,
`kill-session`, then SIGTERM to the descendants still alive, ~3 s, SIGKILL to the rest. Same script on agent
machines (`tmux.kill` with `tree`, agent 0.41.0; an older agent ignores it and only kills the session), local
and ssh machines. A process that daemonized itself (already a child of init) is not a descendant and stays.
Plain shell tabs keep closing as before (session only): a person may have left something running on purpose.

### The `java` language server per session

Not termhub's: on hulk it is the `maestro` MCP server declared in the person's user-scope `~/.claude.json`
(`mcpServers`), so every Claude session on that machine starts one. termhub neither adds nor can safely remove
it; the person can move it to the project that uses it (`claude mcp add --scope project` there, `claude mcp
remove --scope user maestro`). Automatic tabs already get a per-tab MCP config (`tabMcp`); filtering a person's
own MCP servers out of them would change what their agent can do, so it is left to the person.

### Impact on other users

- The stale-card alert (`tab_stale_card`) is on by default for every project, as a light health signal (24 h,
  can be turned off or delayed in the Setup); it only shows when an agent tab rests for a day with its card in
  doing.
- Closing such tabs by themselves is **opt-in** (`close_stale_card`, per project, user or machine), and needs
  the collector itself (`tab_gc`, `tab_gc_live`).
- A card moved to an "aguardando" column lets its tab be collected after X (24 h) — with the collector on.
- Closing an agent tab now ends its background processes too, for everyone, once their machine's agent is
  0.41.0 (agent machines) or at once (local/ssh). Plain shell tabs are unchanged.

**CLIs covered:** Claude Code ✅ · Codex ✅ (hooks trusted) · Cursor ⚠️ (state from hooks only, no screen check)
· Gemini ❌ (reports no state, so its tabs are never agent tabs: TER-1124).
