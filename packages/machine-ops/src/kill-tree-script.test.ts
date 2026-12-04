/**
 * Runs the real script with `/bin/sh` against a real tmux, on a PRIVATE server
 * (`tmux -L th-test-kill-<pid> -f /dev/null`): the default socket may hold live termhub tabs, so nothing here
 * ever talks to it. Skipped when tmux is not installed.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { buildKillSessionTreeScript, parseKillSessionTree } from './kill-tree-script.js';

const hasTmux = spawnSync('tmux', ['-V']).status === 0;
const SOCKET = `th-test-kill-${process.pid}`;
const TMUX = `tmux -L ${SOCKET} -f /dev/null`;
const env = { ...process.env, TMUX: undefined, TMUX_PANE: undefined } as NodeJS.ProcessEnv;

const tmux = (...args: string[]) => execFileSync('tmux', ['-L', SOCKET, '-f', '/dev/null', ...args], { encoding: 'utf8', env, timeout: 10_000 });
const kill = (session: string) => spawnSync('/bin/sh', ['-c', buildKillSessionTreeScript(session, TMUX)], { encoding: 'utf8', env, timeout: 15_000 });
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

afterAll(() => {
  if (hasTmux) spawnSync('tmux', ['-L', SOCKET, 'kill-server'], { env });
});

describe('buildKillSessionTreeScript', () => {
  it('refuses a session name that is not one of ours, and quotes the target', () => {
    expect(() => buildKillSessionTreeScript("a'; rm -rf ~")).toThrow('invalid tmux session name');
    expect(() => buildKillSessionTreeScript('a'.repeat(129))).toThrow('invalid tmux session name');
    expect(buildKillSessionTreeScript('th-p-t1')).toContain("kill-session -t '=th-p-t1'");
  });

  it('reads only its own line', () => {
    expect(parseKillSessionTree('reaped=3\n')).toBe(3);
    expect(parseKillSessionTree('x\nreaped=0')).toBe(0);
    expect(parseKillSessionTree('reaped=')).toBeNull();
  });

  it.skipIf(!hasTmux)('kills the session and what its pane started in another process group, which the hangup misses', async () => {
    const pidFile = `/tmp/${SOCKET}-bg.pid`;
    tmux('new-session', '-d', '-s', 'th-kill-a', '-x', '80', '-y', '24', '/bin/sh');
    // a background job in its own process group (set -m), ignoring the hangup, as a detached helper would
    tmux('send-keys', '-t', '=th-kill-a:', `set -m; nohup sh -c 'trap "" HUP; while :; do sleep 1; done' >/dev/null 2>&1 & echo $! > ${pidFile}`, 'Enter');
    let bg = 0;
    await until(() => {
      const r = spawnSync('cat', [pidFile], { encoding: 'utf8' });
      bg = Number(r.stdout.trim());
      return bg > 0 && alive(bg);
    }, 'the background job');

    const r = kill('th-kill-a');
    expect(r.status).toBe(0);
    expect(parseKillSessionTree(r.stdout)).toBeGreaterThanOrEqual(1);
    await until(() => !alive(bg), 'the background job to die');
    expect(spawnSync('tmux', ['-L', SOCKET, '-f', '/dev/null', 'has-session', '-t', '=th-kill-a'], { env }).status).not.toBe(0);
    spawnSync('rm', ['-f', pidFile]);
  });

  it.skipIf(!hasTmux)('a missing session exits non-zero and signals nothing', () => {
    tmux('new-session', '-d', '-s', 'th-kill-keep', '/bin/sh');
    const r = kill('th-kill-none');
    expect(r.status).not.toBe(0);
    expect(parseKillSessionTree(r.stdout)).toBe(0);
    // another session on the same server is untouched
    expect(spawnSync('tmux', ['-L', SOCKET, '-f', '/dev/null', 'has-session', '-t', '=th-kill-keep'], { env }).status).toBe(0);
  });
});
