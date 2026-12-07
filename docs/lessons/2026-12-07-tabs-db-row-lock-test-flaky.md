---
symptom: "FAIL src/db/repositories/tabs.db.test.ts > recordEvent — a reminder with nothing new in it does not alert > a look that commits while an event waits for the row lock does not hide the wait that event opens — AssertionError: expected false to be true"
tags: [tests, ci, postgres, flaky, tabs]
evidence: observed
card: TER-1268
pr: https://github.com/engenhariainversa/termhub/pull/633
agent: claude
date: 2026-12-07
---
## Cause

Flaky timing in the test, not a regression of the PR it fails on. Seen on PR #633 (run 47917523760,
"Testes server"), which touches no tab, monitor or repository code; the full server suite with Postgres
passed locally on the same commit, and re-running the failed job passed.

The test holds the tab's row lock in one transaction, starts `recordEvent` and waits a fixed **100 ms**
before releasing the lock, assuming the event has reached `SELECT … FOR UPDATE` by then. On a busy CI
runner the event may not get there in time, so the ordering the test asserts (event waits, look commits
first) is not the one that actually ran, and `needsYou(tab)` comes out false.

## Fix

Re-run the failed job (`gh run rerun <run-id> --failed`) when the PR does not touch
`apps/server/src/db/repositories/tabs.ts` or the monitor. A lasting fix would make the test wait until
the event is really blocked on the lock (for example, poll `pg_locks` / `pg_stat_activity` for a waiting
backend) instead of sleeping 100 ms.

## How to check

The re-run's "check" job is green, and the same test passes locally:
`TERMHUB_DB_TESTS=1 DATABASE_URL=… npx -w @termhub/server vitest run src/db/repositories/tabs.db.test.ts`.
