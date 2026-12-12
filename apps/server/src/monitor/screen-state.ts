import { dialogFooterVisible, lastNonBlankLines, permissionDialogVisible } from '../chat/permission-dialog.js';
import { trustDialogOf } from './trust-dialogs.js';
import { isAuthMessage } from './turn-end.js';

/**
 * What a Claude Code tab shows, read from a plain capture of its pane (TER-615): the hooks said
 * `working` and then went quiet, and the screen is the only witness left.
 *
 * - `dialog`: a question (AskUserQuestion) or a permission dialog waits for the person;
 * - `busy`: the spinner of a turn in progress (`✢ Catapulting… (14s · ↓ 145 tokens)`);
 * - `background`: the turn ended and Claude Code waits on background work it started
 *   (`✻ Waiting for 1 background agent to finish`, TER-644) — not a wait for the person;
 * - `trust`: the CLI asks whether the folder is trusted, before any hook fires (TER-1046; any CLI, TER-1122);
 * - `auth`: Claude Code is back at its input box and its last answer is its login error ("Login expired ·
 *   Please run /login", TER-1046);
 * - `prompt`: Claude Code is back at its input box with no turn running;
 * - null: anything else (a shell after Claude Code exited, an empty pane) — nothing is derived.
 *
 * The input box is drawn under the spinner during a turn too, so a turn in progress is told apart by
 * the spinner alone: a glyph at column 0, one space, then words ending in an ellipsis. A finished
 * turn leaves the same glyph in the past tense and without one ("✻ Sautéed for 39s", "✻ Waiting for
 * 1 background agent to finish"). The transcript never starts a line with a spinner glyph: an
 * answer's first line starts with "●" and the rest are indented. Never logged.
 */
export type ScreenState = 'dialog' | 'busy' | 'background' | 'trust' | 'auth' | 'prompt';

/** How many non-blank rows, from the bottom, are read: the spinner, the input box and the footer. */
export const SCREEN_STATE_LINES = 30;

/** Claude Code's spinner glyphs (the hook script's list, `*` being the ASCII fallback). */
const SPINNER = /^[·✢✳✶✻✽*] [^\s(][^(]{0,60}?(?:…|\.\.\.)(?: \(.*)?$/u;
/** The line a finished turn leaves while its background work runs: "Waiting for 2 background agents to finish". */
const BACKGROUND = /^[·✢✳✶✻✽*] Waiting for \d+ background [A-Za-z ]{1,40}? to finish\b/u;
/** The rules drawn above and below the input box. */
const RULE = /^\s*[─━]{10,}\s*$/;
/**
 * The input box's first row: the prompt glyph at column 0 (`>` is the ASCII fallback). Claude Code draws a
 * no-break space after it (U+00A0), which `trimEnd` only removes from an empty prompt: a suggested next prompt
 * or a draft keeps it (`❯\u00a0pode abrir o PR`, TER-1332).
 */
export const INPUT = /^[❯>](?:[ \u00a0]|$)/u;

/** The first line of an answer in the transcript ("⏺", "●" on terminals without it). */
const ANSWER = /^[⏺●] /u;
/** The line a finished turn leaves under its answer: "✻ Worked for 0s · done 9:09 AM". */
const TURN_SUMMARY = /^[·✢✳✶✻✽*] /u;

/**
 * Whether the screen shows a folder trust dialog, whatever option is selected (TER-1046): Claude Code's, or
 * Codex's, Cursor's or Gemini's (TER-1122, trust-dialogs.ts) — the same wait for the person in any CLI.
 */
export function trustDialogVisible(screen: string): boolean {
  return trustDialogOf(screen) !== null;
}

/**
 * The last answer above the input box at row `input` (the rule's row): the rows from its "⏺" line down to the
 * turn's summary line or the rule. Null when no answer is on screen.
 */
function lastAnswer(lines: string[], input: number): string | null {
  let start = -1;
  for (let i = input - 1; i >= 0; i--) {
    if (ANSWER.test(lines[i]!)) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  const out: string[] = [];
  for (let i = start; i < input; i++) {
    if (i > start && (TURN_SUMMARY.test(lines[i]!) || RULE.test(lines[i]!))) break;
    out.push(lines[i]!.replace(ANSWER, '').trim());
  }
  return out.join(' ').trim();
}

export function claudeScreenState(screen: string): ScreenState | null {
  if (trustDialogVisible(screen)) return 'trust';
  if (dialogFooterVisible(screen) || permissionDialogVisible(screen)) return 'dialog';
  const lines = lastNonBlankLines(screen, SCREEN_STATE_LINES).split('\n').map((l) => l.trimEnd());
  if (lines.some((l) => SPINNER.test(l))) return 'busy';
  if (lines.some((l) => BACKGROUND.test(l))) return 'background';
  for (let i = 1; i < lines.length; i++) {
    if (!INPUT.test(lines[i]!) || !RULE.test(lines[i - 1]!)) continue;
    const answer = lastAnswer(lines, i - 1);
    return answer && isAuthMessage(answer) ? 'auth' : 'prompt';
  }
  return null;
}

/** Claude Code's permission mode, as its footer shows it (spec 2026-10-01 tab chat §5.4). */
export type ClaudeFooterMode = 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions' | 'auto' | 'unknown';

/**
 * What the footer under the input box says for each mode other than `default` (no row: anything else
 * reads as `default`). One row per mode, so a Claude Code release that rewords one is a one-line fix.
 * Checked on 2026-10-04 by cycling Shift+Tab in Claude Code 2.1.289: `⏵⏵ auto mode on`, `⏸ manual mode
 * on` (the default mode, which older releases left blank), `⏵⏵ accept edits on`, `⏸ plan mode on`, each
 * followed by `(shift+tab to cycle)` but the default. `⏵⏵ bypass permissions on` only shows in a session
 * started with it, as in `fixtures/claude-screens/idle-2.1.285.txt`.
 */
export const CLAUDE_FOOTER_MODES: readonly { text: string; mode: Exclude<ClaudeFooterMode, 'default' | 'unknown'> }[] = [
  { text: 'accept edits on', mode: 'acceptEdits' },
  { text: 'plan mode on', mode: 'plan' },
  { text: 'bypass permissions on', mode: 'bypassPermissions' },
  { text: 'auto mode on', mode: 'auto' },
];

/**
 * The mode read from a plain capture of a Claude Code pane, after Shift+Tab cycled it: the transcript
 * writes its `permission-mode` line with the next prompt, not with the key, so the screen is the only
 * witness. Only the rows under the input box's last rule are read, so a conversation that merely
 * mentions "plan mode on" is not taken for the footer. `unknown`: no Claude Code input box on screen.
 */
export function claudeFooterMode(screen: string): ClaudeFooterMode {
  if (claudeScreenState(screen) === null) return 'unknown';
  const lines = lastNonBlankLines(screen, SCREEN_STATE_LINES).split('\n').map((l) => l.trimEnd());
  let lastRule = -1;
  lines.forEach((l, i) => {
    if (RULE.test(l)) lastRule = i;
  });
  const footer = lines.slice(lastRule + 1).join('\n');
  return CLAUDE_FOOTER_MODES.find((m) => footer.includes(m.text))?.mode ?? 'default';
}
