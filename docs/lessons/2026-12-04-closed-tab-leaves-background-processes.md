---
symptom: "Processes of an agent tab keep running (ppid 1) after the tab was closed; memory does not come back"
tags: [tmux, macos, processes, tab-gc, agent]
evidence: fixed
card: TER-1232
agent: claude
date: 2026-12-04
---
## Cause

`tmux kill-session` only hangs up the pane's terminal: the kernel sends SIGHUP to the terminal's foreground
process group (the agent CLI and whatever runs in its group). Anything the agent started in another process
group or session — a background shell's server (`run_in_background`), `nohup`/`setsid` jobs, `&` under `set -m`
— never gets that hangup. When its parent dies it is reparented to init/launchd and keeps running. On hulk
(macOS), `node scripts/measure/mock-backends.js` was alive two days after its tab, with ppid 1.

The many `java` processes seen next to Claude tabs on hulk are a different thing: the person's own `maestro mcp`
server (user-scope `~/.claude.json`), one per Claude session, in the agent's process group. Those do die with the
tab; they cost memory only while the tab is open.

## Fix

Closing an agent tab runs `buildKillSessionTreeScript` (`packages/machine-ops/src/kill-tree-script.ts`): read the
process table once (`ps -A -o pid= -o ppid=`), take every descendant of the session's pane pids
(`tmux list-panes -s -F '#{pane_pid}'`), kill the session, SIGTERM the descendants still alive, wait ~3 s,
SIGKILL the rest. The descendants must be taken **before** the kill: once the pane shell dies they are children
of init and the tree is lost. Agent machines get it through `tmux.kill` with `tree: true` (agent 0.40.0).

## How to check

On the machine, start a background job from an agent tab (`nohup sh -c 'while :; do sleep 1; done' &` in a
`set -m` shell), note its pid, close the tab in termhub, then `ps -p <pid>`: it should be gone. To look for
leftovers: `ps -axo pid,ppid,etime,command | awk '$2==1'`.
