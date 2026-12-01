---
symptom: ".plist continua não sendo aceito como anexo" — a bug reported again after a fix was written, tested and pushed
tags: [process, pr, merge, attachments]
evidence: fixed
card: TER-1214
pr: https://github.com/engenhariainversa/termhub/pull/570
agent: claude
date: 2026-12-01
---
## Cause

The first fix (TER-1167, PR #570, 2026-11-10) was complete and its `check` job was green, but the PR
was never merged: no comment, no review, it just sat open for three weeks. Nothing in `main` (and so
nothing in production or in the app's OTA) ever carried it. The card looked done to whoever read the
commit, and the bug came back as "still broken".

## Fix

Rebase the open PR's commit onto `main` (`git cherry-pick 1b2b3be4`) in the new card's branch, ship
it with the follow-up work (TER-1214), and close the stale PR pointing at the new one.

## How to check

Before debugging a "still broken after the fix" report, look for the fix in `main`, not only in the
history: `git branch -r --contains <sha>` must list `origin/main`, and
`gh pr list --state open --search "<card ref>"` must come back empty. A green PR the project rule
says to merge, still open, is the bug.
