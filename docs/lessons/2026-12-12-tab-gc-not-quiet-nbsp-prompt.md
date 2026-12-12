---
symptom: "tab gc keeps every finished Claude tab with reason not_quiet (list_gc_candidates), for days, on every machine"
tags: [tab-gc, monitor, claude-code, screen, regex, unicode]
evidence: fixed
card: TER-1332
agent: claude
date: 2026-12-12
---
## Cause

`quiet()` (apps/server/src/monitor/idle-tabs.ts) asks `claudeScreenState()` whether a Claude tab sits at its
prompt. The input-box regex was `/^[❯>](?: |$)/`, but Claude Code draws `❯` followed by a **no-break space
(U+00A0)**. With an empty prompt `trimEnd()` removes the NBSP and the line matched; after a finished turn the
prompt holds Claude Code's dimmed suggested next prompt (`❯ pode abrir o PR…`), so the line never matched,
the screen read as `null` and every such tab was `not_quiet`. The card blamed jarvis's load; load plays no
part in "quiet" (the same tabs on hulk and homem de ferro were kept too). The fixtures only had empty prompts.

Second half of the card: reports went to `waiting_input` because `classifyTurnEnd` read "não conseguia"
(prefix of `nao consegui`) and "Rede bloqueada no Codex" (`bloquead[oa] no`) as blockers.

## Fix

- `INPUT = /^[❯>](?:[  ]|$)/u` in `monitor/screen-state.ts`, shared with `monitor/cli-dialogs.ts`;
  fixture `fixtures/claude-screens/idle-suggestion-2.1.346.txt` with the NBSP.
- `turn-end.ts`: `nao consegui\b`, and `bloquead[oa]s? (?:por|pel)` instead of `… (?:por|pel|em|no|na)`.
- Tab GC: `waiting_input` with no open question card and rest ≥ max(3 × X, 72 h) → candidate `stale_wait`.

## How to check

`list_gc_candidates(all: true)`: finished tabs past `idle_hours` show `warn`/`warned`/`collect` with reason
`idle`, not `not_quiet`. Raw check on a machine: `tmux capture-pane -p -t '=<session>:' | grep -a '^❯' | od -c`
shows `342 235 257 302 240` (❯ + NBSP).
