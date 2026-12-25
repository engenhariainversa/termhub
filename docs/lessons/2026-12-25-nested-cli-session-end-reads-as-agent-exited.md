---
symptom: "A tab reads idle / agent_gone (\"o agente saiu, o terminal voltou ao shell\") while its Claude Code is still working"
tags: [monitor, hooks, claude-code, agent-exited, watches]
evidence: fixed
card: TER-1366
agent: claude
date: 2026-12-25
---
## Cause

The tab's agent ran `claude mcp list` in a Bash tool call. That command starts no session, yet Claude Code
(2.1.358) fires a `SessionEnd` hook for it when it exits, with a `session_id` of its own and no
`SessionStart` before it. The hook script only looked at `$TMUX_PANE`, which every process started by the
agent inherits, so the event was posted as the tab's: `idle` + `SessionEnd` = `agentGone`, which fires the
watches and the `agent_exited` health alert. `claude -p`, `codex exec` and `cursor-agent -p` do the same with
all of their events (a prompt, a `Stop` with their own answer, another `session_id` for the tab).

The headless Chrome that was running at that moment had nothing to do with it, and neither had the pane check
(`buildPaneForegroundScript`): it compares process groups and never reads the command's name. The app log
tells the two apart: `monitor: tab state` with `kind: idle` is a hook, `monitor: agent exited without a hook`
is the sweep.

## Fix

- `termhub-hook` (`packages/machine-ops/src/hooks.ts`, `nested`) walks its ancestors up to the pane's first
  process and drops the event when the CLI that fired it runs under another agent CLI, in another process
  group. It reaches the machines with the agent (0.42.1), which rewrites the script when it connects.
- The server ignores a Claude `SessionEnd` whose `session_id` is not the tab's (`endsOtherSession`,
  `apps/server/src/monitor/ingest.ts`), for machines whose script is older.

## How to check

In a tab where Claude Code works, ask it to run `claude mcp list` and `claude -p "ok" < /dev/null`: the tab stays `working`,
and with the older script the app logs `monitor: end of a session that is not the tab's ignored` for the first.
To see what a CLI command fires, point `CLAUDE_CONFIG_DIR` at an empty folder whose `settings.json` hooks
append their stdin to a file.
