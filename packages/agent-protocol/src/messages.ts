import { z } from 'zod';
import { rpcErrorSchema, rpcMethod, sessionName, machinePath, wdaPort } from './rpc.js';
import { helloPair, helloProof } from './auth.js';

export const PROTOCOL_VERSION = 1;
export const CLOSE = { UNAUTHORIZED: 4401, CONFLICT: 4409, VIOLATION: 1008 } as const;

const channel = z.number().int().min(1).max(0xffffffff);
const rpcId = z.string().min(1).max(64);

// The closed set of reasons a channel ended for something other than a clean process exit
// (see task-2 ruling R1). Defined once so the agent and the server report the same outcome
// under the same name: "claude is not installed on the host" — this feature's most likely
// first failure per the spec — must read as one helpful sentence everywhere, not a specific
// message on one side and a generic one on the other because each side spelled it differently.
//
// `missing_session` is the one the server acts on rather than renders: the CLI cannot find the
// conversation it was asked to resume (a local history pruned or rotated on the user's own
// machine), and the chat service retries once on a fresh session. Without it in this set that
// self-healing is lost on the user-hosted path and every later message in the conversation
// fails for ever as a generic `run_failed`.
//
// `cli_rejected` is the whole reason `classifyFailure` tells it apart from `run_failed`: the CLI
// refused the flags we passed and exited before doing any work. The container pinned
// `@anthropic-ai/claude-code`, so it was a rare case there; on a user's own machine they run
// whatever `claude` they installed, so it is now one of the likelier failures — and it is the one
// with an instruction attached ("update claude on that machine"). Missing from this set, the agent
// could only report it as `run_failed`, and the sentence that says what to do would sit one layer
// above, unreachable, while the person retried for ever.
// `reset`: a tcp channel's local socket reset or errored after it had connected.
// `timeout` and `usage_limit` come from a headless `run` channel only (TER-1178): the run overstayed the
// deadline in its open frame, or the CLI said the account is at its limit (the server then tries the
// next account, which it may only do before any output). Only a server that opens `run` channels gets them.
export const closedReason = z.enum(['cli_missing', 'run_failed', 'killed', 'missing_session', 'cli_rejected', 'reset', 'timeout', 'usage_limit']);

/**
 * What an agent advertises in `hello.capabilities` beyond the baseline `pty` channel, written once for
 * both sides of the wire: the agent puts it in its `hello` (`apps/agent/src/run.ts`), the server
 * requires it before it opens a channel of that kind (`chat/host.ts`, `chat/agent-runner.ts`). Two
 * spellings of this string would mean a server that silently refuses every agent, or worse an "update
 * your agent" sentence shown to someone whose agent is perfectly current.
 */
export const CAPABILITY_CLAUDE = 'claude';

/** The agent forwards `append_system_prompt` from a `claude` open into the CLI's argv. An agent without
 * it would silently drop the field, so the server requires it before running a project chat. */
export const CAPABILITY_CLAUDE_SYSTEM_PROMPT = 'claude.system_prompt';

/** The agent runs the iOS simulator operations (`sim.*` / `wda.*` RPCs) and opens `tcp` channels to the WDA
 *  ports (spec 2026-09-24). Advertised on macOS only; the server requires it before any of those. */
export const CAPABILITY_SIM = 'sim';

/**
 * The agent runs a `claude` channel with streamed input (spec 2026-09-26): the CLI keeps reading
 * `stream-json` user messages from stdin while its turns and background subagents run, so the chat
 * can take a message at any time. Each channel write is one or more complete lines built by
 * `streamUserMessageLine`, and `STREAM_END_INPUT_LINE` closes stdin. The agent also loads the hook
 * that keeps subagents in the background. An agent without it runs the one-shot prompt as before.
 */
export const CAPABILITY_CLAUDE_STREAM_INPUT = 'claude.stream_input';

/** The agent answers `transcript.read` and presses `BTab` (spec 2026-10-01 tab chat). The server
 *  requires it before either: an older agent drops the RPC and refuses the key. */
export const CAPABILITY_TRANSCRIPT = 'transcript';

/** `transcript.read` also reads a Codex session (`<codex home>/sessions/YYYY/MM/DD/rollout-*-<id>.jsonl`,
 *  TER-1095). An older agent refuses that path as `invalid`, so the server asks for it only with this. */
export const CAPABILITY_TRANSCRIPT_CODEX = 'transcript.codex';

/** The agent answers `file.read` (spec 2026-10-04 file preview, TER-941). The server requires it before
 *  the call: an older agent drops an unknown RPC, which would read as a timeout. */
export const CAPABILITY_FILE_READ = 'file_read';

/** The agent answers `git.worktree.ensure` / `git.worktree.remove` (spec 2026-10-04 agentic board). Ships in
 *  agent 0.18.0; the server places automatic work only on a machine that advertises it. */
export const CAPABILITY_WORKTREE = 'worktree';
export const WORKTREE_MIN_AGENT_VERSION = '0.18.0';

/** The agent answers `file.list` (spec 2026-10-04 recent Markdown files, TER-953). The server requires it
 *  before the call; a machine whose agent lacks it is skipped and the list says to update the agent. */
export const CAPABILITY_FILE_LIST = 'file_list';

/** The agent answers `net.check` (TER-586): from the machine, a POST without a token to the monitor hooks
 *  and MCP addresses, so the machine screen says whether the firewall lets them through. The server
 *  requires it before the call; an older agent drops an unknown RPC, which would read as a timeout. */
export const CAPABILITY_NET_CHECK = 'net_check';
export const NET_CHECK_MIN_AGENT_VERSION = '0.23.0';

/** The agent answers `ai.login.status|start|submit|cancel` (TER-1047): it runs `claude auth login` /
 *  `codex login --device-auth` in a hidden tmux session so the person can redo an expired login from the
 *  web or the app. The server requires it before any of those; an older agent drops an unknown RPC,
 *  which would read as a timeout. */
export const CAPABILITY_AI_LOGIN = 'ai_login';
export const AI_LOGIN_MIN_AGENT_VERSION = '0.26.0';

/** The agent answers `git.repos.scan` (spec 2026-10-07 multi-repo R2, R18): the git checkouts of a project
 *  folder, for repository discovery. The server requires it before the call; a machine without it keeps
 *  working for single-repo projects. Ships in agent 0.29.0. */
export const CAPABILITY_REPO_SCAN = 'repo_scan';
export const REPO_SCAN_MIN_AGENT_VERSION = '0.29.0';

/** The agent answers `net.info` and `net.wake` (TER-1080): the server keeps the machine's IPs and MACs and
 *  can have it wake another machine of its network with a Wake-on-LAN packet. An older agent drops both
 *  RPCs, which would read as a timeout, so the server requires this first. Ships in agent 0.30.0. */
export const CAPABILITY_NET_WAKE = 'net_wake';
export const NET_WAKE_MIN_AGENT_VERSION = '0.30.0';

/** The agent answers `file.share` (TER-1086): a file the chat publishes in the conversation, read in
 *  chunks. An older agent drops the RPC, which would read as a timeout, so the server requires this first.
 *  Ships in agent 0.34.0. */
export const CAPABILITY_FILE_SHARE = 'file_share';
export const FILE_SHARE_MIN_AGENT_VERSION = '0.34.0';

/** The agent runs a `run` channel (personal runs API, TER-1176): a headless Claude Code or Codex run
 *  from a structured spec (`runOpenParams`), never a raw argv. Ships in agent 0.37.0; the server routes
 *  API runs only to machines that advertise it, and answers AGENT_OUTDATED otherwise. */
export const CAPABILITY_RUN_HEADLESS = 'run.headless';
export const RUN_HEADLESS_MIN_AGENT_VERSION = '0.37.0';

/** The agent answers `git.worktree.inspect` and honors `require_pushed` on `git.worktree.remove` (TER-1230,
 *  the finished-worktree collector). An older agent drops the first and ignores the second, so the server
 *  sends neither without it. Ships in agent 0.40.0. */
export const CAPABILITY_WORKTREE_GC = 'worktree_gc';
export const WORKTREE_GC_MIN_AGENT_VERSION = '0.40.0';

/** The agent honors `delete_branch` on `git.worktree.remove` (TER-1333): once the worktree is gone, its local
 *  branch is deleted too when every commit of it is on a remote-tracking ref. An older agent ignores the field
 *  (the branch stays), so the server only reads `branch_deleted` from agents that advertise this. Ships in
 *  agent 0.42.0. */
export const CAPABILITY_WORKTREE_GC_BRANCH = 'worktree_gc_branch';
export const WORKTREE_GC_BRANCH_MIN_AGENT_VERSION = '0.42.0';

/** The built-in Claude Code tools a run may be given: reading, editing, and the shell. Anything else
 *  (web, subagents, MCP) is never on a run's list. */
export const RUN_CLAUDE_TOOLS = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'] as const;
/** Codex's sandbox modes a run may use. `danger-full-access` is never one of them. */
export const RUN_CODEX_SANDBOXES = ['read-only', 'workspace-write'] as const;
/** The longest a run may last: the API's own ceiling (60 min). */
export const RUN_MAX_TIMEOUT_MS = 3_600_000;

/**
 * Opens a headless run (TER-1176). Everything the agent needs to build the CLI's argv itself, and
 * nothing that could become an argument as is: no argv, no extra flags, and `strict` so a future field
 * cannot slip one in. The prompt is not here either: it is the channel's first and only data frame, and
 * goes to the CLI's stdin. stdout comes back a line per frame; the run ends with `closed`.
 */
export const runOpenParams = z
  .object({
    provider: z.enum(['claude', 'codex']),
    /** `CLAUDE_CONFIG_DIR` (claude) or `CODEX_HOME` (codex); null runs on the machine's default login. */
    config_dir: z.string().min(1).max(4096).nullable(),
    cwd: machinePath,
    model: z.string().min(1).max(100).regex(/^[A-Za-z0-9._:\[\]/-]+$/).nullable(),
    /** Claude only: the closed list of tools the run may use. */
    tools: z.array(z.enum(RUN_CLAUDE_TOOLS)).max(RUN_CLAUDE_TOOLS.length).optional(),
    /** Codex only: the sandbox the run executes in. */
    sandbox: z.enum(RUN_CODEX_SANDBOXES).optional(),
    timeout_ms: z.number().int().min(10_000).max(RUN_MAX_TIMEOUT_MS),
    /** Claude, edit runs: the guard hook (no push, no writes outside the worktree). */
    guard: z.object({ branch: z.string().min(1).max(255), worktree: machinePath }).strict().nullable(),
  })
  .strict()
  .superRefine((p, ctx) => {
    if (p.provider === 'claude' && p.sandbox !== undefined) ctx.addIssue({ code: 'custom', path: ['sandbox'], message: 'sandbox is codex only' });
    if (p.provider === 'codex' && (p.tools !== undefined || p.guard !== null)) ctx.addIssue({ code: 'custom', path: ['tools'], message: 'tools and guard are claude only' });
  });

/** One user message on a streamed run. `uuid` comes back on the CLI's replay of the message when
 *  its turn starts. The text is JSON-encoded, so it can never break out of its line. */
export function streamUserMessageLine(text: string, uuid: string): string {
  return JSON.stringify({ type: 'user', uuid, message: { role: 'user', content: text } });
}

/** Ends a streamed run's input: the agent closes the CLI's stdin when it reads this line. The CLI
 *  still finishes its turns and waits for its background subagents before it exits. */
export const STREAM_END_INPUT_LINE = '{"type":"termhub_end_input"}';

export const helloMessage = z.object({
  type: z.literal('hello'),
  protocol: z.number().int().min(1),
  agent_version: z.string().max(32),
  os: z.enum(['macos', 'linux']),
  arch: z.string().max(16),
  hostname: z.string().max(255),
  tmux: z.boolean(),
  tools: z.array(z.string().max(32)).max(64),
  /** `status`/`doctor` reachability check: the server validates the token and protocol as
   *  usual but does not attach — it answers by closing 1000 `probe-ok`, so a probe never
   *  replaces the machine's live session. */
  probe: z.boolean().optional(),
  // What this agent understands beyond the baseline `pty` channel (e.g. `claude`, for a
  // headless Claude run). Optional, defaulting to [] — every agent already in the field sent
  // `hello` before this field existed, so it must keep parsing, reading as "no capabilities"
  // rather than failing validation or coming back `undefined`. The server decides whether it
  // may open a `claude` channel from this list, before it ever tries.
  capabilities: z.array(z.string().max(64)).max(32).default([]),
  /** Pairing dial (`connect`, TER-1017): the device key to store in exchange for the pairing token. See `auth.ts`. */
  pair: helloPair.optional(),
  /** Device-key dial: the signed answer to the server's `challenge`. See `auth.ts`. */
  proof: helloProof.optional(),
});

// zod's discriminatedUnion rejects two members with the same 'type' literal, so the
// rpc_result ok/error variants are folded into a single member (see task-1 ruling R1).
export const agentMessage = z.discriminatedUnion('type', [
  helloMessage,
  z.object({ type: z.literal('rpc_result'), id: rpcId, ok: z.boolean(), result: z.unknown().optional(), error: rpcErrorSchema.optional() }),
  z.object({ type: z.literal('opened'), ch: channel }),
  z.object({ type: z.literal('open_error'), ch: channel, error: rpcErrorSchema }),
  // `reason` is absent for a clean exit and for every pty close today; a headless claude run
  // (task 3) sets it so the server can render the same failure the same way every time.
  z.object({ type: z.literal('closed'), ch: channel, code: z.number().int().nullable(), reason: closedReason.optional() }),
]);

export const ptyOpenParams = z.object({ session: sessionName, cwd: machinePath, cols: z.number().int().min(2).max(500), rows: z.number().int().min(2).max(200) });

export const claudeOpenParams = z.object({
  session_id: z.string(),
  resume: z.boolean(),
  // null selects the machine's default Claude account; a path names a specific one.
  config_dir: z.string().nullable(),
  mcp_url: z.string(),
  // The user's own token for this run, minted by the server per run and revoked the moment
  // the next one starts. It travels here, in the frame that opens the channel, rather than
  // over the channel itself, because the channel doesn't exist yet when the agent needs it —
  // opening a channel to the user's own machine is exactly the trust boundary this grant
  // belongs at, so there is no separate, later place to hand it over.
  token: z.string(),
  model: z.string().nullable().optional(),
  // Project chats and streamed runs: the server-composed text forwarded onto the CLI's argv (see
  // `CAPABILITY_CLAUDE_SYSTEM_PROMPT`). Absent for the account-wide chat, whose argv must not change.
  // 8000 because a streamed run carries the orchestrator prompt next to a project's (at most 4000
  // each); only agents that advertise `CAPABILITY_CLAUDE_STREAM_INPUT` are ever sent more than 4000.
  append_system_prompt: z.string().max(8000).nullable().optional(),
  // See `CAPABILITY_CLAUDE_STREAM_INPUT`. Absent on every one-shot run, whose open frame must not change.
  stream_input: z.boolean().optional(),
});

/** A raw TCP pipe to `127.0.0.1:<port>` on the machine. No host on purpose: loopback only, and only the
 *  WDA port ranges — the agent re-checks before connecting. `strict` so a future `host` cannot sneak in. */
export const tcpOpenParams = z.object({ port: wdaPort }).strict();

/**
 * Sent on a `probe` hello right before the 1000 `probe-ok` close (TER-586): the other addresses the
 * machine must reach besides `/agent/ws` — where the monitor hooks post (`hooks_url`) and the tabs' MCP
 * (`mcp_url`, null when the server has none). `doctor` POSTs to each without a token. An agent older
 * than 0.23.0 drops it as an invalid server message, and still reads the close as before.
 */
export const probeInfoMessage = z.object({ type: z.literal('probe_info'), hooks_url: z.string().url().max(2048), mcp_url: z.string().url().max(2048).nullable() });

const openPty = z.object({ type: z.literal('open'), ch: channel, kind: z.literal('pty'), params: ptyOpenParams });
const openClaude = z.object({ type: z.literal('open'), ch: channel, kind: z.literal('claude'), params: claudeOpenParams });
const openTcp = z.object({ type: z.literal('open'), ch: channel, kind: z.literal('tcp'), params: tcpOpenParams });
const openRun = z.object({ type: z.literal('open'), ch: channel, kind: z.literal('run'), params: runOpenParams });

// zod's discriminatedUnion on 'type' can't hold two 'open' members with different 'kind'
// literals (see the rpc_result note above), so `open` is two full members tried in a plain
// union alongside the rest, instead of a single folded member. Linear try-each rather than a
// hash lookup, but `kind` and `params` stay correctly paired: `kind: 'pty'` with claude-shaped
// params (or the reverse) matches neither member and is rejected, not silently accepted.
export const serverMessage = z.union([
  z.object({ type: z.literal('rpc'), id: rpcId, method: rpcMethod, params: z.unknown() }),
  probeInfoMessage,
  openPty,
  openClaude,
  openTcp,
  openRun,
  z.object({ type: z.literal('resize'), ch: channel, cols: z.number().int().min(2).max(500), rows: z.number().int().min(2).max(200) }),
  z.object({ type: z.literal('close'), ch: channel }),
]);

export type HelloMessage = z.infer<typeof helloMessage>;
export type AgentMessage = z.infer<typeof agentMessage>;
export type ServerMessage = z.infer<typeof serverMessage>;
export type PtyOpenParams = z.infer<typeof ptyOpenParams>;
export type ClaudeOpenParams = z.infer<typeof claudeOpenParams>;
export type TcpOpenParams = z.infer<typeof tcpOpenParams>;
export type RunOpenParams = z.infer<typeof runOpenParams>;
