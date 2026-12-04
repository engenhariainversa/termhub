import { SESSION_RE, shellQuote } from './shell.js';

/**
 * TER-1232: closes a tab's tmux session together with everything its panes started.
 *
 * `tmux kill-session` hangs up the pane's terminal: the foreground process group (the agent, and the MCP
 * servers it keeps in its own group) gets SIGHUP and goes. What the agent started in another process group or
 * session — a dev server or a mock backend from a background shell, a detached helper — never sees that
 * hangup and is left behind, reparented to init, holding memory on the machine (03/12/2026: a
 * `node scripts/measure/mock-backends.js` still alive two days after its tab, on macOS).
 *
 * So, before the kill, the script reads the process table once (`ps -A -o pid= -o ppid=`, the same on Linux
 * and macOS) and takes every descendant of the session's pane pids; after the kill it sends SIGTERM to those
 * still alive, waits up to ~3 s and sends SIGKILL to the rest. A process that daemonized on its own (double
 * fork, already a child of init) is not a descendant and is left alone. Prints `reaped=<n>` (descendants
 * signalled) and exits with kill-session's status (non-zero: no such session).
 *
 * `tmux` is the command that runs tmux, trusted and already quoted by the caller. The session name is checked
 * and quoted here.
 */
export function buildKillSessionTreeScript(session: string, tmux = 'tmux'): string {
  if (!SESSION_RE.test(session) || session.length > 128) throw new Error('invalid tmux session name');
  const target = shellQuote(`=${session}`);
  return [
    `panes=$(${tmux} list-panes -s -t ${target} -F '#{pane_pid}' 2>/dev/null | tr '\\n' ' ')`,
    // every descendant of the pane pids, from one snapshot of the table (no pane pid itself: the hangup takes it)
    `kids=$(ps -A -o pid= -o ppid= 2>/dev/null | awk -v roots="$panes" 'BEGIN { n = split(roots, r, " "); for (i = 1; i <= n; i++) t[r[i]] = 1 }
{ pid[NR] = $1; pp[NR] = $2 }
END { do { ch = 0; for (i = 1; i <= NR; i++) if (!(pid[i] in t) && (pp[i] in t)) { t[pid[i]] = 1; ch = 1; print pid[i] } } while (ch) }' | tr '\\n' ' ')`,
    `${tmux} kill-session -t ${target} 2>/dev/null`,
    'rc=$?',
    'n=0',
    'for p in $kids; do kill -TERM "$p" 2>/dev/null && n=$((n + 1)); done',
    'i=0',
    'while [ "$n" -gt 0 ] && [ "$i" -lt 15 ]; do',
    '  left=""',
    '  for p in $kids; do kill -0 "$p" 2>/dev/null && left="$left $p"; done',
    '  [ -z "$left" ] && break',
    '  sleep 0.2',
    '  i=$((i + 1))',
    'done',
    '[ -n "$left" ] && for p in $left; do kill -KILL "$p" 2>/dev/null; done',
    'echo "reaped=$n"',
    'exit $rc',
  ].join('\n');
}

/** The script's count of descendants it signalled; null for anything else. */
export function parseKillSessionTree(stdout: string): number | null {
  const m = /^reaped=(\d+)$/m.exec(stdout);
  return m ? Number(m[1]) : null;
}
