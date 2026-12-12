import { z } from 'zod';
import { aiMemoryUrl } from './ai-memory.js';
import { ipv4Address, macAddress, machineNetwork } from './network.js';

export const SESSION_RE = /^[A-Za-z0-9_-]+$/;
export const sessionName = z.string().min(1).max(128).regex(SESSION_RE);
/** Absolute, or "~" / "~/…" (expanded on the machine). No NUL or newline. */
export const machinePath = z.string().min(1).max(4096).refine((p) => (p === '~' || p.startsWith('~/') || p.startsWith('/')) && !/[\0\n\r]/.test(p), 'invalid path');
/** Sanitized file name: what paste-file.safeName() produces. */
export const pasteName = z.string().min(1).max(255).regex(/^[A-Za-z0-9._-]+$/);
/** A `docs/superpowers/{specs,plans}/*.md` or `docs/lessons/*.md` file (spec D15; lessons: spec
 *  2026-09-27 failure lessons), relative to the link's cwd. No `..`, no nesting, and never
 *  `docs/lessons/README.md` (the format's own doc, not a lesson). */
export const DOC_PATH_RE = /^docs\/(?:superpowers\/(?:specs|plans)\/[A-Za-z0-9._-]{1,200}\.md|lessons\/(?!README\.md$)[A-Za-z0-9._-]{1,200}\.md)$/;
export const docPath = z.string().regex(DOC_PATH_RE);
/** An npm `dist.integrity` in SHA-512 form: `sha512-` plus the base64 of the 64-byte digest. */
export const SHA512_INTEGRITY_RE = /^sha512-[A-Za-z0-9+/]{86}==$/;
/** A termhub rule page in ai-memory (TER-1019): `_rules/termhub-<slug>-<note id>.md`. The same regex lives
 *  in `@termhub/machine-ops` (`ai-memory-script.ts`), which cannot depend on this package. */
export const AI_MEMORY_RULE_PATH_RE = /^_rules\/termhub-[a-z0-9-]{1,40}-[A-Za-z0-9_-]{1,64}\.md$/;
export const aiMemoryRulePath = z.string().regex(AI_MEMORY_RULE_PATH_RE);
export const aiProvider = z.enum(['claude', 'chatgpt', 'gemini', 'antigravity']);

/** One usage window of an AI account (`ai.usage`); mirrors @termhub/machine-ops AiUsageWindow. */
export const aiUsageWindow = z.object({
  key: z.string().max(200),
  label: z.string().max(200),
  utilization: z.number().min(0).max(100),
  resets_at: z.string().max(64).nullable(),
  model: z.string().max(64).optional(),
});
/** `ai.usage` answer; mirrors @termhub/machine-ops AiUsageResult. Never carries the credential. */
export const aiUsageResult = z.object({
  ok: z.boolean(),
  plan: z.string().max(100).nullable(),
  windows: z.array(aiUsageWindow).max(50),
  error: z.string().max(500).nullable(),
  hint: z.string().max(500).nullable(),
  rate_limited: z.boolean().optional(),
  retry_after_ms: z.number().min(0).nullable().optional(),
});

/** `ai.login.status` answer (TER-1047). */
export const aiLoginStatusResult = z.object({ supported: z.boolean(), logged_in: z.boolean() });
export type AiLoginStatusResult = z.infer<typeof aiLoginStatusResult>;
/**
 * `ai.login.start` answer: the page to open and, for a device flow, the code to type there.
 * `logged_in: true` (since agent 0.27.0, TER-1054): the CLI finished the login on its own (the machine's
 * browser) and its status confirms it; `url` is null and there is nothing left to do. Older agents leave
 * it out, which reads as false.
 */
export const aiLoginStartResult = z.object({
  url: z.string().min(1).max(4000).nullable(),
  user_code: z.string().max(64).nullable(),
  needs_code: z.boolean(),
  logged_in: z.boolean().default(false),
});
export type AiLoginStartResult = z.infer<typeof aiLoginStartResult>;
/** `ai.login.submit` answer. `message`: why it did not finish, never containing the submitted code. */
export const aiLoginSubmitResult = z.object({ logged_in: z.boolean(), message: z.string().max(500).nullable() });
export type AiLoginSubmitResult = z.infer<typeof aiLoginSubmitResult>;

/** A tab id, as minted by the server (see @termhub/machine-ops TAB_ID_RE, which this must match). */
export const TAB_ID_RE = /^[a-z0-9]{1,64}$/;
export const tabId = z.string().regex(TAB_ID_RE);
export const tabMcpFile = z.enum(['mcp.json', 'token', 'guard.json']);

/** Simulator UDID as `xcrun simctl` prints it. The same regex lives in `@termhub/machine-ops`
 *  (`simulator.ts`), which cannot depend on this package; the server's tests assert they match. */
export const UDID_RE = /^[A-Fa-f0-9-]{8,64}$/;
export const udid = z.string().regex(UDID_RE);

/** The only ports a `tcp` channel may reach on the machine: the WDA runner's HTTP (8100–8199) and MJPEG
 *  (9100–9199) ports, derived from the UDID in `apps/server/src/simulator/ports.ts`. Loopback only. */
export function isWdaPort(port: number): boolean {
  return Number.isInteger(port) && ((port >= 8100 && port <= 8199) || (port >= 9100 && port <= 9199));
}
export const wdaPort = z.number().int().refine(isWdaPort, 'port outside the WDA ranges');

/** The only keys a terminal tool may press (spec §4.2): no arbitrary key names reach tmux. `BTab` is
 *  Shift+Tab, Claude Code's mode switch, since agent 0.15.0: the server sends it only to an agent
 *  that advertises `CAPABILITY_TRANSCRIPT`, because an older agent's schema refuses it. */
export const TMUX_KEYS = ['Enter', 'Escape', 'C-c', 'Up', 'Down', 'Tab', 'y', 'n', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'BTab'] as const;
export const tmuxKey = z.enum(TMUX_KEYS);
export type TmuxKey = (typeof TMUX_KEYS)[number];

export const TEXT_MAX_CHARS = 4000;

/** A shrunk transcript line larger than this travels as a stub (`termhub_dropped`). */
export const TRANSCRIPT_LINE_MAX_BYTES = 65_536;

/**
 * The largest file `file.read` returns (spec 2026-10-04 file preview). The body travels base64 in one
 * control frame (`MAX_FRAME`, 1 MiB): 512 KiB is ~683 KiB encoded, with room for the envelope. A bigger
 * file answers `too_large` with its size and no body.
 */
export const FILE_READ_MAX_BYTES = 512 * 1024;
/** The only extensions `file.read` opens, compared lowercase on the resolved file. */
export const FILE_READ_EXTENSIONS = ['.md', '.markdown', '.txt'] as const;
/** Why `file.read` answered without a body. `outside`: not under an allowed folder (or a link leaves
 *  it); `hidden`: a dot-folder or dot-file below the folder; `type`: not one of FILE_READ_EXTENSIONS;
 *  `not_file`: a directory, socket, …; `binary`: not UTF-8 text; `eperm`: the agent's user cannot read it. */
/** The extensions `file.list` lists (spec 2026-10-04 recent Markdown files, D2): Markdown only, no `.txt`. */
export const FILE_LIST_EXTENSIONS = ['.md', '.markdown'] as const;
/** The most entries one `file.list` answers, newest first (D4). */
export const FILE_LIST_MAX_ENTRIES = 500;
/** A folder relative to the project folder, for `file.list`: no leading `/` or `~`, no empty, `.`, `..` or
 *  dot-prefixed segment, a plain charset and at most 16 segments. */
export const REL_DIR_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}){0,15}$/;
export const relDir = z.string().min(1).max(512).regex(REL_DIR_RE);
export const FILE_READ_REFUSALS = ['missing', 'outside', 'hidden', 'type', 'not_file', 'too_large', 'binary', 'eperm'] as const;
export type FileReadRefusal = (typeof FILE_READ_REFUSALS)[number];

/** The largest file `file.share` sends (TER-1086); the server keeps its own, possibly lower, limits per kind. */
export const FILE_SHARE_MAX_BYTES = 25 * 1024 * 1024;
/** One `file.share` answer carries at most this much of the file: base64 in one control frame (`MAX_FRAME`, 1 MiB). */
export const FILE_SHARE_CHUNK_BYTES = 512 * 1024;
/** The only extensions `file.share` opens, compared lowercase on the path asked and on the resolved file:
 *  the kinds the chat already shows (images, PDF, Word, Excel, audio, video, text). Nothing that runs. */
export const FILE_SHARE_EXTENSIONS = [
  '.png', '.jpg', '.jpeg', '.gif', '.webp',
  '.pdf', '.docx', '.xlsx',
  '.mp3', '.m4a', '.wav', '.ogg', '.opus', '.webm', '.mp4', '.mov',
  '.txt', '.md', '.csv', '.json', '.log', '.yaml', '.yml',
] as const;
/** Why `file.share` answered without a body: `file.read`'s reasons, plus `secret` (a key, a credentials or
 *  env file, a keychain: never sent, whatever asks) and `changed` (the file changed between two chunks). */
export const FILE_SHARE_REFUSALS = ['missing', 'outside', 'hidden', 'secret', 'type', 'not_file', 'too_large', 'eperm', 'changed'] as const;
export type FileShareRefusal = (typeof FILE_SHARE_REFUSALS)[number];

export const rpcErrorSchema = z.object({
  /** `failed`: the operation ran on the machine and `message` says why it failed, in words meant for the user.
   *  `refused`: a `tcp` open found nothing listening on the port (ECONNREFUSED).
   *  `worktree_conflict` / `path_outside_root`: `git.worktree.*` only (since agent 0.18.0), so an older
   *  server, which never calls those methods, never receives them. */
  code: z.enum(['eperm', 'notfound', 'no_tmux', 'timeout', 'invalid', 'internal', 'failed', 'refused', 'worktree_conflict', 'path_outside_root']),
  message: z.string().max(2000),
  path: z.string().max(4096).optional(),
});
export type RpcError = z.infer<typeof rpcErrorSchema>;

/** Our hook entries in one config file (`HookEntriesState` in @termhub/machine-ops). */
const hookEntriesState = z.enum(['missing', 'outdated', 'current', 'unreadable']);

const DEFAULT_TIMEOUT = 8_000;
const def = <P extends z.ZodTypeAny, R extends z.ZodTypeAny>(params: P, result: R, timeoutMs = DEFAULT_TIMEOUT) => ({ params, result, timeoutMs });

/**
 * A branch name for `git.worktree.*`: a plain charset, never a leading `-` (git would read it as an
 * option), no `..` (git refuses it as a ref anyway). `:` is outside the charset, so it can never
 * turn into a second refspec half.
 */
export const GIT_BRANCH_RE = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;
export const gitBranch = z.string().regex(GIT_BRANCH_RE);

/** How deep `git.repos.scan` looks below the project folder (spec 2026-10-07 multi-repo R2). */
export const REPO_SCAN_MAX_DEPTH = 3;
/** The most worktrees `git.worktree.inspect` answers for one repository (TER-1230). */
export const WORKTREE_INSPECT_MAX = 200;
/** The most checkouts one `git.repos.scan` answers; past it the answer says `truncated`. */
export const REPO_SCAN_MAX_REPOS = 200;
/** The longest repository description `git.repos.scan` answers (spec R10). */
export const REPO_DESCRIPTION_MAX_CHARS = 200;

export const RPC = {
  'tmux.list': def(z.object({}), z.object({ sessions: z.array(sessionName) })),
  /**
   * `tree` (TER-1232, agent 0.41.0): also end what the session's panes started outside their foreground
   * process group (`buildKillSessionTreeScript`); `reaped` says how many such processes were signalled. An
   * older agent strips the param and only kills the session, with no `reaped` in the result.
   */
  'tmux.kill': def(z.object({ session: sessionName, tree: z.boolean().optional() }), z.object({ killed: z.boolean(), reaped: z.number().int().nonnegative().optional() })),
  /**
   * `escapes`: keep the SGR attributes (`capture-pane -e`) so the server can tell dimmed text from typed
   * text (since agent 0.5.2). An older agent strips the unknown param and answers plain text with no
   * `escapes` in the result — which is how the server knows.
   */
  'tmux.capture': def(
    z.object({ session: sessionName, lines: z.number().int().min(1).max(5000), escapes: z.boolean().optional() }),
    z.object({ text: z.string(), escapes: z.boolean().optional() }),
  ),
  /** Idempotent: creates the detached session in `cwd` when it is missing. `created` says whether it had to. */
  'tmux.ensure': def(z.object({ session: sessionName, cwd: machinePath }), z.object({ created: z.boolean() }), 10_000),
  /**
   * Types `text` literally, then (with `enter`) presses Enter on its own after a short pause.
   * `paste`: deliver `text` as a tmux buffer paste instead of typed keystrokes, so a TUI reads
   * an embedded newline as part of the pasted text rather than as Enter (since agent 0.3.0).
   */
  'tmux.sendText': def(z.object({ session: sessionName, text: z.string().max(TEXT_MAX_CHARS), enter: z.boolean(), paste: z.boolean().optional() }), z.object({ sent: z.literal(true) }), 10_000),
  'tmux.sendKey': def(z.object({ session: sessionName, key: tmuxKey }), z.object({ sent: z.literal(true) }), 10_000),
  /**
   * A mouse-wheel scroll over the tab (TER-465): `lines` < 0 up, > 0 down, 0 leaves copy-mode. What it
   * does depends on the pane (copy-mode, alternate screen, Codex in front): see `buildScrollScript` in
   * `@termhub/machine-ops`, which the agent runs as is (since agent 0.12.0).
   */
  'tmux.scroll': def(z.object({ session: sessionName, lines: z.number().int().min(-500).max(500) }), z.object({ done: z.literal(true) })),
  /**
   * What the tab's pane runs in front (TER-643): `shell` once the agent on top of the shell exited,
   * `busy` while anything else holds the terminal, `dead` for a pane whose process is gone. See
   * `buildPaneForegroundScript` in `@termhub/machine-ops`, which the agent runs as is (since agent 0.14.0).
   */
  'tmux.foreground': def(z.object({ session: sessionName }), z.object({ pane: z.enum(['shell', 'busy', 'dead']) })),
  'tools.detect': def(z.object({}), z.object({ os: z.string().nullable(), tools: z.array(z.string().max(32)) })),
  'hw.probe': def(z.object({}), z.object({ stdout: z.string() }), 15_000),
  'fs.list': def(z.object({ path: machinePath }), z.object({ stdout: z.string() })),
  'fs.mkdir': def(
    z.object({
      parent: machinePath,
      name: z.string().min(1).max(255).regex(/^[^/\\\0\n\r]+$/),
      /** `mkdir -p`: create missing parents too (ensureDirectory parity with the ssh/local branch). Default: leaf only. */
      recursive: z.boolean().optional(),
    }),
    z.object({ stdout: z.string() }),
  ),
  /**
   * Usage of the AI account whose CLI login lives in `config_dir` (spec 2026-10-07 ai-usage-on-machine,
   * D2; since agent 0.20.0, replacing `ai.credential`). The credential is read and used on the machine,
   * which asks the provider itself: only the numbers travel. Code Assist makes up to four sequential
   * 12 s calls, hence the timeout.
   */
  'ai.usage': def(z.object({ provider: aiProvider, config_dir: machinePath.nullable() }), aiUsageResult, 60_000),
  /**
   * Whether the CLI login of the account whose config dir is `config_dir` (null: the machine's default
   * login) is valid (TER-1047, since agent 0.26.0): `claude auth status` / `codex login status`.
   * `supported: false` for a provider without a CLI login the agent can drive (Gemini, Antigravity).
   */
  'ai.login.status': def(z.object({ provider: aiProvider, config_dir: machinePath.nullable() }), aiLoginStatusResult, 20_000),
  /**
   * Starts the CLI's login in the hidden tmux session `session` (any session of that name is killed
   * first) and answers what the person needs to finish it in a browser: the login `url`, and for
   * Codex's device flow the one-time `user_code`. `needs_code`: the CLI waits for a code pasted back
   * (Claude); false when it polls on its own (Codex). Since agent 0.26.0.
   */
  'ai.login.start': def(z.object({ provider: aiProvider, config_dir: machinePath.nullable(), session: sessionName }), aiLoginStartResult, 45_000),
  /**
   * Types `code` into the login session (null: nothing to type — Codex, or a Claude login the person
   * finished in the machine's own browser) and waits up to 45 s for the login to finish. The code is never logged nor echoed back: `message` drops any line containing it.
   * The session is killed once the login is done or failed; a Codex session that only timed out is kept
   * so a later submit can wait again. Since agent 0.26.0.
   */
  'ai.login.submit': def(
    z.object({ provider: aiProvider, config_dir: machinePath.nullable(), session: sessionName, code: z.string().min(1).max(2000).nullable() }),
    aiLoginSubmitResult,
    60_000,
  ),
  /** Kills the hidden login session (since agent 0.26.0). */
  'ai.login.cancel': def(z.object({ session: sessionName }), z.object({ cancelled: z.boolean() })),
  /**
   * A secret the machine already holds, read for the server to store encrypted (spec 2026-09-28 MCP
   * integrations D1/D2). One source only: `gh_auth_token` (`gh auth token`); new sources are added one
   * by one, never a generic file or command (since agent 0.9.0).
   */
  'secret.read': def(z.object({ source: z.enum(['gh_auth_token']) }), z.object({ value: z.string().max(4096) }), 10_000),
  /** Symlinks a Claude Code transcript into another account's config dir so `claude --resume` finds it there (since agent 0.7.0). */
  'claude.linkSession': def(
    z.object({
      transcript_path: machinePath,
      session_id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
      config_dir: machinePath.nullable(),
    }),
    z.object({ status: z.enum(['linked', 'same_account', 'no_transcript', 'no_config_dir', 'conflict']) }),
    10_000,
  ),
  /**
   * Marks a folder trusted in every Claude account of this machine (`projects[dir].hasTrustDialogAccepted`
   * in each `.claude.json`), as `git.worktree.ensure` does for a worktree (TER-1148): the server calls it
   * right before it starts or resumes Claude Code in a project's own folder or a run's worktree, so the
   * trust question never stops the tab. `config_dirs`: accounts the server knows of outside the home's
   * `~/.claude*` (an AI account's config dir). `changed`: how many config files it rewrote; `notfound` when
   * `dir` is not a folder here (since agent 0.38.0).
   */
  'claude.trustFolder': def(
    z.object({ dir: machinePath, config_dirs: z.array(machinePath).max(16).optional() }),
    z.object({ changed: z.number().int().min(0) }),
    10_000,
  ),
  /**
   * Lines of a Claude Code transcript by byte range (spec 2026-10-01 tab chat §4). The agent knows
   * nothing about a line's shape: it keeps the lines whose `type` is in `types`, truncates every
   * string longer than `max_string` and replaces a line still over TRANSCRIPT_LINE_MAX_BYTES by a
   * stub. `forward` reads from `offset`; `backward` reads what ends at `offset` (null: the end of
   * the file). `start`/`end` are the byte range covered, on line boundaries. `missing`: no such
   * transcript, here or in the account's other project dirs (since agent 0.15.0). A Codex session's
   * `rollout-*.jsonl` is read the same way, at its own path only (capability `transcript.codex`).
   */
  /**
   * One text file the person asked to preview (spec 2026-10-04 file preview, TER-941). `path` is absolute
   * or `~/…`; `roots` are the project folders on this machine. The agent adds its own allowed folders
   * (home, the temp dirs and `file_read_roots` from its config) and checks, on the resolved file: under
   * a folder (the link target too), no dot segment below it, an allowed extension, a regular file of at
   * most FILE_READ_MAX_BYTES, valid UTF-8. Any refusal is a `status`, never a thrown error, so the
   * screen can say why (since agent 0.16.0).
   */
  'file.read': def(
    z.object({ path: machinePath, roots: z.array(machinePath).max(16) }),
    z.discriminatedUnion('status', [
      z.object({
        status: z.literal('ok'),
        path: z.string().max(4096),
        size: z.number().int().min(0).max(FILE_READ_MAX_BYTES),
        mtime_ms: z.number().min(0),
        content_b64: z.string().max(Math.ceil(FILE_READ_MAX_BYTES / 3) * 4),
      }),
      z.object({ status: z.enum(FILE_READ_REFUSALS), size: z.number().int().min(0).optional() }),
    ]),
    10_000,
  ),
  /**
   * The Markdown files of a project on this machine (spec 2026-10-04 recent Markdown files, TER-953): the
   * non-recursive contents of each of `dirs` (relative to `cwd`; none when `cwd` is null) plus each cited
   * file of `paths` (absolute or `~/…`). Every entry passes `file.read`'s checks (allowed folders with
   * `roots` as the project folders, no dot segment, the link target too, FILE_LIST_EXTENSIONS, a regular
   * file by `stat`); a refused or missing one is left out silently. A file over FILE_READ_MAX_BYTES is
   * listed with `too_large`. `path` is the resolved file, `asked` the path as sent (cited) or the joined
   * folder path (listed). Names, sizes and dates only, never a body; newest first, at most
   * FILE_LIST_MAX_ENTRIES (since agent 0.17.0).
   */
  'file.list': def(
    z.object({
      cwd: machinePath.nullable(),
      dirs: z.array(relDir).max(8),
      paths: z.array(machinePath).max(100),
      roots: z.array(machinePath).max(16),
    }),
    z.object({
      entries: z
        .array(
          z.object({
            path: z.string().max(4096),
            asked: z.string().max(4096),
            size: z.number().int().min(0),
            mtime_ms: z.number().min(0),
            too_large: z.boolean(),
          }),
        )
        .max(FILE_LIST_MAX_ENTRIES),
    }),
    15_000,
  ),
  'transcript.read': def(
    z.object({
      transcript_path: machinePath,
      session_id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
      direction: z.enum(['forward', 'backward']),
      offset: z.number().int().min(0).nullable(),
      max_bytes: z.number().int().min(1024).max(512 * 1024),
      types: z.array(z.string().min(1).max(32)).min(1).max(16),
      max_string: z.number().int().min(256).max(16_384),
    }),
    z.object({
      status: z.enum(['ok', 'missing']),
      lines: z.array(z.string()),
      start: z.number().int().min(0),
      end: z.number().int().min(0),
      size: z.number().int().min(0),
    }),
    10_000,
  ),
  /**
   * A git worktree for automatic work (spec 2026-10-04 agentic board, §7; since agent 0.18.0, capability
   * `worktree`). `repo_dir` is the project's folder on the machine, `root` the expanded `worktrees_dir`,
   * and `path` must stay under `root` (no `..`, no link out: `path_outside_root`). When `path` is already
   * a worktree on `branch` it answers `created: false`; on another branch (or a folder in the way,
   * or `branch` checked out elsewhere) `worktree_conflict`. Otherwise it fetches `origin`, and starts
   * the branch from `origin/<branch>` when that exists (a branch already pushed is never reset), else
   * from `origin/<base>`; an existing local branch that differs from the remote is checked out as is.
   * git runs with an argv, never a shell. 180 s: a fetch and a checkout of a large repo can both be
   * slow; the agent splits one deadline 10 s under it across the steps, so it answers before this.
   */
  'git.worktree.ensure': def(
    z.object({ repo_dir: machinePath, root: machinePath, path: machinePath, branch: gitBranch, base: gitBranch }),
    z.object({ path: z.string().max(4096), head: z.string().regex(/^[0-9a-f]{40,64}$/), created: z.boolean() }),
    180_000,
  ),
  /**
   * Removes a worktree made by `git.worktree.ensure` (the branch stays). A worktree with uncommitted
   * or untracked changes is kept: `{ removed: false, dirty: true }`. A `path` that no longer exists
   * answers `{ removed: false, dirty: false }`. Same path guard as `ensure` (since agent 0.18.0).
   * `remove_empty_parent` (since agent 0.39.0, multi-repo Task 12): a workspace run's worktree sits at
   * `<root>/<project>/<ref>/<key>`; once it is gone (or was already), the folder holding it is removed too when
   * it is empty and strictly under `root` (`rmdir`, never recursive). An older agent drops the field.
   * `delete_branch` (since agent 0.42.0, capability `worktree_gc_branch`, TER-1333): after a removal, the
   * worktree's local branch is deleted too, only when no worktree has it checked out and every commit of it is on
   * a remote-tracking ref (`git branch -d`; when git refuses only because the branch is not merged into the
   * checkout's HEAD — a squash merge — the ref is deleted at the very commit just checked). `branch_deleted`
   * answers whether it went; `branch` names it (null: detached).
   */
  'git.worktree.remove': def(
    z.object({
      repo_dir: machinePath,
      root: machinePath,
      path: machinePath,
      remove_empty_parent: z.boolean().optional(),
      require_pushed: z.boolean().optional(),
      delete_branch: z.boolean().optional(),
    }),
    z.object({
      removed: z.boolean(),
      dirty: z.boolean(),
      unpushed: z.boolean().optional(),
      branch: z.string().max(255).nullable().optional(),
      branch_deleted: z.boolean().optional(),
    }),
    30_000,
  ),
  /**
   * The worktrees of `repo_dir` under `root`, for the finished-worktree collector (TER-1230; since agent 0.40.0,
   * capability `worktree_gc`). Never the main worktree, never one whose real path is outside `root` (same guard as
   * `remove`); a `root` that does not exist answers an empty list. Per worktree: its real `path`, `branch` (null:
   * detached), `head`, `locked`, `dirty` (`git status --porcelain` not empty), `unpushed` (commits of HEAD on no
   * remote-tracking ref) and `size_kb` (`du -sk`). A check that could not run is null, which the server reads as
   * unsafe. At most WORKTREE_INSPECT_MAX; `truncated` past it. git with an argv, never a shell.
   */
  'git.worktree.inspect': def(
    z.object({ repo_dir: machinePath, root: machinePath }),
    z.object({
      worktrees: z
        .array(
          z.object({
            path: z.string().min(1).max(4096),
            branch: z.string().max(255).nullable(),
            head: z.string().max(64).nullable(),
            locked: z.boolean(),
            dirty: z.boolean().nullable(),
            unpushed: z.number().int().min(0).nullable(),
            size_kb: z.number().int().min(0).nullable(),
          }),
        )
        .max(WORKTREE_INSPECT_MAX),
      truncated: z.boolean(),
    }),
    120_000,
  ),
  /**
   * The git checkouts of a project folder (spec 2026-10-07 multi-repo R2, R4, R10, §5; since agent 0.29.0,
   * capability `repo_scan`): `dir` itself and its subfolders down to `depth` levels. Hidden folders and
   * `node_modules` are skipped, a link is never followed, and a subfolder that is a checkout is not walked.
   * A worktree or a submodule (`.git` is a file) is left out. `/` and the home folder are refused
   * (`invalid`); a `dir` that is not a folder answers `notfound`.
   * Per checkout: `dir` relative to the scanned folder with `/` (`.` for the folder itself), the `origin`
   * URL without credentials (null: no such remote), `default_branch` from `origin/HEAD` (null: not set),
   * `has_commits`, and a `description` from `package.json` or the first heading of `README.md`.
   * `truncated`: the walk stopped at REPO_SCAN_MAX_REPOS or at its folder cap. Sorted by `dir`.
   * git runs with an argv, never a shell; the agent keeps one deadline 10 s under this timeout.
   */
  'git.repos.scan': def(
    z.object({ dir: machinePath, depth: z.number().int().min(1).max(REPO_SCAN_MAX_DEPTH) }),
    z.object({
      repos: z
        .array(
          z.object({
            dir: z.string().min(1).max(4096),
            origin: z.string().max(2048).nullable(),
            default_branch: z.string().max(255).nullable(),
            has_commits: z.boolean(),
            description: z.string().max(REPO_DESCRIPTION_MAX_CHARS).nullable(),
          }),
        )
        .max(REPO_SCAN_MAX_REPOS),
      truncated: z.boolean(),
    }),
    60_000,
  ),
  /**
   * One chunk of a file the chat publishes in the conversation (TER-1086, since agent 0.34.0, capability
   * `file_share`). `path` is absolute or `~/…`. The allowed folders are `roots` and, unless `only_roots`,
   * the agent's own (home, the temp dirs, `file-read-roots`). Checked on every chunk, on the path as asked
   * and on the resolved file: under a folder, no dot segment below it, not a secret, one of
   * FILE_SHARE_EXTENSIONS, a regular file of at most FILE_SHARE_MAX_BYTES. `size` and `mtime_ms` are the
   * whole file's: the server asks the next `offset` until it has `size` bytes, and refuses a file whose
   * size or date moved between chunks. Any refusal is a `status`, never a thrown error.
   */
  'file.share': def(
    z.object({
      path: machinePath,
      roots: z.array(machinePath).max(16),
      only_roots: z.boolean(),
      offset: z.number().int().min(0).max(FILE_SHARE_MAX_BYTES),
      length: z.number().int().min(1).max(FILE_SHARE_CHUNK_BYTES),
    }),
    z.discriminatedUnion('status', [
      z.object({
        status: z.literal('ok'),
        path: z.string().max(4096),
        size: z.number().int().min(0).max(FILE_SHARE_MAX_BYTES),
        mtime_ms: z.number().min(0),
        offset: z.number().int().min(0),
        content_b64: z.string().max(Math.ceil(FILE_SHARE_CHUNK_BYTES / 3) * 4),
      }),
      z.object({ status: z.enum(FILE_SHARE_REFUSALS), size: z.number().int().min(0).optional() }),
    ]),
    15_000,
  ),
  'file.paste': def(z.object({ name: pasteName, data_b64: z.string().min(1).max(28 * 1024 * 1024) }), z.object({ path: z.string() }), 60_000),
  /** Monitor hooks (see @termhub/machine-ops hooks.ts): the agent writes the script, env and config entries under its own $HOME. */
  /** `claude_dirs`: Claude config dirs besides ~/.claude (accounts with CLAUDE_CONFIG_DIR), hooked when they exist; since agent 0.1.5. */
  /** `cursor` in the result: ~/.cursor/hooks.json (Cursor CLI), written when ~/.cursor exists; since agent 0.4.3 (older agents leave it out). */
  'hooks.install': def(
    z.object({
      hooks_url: z.string().min(1).max(2048).regex(/^https?:\/\/[^\s'"]+$/),
      token: z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/),
      claude_dirs: z.array(machinePath).max(16).optional(),
    }),
    z.object({
      home: z.string(),
      claude: z.enum(['installed', 'skipped']),
      codex: z.enum(['installed', 'skipped']),
      cursor: z.enum(['installed', 'skipped']).optional(),
      claude_dirs: z.array(z.string()).optional(),
    }),
    15_000,
  ),
  'hooks.uninstall': def(z.object({ claude_dirs: z.array(machinePath).max(16).optional() }), z.object({ removed: z.boolean() }), 15_000),
  /** The machine's opt-in to permission hints (TER-614): writes or removes ~/.termhub/permission-hint; since agent 0.33.0. */
  'hooks.hint': def(z.object({ enabled: z.boolean() }), z.object({ enabled: z.boolean() })),
  /**
   * What the monitor hooks look like here (`hooksStatus` in @termhub/machine-ops, TER-1023): states only,
   * never a file's content or the token. `claude_dirs` as in `hooks.install`. Since agent 0.21.0.
   */
  'hooks.status': def(
    z.object({ claude_dirs: z.array(machinePath).max(16).optional() }),
    z.object({
      script: z.object({ installed: z.boolean(), version: z.string().max(64).nullable(), expected_version: z.string().max(64), outdated: z.boolean() }),
      claude: z.object({ present: z.boolean(), state: hookEntriesState, dirs: z.array(z.object({ dir: z.string().max(4096), state: hookEntriesState })).max(64) }),
      codex: z.object({ present: z.boolean(), state: hookEntriesState, notify: z.boolean(), trusted: z.enum(['all', 'some', 'none']).nullable() }),
      cursor: z.object({ present: z.boolean(), state: hookEntriesState }),
    }),
    15_000,
  ),
  /**
   * Installs `version` of @termhub/agent with npm; when the agent runs as a service it then exits so the service relaunches the new code (since agent 0.2.1).
   * `integrity`: the `sha512-…` the server verified against the release's provenance (spec 2026-10-07 agent release trust). Since agent 0.22.0
   * the agent downloads the tarball, checks it against this and installs that file; older agents strip the field and install by version.
   */
  'agent.update': def(
    z.object({ version: z.string().regex(/^\d+\.\d+\.\d+$/), integrity: z.string().regex(SHA512_INTEGRITY_RE).optional() }),
    z.object({ installed_version: z.string(), restart: z.enum(['service', 'manual']) }),
    180_000,
  ),
  /**
   * "Uninstall from the machine" before the machine is deleted (since agent 0.22.0): removes the service definition, deletes the agent's
   * config (its token), replies, then stops. `service`: whether a launchd/systemd service was there to remove. Hooks and tmux sessions
   * are removed by the server through `hooks.uninstall` / `tmux.kill` first.
   */
  'agent.uninstall': def(z.object({}), z.object({ service: z.enum(['removed', 'none']) }), 30_000),
  /** iOS simulator over the agent (spec 2026-09-24): raw `xcrun simctl list devices -j`; the server parses it. */
  'sim.list': def(z.object({}), z.object({ stdout: z.string() }), 15_000),
  /** `xcrun simctl boot`; combined output, "already booted" included — the server decides what is a failure. */
  'sim.boot': def(z.object({ udid }), z.object({ stdout: z.string() }), 60_000),
  /** Starts the WDA runner in its tmux session; `started: false` when the session already existed. */
  'wda.runner.start': def(z.object({ udid, wda_port: wdaPort, mjpeg_port: wdaPort }), z.object({ started: z.boolean() }), 10_000),
  'wda.runner.alive': def(z.object({ udid }), z.object({ alive: z.boolean() })),
  'wda.runner.tail': def(z.object({ udid, lines: z.number().int().min(1).max(200) }), z.object({ lines: z.array(z.string()) })),
  /** Writes ~/.termhub/wda-setup.sh and runs it in tmux `termhub-wda-setup`; `started: false` when already running. */
  'wda.setup.start': def(z.object({}), z.object({ started: z.boolean() }), 10_000),
  /** Raw `STATE:/VERSION:/TAIL:` text; `parseSetupOutput` on the server reads it. */
  'wda.setup.state': def(z.object({}), z.object({ stdout: z.string() })),
  /**
   * Manifest of `docs/superpowers/{specs,plans}/*.md` under `cwd`: `F\t<sha256>\t<size>\t<relpath>`
   * lines, `@termhub/machine-ops`'s `parseDocsScan` reads them back (since agent 0.8.0).
   */
  'docs.scan': def(z.object({ cwd: machinePath }), z.object({ stdout: z.string() }), 15_000),
  /**
   * Base64 bodies for up to 20 chosen paths, each re-validated against the same tree on the
   * machine (defence in depth — `docPath` already restricts what reaches this call); a file over
   * `DOCS_MAX_BYTES` is skipped silently. `parseDocsRead` reads the output back (since agent 0.8.0).
   */
  'docs.read': def(z.object({ cwd: machinePath, paths: z.array(docPath).min(1).max(20) }), z.object({ stdout: z.string() }), 20_000),
  /**
   * Current rules as pinned ai-memory pages (TER-1019): runs `@termhub/machine-ops`'s
   * `buildAiMemoryRulesScript` in `cwd` (the checkout) against the ai-memory server at `server_url`.
   * Raw tagged stdout (`skip …`, `ok|fail write|delete <path>`, `ok|fail briefing`); `parseAiMemorySync`
   * on the server reads it back (since agent 0.35.0).
   */
  'ai_memory.rules.sync': def(
    z.object({
      cwd: machinePath,
      server_url: z.string().max(512).regex(/^https?:\/\/[^\s]+$/),
      writes: z.array(z.object({ path: aiMemoryRulePath, title: z.string().min(1).max(200), body: z.string().min(1).max(2000) })).max(16),
      deletes: z.array(aiMemoryRulePath).max(64),
    }),
    z.object({ stdout: z.string() }),
    60_000,
  ),
  /**
   * The deliberate ai-memory pages (`_rules/`, `gotchas/`, `decisions/`) of the project checked out at
   * `cwd`, never `sessions/`, observations or handoffs (TER-1021): `F\t<sha256>\t<size>\t<relpath>` +
   * base64 body + `E` per page, `@termhub/machine-ops`'s `parseAiMemoryPages` reads it back (since
   * agent 0.35.0).
   */
  'aimemory.pages': def(z.object({ cwd: machinePath }), z.object({ stdout: z.string() }), 20_000),
  /**
   * Writes a tab's private MCP config file (`~/.termhub/tabs/<tab_id>/<file>`, spec D7): `body`
   * travels only on stdin, never in this params object's serialized form on disk/log (since agent 0.10.0).
   */
  'tab.mcp.write': def(z.object({ tab_id: tabId, file: tabMcpFile, body: z.string().min(1).max(8192) }), z.object({ ok: z.literal(true) }), 10_000),
  /** Deletes a tab's whole MCP config dir on close (spec D12); best effort (since agent 0.10.0). */
  'tab.mcp.remove': def(z.object({ tab_id: tabId }), z.object({ ok: z.literal(true) }), 10_000),
  /**
   * From the machine, an empty POST without a token to each of `urls` (the monitor hooks and MCP
   * addresses, TER-586), redirects not followed. `status` is the HTTP answer (401 means the address
   * reaches termhub) or null with `error` when nothing answered: DNS, TLS, a refused or timed-out
   * connection — what a firewall that only lets `/agent/ws` through looks like (since agent 0.23.0).
   */
  'net.check': def(
    z.object({ urls: z.array(z.string().url().max(2048).regex(/^https?:\/\//)).min(1).max(4) }),
    z.object({ results: z.array(z.object({ url: z.string().max(2048), status: z.number().int().nullable(), error: z.string().max(500).nullable() })).max(4) }),
    15_000,
  ),
  /**
   * Is `ai-memory` on the machine, which version, and does its server answer at `url` (loopback or a
   * private network only, TER-1018)? Only these three facts travel back: nothing ai-memory stores
   * (observations, sessions, pages) ever reaches the server (since agent 0.35.0).
   */
  'aimemory.status': def(
    z.object({ url: aiMemoryUrl }),
    z.object({ installed: z.boolean(), version: z.string().max(32).nullable(), server_up: z.boolean() }),
    15_000,
  ),
  /**
   * The machine's network (TER-1080): OS hostname, the interfaces with their MAC and addresses (loopback,
   * containers and VPN tunnels left out), the default route's interface and gateway. The server asks on
   * connect and every few minutes, and keeps the answer for when the machine is asleep (capability `net_wake`).
   */
  'net.info': def(z.object({}), machineNetwork, 10_000),
  /**
   * Sends a Wake-on-LAN magic packet for each of `macs` to each of `broadcasts`, UDP ports 9 and 7, from
   * this machine (capability `net_wake`). The agent only sends to the limited broadcast and to the directed
   * broadcast of one of its own IPv4 networks; any other address is refused, so the RPC can never aim at
   * a host. `sent` counts the datagrams that left.
   */
  'net.wake': def(
    z.object({ macs: z.array(macAddress).min(1).max(4), broadcasts: z.array(ipv4Address).min(1).max(4) }).strict(),
    z.object({ sent: z.number().int().min(0), broadcasts: z.array(z.string().max(64)).max(4) }),
    10_000,
  ),
} as const;

export type RpcMethod = keyof typeof RPC;
export const RPC_METHODS = Object.keys(RPC) as RpcMethod[];
export const rpcMethod = z.enum(RPC_METHODS as [RpcMethod, ...RpcMethod[]]);
export type RpcParams<M extends RpcMethod> = z.infer<(typeof RPC)[M]['params']>;
export type RpcResult<M extends RpcMethod> = z.infer<(typeof RPC)[M]['result']>;
