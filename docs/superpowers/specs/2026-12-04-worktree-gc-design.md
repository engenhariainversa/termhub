# Finished-worktree collector (TER-1230)

Card TER-1230, asked by Pedro in the chat on 2026-12-03: a daily pass that reviews the git worktrees left in the
projects' folders and removes the ones whose work is finished, and, when a card is done, the removal of its
worktree as a step of the card itself.

**CLIs covered:** not tied to an agent CLI — the collector looks at git worktrees, cards, PRs and tabs, so
worktrees made by Claude Code, Codex, Cursor CLI or Gemini CLI (or by hand) are treated the same. Claude Code ✅ ·
Codex ✅ · Cursor ✅ · Gemini ✅.

## Why

`~/.termhub/worktrees` keeps growing. On jarvis, `git worktree list` of the termhub checkout shows a dozen
worktrees of cards merged weeks ago (`TER-1046`, `TER-1056`, …) and the detached `unblock-TER-*` ones, each with
its own `node_modules`.

## What already exists (TER-871, TER-974, TER-1065)

- `git.worktree.remove` (agent ≥ 0.18, `remove_empty_parent` since 0.39): removes one worktree under `root`,
  keeps it when `git status --porcelain` is not empty (`dirty`), never deletes the branch.
- `cleanupRuns` (automation/cleanup.ts): after a merge the executor made or saw (`followExternalMerges`), the
  worktrees of that card's **automation runs** are removed and their idle tabs closed; a cancelled run's
  worktree goes after 24 h (TER-974). Runs only while the project's automation is on.
- The runs API sweeper removes its own edit-run worktrees after 24 h.

What is left behind, and what this card covers:

1. worktrees an agent or a person made by hand for a card (the project's "worktree + PR" flow);
2. automation worktrees kept as `dirty` or `gave_up` whose state later became clean, and those of projects
   whose automation was turned off before the merge;
3. worktrees of cards whose PR was closed without a merge, or whose card was moved to Feito by hand.

Nothing of the existing cleanup changes; the collector only adds a second, more careful sweep.

## Safety rules

A worktree is removed only when **all** of these hold, re-checked by the agent right before the removal:

- it is under the project's `automation.worktrees_dir` (the same path guard as `git.worktree.remove`; worktrees
  elsewhere are listed as `outside_root` and never touched) and is not locked (`git worktree lock`);
- it belongs to a card of the project (below) and that card is in **done**;
- the card has a PR of its own (not `mention_only`), none of them open, and at least one merged or closed;
- no automation run of the card is active, and its runs' own cleanup is not still due (that one goes first);
- no open tab is in it: the card's linked tab, a tab of its runs, or any tab of that machine whose `cwd` is the
  worktree or inside it;
- `git status --porcelain` is empty (no uncommitted or untracked changes);
- no commit of `HEAD` is outside the remote: `git rev-list --count HEAD --not --remotes` is 0. A squash-merged
  branch still passes, because pushing it left `refs/remotes/origin/<branch>` behind.

An unknown fact (the agent could not run a check) counts as unsafe: the worktree stays.

### Which card a worktree belongs to

In order: an automation run of the project whose `worktree_path` is the worktree (or holds it: a workspace run);
else the project's ref (`KEY-123`, never a prefix of a longer number) in the worktree's branch, its folder's name
or its parent folder's name (a subtask's ref counts as its parent card). No card: kept as `no_card`. A worktree
made by hand on a branch named only after an external ticket (no termhub ref) is therefore kept; mapping by the
PR's `head_ref` is a possible follow-up.

## Passes

- **Card done** (every 10 minutes): the projects with a card that went to done in the last 48 hours are scanned
  and only those cards' worktrees are looked at. This is the "step of the card": the removal (or why it was
  kept) is an event on the card, shown in its activity and the project's feed. A worktree kept because the
  card's tab is still open is retried on the next passes until the tab goes (the tab collector, TER-1171, closes
  idle agent tabs after 24 h), within the 48 hours.
- **Daily** (the first tick from 07:00 UTC; the day is kept in memory, so a restart later that day runs it once
  more, which is harmless: removals are idempotent and test-mode lines never repeat): every project of the
  person, every linked machine.

Each pass: per project, per linked machine that is online and has an agent with the `worktree_gc` capability
(agent 0.40.0), per repository checkout of the project on it (the discovered checkouts, else the link's folder):
`git.worktree.inspect` lists the worktrees under `root` with their branch, head, dirty, unpushed commits and size;
the server classifies each and, for the ones to collect, calls `git.worktree.remove` with `require_pushed: true`.

## Dry run (test mode)

Two feature flags, as the tab collector: `worktree_gc` turns the passes on for the person in **test mode**
(they record what they would remove, remove nothing) and `worktree_gc_live` makes them remove for real. Both
are off by default.

## Events and freed space

- `worktree_collected` `{ path, machine_id, machine, branch, size_kb, trigger: daily | card_done, mode: dry | live }`:
  removed (or, in test mode, would be removed). The line says how much space it freed.
- `worktree_gc_kept` `{ path, machine_id, machine, branch, reason, trigger, mode }`: a card in done whose worktree
  stays, with why (`dirty`, `unpushed`, `tab_open`, `pr_open`, `no_pr`, `run_active`, `locked`, `unknown`).

Each is recorded once per card, worktree and outcome (`countForTask`), so the 10-minute pass never repeats a
line. Only metadata: paths, ids, counts and reasons.

## MCP

- `list_worktree_gc_candidates` `{ project_id?, machine_id?, all? }`: what a pass would do now with each worktree
  and why (read only). `live` tells whether the collector is still in test mode. Totals `size_kb` of the
  removable ones.
- `run_worktree_gc` `{ project_id?, machine_id?, dry_run? }`: one pass now; `dry_run` (default true) only
  answers. `dry_run: false` needs `worktree_gc_live` and, in the chat, the person's confirmation.

## Agent

- `git.worktree.inspect` `{ repo_dir, root }` (capability `worktree_gc`, agent 0.40.0): the worktrees of
  `repo_dir` whose real path is under `root` (never the main one), each `{ path, branch, head, locked, dirty,
  unpushed, size_kb }`; a check that fails is `null`. At most 200. git with an argv, never a shell; `du -sk`
  for the size.
- `git.worktree.remove` gains `require_pushed`: with it, a worktree with commits outside the remote answers
  `{ removed: false, dirty: false, unpushed: true }`. Sent only to agents with `worktree_gc`.

## Impact on other users

None by default: both flags are off, so no pass runs and nothing is recorded. With `worktree_gc` on (per
person, Configurações → Recursos em teste), the person gets feed lines saying what would be removed; only with
`worktree_gc_live` too are worktrees removed, and only finished ones that are clean, pushed and unused. Branches
are never deleted. Machines need agent 0.40.0; older agents are skipped.
