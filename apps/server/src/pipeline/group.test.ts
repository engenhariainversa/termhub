import { describe, expect, it } from 'vitest';
import type { GhJob, GhPull, GhRun } from './github.js';
import { durationOf, groupPipeline, overall, refsOf, runsOfPull, stateOf, toJob, RECENT_MAX } from './group.js';

const NOW = Date.parse('2026-12-12T15:00:00Z');
const D = { deploy_workflow: 'deploy.yml', release_workflows: ['publish-mobile-ota.yml'] };

const pull = (o: Partial<GhPull> & { number: number }): GhPull => ({
  title: `PR ${o.number}`,
  html_url: `https://github.com/o/r/pull/${o.number}`,
  user: 'pedro',
  state: 'open',
  draft: false,
  merged_at: null,
  merge_commit_sha: null,
  head_ref: `TER-${o.number}-x`,
  head_sha: `h${o.number}`,
  base_ref: 'main',
  updated_at: '2026-12-12T14:00:00Z',
  body: null,
  ...o,
});

let nextId = 1;
const run = (o: Partial<GhRun>): GhRun => ({
  id: nextId++,
  name: 'CI e Deploy',
  path: '.github/workflows/deploy.yml',
  run_number: 1,
  run_attempt: 1,
  event: 'pull_request',
  status: 'completed',
  conclusion: 'success',
  head_sha: 'h1',
  head_branch: 'x',
  html_url: 'https://github.com/o/r/actions/runs/1',
  created_at: '2026-12-12T14:00:00Z',
  run_started_at: '2026-12-12T14:01:00Z',
  updated_at: '2026-12-12T14:05:00Z',
  pull_requests: [],
  ...o,
});

describe('stateOf / durationOf', () => {
  it('maps GitHub status and conclusion', () => {
    expect(stateOf('queued', null)).toBe('queued');
    expect(stateOf('in_progress', null)).toBe('running');
    expect(stateOf('completed', 'success')).toBe('success');
    expect(stateOf('completed', 'timed_out')).toBe('failure');
    expect(stateOf('completed', 'cancelled')).toBe('cancelled');
    expect(stateOf('completed', 'skipped')).toBe('skipped');
  });

  it('counts queue time, time so far and start to end', () => {
    expect(durationOf('queued', '2026-12-12T14:56:00Z', null, null, NOW)).toBe(4 * 60_000);
    expect(durationOf('running', '2026-12-12T14:50:00Z', '2026-12-12T14:58:00Z', null, NOW)).toBe(2 * 60_000);
    expect(durationOf('success', '2026-12-12T14:00:00Z', '2026-12-12T14:01:00Z', '2026-12-12T14:05:30Z', NOW)).toBe(270_000);
    expect(durationOf('success', null, null, null, NOW)).toBeNull();
  });

  it('overall: moving first, then the worst', () => {
    expect(overall([])).toBeNull();
    expect(overall(['success', 'failure'])).toBe('failure');
    expect(overall(['failure', 'queued'])).toBe('queued');
    expect(overall(['queued', 'running'])).toBe('running');
  });
});

describe('runsOfPull', () => {
  it('takes the CI of the current head and the CD of the merge commit, the latest run per workflow', () => {
    const p = pull({ number: 7, head_sha: 'h7', state: 'closed', merged_at: '2026-12-12T14:10:00Z', merge_commit_sha: 'm7' });
    const runs = [
      run({ head_sha: 'old', pull_requests: [7], created_at: '2026-12-12T13:00:00Z' }), // an earlier head
      run({ head_sha: 'h7', pull_requests: [7], conclusion: 'failure', created_at: '2026-12-12T14:00:00Z' }),
      run({ head_sha: 'h7', pull_requests: [7], conclusion: 'success', created_at: '2026-12-12T14:02:00Z', run_attempt: 2 }), // re-run
      run({ head_sha: 'm7', event: 'push', status: 'in_progress', conclusion: null }),
      run({ head_sha: 'm7', event: 'push', name: 'Publish mobile OTA', path: '.github/workflows/publish-mobile-ota.yml', status: 'queued', conclusion: null }),
    ];
    const out = runsOfPull(p, runs, D, NOW);
    expect(out.map((r) => [r.phase, r.name, r.state, r.kind, r.attempt])).toEqual([
      ['pr', 'CI e Deploy', 'success', 'deploy', 2],
      ['main', 'CI e Deploy', 'running', 'deploy', 1],
      ['main', 'Publish mobile OTA', 'queued', 'release', 1],
    ]);
  });

  it("finds a fork PR's runs by head sha (GitHub leaves pull_requests empty)", () => {
    const p = pull({ number: 9, head_sha: 'f9' });
    const out = runsOfPull(p, [run({ head_sha: 'f9', name: 'check', path: '.github/workflows/check.yml' })], D, NOW);
    expect(out).toHaveLength(1);
    expect(out[0]!.kind).toBe('ci');
  });
});

describe('groupPipeline', () => {
  it('lists moving PRs first, then recent ones, drops old closed PRs and keeps unclaimed runs apart', () => {
    const pulls = [
      pull({ number: 1, updated_at: '2026-12-12T10:00:00Z' }),
      pull({ number: 2, updated_at: '2026-12-12T14:30:00Z', state: 'closed', merged_at: '2026-12-12T14:30:00Z', merge_commit_sha: 'm2' }),
      pull({ number: 3, updated_at: '2026-11-01T10:00:00Z', state: 'closed' }), // old and closed: out
      pull({ number: 4, updated_at: '2026-11-01T10:00:00Z' }), // old but open: in
    ];
    const runs = [
      run({ head_sha: 'h1', pull_requests: [1], status: 'in_progress', conclusion: null }),
      run({ head_sha: 'm2', event: 'push' }),
      run({ head_sha: 'zzz', event: 'schedule', name: 'DB backup', path: '.github/workflows/db-backup.yml' }),
    ];
    const { prs, others } = groupPipeline('TER', pulls, runs, D, NOW);
    expect(prs.map((p) => [p.number, p.running, p.state, p.state_ci])).toEqual([
      [1, true, 'open', 'running'],
      [2, false, 'merged', 'success'],
      [4, false, 'open', null],
    ]);
    expect(prs[0]!.refs).toEqual(['TER-1']);
    expect(others.map((r) => r.name)).toEqual(['DB backup']);
  });

  it(`keeps at most ${RECENT_MAX} PRs, but never hides one that is running`, () => {
    const pulls = Array.from({ length: 40 }, (_, i) => pull({ number: i + 1 }));
    const runs = pulls.map((p) => run({ head_sha: p.head_sha, pull_requests: [p.number], status: 'queued', conclusion: null }));
    expect(groupPipeline('TER', pulls, runs, D, NOW).prs).toHaveLength(40);
    expect(groupPipeline('TER', pulls, [], D, NOW).prs).toHaveLength(RECENT_MAX);
  });
});

describe('refsOf / toJob', () => {
  it('reads card refs in any case, once each', () => {
    expect(refsOf('TER', ['TER-1344-pipeline', 'ter-1344 and TER-12', null])).toEqual(['TER-1344', 'TER-12']);
  });

  it('gives each step its state and duration', () => {
    const j: GhJob = {
      id: 1, name: 'deploy', status: 'in_progress', conclusion: null, created_at: '2026-12-12T14:50:00Z', started_at: '2026-12-12T14:55:00Z', completed_at: null, runner_name: 'jarvis', html_url: 'u',
      steps: [
        { number: 1, name: 'Set up job', status: 'completed', conclusion: 'success', started_at: '2026-12-12T14:55:00Z', completed_at: '2026-12-12T14:55:02Z' },
        { number: 2, name: 'Deploy', status: 'in_progress', conclusion: null, started_at: '2026-12-12T14:55:02Z', completed_at: null },
        { number: 3, name: 'Smoke', status: 'queued', conclusion: null, started_at: null, completed_at: null },
      ],
    };
    const out = toJob(j, NOW);
    expect(out.state).toBe('running');
    expect(out.duration_ms).toBe(5 * 60_000);
    expect(out.steps.map((s) => [s.state, s.duration_ms])).toEqual([['success', 2000], ['running', 298_000], ['queued', null]]);
  });
});
