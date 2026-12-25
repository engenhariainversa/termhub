/**
 * Runs the real hook script under `sh`, as Claude Code runs it: the event JSON on stdin, the tool
 * name as $1, a fake `tmux` and a fake `curl` first on PATH. The fake curl appends each request
 * body to a log, so the assertions are about what would have reached the server.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOOK_ENV_REL, HOOK_HINT_REL, HOOK_SCRIPT } from './hooks.js';

let home: string;
let bin: string;
let log: string;
let tmp: string;
let pane: string;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs the script as Claude Code would: event JSON on stdin, `claude` as $1. */
function run(event: unknown): void {
  runAs('claude', event);
}

/**
 * Runs the script as another tool would ($1 = tool) and answers what it wrote on stdout. A path with
 * nothing to send (no hook env, say) exits without reading stdin, so writing the event can fail with
 * EPIPE: that is the harness losing the race to a script that already finished, not a failure of the
 * script — which must still exit 0.
 */
function runAs(tool: string, event: unknown): string {
  const r = spawnSync('sh', [join(bin, 'termhub-hook'), tool], {
    input: JSON.stringify(event),
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, TMUX_PANE: '%1', TMPDIR: tmp, TH_SEQ: nextSeq() },
    timeout: 5000,
  });
  if (r.error && (r.error as NodeJS.ErrnoException).code !== 'EPIPE') throw r.error;
  expect(r.status).toBe(0);
  return r.stdout.toString();
}

/** `run`, with extra environment, answering what the script wrote to stderr. */
function runWithStderr(event: unknown, env: Record<string, string>): string {
  const r = spawnSync('sh', [join(bin, 'termhub-hook'), 'claude'], {
    input: JSON.stringify(event),
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, TMUX_PANE: '%1', TMPDIR: tmp, TH_SEQ: nextSeq(), ...env },
    timeout: 5000,
  });
  expect(r.status).toBe(0);
  return r.stderr.toString();
}

/**
 * The script posts in the background, so two runs' fake curls race and can append out of order. Each
 * run is numbered (TH_SEQ, inherited by its background curl), the fake curl writes "<seq>\t<body>",
 * and `logged` answers the bodies in run order: what is asserted is the order the events were sent
 * in, not which process won the race to the log.
 */
let seq = 0;
const nextSeq = (): string => String(++seq).padStart(6, '0');

const logged = (): string[] =>
  existsSync(log)
    ? readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .sort()
        .map((line) => line.slice(line.indexOf('\t') + 1))
    : [];

/** The script posts in the background: waits for the fake curl to have logged `n` bodies. */
async function bodies(n: number): Promise<string[]> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const lines = logged();
    if (lines.length >= n || Date.now() > deadline) return lines;
    await sleep(10);
  }
}

const eventOf = (body: string) => (JSON.parse(body) as { event: Record<string, unknown> }).event;

/**
 * The script posts in the background, so "nothing was posted" cannot be waited for. A dropped event is
 * proven instead by a sentinel run after it: the sentinel must be the only body logged. `bodies(1)`
 * returns as soon as the sentinel's body shows up, which a dropped event's own (background) POST could
 * still race and land after — so this also waits out that race and checks the whole log again.
 */
const SENTINEL = { hook_event_name: 'Stop', last_assistant_message: 'sentinel' };
async function onlySentinelPosted(): Promise<void> {
  run(SENTINEL);
  const sent = await bodies(1);
  expect(sent.map(eventOf)).toEqual([SENTINEL]);
  await sleep(200);
  expect(logged().map(eventOf)).toEqual([SENTINEL]);
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'hook-home-'));
  tmp = mkdtempSync(join(tmpdir(), 'hook-tmp-'));
  // The script prepends $HOME/.local/bin to PATH ahead of everything: the fakes live there, so a real
  // /opt/homebrew/bin/tmux (Homebrew on macOS) can never shadow them.
  bin = join(home, '.local', 'bin');
  log = join(home, 'curl.log');
  pane = join(home, 'pane.txt');
  mkdirSync(join(home, '.termhub'), { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(home, HOOK_ENV_REL), `TERMHUB_HOOK_URL='http://x/api/hooks/events'\nTERMHUB_HOOK_TOKEN='thk_test'\n`);
  writeFileSync(join(bin, 'termhub-hook'), HOOK_SCRIPT);
  // capture-pane prints the fake screen (nothing, and a failure, when there is none); list-panes the panes a
  // test wrote to $TH_PANES; anything else is display-message. Asked for the pane's pid (Codex, TER-1118), it
  // answers this process, the parent of every script a test runs, unless a test names another ($TH_PANE_PID).
  writeFileSync(
    join(bin, 'tmux'),
    `#!/bin/sh\ncase "$1" in\n  capture-pane) cat "${pane}" 2>/dev/null ;;\n  list-panes) cat "$TH_PANES" 2>/dev/null ;;\n  *) case "$*" in *pane_pid*) echo "\${TH_PANE_PID:-${process.pid}} th-abc" ;; *) echo th-abc ;; esac ;;\nesac\n`,
  );
  // A synchronous fake: reads the body from stdin (--data-binary @-) and appends it as one line, in a
  // single write. Body and newline used to be two appends: a test saw the body, finished, and the
  // newline's append recreated the log inside the directory afterEach was removing (ENOTEMPTY on CI).
  // It answers only when a test sets TH_REPLY: the reply body, then curl's -w status line (TH_CODE,
  // 200 by default) — what the foreground UserPromptSubmit post reads (TER-851).
  writeFileSync(
    join(bin, 'curl'),
    `#!/bin/sh\nbody=$(cat); printf '%s\\t%s\\n' "$TH_SEQ" "$body" >> "${log}"\n[ -z "$TH_REPLY" ] || printf '%s\\n%s' "$TH_REPLY" "\${TH_CODE:-200}"\n`,
  );
  for (const f of ['termhub-hook', 'tmux', 'curl']) chmodSync(join(bin, f), 0o755);
});
/**
 * Removes a test's directory. The script posts in the background, and a test that never waits for a
 * POST (it only checks stdout, say) can end while that fake curl is still starting: its append can
 * land in the middle of the removal. So a directory that turns out not to be empty is removed again,
 * for up to five seconds (curl's own `-m 5`), yielding to the event loop in between.
 */
async function removeDir(dir: string): Promise<void> {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOTEMPTY' || Date.now() > deadline) throw e;
      await sleep(25);
    }
  }
}

afterEach(async () => {
  await removeDir(home);
  await removeDir(tmp);
});

describe('termhub-hook script', () => {
  it('posts a PreToolUse event with the tool name and nothing else', async () => {
    run({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: '/secret', new_string: 'x' }, session_id: 's' });
    const sent = await bodies(1);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0])).toEqual({ tool: 'claude', session: 'th-abc', event: { hook_event_name: 'PreToolUse', tool_name: 'Edit' } });
    expect(sent[0]).not.toContain('secret');
  });

  it('takes the event\'s own tool name, not one nested in the tool input', async () => {
    run({ hook_event_name: 'PreToolUse', tool_name: 'Task', tool_input: { tool_name: 'Bash' } });
    const sent = await bodies(1);
    expect(eventOf(sent[0])).toEqual({ hook_event_name: 'PreToolUse', tool_name: 'Task' });
  });

  it('posts an MCP-style tool name that contains a hyphen, intact', async () => {
    run({ hook_event_name: 'PreToolUse', tool_name: 'mcp__claude-in-chrome__click' });
    const sent = await bodies(1);
    expect(eventOf(sent[0])).toEqual({ hook_event_name: 'PreToolUse', tool_name: 'mcp__claude-in-chrome__click' });
  });

  it('posts the same tool once and a different tool again', async () => {
    run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
    run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
    run({ hook_event_name: 'PreToolUse', tool_name: 'Read' });
    const sent = await bodies(2);
    expect(sent.map((b) => eventOf(b).tool_name)).toEqual(['Edit', 'Read']);
  });

  it('resets on UserPromptSubmit and SessionStart, so the first tool of a new turn is sent', async () => {
    run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
    run({ hook_event_name: 'UserPromptSubmit', prompt: 'do it' });
    run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
    run({ hook_event_name: 'SessionStart' });
    run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
    const sent = await bodies(5);
    expect(sent.map((b) => eventOf(b).hook_event_name)).toEqual(['PreToolUse', 'UserPromptSubmit', 'PreToolUse', 'SessionStart', 'PreToolUse']);
  });

  it('resets on Notification, so the tool retried after an approved prompt is sent again', async () => {
    run({ hook_event_name: 'PreToolUse', tool_name: 'Bash' });
    run({ hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash' });
    run({ hook_event_name: 'PreToolUse', tool_name: 'Bash' });
    const sent = await bodies(3);
    expect(sent.map((b) => eventOf(b).hook_event_name)).toEqual(['PreToolUse', 'Notification', 'PreToolUse']);
  });

  it('posts nothing for a PreToolUse without a plain identifier as the tool name', async () => {
    run({ hook_event_name: 'PreToolUse' });
    run({ hook_event_name: 'PreToolUse', tool_name: 42 });
    run({ hook_event_name: 'PreToolUse', tool_name: 'Ev"il' });
    run({ hook_event_name: 'PreToolUse', tool_name: 'Ev\\il' });
    await onlySentinelPosted();
  });

  it('posts nothing outside tmux', async () => {
    runWithStderr({ hook_event_name: 'Stop', last_assistant_message: 'x' }, { TMUX_PANE: '' });
    await onlySentinelPosted();
  });

  it('still posts the other events whole', async () => {
    run({ hook_event_name: 'Stop', last_assistant_message: 'Pronto?' });
    const sent = await bodies(1);
    expect(JSON.parse(sent[0])).toEqual({ tool: 'claude', session: 'th-abc', event: { hook_event_name: 'Stop', last_assistant_message: 'Pronto?' } });
  });

  it('keeps the marker inside TMPDIR whatever the session name contains', async () => {
    writeFileSync(join(bin, 'tmux'), "#!/bin/sh\necho '4242 ../evil name'\n");
    chmodSync(join(bin, 'tmux'), 0o755);
    run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
    await bodies(1);
    expect(existsSync(join(tmp, '..', 'evil name'))).toBe(false);
    expect(existsSync(join(home, 'evil name'))).toBe(false);
    // the marker itself must actually have been written, inside TMPDIR — otherwise a script that
    // stopped writing markers entirely (silently breaking de-dup) would pass this test too.
    const markers = readdirSync(tmp);
    expect(markers).toHaveLength(1);
    expect(readFileSync(join(tmp, markers[0]), 'utf8')).toBe('Edit');
  });

  describe('questions and permission prompts (spec 2026-09-25 §4.1)', () => {
    const ask = {
      session_id: 's1',
      transcript_path: '/home/dev/.claude/projects/-home-dev-project/s1.jsonl',
      cwd: '/home/dev/project',
      permission_mode: 'default',
      hook_event_name: 'PreToolUse',
      tool_name: 'AskUserQuestion',
      tool_input: { questions: [{ question: 'Qual cor?', header: 'Cor', options: [{ label: 'Azul (Recommended)', description: 'Calma' }, { label: 'Verde', description: 'Fresca' }], multiSelect: false }] },
      tool_use_id: 'toolu_01',
    };

    it('forwards an AskUserQuestion PreToolUse whole, and prints nothing', async () => {
      expect(runAs('claude', ask)).toBe('');
      const sent = await bodies(1);
      expect(JSON.parse(sent[0])).toEqual({ tool: 'claude', session: 'th-abc', event: ask });
    });

    it('never de-duplicates a question and never touches the marker', async () => {
      run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
      run(ask);
      run(ask);
      run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
      await bodies(3);
      await sleep(200);
      // The POSTs run in the background, so they may land in any order: what counts is which went out.
      expect(logged().map((b) => eventOf(b).tool_name).sort()).toEqual(['AskUserQuestion', 'AskUserQuestion', 'Edit']);
      expect(readFileSync(join(tmp, readdirSync(tmp)[0]), 'utf8')).toBe('Edit');
    });

    it('does not forward whole a tool whose input merely names AskUserQuestion', async () => {
      run({ hook_event_name: 'PreToolUse', tool_name: 'Task', tool_input: { tool_name: 'AskUserQuestion', prompt: 'secret' } });
      const sent = await bodies(1);
      expect(eventOf(sent[0])).toEqual({ hook_event_name: 'PreToolUse', tool_name: 'Task' });
    });

    it('never forwards the input when tool_input (naming AskUserQuestion) is serialised before the real tool_name', async () => {
      // Claude Code writes hook_event_name and tool_name before tool_input, but the whole-forward
      // path must not rely on that order alone: if the first "tool_name" found is actually nested
      // inside another tool's input, the fallback is the ordinary name-only path — never the input.
      const event = { hook_event_name: 'PreToolUse', tool_input: { tool_name: 'AskUserQuestion', prompt: 'secret' }, tool_name: 'Task' };
      run(event);
      const sent = await bodies(1);
      expect(sent[0]).not.toContain('secret');
      expect(sent[0]).not.toContain('tool_input');
      expect(Object.keys(eventOf(sent[0])).sort()).toEqual(['hook_event_name', 'tool_name']);
    });

    it('drops an AskUserQuestion PermissionRequest even when its input nests a fake "hook_event_name":"PreToolUse"', async () => {
      // The branch is picked on the event's own (first) hook_event_name, not by searching the whole
      // payload for the substring: a nested lookalike must not steer a PermissionRequest into the
      // PreToolUse path, where AskUserQuestion would be forwarded whole.
      const event = {
        hook_event_name: 'PermissionRequest',
        tool_name: 'AskUserQuestion',
        tool_input: {
          questions: ask.tool_input.questions,
          evidence: { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf /secret' } },
        },
      };
      expect(runAs('claude', event)).toBe('');
      await onlySentinelPosted();
    });

    it('reduces a PermissionRequest to the tool name, and prints nothing', async () => {
      const event = { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm -rf /secret' }, permission_suggestions: [{ type: 'addDirectories', directories: ['/secret'] }] };
      expect(runAs('claude', event)).toBe('');
      const sent = await bodies(1);
      expect(JSON.parse(sent[0])).toEqual({ tool: 'claude', session: 'th-abc', event: { hook_event_name: 'PermissionRequest', tool_name: 'Bash' } });
      expect(sent[0]).not.toContain('secret');
    });

    describe('permission hints (TER-614)', () => {
      const optIn = () => {
        mkdirSync(join(home, '.termhub'), { recursive: true });
        writeFileSync(join(home, HOOK_HINT_REL), '');
      };

      it("sends a command tool's prompt whole when the machine opted in", async () => {
        optIn();
        const event = { session_id: 's1', cwd: '/w', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: "cat <<'EOF' > ação.txt\nolá\nEOF", description: 'Write' } };
        expect(runAs('claude', event)).toBe('');
        const [body] = await bodies(1);
        expect(JSON.parse(body!).event).toEqual(event);
      });

      it('sends a file tool whole too, and any other tool reduced', async () => {
        optIn();
        run({ hook_event_name: 'PermissionRequest', tool_name: 'Edit', tool_input: { file_path: '/w/a.ts' } });
        run({ hook_event_name: 'PermissionRequest', tool_name: 'WebFetch', tool_input: { url: 'https://x.test/?k=secret' } });
        const sent = await bodies(2);
        expect(JSON.parse(sent[0]!).event.tool_input).toEqual({ file_path: '/w/a.ts' });
        expect(JSON.parse(sent[1]!).event).toEqual({ hook_event_name: 'PermissionRequest', tool_name: 'WebFetch' });
      });

      it('keeps the reduced body for a prompt past 200000 characters', async () => {
        optIn();
        run({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: `echo ${'x'.repeat(200_001)}` } });
        const [body] = await bodies(1);
        expect(JSON.parse(body!).event).toEqual({ hook_event_name: 'PermissionRequest', tool_name: 'Bash' });
      });
    });

    it('drops AskUserQuestion\'s own PermissionRequest (its PreToolUse carried the question) and odd names', async () => {
      expect(runAs('claude', { hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: ask.tool_input })).toBe('');
      run({ hook_event_name: 'PermissionRequest', tool_name: 'Ev"il' });
      run({ hook_event_name: 'PermissionRequest' });
      await onlySentinelPosted();
    });
  });

  describe('spinner verb', () => {
    /** What the fake tmux answers to capture-pane: the visible pane, top to bottom. */
    const screen = (...lines: string[]) => writeFileSync(pane, `${lines.join('\n')}\n`);
    /** Claude Code's bottom area as it looks mid-turn: transcript, spinner, todo list, input box, hints, blank rows. */
    const claudeScreen = (spinner: string) => [
      '● Update(src/app.ts)',
      '  ⎿  Updated src/app.ts with 2 additions',
      '',
      spinner,
      '  ⎿  ☐ Write the failing test',
      '     ☐ Make it pass',
      '',
      '╭──────────────────────────────────────────╮',
      '│ >                                        │',
      '╰──────────────────────────────────────────╯',
      '  ⏵⏵ accept edits on (shift+tab to cycle)',
      '',
      '',
    ];

    it('posts the verb of the spinner line with the tool name, and no other screen text', async () => {
      screen(...claudeScreen('✻ Moonwalking… (12s · esc to interrupt)'), 'API_KEY=sk-secret');
      run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
      const sent = await bodies(1);
      expect(JSON.parse(sent[0])).toEqual({ tool: 'claude', session: 'th-abc', event: { hook_event_name: 'PreToolUse', tool_name: 'Edit', verb: 'Moonwalking' } });
      for (const leak of ['secret', 'Update', 'failing', 'accept', '12s']) expect(sent[0]).not.toContain(leak);
    });

    it('reads the verb whatever the spinner glyph, with "…" or "..."', async () => {
      const cases: [string, string][] = [
        ['✻ Brewing… (3s · esc to interrupt)', 'Brewing'],
        ['✽ Clauding… (esc to interrupt · 40s · ↓ 1.2k tokens)', 'Clauding'],
        ['✶ Pondering…', 'Pondering'],
        ['✳ Noodling… (1m 2s)', 'Noodling'],
        ['· Vibing…', 'Vibing'],
        ['✢ Honking… (esc to interrupt)', 'Honking'],
        ['* Schlepping... (esc to interrupt)', 'Schlepping'],
      ];
      // one tool per case: the verb changes each time, so every one is posted
      for (const [line] of cases) {
        screen(...claudeScreen(line));
        run({ hook_event_name: 'PreToolUse', tool_name: 'Read' });
      }
      const sent = await bodies(cases.length);
      expect(sent.map((b) => eventOf(b).verb)).toEqual(cases.map(([, verb]) => verb));
    });

    it('posts the tool without a verb when no spinner is on screen, or tmux cannot capture', async () => {
      screen('$ ls', 'README.md  src', 'Loading… done', '- Thinking about it...', '✻ Brewed for 2m 3s');
      run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
      rmSync(pane);
      run({ hook_event_name: 'PreToolUse', tool_name: 'Read' });
      const sent = await bodies(2);
      expect(sent.map(eventOf)).toEqual([
        { hook_event_name: 'PreToolUse', tool_name: 'Edit' },
        { hook_event_name: 'PreToolUse', tool_name: 'Read' },
      ]);
    });

    it('drops a spinner word that is not plain ASCII letters, 2 to 24 of them', async () => {
      const hostile = [
        '✻ Ev"il… (1s)',
        '✻ Back\\slash… (1s)',
        '✻ Moonwalking…"},"x":"y',
        '✻ Two words… (1s)',
        '✻ Construção… (1s)',
        '✻ X… (1s)',
        `✻ ${'A'.repeat(25)}… (1s)`,
        '✻ Brewing(1s)…',
        '✻  Brewing… (1s)',
      ];
      hostile.forEach((line, i) => {
        screen(...claudeScreen(line));
        // a different tool each time, so the de-dup never hides a post
        run({ hook_event_name: 'PreToolUse', tool_name: `Tool${i}` });
      });
      const sent = await bodies(hostile.length);
      expect(sent).toHaveLength(hostile.length);
      for (const body of sent) expect(Object.keys(eventOf(body)).sort()).toEqual(['hook_event_name', 'tool_name']);
    });

    it('accepts a 24-letter verb', async () => {
      screen(...claudeScreen(`✻ ${'A'.repeat(24)}… (1s)`));
      run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
      const sent = await bodies(1);
      expect(eventOf(sent[0]).verb).toBe('A'.repeat(24));
    });

    it('takes the lowest spinner-looking line, the live one', async () => {
      screen('✻ Pondering… (old line in the transcript)', ...claudeScreen('✻ Moseying… (2s)'));
      run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
      const sent = await bodies(1);
      expect(eventOf(sent[0]).verb).toBe('Moseying');
    });

    it('only takes a spinner at column 0: indented look-alikes below it (a draft, tool output) never win', async () => {
      screen(
        '✽ Mulling… (11s · ↓ 498 tokens)',
        '  ⎿  ☐ Write the failing test',
        '╭──────────────────────────────────────────╮',
        '│ > first line of a draft                  │',
        '  * Fixing... the secret bug',
        '    · Password…',
        '   ✻ Secret… (1s)',
        '╰──────────────────────────────────────────╯',
      );
      run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
      const sent = await bodies(1);
      expect(eventOf(sent[0]).verb).toBe('Mulling');
    });

    it('posts no verb when the only spinner-looking line is indented', async () => {
      screen('$ cat notes.md', '  * Fixing... the bug', '    · Password…');
      run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
      const sent = await bodies(1);
      expect(eventOf(sent[0])).toEqual({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
    });

    it('still finds the verb, silently, with invalid UTF-8 on screen under a UTF-8 locale', async () => {
      const lines = claudeScreen('✻ Brewing… (3s · esc to interrupt)');
      writeFileSync(pane, Buffer.concat([Buffer.from('garbage \xff\xfe\xc3( bytes\n', 'latin1'), Buffer.from(`${lines.join('\n')}\n`), Buffer.from('tail \xff\n', 'latin1')]));
      const stderr = runWithStderr({ hook_event_name: 'PreToolUse', tool_name: 'Edit' }, { LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' });
      const sent = await bodies(1);
      expect(eventOf(sent[0]).verb).toBe('Brewing');
      expect(stderr).toBe('');
    });

    it('de-duplicates on tool and verb together', async () => {
      screen(...claudeScreen('✻ Brewing… (1s)'));
      run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
      run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
      screen(...claudeScreen('✻ Musing… (9s)'));
      run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
      rmSync(pane);
      run({ hook_event_name: 'PreToolUse', tool_name: 'Edit' });
      const sent = await bodies(3);
      await sleep(200);
      expect(logged().map((b) => eventOf(b).verb ?? null)).toEqual(['Brewing', 'Musing', null]);
    });
  });

  describe('subagents (spec 2026-09-26 §4.5)', () => {
    /** A subagent's event as Claude Code 2.1.283 writes it: agent_id and agent_type before hook_event_name. */
    const fromSubagent = (over: Record<string, unknown> = {}) => ({
      session_id: 's1',
      transcript_path: '/home/dev/.claude/projects/-w/s1.jsonl',
      cwd: '/w',
      prompt_id: 'p1',
      permission_mode: 'default',
      agent_id: 'a1b2c3',
      agent_type: 'general-purpose',
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'ls /secret' },
      tool_use_id: 'toolu_9',
      ...over,
    });

    it("flags a subagent's tool call and permission prompt, names the agent, and still sends only the tool name", async () => {
      run(fromSubagent());
      run(fromSubagent({ hook_event_name: 'PermissionRequest', tool_name: 'Edit' }));
      const sent = await bodies(2);
      expect(sent.map(eventOf)).toEqual([
        { hook_event_name: 'PreToolUse', tool_name: 'Bash', subagent: true, agent_id: 'a1b2c3' },
        { hook_event_name: 'PermissionRequest', tool_name: 'Edit', subagent: true, agent_id: 'a1b2c3' },
      ]);
      for (const body of sent) expect(body).not.toContain('secret');
    });

    it("leaves the main thread's events alone (no agent_id)", async () => {
      run({ session_id: 's1', transcript_path: '/home/dev/.claude/projects/-w/s1.jsonl', cwd: '/w', prompt_id: 'p1', permission_mode: 'default', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'toolu_8' });
      const [body] = await bodies(1);
      expect(eventOf(body!)).toEqual({ hook_event_name: 'PreToolUse', tool_name: 'Bash' });
    });

    it('"agent_id" inside a value, or inside tool_input, is not a subagent', async () => {
      run({ session_id: 's1', cwd: '/w/"agent_id":x', hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { agent_id: 'x', note: '"agent_id":"y"' } });
      run({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { agent_id: 'x' } });
      const sent = await bodies(2);
      expect(sent.map(eventOf)).toEqual([
        { hook_event_name: 'PreToolUse', tool_name: 'Read' },
        { hook_event_name: 'PermissionRequest', tool_name: 'Bash' },
      ]);
    });

    it("an AskUserQuestion from a subagent still travels whole, its agent_id included", async () => {
      const ask = fromSubagent({ tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Qual cor?', header: 'Cor', options: [{ label: 'Azul' }, { label: 'Verde' }], multiSelect: false }] } });
      run(ask);
      const [body] = await bodies(1);
      expect(eventOf(body!)).toEqual(ask);
    });
  });

  describe('subagent ids (spec 2026-09-30 tab questions per subagent)', () => {
    const A = 'ac5724783efd1ee13';
    const B = 'b0e1f2a3c4d5e6f70';
    /** A payload shaped as measured (Claude Code 2.1.285): agent_id and agent_type before hook_event_name for a subagent. */
    const payload = (agent: string | null, over: Record<string, unknown> = {}) => ({
      session_id: 's1',
      transcript_path: '/home/dev/.claude/projects/-w/s1.jsonl',
      cwd: '/w',
      prompt_id: 'p1',
      permission_mode: 'default',
      ...(agent === null ? {} : { agent_id: agent, agent_type: 'general-purpose' }),
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'ls /secret' },
      tool_use_id: 'toolu_9',
      ...over,
    });
    const permission = { hook_event_name: 'PermissionRequest', permission_suggestions: [] };
    const subagentStop = { hook_event_name: 'SubagentStop', stop_hook_active: false, last_assistant_message: 'the secret answer', tool_name: undefined, tool_input: undefined, tool_use_id: undefined };
    const markFile = () => join(tmp, 'termhub-hook-th-abc');

    it("carries the subagent's id on its PreToolUse and PermissionRequest", async () => {
      run(payload(A));
      run(payload(A, permission));
      const sent = await bodies(2);
      expect(sent.map((b) => JSON.stringify(eventOf(b)))).toEqual([
        `{"hook_event_name":"PreToolUse","tool_name":"Bash","subagent":true,"agent_id":"${A}"}`,
        `{"hook_event_name":"PermissionRequest","tool_name":"Bash","subagent":true,"agent_id":"${A}"}`,
      ]);
      for (const body of sent) expect(body).not.toContain('secret');
    });

    it('puts the verb before the flag and the id when a spinner is on screen', async () => {
      writeFileSync(pane, '✻ Moonwalking… (12s · esc to interrupt)\n');
      run(payload(A));
      const [body] = await bodies(1);
      expect(JSON.stringify(eventOf(body!))).toBe(`{"hook_event_name":"PreToolUse","tool_name":"Bash","verb":"Moonwalking","subagent":true,"agent_id":"${A}"}`);
    });

    it("leaves the main thread's bodies byte for byte as they were", async () => {
      run(payload(null));
      run(payload(null, permission));
      const sent = await bodies(2);
      expect(sent).toEqual([
        '{"tool":"claude","session":"th-abc","event":{"hook_event_name":"PreToolUse","tool_name":"Bash"}}',
        '{"tool":"claude","session":"th-abc","event":{"hook_event_name":"PermissionRequest","tool_name":"Bash"}}',
      ]);
    });

    it('drops an id of 65 characters or with a character outside A-Za-z0-9_-, and keeps the flag', async () => {
      run(payload('a'.repeat(65)));
      run(payload('a.b', permission));
      run(payload('a"b', { tool_name: 'Edit' }));
      const sent = await bodies(3);
      expect(sent.map(eventOf)).toEqual([
        { hook_event_name: 'PreToolUse', tool_name: 'Bash', subagent: true },
        { hook_event_name: 'PermissionRequest', tool_name: 'Bash', subagent: true },
        { hook_event_name: 'PreToolUse', tool_name: 'Edit', subagent: true },
      ]);
    });

    it('drops a non-ASCII letter under a UTF-8 locale, where a range like a-z would let it through', async () => {
      // macOS /bin/sh (bash) matches a bracket range by the locale's collation: under a UTF-8 locale,
      // what Claude Code inherits on a person's machine, "é" sits inside a-z.
      runWithStderr(payload('é1'), { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' });
      runWithStderr(payload('é1', subagentStop), { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' });
      const [body] = await bodies(1);
      await sleep(200);
      expect(logged()).toHaveLength(1);
      expect(eventOf(body!)).toEqual({ hook_event_name: 'PreToolUse', tool_name: 'Bash', subagent: true });
    });

    it('accepts an id of 64 characters', async () => {
      const id = `${'a'.repeat(62)}_-`;
      run(payload(id));
      const [body] = await bodies(1);
      expect(eventOf(body!)).toEqual({ hook_event_name: 'PreToolUse', tool_name: 'Bash', subagent: true, agent_id: id });
    });

    it('never forwards the id for Codex: the flag alone travels', async () => {
      runAs('codex', payload(A));
      const [body] = await bodies(1);
      expect(body).toBe('{"tool":"codex","session":"th-abc","event":{"hook_event_name":"PreToolUse","tool_name":"Bash","subagent":true}}');
    });

    it("reduces a SubagentStop to its three keys, never its last message", async () => {
      run(payload(A, subagentStop));
      const [body] = await bodies(1);
      expect(JSON.stringify(eventOf(body!))).toBe(`{"hook_event_name":"SubagentStop","subagent":true,"agent_id":"${A}"}`);
      expect(body).not.toContain('secret');
    });

    it('posts nothing for a SubagentStop whose id was dropped, or that has none', async () => {
      run(payload('a'.repeat(65), subagentStop));
      run(payload('a.b', subagentStop));
      run({ hook_event_name: 'SubagentStop', last_assistant_message: 'x' });
      await onlySentinelPosted();
    });

    it("keys the marker by agent: one agent's tool call never swallows another's", async () => {
      run(payload(A));
      run(payload(B));
      run(payload(A));
      const sent = await bodies(3);
      expect(sent.map((b) => eventOf(b).agent_id)).toEqual([A, B, A]);
    });

    it('still dedupes one agent repeating a tool, and the main thread the same way, with the marker as before', async () => {
      run(payload(A));
      run(payload(A));
      run(payload(null));
      run(payload(null));
      await bodies(2);
      await sleep(200);
      expect(logged().map((b) => eventOf(b).agent_id ?? null)).toEqual([A, null]);
      expect(readFileSync(markFile(), 'utf8')).toBe('Bash');
      writeFileSync(pane, '✻ Brewing… (1s)\n');
      run(payload(null, { tool_name: 'Edit' }));
      await bodies(3);
      expect(readFileSync(markFile(), 'utf8')).toBe('Edit Brewing');
    });

    it("clears the marker on a Claude PermissionRequest, so the tool call after the dialog is posted", async () => {
      run(payload(A));
      run(payload(A, permission));
      run(payload(A));
      run(payload(null));
      run(payload(null, permission));
      run(payload(null));
      const sent = await bodies(6);
      expect(sent.map((b) => `${eventOf(b).hook_event_name}:${eventOf(b).agent_id ?? ''}`)).toEqual([
        `PreToolUse:${A}`,
        `PermissionRequest:${A}`,
        `PreToolUse:${A}`,
        'PreToolUse:',
        'PermissionRequest:',
        'PreToolUse:',
      ]);
    });
  });
});

describe('hook script — Cursor CLI', () => {
  // beforeSubmitPrompt is a blocking event in Cursor: whatever the hook prints on stdout is its
  // answer, and it can cancel the prompt. An empty stdout lets the prompt through (checked against
  // cursor-agent 2026.09.18), so the script must never print anything, on any path.
  it('prints nothing on stdout for beforeSubmitPrompt, and forwards the payload as it came', async () => {
    const event = { hook_event_name: 'beforeSubmitPrompt', conversation_id: 'c1', prompt: 'p', attachments: [] };
    expect(runAs('cursor', event)).toBe('');
    const [body] = await bodies(1);
    expect(JSON.parse(body)).toMatchObject({ tool: 'cursor', session: 'th-abc', event });
  });

  it('prints nothing on stdout when it has nothing to send either', () => {
    rmSync(join(home, HOOK_ENV_REL));
    expect(runAs('cursor', { hook_event_name: 'beforeSubmitPrompt' })).toBe('');
  });
});

describe('hook script — Codex', () => {
  const base = { session_id: 's1', turn_id: 't1', transcript_path: '/x', cwd: '/w' };
  const pre = { ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat /secret' }, tool_use_id: 'exec-1' };
  const post = { ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'cat /secret' }, tool_response: 'top secret output', tool_use_id: 'exec-1' };

  /** notify passes the payload as $2 and nothing on stdin. */
  function runNotify(payload: string): string {
    const r = spawnSync('sh', [join(bin, 'termhub-hook'), 'codex', payload], {
      input: '',
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, TMUX_PANE: '%1', TMPDIR: tmp, TH_SEQ: nextSeq() },
      timeout: 5000,
    });
    expect(r.status).toBe(0);
    return r.stdout.toString();
  }

  it('posts a notify payload from argv as it came', async () => {
    const payload = JSON.stringify({ type: 'agent-turn-complete', 'turn-id': 't1', 'last-assistant-message': 'done' });
    expect(runNotify(payload)).toBe('');
    const [body] = await bodies(1);
    expect(JSON.parse(body)).toEqual({ tool: 'codex', session: 'th-abc', event: JSON.parse(payload) });
  });

  it('reads a hook payload from stdin and reduces PreToolUse to the tool name', async () => {
    expect(runAs('codex', pre)).toBe('');
    const [body] = await bodies(1);
    expect(JSON.parse(body)).toEqual({ tool: 'codex', session: 'th-abc', event: { hook_event_name: 'PreToolUse', tool_name: 'Bash' } });
    expect(body).not.toContain('secret');
  });

  it('reduces PostToolUse the same way, keeping its own name, and dedupes it against the PreToolUse', async () => {
    runAs('codex', pre);
    await bodies(1);
    runAs('codex', post);
    // a different tool is not a duplicate: it doubles as the proof that the PostToolUse above was held back
    runAs('codex', { ...post, tool_name: 'apply_patch' });
    const sent = await bodies(2);
    await sleep(200);
    expect(logged().map(eventOf)).toEqual([
      { hook_event_name: 'PreToolUse', tool_name: 'Bash' },
      { hook_event_name: 'PostToolUse', tool_name: 'apply_patch' },
    ]);
    expect(sent.join('')).not.toContain('secret');
  });

  it('reduces a PostToolUse that comes first, and never leaks tool_response', async () => {
    runAs('codex', post);
    const [body] = await bodies(1);
    expect(JSON.parse(body).event).toEqual({ hook_event_name: 'PostToolUse', tool_name: 'Bash' });
    expect(body).not.toContain('secret');
  });

  it('posts a PermissionRequest whole and clears the marker, so the approved tool\'s PostToolUse gets through', async () => {
    const request = { ...base, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'touch hello.txt', description: 'Allow creating hello.txt?' } };
    runAs('codex', pre);
    await bodies(1);
    expect(runAs('codex', request)).toBe('');
    await bodies(2);
    runAs('codex', post);
    const sent = await bodies(3);
    expect(sent.map(eventOf)).toEqual([
      { hook_event_name: 'PreToolUse', tool_name: 'Bash' },
      request,
      { hook_event_name: 'PostToolUse', tool_name: 'Bash' },
    ]);
  });

  it('posts the reduced body when a Codex PermissionRequest is too big for the server (256 KB limit)', async () => {
    const huge = { ...base, hook_event_name: 'PermissionRequest', tool_name: 'apply_patch', tool_input: { command: 'x'.repeat(210000), description: 'big' } };
    runAs('codex', huge);
    const [body] = await bodies(1);
    expect(JSON.parse(body)).toEqual({ tool: 'codex', session: 'th-abc', event: { hook_event_name: 'PermissionRequest', tool_name: 'apply_patch' } });
  });

  it('does not read the screen for a Codex tool call (the spinner verb is Claude-only)', async () => {
    writeFileSync(pane, '✻ Moonwalking… (12s · esc to interrupt)\n');
    runAs('codex', pre);
    const [body] = await bodies(1);
    expect(eventOf(body)).toEqual({ hook_event_name: 'PreToolUse', tool_name: 'Bash' });
  });

  it('reduces a Codex PreToolUse named AskUserQuestion like any other tool', async () => {
    runAs('codex', { ...pre, tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'secret?' }] } });
    const [body] = await bodies(1);
    expect(eventOf(body)).toEqual({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion' });
  });

  describe('request_user_input', () => {
    const question = { questions: [{ header: 'Nome', id: 'nome_arquivo', question: 'Azul ou verde?', options: [{ label: 'azul.txt', description: 'Usar azul.' }, { label: 'verde.txt', description: 'Usar verde.' }] }] };
    const ask = { ...pre, tool_name: 'request_user_input', tool_input: question, tool_use_id: 'call-1' };

    it('forwards the Codex question whole, and prints nothing', async () => {
      expect(runAs('codex', ask)).toBe('');
      const [body] = await bodies(1);
      expect(JSON.parse(body)).toEqual({ tool: 'codex', session: 'th-abc', event: ask });
    });

    it('neither reads nor writes the marker, so two questions in a row are two questions', async () => {
      runAs('codex', ask);
      runAs('codex', ask);
      await bodies(2);
      runAs('codex', pre);
      await bodies(3);
      expect(logged().map((b) => eventOf(b).tool_name)).toEqual(['request_user_input', 'request_user_input', 'Bash']);
    });

    it('sends the PostToolUse of every question in a row (the question clears the marker)', async () => {
      const answered = { ...post, tool_name: 'request_user_input', tool_response: 'azul.txt' };
      runAs('codex', ask);
      await bodies(1);
      runAs('codex', answered);
      await bodies(2);
      runAs('codex', ask);
      await bodies(3);
      runAs('codex', answered);
      const sent = await bodies(4);
      expect(sent.map((b) => eventOf(b).hook_event_name)).toEqual(['PreToolUse', 'PostToolUse', 'PreToolUse', 'PostToolUse']);
    });

    it('also clears the marker when the oversize question goes reduced', async () => {
      const answered = { ...post, tool_name: 'request_user_input' };
      const huge = { ...ask, tool_input: { questions: [{ question: 'x'.repeat(210000), options: [] }] } };
      runAs('codex', answered);
      await bodies(1);
      runAs('codex', huge);
      await bodies(2);
      runAs('codex', answered);
      const sent = await bodies(3);
      expect(sent.map((b) => eventOf(b).hook_event_name)).toEqual(['PostToolUse', 'PreToolUse', 'PostToolUse']);
    });

    it('posts the reduced body when the question is too big for the server (256 KB limit)', async () => {
      const huge = { ...ask, tool_input: { questions: [{ question: 'x'.repeat(210000), options: [] }] } };
      runAs('codex', huge);
      const [body] = await bodies(1);
      expect(JSON.parse(body)).toEqual({ tool: 'codex', session: 'th-abc', event: { hook_event_name: 'PreToolUse', tool_name: 'request_user_input' } });
    });

    it('reduces Claude\'s tool of that name like any other', async () => {
      runAs('claude', { hook_event_name: 'PreToolUse', tool_name: 'request_user_input', tool_input: { questions: [{ question: 'secret?' }] } });
      const [body] = await bodies(1);
      expect(eventOf(body)).toEqual({ hook_event_name: 'PreToolUse', tool_name: 'request_user_input' });
      expect(body).not.toContain('secret');
    });

    it('never forwards the input when tool_input is serialised before the real tool_name', async () => {
      runAs('codex', { hook_event_name: 'PreToolUse', tool_input: { tool_name: 'request_user_input', questions: [{ question: 'secret?' }] }, tool_name: 'Bash' });
      const [body] = await bodies(1);
      expect(body).not.toContain('secret');
    });

    it('still sends the PostToolUse that follows the answer', async () => {
      runAs('codex', ask);
      await bodies(1);
      runAs('codex', { ...post, tool_name: 'request_user_input', tool_response: 'azul.txt' });
      const sent = await bodies(2);
      expect(eventOf(sent[1])).toEqual({ hook_event_name: 'PostToolUse', tool_name: 'request_user_input' });
      expect(sent[1]).not.toContain('azul');
    });
  });

  it('drops a Codex PermissionRequest whose tool name is odd or missing', async () => {
    runAs('codex', { ...base, hook_event_name: 'PermissionRequest', tool_name: 'Ev"il' });
    runAs('codex', { ...base, hook_event_name: 'PermissionRequest' });
    await onlySentinelPosted();
  });

  it('forwards the events without a tool as they came', async () => {
    const stop = { ...base, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done' };
    runAs('codex', stop);
    const [body] = await bodies(1);
    expect(eventOf(body)).toEqual(stop);
  });
});

describe('hook script — origin note on UserPromptSubmit (TER-851)', () => {
  const note = JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'termhub origin note: x' } });
  const prompt = { session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: 'pode mesclar' };

  function runReplying(tool: string, event: unknown, env: Record<string, string>): string {
    const r = spawnSync('sh', [join(bin, 'termhub-hook'), tool], {
      input: JSON.stringify(event),
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, TMUX_PANE: '%1', TMPDIR: tmp, TH_SEQ: nextSeq(), ...env },
      timeout: 5000,
    });
    expect(r.status).toBe(0);
    return r.stdout.toString();
  }

  it('prints the server’s note for a Claude prompt, after posting the prompt', () => {
    expect(runReplying('claude', prompt, { TH_REPLY: note })).toBe(`${note}\n`);
    // posted in the foreground: logged by the time the script exits
    expect(logged().map(eventOf)).toEqual([prompt]);
  });

  it('prints nothing for a reply that is not a 200', () => {
    expect(runReplying('claude', prompt, { TH_REPLY: note, TH_CODE: '202' })).toBe('');
  });

  it('prints nothing for a 200 without the note’s prefix (an older server’s answer)', () => {
    expect(runReplying('claude', prompt, { TH_REPLY: '{"ok":true,"tab_id":"t1","state":"working"}' })).toBe('');
  });

  it('prints nothing when the server does not answer', () => {
    expect(runReplying('claude', prompt, {})).toBe('');
  });

  it('prints nothing for any other event, nor for another tool’s prompt', async () => {
    expect(runReplying('claude', { hook_event_name: 'Stop', last_assistant_message: 'x' }, { TH_REPLY: note })).toBe('');
    expect(runReplying('codex', prompt, { TH_REPLY: note })).toBe('');
    expect(runReplying('claude', { session_id: 's1', agent_id: 'a1', hook_event_name: 'UserPromptSubmit', prompt: 'x' }, { TH_REPLY: note })).toBe('');
    await bodies(3);
  });
});

/**
 * Codex 0.164 (TER-1118): a `codex` typed in a shell attaches to Codex's shared app-server daemon, which runs
 * the hooks and notify with the environment of the pane it was started from — another tab's $TMUX_PANE.
 * A fake `ps` answers the process table: the script ("ME", the fake's parent) under the daemon, and the
 * termhub panes' shells with their Codex; a fake `list-panes` answers each pane's shell, session and folder.
 */
describe('hook script — Codex under the shared app-server daemon', () => {
  const SID = '01a17dc3-d139-7e53-843b-c28eea709692';
  const OTHER = '01a17dc2-ae1c-71d1-8e1b-b9b2013235be';
  const prompt = { session_id: SID, turn_id: 't1', transcript_path: `/h/.codex/sessions/2026/10/27/rollout-2026-10-27T11-29-07-${SID}.jsonl`, cwd: '/w/termhub', hook_event_name: 'UserPromptSubmit', prompt: 'Teste' };
  const notify = JSON.stringify({ type: 'agent-turn-complete', 'thread-id': SID, 'turn-id': 't1', 'last-assistant-message': 'Tudo certo!' });
  const DAEMON = ['ME 1000 ?? /bin/sh /h/.termhub/bin/termhub-hook codex', '1000 1 ?? /h/.codex/packages/bin/codex app-server --listen unix:// --managed-daemon'];
  // pane A (2001) and pane B (3001) run Codex in the same folder; pane C (4001) runs it elsewhere
  const PANE_PROCS = [
    '2001 1 ttys045 -zsh',
    '2002 2001 ttys045 node /h/.nvm/versions/node/v22/bin/codex',
    '3001 1 ttys044 -zsh',
    '3002 3001 ttys044 /opt/homebrew/bin/codex --no-alt-screen',
    '4001 1 ttys021 -zsh',
    '4002 4001 ttys021 node /h/.nvm/versions/node/v22/bin/codex',
  ];
  const PANES = ['2001\ttermhub-p-a\t/w/termhub', '3001\ttermhub-p-b\t/w/termhub', '4001\ttermhub-q-c\t/w/other', '5001\tmine\t/w/termhub'];

  function setUp(procs: string[], panes: string[]): void {
    writeFileSync(join(home, 'ps.txt'), `${procs.join('\n')}\n`);
    writeFileSync(join(home, 'panes.txt'), `${panes.join('\n')}\n`);
    writeFileSync(join(bin, 'ps'), `#!/bin/sh\nsed "s/^ME /$PPID /" "${join(home, 'ps.txt')}"\n`);
    chmodSync(join(bin, 'ps'), 0o755);
  }

  /** Runs the script as the daemon would: the stale pane of another tab in $TMUX_PANE, the event on stdin or (notify) in argv. */
  function runUnderDaemon(event: unknown, argv: string | null = null): void {
    const r = spawnSync('sh', [join(bin, 'termhub-hook'), 'codex', ...(argv === null ? [] : [argv])], {
      input: argv === null ? JSON.stringify(event) : '',
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, TMUX_PANE: '%3773', TH_PANE_PID: '9999', TH_PANES: join(home, 'panes.txt'), TMPDIR: tmp, TH_SEQ: nextSeq() },
      timeout: 5000,
    });
    if (r.error && (r.error as NodeJS.ErrnoException).code !== 'EPIPE') throw r.error;
    expect(r.status).toBe(0);
  }

  const sessionOf = (body: string) => (JSON.parse(body) as { session: string }).session;
  const bind = (session: string, line: string) => writeFileSync(join(tmp, `termhub-codex-${session.replace(/[^A-Za-z0-9_-]/g, '_')}`), `${line}\n`);

  it('posts under the one termhub pane running Codex in the event’s folder, never under the daemon’s pane', async () => {
    setUp([...DAEMON, '2001 1 ttys045 -zsh', '2002 2001 ttys045 node /h/.nvm/versions/node/v22/bin/codex', '4001 1 ttys021 -zsh', '4002 4001 ttys021 node /h/.nvm/versions/node/v22/bin/codex'], PANES);
    runUnderDaemon(prompt);
    const [body] = await bodies(1);
    expect(JSON.parse(body)).toEqual({ tool: 'codex', session: 'termhub-p-a', event: prompt });
  });

  it('remembers the pane, so the notify that carries only the session id reaches it too', async () => {
    setUp([...DAEMON, '2001 1 ttys045 -zsh', '2002 2001 ttys045 node /h/.nvm/versions/node/v22/bin/codex'], PANES);
    runUnderDaemon(prompt);
    await bodies(1);
    runUnderDaemon(null, notify);
    const sent = await bodies(2);
    expect(sent.map(sessionOf)).toEqual(['termhub-p-a', 'termhub-p-a']);
    expect(eventOf(sent[1])).toEqual(JSON.parse(notify));
  });

  it('drops the event when two free panes run Codex in that folder', async () => {
    setUp([...DAEMON, ...PANE_PROCS], PANES);
    runUnderDaemon(prompt);
    await sleep(300);
    expect(logged()).toEqual([]);
  });

  it('skips a pane another live Codex session holds', async () => {
    setUp([...DAEMON, ...PANE_PROCS], PANES);
    bind('termhub-p-b', `${OTHER} 3002 termhub-p-b`);
    runUnderDaemon(prompt);
    const [body] = await bodies(1);
    expect(sessionOf(body)).toBe('termhub-p-a');
  });

  it('frees a pane whose binding names a Codex that is no longer running there', async () => {
    setUp([...DAEMON, ...PANE_PROCS], PANES);
    bind('termhub-p-a', `${OTHER} 1999 termhub-p-a`);
    bind('termhub-p-b', `${OTHER} 3002 termhub-p-b`);
    runUnderDaemon(prompt);
    const [body] = await bodies(1);
    expect(sessionOf(body)).toBe('termhub-p-a');
  });

  it('drops a notify of a session no pane is bound to (it has no folder to look in)', async () => {
    setUp([...DAEMON, ...PANE_PROCS], PANES);
    runUnderDaemon(null, notify);
    await sleep(300);
    expect(logged()).toEqual([]);
  });

  it('drops the event of a Codex running in a terminal outside the termhub panes', async () => {
    setUp(['ME 700 ttys009 /bin/sh /h/.termhub/bin/termhub-hook codex', '700 600 ttys009 /opt/homebrew/bin/codex', '600 1 ttys009 -zsh', '2001 1 ttys045 -zsh', '2002 2001 ttys045 node /h/.nvm/versions/node/v22/bin/codex'], PANES);
    runUnderDaemon(prompt);
    await sleep(300);
    expect(logged()).toEqual([]);
  });

  it('binds the pane an in-process Codex runs in, so the daemon’s next session picks the other pane', async () => {
    // in-process: the pane's shell (this process, per the fake tmux) is the script's parent
    setUp([`ME ${process.pid} ttys044 /bin/sh /h/.termhub/bin/termhub-hook codex`, `${process.pid} 1 ttys044 -zsh`, `3002 ${process.pid} ttys044 /opt/homebrew/bin/codex`], PANES);
    runAs('codex', { ...prompt, session_id: OTHER });
    const [first] = await bodies(1);
    expect(sessionOf(first)).toBe('th-abc');
    expect(readFileSync(join(tmp, 'termhub-codex-th-abc'), 'utf8')).toBe(`${OTHER} 3002 th-abc\n`);
  });
});

/**
 * TER-1366: an agent CLI run by another one (`claude mcp list`, `claude -p`, `codex exec` in a Bash tool call)
 * inherits the tab's $TMUX_PANE and fires the same hooks. Its `SessionEnd` read as "the tab's agent left" while
 * that agent was still working. A fake `ps` answers the process table: pid, parent, process group, command.
 */
describe('hook script — a CLI run by the agent of the tab (TER-1366)', () => {
  const PANE = 2001;
  const end = { hook_event_name: 'SessionEnd', session_id: 's2', reason: 'other' };

  function runIn(procs: string[], tool: string, event: unknown): void {
    writeFileSync(join(home, 'ps.txt'), `${procs.join('\n')}\n`);
    writeFileSync(join(bin, 'ps'), `#!/bin/sh\nsed "s/^ME /$PPID /" "${join(home, 'ps.txt')}"\n`);
    chmodSync(join(bin, 'ps'), 0o755);
    const r = spawnSync('sh', [join(bin, 'termhub-hook'), tool], {
      input: JSON.stringify(event),
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, TMUX_PANE: '%1', TH_PANE_PID: String(PANE), TMPDIR: tmp, TH_SEQ: nextSeq() },
      timeout: 5000,
    });
    if (r.error && (r.error as NodeJS.ErrnoException).code !== 'EPIPE') throw r.error;
    expect(r.status).toBe(0);
    expect(r.stdout.toString()).toBe('');
  }
  const SHELL = `${PANE} 1 ${PANE} -bash`;
  const top = (command: string) => [SHELL, `2002 ${PANE} 2002 ${command}`];
  const hookOf = (parent: number) => `ME ${parent} ${parent} /bin/sh /h/.termhub/bin/termhub-hook`;
  /** `command` run by a Bash tool call of the agent 2002: a process group of its own. */
  const nested = (command: string) => ['3000 2002 3000 /bin/bash -c eval', `3001 3000 3000 ${command}`, hookOf(3001)];

  it.each([
    ['claude mcp list in Claude Code', 'claude --resume x', 'claude mcp list', 'claude', end],
    ['claude -p in Claude Code', 'claude', '/h/.local/bin/claude -p hi', 'claude', { hook_event_name: 'Stop', last_assistant_message: 'ok' }],
    ['claude -p in Codex installed by npm', 'node /h/v22/bin/codex', 'claude -p hi', 'claude', end],
    ['claude -p in Gemini', 'node --no-warnings /h/v22/bin/gemini', 'claude -p hi', 'claude', end],
    ['codex exec in Claude Code', 'claude', '/opt/homebrew/bin/codex exec hi', 'codex', { hook_event_name: 'UserPromptSubmit', session_id: 's2', cwd: '/w' }],
    ['cursor-agent -p in Claude Code', 'claude', '/h/.local/bin/cursor-agent --use-system-ca /h/index.js -p hi', 'cursor', { hook_event_name: 'sessionEnd' }],
  ])('drops the event of %s', async (_label, outer, inner, tool, event) => {
    runIn([...top(outer), ...nested(inner)], tool, event);
    await sleep(300);
    expect(logged()).toEqual([]);
    // and it leaves no trace a later event of the tab's own agent would trip on
    expect(readdirSync(tmp)).toEqual([]);
  });

  it.each([
    ['the agent of the tab', [...top('claude --resume x'), hookOf(2002)]],
    ['a CLI that is the pane itself', [`${PANE} 1 ${PANE} claude`, hookOf(PANE)]],
    ['a CLI started by its own launcher (same process group)', [...top('node /h/bin/claude'), '2003 2002 2002 /h/lib/claude', hookOf(2003)]],
    ['a CLI under a script of the person', [SHELL, `2002 ${PANE} 2002 /bin/bash ./run-claude.sh`, '2003 2002 2002 claude', hookOf(2003)]],
    ['a process table that does not reach the pane', ['ME 1 3000 /bin/sh /h/.termhub/bin/termhub-hook']],
    ['no process table at all', []],
  ])('still posts for %s', async (_label, procs) => {
    runIn(procs, 'claude', end);
    expect((await bodies(1)).map(eventOf)).toEqual([end]);
  });
});
