import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { claudeFooterMode, claudeScreenState } from './screen-state.js';

/** Real captures of Claude Code 2.1.285 (TER-615), trailing blanks trimmed, paths replaced. */
const fixture = (name: string) => readFileSync(new URL(`./fixtures/claude-screens/${name}-2.1.285.txt`, import.meta.url), 'utf8');

describe('claudeScreenState — what a Claude Code tab shows (TER-615)', () => {
  it('a turn in progress: the spinner with its ellipsis, even with the input box drawn under it', () => {
    expect(claudeScreenState(fixture('working'))).toBe('busy');
  });

  it('a finished turn: the input box and no live spinner ("✻ Sautéed for 39s" is past tense)', () => {
    expect(claudeScreenState(fixture('idle'))).toBe('prompt');
  });

  it('a finished turn with a suggested next prompt: Claude Code puts a no-break space after ❯ (TER-1332)', () => {
    const screen = readFileSync(new URL('./fixtures/claude-screens/idle-suggestion-2.1.346.txt', import.meta.url), 'utf8');
    expect(screen).toContain('❯\u00a0pode');
    expect(claudeScreenState(screen)).toBe('prompt');
    expect(claudeFooterMode(screen)).toBe('auto');
  });

  it('a draft typed after ❯ and a no-break space is still the input box (TER-1332)', () => {
    const rule = '─'.repeat(40);
    expect(claudeScreenState(`● Feito.\n${rule}\n❯\u00a0rascunho\n${rule}\n`)).toBe('prompt');
    expect(claudeScreenState(`● Feito.\n${rule}\n❯ rascunho\n${rule}\n`)).toBe('prompt');
  });

  it('a main thread that ended its turn while a subagent runs in the background waits on it, not on the person (TER-644)', () => {
    expect(claudeScreenState(fixture('background-agent'))).toBe('background');
  });

  it('reads the background line in the plural and with the ASCII glyph', () => {
    for (const line of ['✻ Waiting for 2 background agents to finish', '* Waiting for 1 background agent to finish']) {
      expect(claudeScreenState(`● Lançado.\n\n${line}\n\n────────────\n❯ \n────────────`)).toBe('background');
    }
  });

  it('a live spinner wins over a background line left above it: the agent is at work again', () => {
    const screen = ['✻ Waiting for 1 background agent to finish', '', '● Agora reviso.', '', '✢ Reviewing… (4s)', '', '────────────', '❯ ', '────────────'].join('\n');
    expect(claudeScreenState(screen)).toBe('busy');
  });

  it('never takes the background line quoted inside an answer for the real one', () => {
    const answer = ['● A tela dizia:', '  ✻ Waiting for 1 background agent to finish', '', '✻ Brewed for 3s', '', '────────────', '❯ ', '────────────'].join('\n');
    expect(claudeScreenState(answer)).toBe('prompt');
  });

  it('an AskUserQuestion dialog', () => {
    expect(claudeScreenState(fixture('question'))).toBe('dialog');
  });

  it('a permission dialog', () => {
    const screen = ['● Bash(rm -rf build)', '', '────────────────', ' Bash command', '', '   rm -rf build', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend'].join('\n');
    expect(claudeScreenState(screen)).toBe('dialog');
  });

  it('accepts other spinner glyphs, the ASCII ellipsis and a verb with accents', () => {
    for (const line of ['✽ Sautéing… (3s)', '* Thinking... (esc to interrupt)', '· Moonwalking…', '✶ Clauding… (2m 3s · ↓ 1.2k tokens)']) {
      expect(claudeScreenState(`● Olá\n\n${line}\n\n────────────\n❯ \n────────────`)).toBe('busy');
    }
  });

  it('reads nothing into an answer that merely contains an ellipsis or a star', () => {
    const answer = ['● Vou pensar…', '  * item one...', '', '✻ Brewed for 3s', '', '────────────', '❯ ', '────────────'].join('\n');
    expect(claudeScreenState(answer)).toBe('prompt');
  });

  // TER-1046: real screens of 2026-10-08 (Claude Code 2.1.289), paths replaced
  const screen289 = (name: string) => readFileSync(new URL(`./fixtures/claude-screens/${name}-2.1.289.txt`, import.meta.url), 'utf8');

  it('the login error as the last answer above the input box is auth (TER-1046)', () => {
    expect(claudeScreenState(screen289('login-expired'))).toBe('auth');
    const invalid = ['❯ oi', '', '● Invalid API key · Please run /login', '', '────────────', '❯ ', '────────────'].join('\n');
    expect(claudeScreenState(invalid)).toBe('auth');
  });

  it('a login error in an earlier answer, or quoted in a long one, is a plain prompt (TER-1046)', () => {
    const later = ['⏺ Login expired · Please run /login', '', '❯ /login', '', '⏺ Login successful.', '', '✻ Worked for 1s', '', '────────────', '❯ ', '────────────'].join('\n');
    expect(claudeScreenState(later)).toBe('prompt');
    const quoted = ['⏺ Documentei o caso "Login expired · Please run /login" no runbook.', ...Array.from({ length: 6 }, () => '  Mais detalhes sobre o que muda para quem usa o termhub no dia a dia, com exemplos.'), '', '✻ Brewed for 3s', '', '────────────', '❯ ', '────────────'].join('\n');
    expect(claudeScreenState(quoted)).toBe('prompt');
  });

  it('the folder trust dialog is trust, whichever option is selected (TER-1046)', () => {
    const screen = screen289('trust');
    expect(claudeScreenState(screen)).toBe('trust');
    expect(claudeScreenState(screen.replace('❯ 1.', '  1.').replace('  2. No', '❯ 2. No'))).toBe('trust');
  });

  it('is unknown for a screen that is not Claude Code (a shell after it exited, an empty pane)', () => {
    expect(claudeScreenState('pedro@jarvis:~/termhub$ ')).toBeNull();
    expect(claudeScreenState('')).toBeNull();
  });

  it('never takes a typed "❯" inside the transcript for the input box', () => {
    expect(claudeScreenState('❯ Run the tests\n\n● Done.')).toBeNull();
  });
});

describe('claudeFooterMode — the permission mode under the input box (spec 2026-10-01 tab chat §5.4)', () => {
  const RULE = '─'.repeat(40);
  const screen = (footer: string[], above: string[] = ['● Pronto.']) => [...above, '', RULE, '❯ ', RULE, '  Opus | ctx 4%', ...footer].join('\n');

  it('reads each mode the footer names', () => {
    expect(claudeFooterMode(screen(['  ⏵⏵ accept edits on (shift+tab to cycle)']))).toBe('acceptEdits');
    expect(claudeFooterMode(screen(['  ⏸ plan mode on (shift+tab to cycle)']))).toBe('plan');
    expect(claudeFooterMode(screen(['  ⏵⏵ bypass permissions on (shift+tab to cycle)']))).toBe('bypassPermissions');
    // a real footer seen on 2026-10-04
    expect(claudeFooterMode(screen(['  ⏵⏵ auto mode on (shift+tab to cycle)']))).toBe('auto');
  });

  it('a real capture: bypass permissions, with an agent running in the background', () => {
    expect(claudeFooterMode(fixture('idle'))).toBe('bypassPermissions');
  });

  it('an input box with none of them is the default mode, even when the conversation mentions one', () => {
    expect(claudeFooterMode(screen([], ['● Turn plan mode on with shift+tab.']))).toBe('default');
    expect(claudeFooterMode(screen(['  ? for shortcuts']))).toBe('default');
    // Claude Code 2.1.289 names the default mode in the footer
    expect(claudeFooterMode(screen(['  ⏸ manual mode on · ← 1 agent']))).toBe('default');
  });

  it('a pane with no input box is unknown', () => {
    expect(claudeFooterMode('$ ls\nfile.txt\n$ ')).toBe('unknown');
    expect(claudeFooterMode('')).toBe('unknown');
  });
});
