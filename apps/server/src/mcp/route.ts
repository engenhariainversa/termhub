import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Repositories } from '../db/repositories/index.js';
import type { ApiToken } from '../db/repositories/api-tokens.js';
import { isToolContent, type ToolContent } from '../chat/attachments/read-tool.js';
import type { AttachmentStore } from '../chat/attachments/store.js';
import type { PostRunWaker } from '../chat/wake.js';
import { applyGate, applyTabGate } from '../chat/gate-runtime.js';
import { tabHasActiveRun } from '../automation/follower.js';
import { toolUseIdOf } from '../chat/subagent-origin.js';
import { controlContextFor, ControlError, type ControlContext, type ShareDeps } from '../control/context.js';
import { HttpError, sendError } from '../lib/errors.js';
import { authenticateToken } from './auth.js';
import { legalRefusal } from './legal-gate.js';
import { TokenRateLimiter } from './rate-limit.js';
import { pinTabArgs, TAB_GATED_TOOLS, tabInputShape, tabRefusalMessage } from './tab-token.js';
import { allowedTools, inputSchemaOf, parseArgs, refusalMessage, type ToolDef } from './tools.js';
import { requestLocale, t } from '../i18n/index.js';

export const MCP_BODY_LIMIT = 256 * 1024;

declare module 'fastify' {
  interface FastifyRequest {
    /** set by the /mcp token check */
    mcp?: { token: ApiToken; ctx: ControlContext };
  }
}

type ToolResult = { content: ToolContent[]; isError?: boolean };
const text = (s: string, isError = false): ToolResult => ({ content: [{ type: 'text', text: s }], ...(isError ? { isError: true } : {}) });
/** An id worth auditing: refused calls carry raw, unvalidated arguments, so anything else is dropped. */
const auditId = (v: unknown) => (typeof v === 'string' && v.length >= 1 && v.length <= 64 ? v : null);
/** read_attachment's own id rule: a refused call's raw `id` (a file name, say) never reaches the audit. */
const ATTACHMENT_ID = /^[a-z0-9]{1,64}$/;
const idsOf = (tool: string, args: unknown) => {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const attachmentId = tool === 'read_attachment' && typeof a.id === 'string' && ATTACHMENT_ID.test(a.id) ? a.id : null;
  return { machine_id: auditId(a.machine_id), project_id: auditId(a.project_id), tab_id: auditId(a.tab_id), attachment_id: attachmentId };
};

/** Same headers the app's global onSend hook sets — a hijacked reply bypasses that hook. */
const SECURITY_HEADERS = { 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin' } as const;
const BATCH_REJECTED = { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Batch requests are not supported' } } as const;

/** `arguments` is optional in tools/call, but the SDK validates `undefined` against the tool's object schema. */
function withDefaultArguments(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const msg = body as { method?: unknown; params?: { arguments?: unknown } };
  if (msg.method !== 'tools/call' || !msg.params || typeof msg.params !== 'object' || msg.params.arguments !== undefined) return body;
  return { ...msg, params: { ...msg.params, arguments: {} } };
}

/**
 * The global terminal's MCP endpoint (spec §3.3). Public route outside /api: no session, no CSRF —
 * a personal API token authenticates each request, and the token's user is the data scope. Stateless:
 * a fresh McpServer per request, so a revoked token stops working on the next call.
 */
export async function mcpRoutes(app: FastifyInstance, deps: { repos: Repositories; version: string; limiter?: TokenRateLimiter; attachments?: AttachmentStore; chatFiles?: ShareDeps; postRunWaker?: PostRunWaker }) {
  const { repos } = deps;
  const limiter = deps.limiter ?? new TokenRateLimiter();

  const authenticate = async (request: FastifyRequest, reply: FastifyReply) => {
    const auth = await authenticateToken(repos, request.headers.authorization);
    if (!auth) return sendError(request, reply, 401, 'Não autenticado', 'UNAUTHORIZED');
    request.mcp = { token: auth.token, ctx: { ...controlContextFor(repos, auth.user, { id: auth.token.id, scopes: auth.token.scopes, gated: auth.token.gated, tab: auth.tab ?? undefined, chat_conversation_id: auth.token.chat_conversation_id }), attachments: deps.attachments, chatFiles: deps.chatFiles, postRunWaker: deps.postRunWaker, log: request.log } };
    void repos.apiTokens.touchLastUsed(auth.token.id).catch((err) => request.log.warn({ err }, 'mcp: touchLastUsed failed'));
  };

  const notAllowed = async (request: FastifyRequest, reply: FastifyReply) => sendError(request, reply.header('allow', 'POST'), 405, 'Use POST', 'METHOD_NOT_ALLOWED');
  app.get('/mcp', notAllowed);
  app.delete('/mcp', notAllowed);

  app.post('/mcp', { bodyLimit: MCP_BODY_LIMIT, onRequest: authenticate }, async (request, reply) => {
    // Closing the transport + server aborts in-flight handlers (e.g. wait_for_state) when the client goes away.
    let server: McpServer | undefined;
    let transport: StreamableHTTPServerTransport | undefined;
    let closed = false;
    const close = () => {
      closed = true;
      void transport?.close();
      void server?.close();
    };
    reply.raw.on('close', close);
    const gone = () => {
      reply.hijack(); // the client is gone: nothing to send, and Fastify must not try
      reply.raw.destroy();
    };
    if (request.raw.destroyed || reply.raw.destroyed) {
      close();
      return gone();
    }

    // MCP 2025-06-18 removed JSON-RPC batching; refusing it keeps one message = one audited call.
    if (Array.isArray(request.body)) return reply.code(400).send(BATCH_REJECTED);

    const { token, ctx } = request.mcp!;
    // Refusals and tool errors in the caller's language (their account's choice, else the header, else pt-BR).
    const locale = requestLocale(request);
    const audit = (tool: string, args: unknown, errorCode: string | null, durationMs: number) =>
      void repos.apiTokens
        .recordEvent({ token_id: token.id, tool: tool.slice(0, 64), ...idsOf(tool, args), ok: errorCode === null, error_code: errorCode, duration_ms: durationMs })
        .catch((err) => request.log.warn({ err }, 'mcp: recordEvent failed'));

    server = new McpServer({ name: 'termhub', version: deps.version }, { capabilities: { tools: {} } });
    const rateLimited = (retryInSeconds: number) =>
      text(t(locale, 'Limite de {{limit}} chamadas por minuto deste token; tente de novo em {{seconds}} s', { limit: limiter.limit, seconds: retryInSeconds }), true);
    // A tab token's calls are validated (by the SDK and the pre-check below) with project_id/tab_id
    // optional: pinTabArgs fills them in before the tool runs (TER-212 D5).
    const tabView = (t: ToolDef): ToolDef => (ctx.token?.tab ? { ...t, description: t.tabDescription ?? t.description, input: tabInputShape(t.input) } : t);
    const tools = (await allowedTools(ctx, token.scopes)).map(tabView);
    // With no tools at all the SDK would answer "Method not found" to tools/list; answer an empty list instead.
    if (tools.length === 0) server.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [] }));
    for (const tool of tools) {
      server.registerTool(tool.name, { description: tool.description, inputSchema: tool.strict ? inputSchemaOf(tool) : tool.input }, async (args: Record<string, unknown>, extra: { signal: AbortSignal; _meta?: unknown }) => {
        const started = Date.now();
        let errorCode: string | null = null;
        let out: ToolResult;
        // What the tool runs with and the audit records: a tab token's pinned arguments once they pass.
        let callArgs = args;
        const rate = limiter.take(token.id);
        if (!rate.ok) {
          errorCode = 'RATE_LIMITED';
          out = rateLimited(rate.retryInSeconds);
        } else {
          try {
            // A tab token's project_id/tab_id are pinned to its tab (TER-212 D5) before the gate and the
            // tool see them; a refusal is a ControlError, answered below like any other tool error.
            const tab = ctx.token?.tab;
            if (tab) callArgs = pinTabArgs(tab, args, Object.keys(tool.input));
            if (tool.prepare) callArgs = await tool.prepare(ctx, callArgs);
            // The chat's confirmation gate sits here: after the scope check and the argument
            // validation, around the one place a tool actually runs. On a gated token a write is
            // answered as pending instead of being executed — the row in chat_actions remembers it,
            // and this request does not wait for the user (spec §5.2). One audit row either way.
            const call = { token, tool: tool.name, args: callArgs, tool_use_id: toolUseIdOf(extra._meta), run: (approval?: { actionId: string; approvedAt: Date }, granted?: { actionId: string; grantId: string }) => tool.run({ ...ctx, ...(approval && { approval }), ...(granted && { granted }) }, callArgs, extra.signal) };
            // TER-1231: a tab's write outside termhub goes through the gate of its project's chat.
            const gated = tab && TAB_GATED_TOOLS.includes(tool.name) ? await applyTabGate(ctx, tab, call, { automatic: await tabHasActiveRun(ctx) }) : await applyGate(ctx, call);
            if (gated.ok) {
              // A tool that already answers MCP content (read_attachment's image or paged text) is passed through as it is.
              out = isToolContent(gated.value) ? { content: gated.value.content } : text(JSON.stringify(gated.value, null, 2));
            } else {
              errorCode = gated.code;
              out = text(gated.message, true);
            }
          } catch (e) {
            if (e instanceof ControlError || e instanceof HttpError) {
              errorCode = e.code ?? 'ERROR';
              out = text(t(locale, e.localized), true);
            } else {
              errorCode = 'INTERNAL';
              request.log.error({ err: e, tool: tool.name, token_id: token.id }, 'mcp: tool failed');
              out = text(t(locale, 'Erro interno ao executar a ferramenta'), true);
            }
          }
        }
        audit(tool.name, callArgs, errorCode, Date.now() - started);
        return out;
      });
    }

    // Calls refused before reaching a handler (tool not allowed, arguments invalid) are counted and audited
    // here. A tool outside the allowed set, or any refused call over the rate limit, is answered here as a
    // pt-BR tool error (spec §6) — the SDK would say "Tool X not found" as a JSON-RPC error. Invalid
    // arguments are left to the SDK's validation error. Valid allowed calls are audited by the handler.
    const body = withDefaultArguments(request.body);
    const msg = body as { id?: unknown; method?: unknown; params?: { name?: unknown; arguments?: unknown } } | null;
    // A notification (no `id`) gets no body: answering one with `id: null` is a protocol error on the client side.
    if (msg && typeof msg === 'object' && !('id' in msg) && typeof msg.method === 'string') return reply.code(202).send();
    // The Terms (TER-742): no tool runs for an account that has not accepted the version in force. Only
    // tools/call is refused, so the client still connects and the agent can pass the message on.
    if (msg && typeof msg === 'object' && msg.method === 'tools/call') {
      const legal = await legalRefusal(repos, token.user_id, locale);
      if (legal) {
        const params = msg.params && typeof msg.params === 'object' ? msg.params : undefined;
        audit(typeof params?.name === 'string' ? params.name : '', params?.arguments, 'LEGAL_ACCEPTANCE_REQUIRED', 0);
        if (closed) return gone();
        return reply.code(200).send({ jsonrpc: '2.0', id: msg.id ?? null, result: text(legal, true) });
      }
    }
    // A non-string name is left to the SDK, which rejects the request itself (nothing to audit it as).
    if (msg && typeof msg === 'object' && msg.method === 'tools/call' && msg.params && typeof msg.params === 'object' && typeof msg.params.name === 'string') {
      const name = msg.params.name;
      const tool = tools.find((t) => t.name === name);
      const refusal = !tool ? 'TOOL_NOT_ALLOWED' : !parseArgs(tool, msg.params.arguments).ok ? 'INVALID_ARGS' : null;
      if (refusal) {
        const rate = limiter.take(token.id);
        audit(name, msg.params.arguments, rate.ok ? refusal : 'RATE_LIMITED', 0);
        const answer = !rate.ok ? rateLimited(rate.retryInSeconds) : refusal === 'TOOL_NOT_ALLOWED' ? text(ctx.token?.tab ? tabRefusalMessage(name, locale) : refusalMessage(name, locale), true) : null;
        if (answer) {
          if (closed) return gone();
          return reply.code(200).send({ jsonrpc: '2.0', id: msg.id ?? null, result: answer });
        }
      }
    }

    if (closed) return gone();
    transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) reply.raw.setHeader(k, v);
    reply.hijack();
    await transport.handleRequest(request.raw, reply.raw, body);
  });
}
