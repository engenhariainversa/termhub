import Fastify, { type FastifyInstance } from 'fastify';
import type { WebSocketServer } from 'ws';
import fastifyCookie from '@fastify/cookie';
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT_DIR } from './config.js';
import { getPrisma, closePrisma } from './db/prisma.js';
import { ACCESS_LOG_RETENTION_MS, AUTOMATION_EVENT_RETENTION_MS, VIEW_AS_AUDIT_RETENTION_MS, createRepositories, type Repositories } from './db/repositories/index.js';
import { createMailer } from './email/mailer.js';
import { createAccessAllowlist } from './cloudflare/access.js';
import { AuthService, authRoutes, buildAuthHook, type AuthContext } from './auth/index.js';
import { applyErrorHandler, sendError } from './lib/errors.js';
import { registerSecurityHeaders } from './lib/security-headers.js';
import { machineRoutes } from './routes/machines.js';
import { projectRoutes } from './routes/projects.js';
import { projectGroupRoutes } from './routes/project-groups.js';
import { transcriptionRoutes } from './routes/transcriptions.js';
import { filePreviewRoutes } from './routes/file-preview.js';
import { fileRecentRoutes } from './routes/file-recent.js';
import { tabRoutes } from './routes/tabs.js';
import { mobileTabRoutes } from './routes/m-tabs.js';
import { projectTaskRoutes, taskRoutes } from './routes/tasks.js';
import { columnRoutes, projectColumnRoutes } from './routes/columns.js';
import { noteRoutes } from './routes/notes.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { progressRoutes } from './routes/progress.js';
import { pipelineRoutes } from './routes/pipeline.js';
import { officeRoutes } from './routes/office.js';
import { integrationRoutes } from './routes/integrations.js';
import { setupRoutes } from './routes/setup.js';
import { automationPauseRoutes, projectAutomationEventRoutes, projectAutomationRoutes } from './routes/automation.js';
import { projectAiRoutes } from './routes/project-ai.js';
import { projectTicketRoutes, taskTicketRoutes } from './routes/tickets.js';
import { aiAccountRoutes } from './routes/ai-accounts.js';
import { aiLoginRoutes } from './routes/ai-login.js';
import { startAiLoginChecks } from './ai/login-checks.js';
import { waitlistRoutes } from './routes/waitlist.js';
import { contactRoutes } from './routes/contact.js';
import { publicCityRoutes } from './routes/public-city.js';
import { cityLinkRoutes } from './routes/city-link.js';
import { ShortLinkService } from './public/short-link.js';
import { createTypeToAccessClient } from './public/typetoaccess.js';
import { registerPublicWs } from './public/ws.js';
import { defaultFrontendDirs, registerFrontend } from './frontend.js';
import { loadPublicIdKey, setPublicIdKey } from './public/public-id.js';
import { hooksRoutes } from './routes/hooks.js';
import { monitorRoutes } from './routes/monitor.js';
import { startStaleWorkingSweeper } from './monitor/stale-working.js';
import { startIdleTabsSweeper } from './monitor/idle-tabs.js';
import { startTabGc } from './monitor/tab-gc/sweep.js';
import { startWorktreeGc } from './monitor/worktree-gc/sweep.js';
import { startRepoDiscovery } from './repos/discovery.js';
import { registerMonitorWs } from './monitor/ws.js';
import { chatRoutes } from './routes/chat.js';
import { chatAttachmentRoutes, type ChatAttachmentDeps } from './routes/chat-attachments.js';
import { chatBus } from './chat/bus.js';
import { diskStore } from './chat/attachments/store.js';
import { sweepAttachments } from './chat/attachments/sweep.js';
import { supportSweepRepo } from './support/sweep.js';
import { extract } from './chat/attachments/extract.js';
import { REQUEUE_MIN_AGE_MS, createExtractionQueue, requeuePending } from './chat/attachments/queue.js';
import { toPublicAttachment, type AttachmentRow } from './db/repositories/chat-attachments.js';
import { ChatService, failureLabel, purgeExpiredActions } from './chat/service.js';
import { HEARTBEAT_MS, SWEEP_MS } from './chat/resume.js';
import { startDecisionSweeper } from './chat/decision-memory.js';
import { startAutoAnswerSweeper } from './chat/auto-answer.js';
import { wokenAnswerGuard } from './automation/answers.js';
import { createWaker } from './chat/wake.js';
import { startWatchEngine } from './chat/watches/engine.js';
import { startTrustWake } from './chat/trust-wake.js';
import { startHealthWatcher } from './health/watcher.js';
import { startNoticeDispatcher } from './chat/notices/dispatcher.js';
import { startApprovalPushes } from './support/approval-push.js';
import { whatsappNotice } from './whatsapp/service.js';
import { whatsappRoutes } from './routes/whatsapp.js';
import { monitorBus } from './monitor/bus.js';
import { createWatchProbe } from './chat/watches/probe.js';
import { startMemorySweeper } from './memory/sweeper.js';
import { startMemoryQueueFlusher } from './memory/quota.js';
import { startAiMemoryRulesSweeper } from './memory/ai-memory-sync.js';
import { agentRunner } from './chat/agent-runner.js';
import { expireOrphanTabQuestions, startTabQuestionExpiry } from './chat/tab-questions.js';
import { startStuckTabQuestionSweeper } from './chat/stuck-tab-questions.js';
import { expireOrphanTabActions, startTabGoneActionExpiry } from './chat/tab-gone-actions.js';
import { expireAbandonedSubagentCards } from './chat/pending-redundancy.js';
import { registerChatWs } from './chat/ws.js';
import { registerTabChatWs } from './tab-chat/ws.js';
import { roleRoutes } from './routes/roles.js';
import { userRoutes } from './routes/users.js';
import { orgRoutes } from './routes/orgs.js';
import { orgOnboardingRoutes } from './routes/org-onboarding.js';
import { supportRoutes, type SupportRouteDeps } from './routes/support.js';
import { createGithubWriteClient } from './integrations/github-write.js';
import { createSupportPipeline, TRIAGE_RETRY_AFTER_MS } from './support/pipeline.js';
import { TriageDeferredError } from './support/triage.js';
import { uploadRoutes } from './routes/uploads.js';
import { apiTokenRoutes } from './routes/api-tokens.js';
import { runsV1Routes } from './routes/runs-v1.js';
import { RunService } from './runs/service.js';
import { startRunSweeper } from './runs/sweeper.js';
import { runsWebRoutes } from './routes/runs-web.js';
import { deviceRoutes } from './routes/devices.js';
import { securityEventRoutes } from './routes/security-events.js';
import { adminTroubleshootRoutes } from './routes/admin-troubleshoot.js';
import { featureFlagRoutes, publicFeatureRoutes } from './routes/feature-flags.js';
import { securityEventCutoff } from './auth/audit.js';
import { mcpRoutes } from './mcp/route.js';
import { createMobileServices, registerMobileApi } from './mobile/app.js';
import { TabChatHub } from './tab-chat/hub.js';
import { revokeDevice } from './mobile/revocation.js';
import { purgeMobile } from './mobile/purge.js';
import { purgeRetention } from './retention/purge.js';
import { startApiTokenPurge } from './retention/api-tokens.js';
import { actionForMethod, type Resource } from './auth/permissions.js';
import { startTicketSyncScheduler } from './setup/tickets-sync.js';
import { startCiSyncScheduler } from './ci/scheduler.js';
import { MERGE_TOOL } from './automation/merge.js';
import { applyPolicyCard, POLICY_TOOL } from './memory/rules-service.js';
import { runApprovedTabCard } from './chat/gate-runtime.js';
import { defaultEmbedder } from './chat/embeddings.js';
import { startSummaryTimer } from './automation/summary.js';
import { startAgentUpdateScheduler } from './agent/latest-version.js';
import { followAgentUpdate } from './agent/after-update.js';
import { registerTerminalWs } from './terminal/ws.js';
import { registerAgentWs } from './agent/ws.js';
import { agents } from './agent/registry.js';
import { startAutomation } from './automation/start.js';
import { reopenRunInTab } from './automation/post-run.js';
import { TranscriptionService } from './terminal/transcription.js';
import { createUpgradeRouter } from './ws/router.js';
import { createAccessLogRecorder, registerAccessLog, upgradeClientIp } from './access-log/recorder.js';
import { createLifecycle, drain, RESTART_CLOSE, within } from './ws/drain.js';
import { readyRoutes } from './routes/ready.js';
import { registerSimulatorWs } from './simulator/ws.js';
import { SimulatorSessionManager } from './simulator/session-manager.js';
import { createRealBackend } from './simulator/backend.js';
import { seed } from './seed.js';
import { AccountDeletionService } from './account/deletion.js';
import { accountRoutes } from './routes/account.js';
import { legalRoutes, legalVersionRoutes } from './routes/legal.js';
import { sendDueLegalNotices } from './legal/notices.js';
import { DataExportService } from './account/data-export.js';
import { publicBus } from './public/bus.js';
import { CLOSE } from '@termhub/agent-protocol';

/** How long `preClose` waits on `chat.suspendAll()` before letting the close go on. */
const PRE_CLOSE_SUSPEND_MS = 5_000;

const SERVER_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'apps', 'server', 'package.json'), 'utf8')).version as string;

export interface App {
  fastify: FastifyInstance;
  repos: Repositories;
  auth: AuthContext;
  /** The SIGTERM handover (spec 2026-09-27 §5.2): refuse new sockets, release the chat runs, close agents then clients. */
  drain: () => Promise<void>;
}

export interface BuildAppOptions {
  /** Where the built web bundles are read from (tests); defaults to apps/web/dist and dist-city. */
  frontend?: { webDist?: string; cityDist?: string };
  /**
   * Re-queue every pending attachment on boot (default true). Tests that boot the app against the shared CI
   * database turn it off: the worker would fail the pending rows other test files are still working on.
   */
  requeuePendingOnBoot?: boolean;
}

export async function buildApp(opts: BuildAppOptions = {}): Promise<App> {
  const fastify = Fastify({
    logger: {
      level: config.isProd ? 'info' : 'debug',
      transport: config.isProd ? undefined : { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } },
      // Nunca logar cookies/authorization.
      redact: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["cf-access-jwt-assertion"]', 'req.headers.dpop'],
    },
    // Only known proxies may set X-Forwarded-*: TRUST_PROXY, default loopback + private networks (TER-579).
    trustProxy: config.trustProxy,
    bodyLimit: 1024 * 1024,
  });

  const prisma = getPrisma();
  await prisma.$connect();
  const repos = createRepositories(prisma);
  // Access records kept 6 months (Marco Civil art. 15, TER-744): every API response and WebSocket upgrade,
  // metadata only, in a table that outlives the blue/green containers.
  const accessLog = createAccessLogRecorder({ repo: repos.accessLogs, log: fastify.log.child({ mod: 'access-log' }) });
  registerAccessLog(fastify, accessLog);
  // Before anything maps a machine or a project (the seed does): every public id is an HMAC with
  // this key, and publicId() refuses to answer without it.
  setPublicIdKey(await loadPublicIdKey(repos));
  await seed(repos, (m) => fastify.log.info(m));

  const mailer = createMailer({ info: (m) => fastify.log.info(m), error: (m) => fastify.log.error(m) });
  const access = createAccessAllowlist(config.cloudflareAccess);
  const shortLinks = new ShortLinkService({
    users: repos.users,
    http: config.typeToAccess ? createTypeToAccessClient({ apiKey: config.typeToAccess.apiKey }) : null,
    cityBaseUrl: config.publicCityUrl,
    log: fastify.log.child({ mod: 'short-link' }),
  });
  if (config.cloudflareAccess) fastify.log.info({ domain: config.cloudflareAccess.appDomain, policy: config.cloudflareAccess.policyName }, 'cloudflare access allowlist sync enabled');
  const authService = new AuthService(repos, mailer);
  const auth: AuthContext = { service: authService, repos };

  await fastify.register(fastifyCookie);

  // JSON tolerante a body vazio (POST sem corpo vira {}).
  fastify.removeContentTypeParser('application/json');
  fastify.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = typeof body === 'string' ? body : body.toString();
    if (!text.trim()) return done(null, {});
    try {
      done(null, JSON.parse(text));
    } catch (err) {
      done(Object.assign(err as Error, { statusCode: 400 }), undefined);
    }
  });

  // Security headers: nosniff, no framing, referrer, HSTS on https, CSP on HTML (TER-579).
  registerSecurityHeaders(fastify, { publicUrl: config.publicUrl });

  applyErrorHandler(fastify);

  const simTunnelLog = fastify.log.child({ mod: 'sim-tunnel' });
  const simulators = new SimulatorSessionManager(
    createRealBackend((msg, meta) => simTunnelLog.info(meta ?? {}, msg)),
    { log: (msg, meta) => fastify.log.info(meta ?? {}, msg) },
  );
  const transcriptions = new TranscriptionService({ log: (meta, msg) => fastify.log.info(meta, msg) });
  if (config.transcription) fastify.log.info({ url: config.transcription.url, language: config.transcription.language }, 'voice transcription enabled');

  // --- WebSockets (terminais e simulador) — criados antes do bloco /api para que as rotas HTTP
  // recebam `simulators` e `simWs.closeTab`. `fastify.server` já existe neste ponto.
  // `lifecycle` flips to draining on SIGTERM: new upgrades get 503 and /api/ready answers 503 (spec 2026-09-27 §5).
  const lifecycle = createLifecycle();
  const upgrades = createUpgradeRouter(fastify.server, {
    auth,
    lifecycle,
    onAccess: (a) => accessLog.record({ at: new Date(), ip: upgradeClientIp(a.req), user_id: a.userId, kind: 'ws', method: 'GET', route: a.path, status: a.status }),
  });
  const simWs = registerSimulatorWs(upgrades, { repos, manager: simulators, log: fastify.log });
  // The tab chat (spec 2026-10-01; the web's since TER-1003): one follower per watched tab, poked by the
  // hooks route below.
  const tabChat = new TabChatHub({ repos, log: fastify.log });
  // Every WebSocket server whose clients the drain closes with 1012 (the mobile chat's joins below).
  const sockets: WebSocketServer[] = [
    registerTerminalWs(upgrades, { repos, log: fastify.log }),
    registerAgentWs(upgrades, { repos, log: fastify.log, probeInfo: { hooks_url: config.hooksUrl, mcp_url: config.mcpUrl } }),
    simWs.wss,
    registerMonitorWs(upgrades, { log: fastify.log }),
    registerChatWs(upgrades, { log: fastify.log }),
    registerTabChatWs(upgrades, { repos, hub: tabChat, log: fastify.log }),
    registerPublicWs(upgrades, { repos, log: fastify.log }),
  ];

  // The conversation runs on a machine of the user's own, on their own Claude account (spec §3):
  // `resolveHost` picks the pair per send, and `agentRunner` drives that machine's agent. No
  // config dir is configured here anymore — it is the chosen `ai_account`'s, or the machine's own
  // default — and the operator's container is no longer in this path at all. Shared by /api/chat
  // and the mobile API.
  const chat = new ChatService({ repos, agents, runnerFor: (machineId) => agentRunner(machineId) });
  // Wakes the project's concierge for an unattended `choice` card (spec 2026-09-26 concierge memory
  // §7): built here, next to `chat`, since it needs a live `ChatService` to inject the wake turn into —
  // the hooks route (ingest path) has no `ChatService` of its own to build one from.
  const waker = createWaker({ repos, chat, maxPerHour: config.autoWakeMaxPerHour, automationMaxPerHour: config.automationWakeMaxPerHour, log: fastify.log });
  // Attachments (spec 2026-09-26 §5): the files on the chat-files volume, and the in-process queue
  // that reads them. A finished job tells every open screen through the bus, metadata only.
  const attachmentStore = diskStore(config.chatFiles.dir);
  // TER-1248: support-portal files, keyed by organization. The dot keeps them out of the chat store's per-user listing.
  const supportStore = diskStore(path.join(config.chatFiles.dir, '.support'));
  // TER-1249: each ticket's triage, on the project owner's AI accounts through the runs service (created further
  // down, read when a ticket arrives). A draining colour leaves the ticket to the other one's retry sweep.
  let triageRuns: RunService | null = null;
  const supportPipeline = createSupportPipeline({
    repos,
    log: fastify.log,
    classify: async ({ ownerId, projectId, prompt }) => {
      if (lifecycle.draining || !triageRuns) throw new TriageDeferredError();
      const owner = await repos.users.findById(ownerId);
      if (!owner) return null;
      try {
        const run = await triageRuns.runAsSystem(owner, { projectId, prompt, capabilities: ['read'], model_class: 'fast', timeout_s: 180 });
        if (lifecycle.draining && run.status !== 'succeeded') throw new TriageDeferredError();
        return run.status === 'succeeded' ? run.result : null;
      } catch (err) {
        if (err instanceof TriageDeferredError) throw err;
        return null; // no account or machine for it: the rules decide
      }
    },
  });
  const publishAttachment = (row: AttachmentRow) => chatBus.publish({ type: 'attachment_status', user_id: row.user_id, conversation_id: row.conversation_id, attachment: toPublicAttachment(row) });
  const extraction = createExtractionQueue({
    repo: repos.chatAttachments,
    store: attachmentStore,
    extract,
    whisper: {
      whisperUrl: config.transcription?.url ?? null,
      language: config.transcription?.language ?? null,
      whisperSecret: config.transcription?.secret ?? null,
    },
    // TER-1085: a held audio message runs now, and a run told "still transcribing" gets the text.
    onDone: (row) => {
      publishAttachment(row);
      chat.transcriptSettled(row);
    },
    log: fastify.log,
  });
  const attachments: ChatAttachmentDeps = { service: chat, store: attachmentStore, queue: extraction, quotaBytes: config.chatFiles.quotaBytes, onRetry: (row) => publishAttachment(row) };
  // Account deletion (TER-720, TER-728): the 30-day window, the cascade and the public page's links.
  const deletion = new AccountDeletionService({
    repos,
    mailer,
    access,
    removeAttachment: (userId, id) => attachmentStore.remove(userId, id),
    disconnectMachine: (machineId) => agents.disconnect(machineId, CLOSE.UNAUTHORIZED, 'deleted'),
    ownerGone: (userId, machineIds) => {
      for (const machine_id of machineIds) publicBus.publishRobotsGone({ machine_id });
      publicBus.publishOwnerGone({ owner_id: userId });
    },
    appUrl: config.publicUrl,
    pageUrl: config.accountDeletionUrl,
    backupRetentionDays: config.backupRetentionDays,
    log: fastify.log.child({ mod: 'account-deletion' }),
  });
  // "Exportar meus dados" (TER-741): archives on the chat-files volume, so both colors see them.
  const dataExports = new DataExportService({
    repos,
    mailer,
    dir: path.join(config.chatFiles.dir, '.exports'),
    readAttachment: (userId, id) => attachmentStore.read(userId, id),
    appUrl: config.publicUrl,
    log: fastify.log.child({ mod: 'data-export' }),
  });
  // The support portal's dependencies, shared by the web (`/api/support`) and the app (`/api/m/v1/support`, TER-1281).
  const supportDeps: SupportRouteDeps = {
    store: supportStore,
    quotaBytes: config.supportFiles.quotaBytes,
    publicUrl: config.publicUrl,
    hooks: supportPipeline.hooks,
    // TER-1250: a refusal closes the ticket's PR; an approval runs the merge pass at once (`automation` starts further down, before any request)
    decisions: { gh: createGithubWriteClient(), mergeNow: (projectId) => automation.merge(projectId) },
  };
  const mobileDeps = { repos, agents, chat, transcriptions, mailer, log: fastify.log, upgrades, attachments, tabChat, deletion, support: supportDeps };
  const mobile = config.mobile ? createMobileServices(mobileDeps) : null;

  // --- API (tudo autenticado, exceto rotas marcadas como public) ---
  await fastify.register(
    async (api) => {
      api.addHook('preHandler', buildAuthHook(auth));

      /**
       * Registers a route plugin under a permission resource: every route gets
       * config.resource = <resource> and, unless the route sets its own, an action
       * derived from the HTTP method (GET read, POST create, PATCH/PUT update, DELETE delete).
       * The auth hook then checks the user's role grants. Public routes are untouched.
       */
      const guarded = (resource: Resource, plugin: (a: FastifyInstance) => Promise<void>, prefix: string) =>
        api.register(async (a) => {
          a.addHook('onRoute', (route) => {
            const cfg = (route.config ?? {}) as { public?: boolean; resource?: string; action?: string };
            if (cfg.public) return;
            route.config = { ...cfg, resource: cfg.resource ?? resource, action: cfg.action ?? actionForMethod(String(route.method)) };
          });
          await plugin(a);
        }, { prefix });

      await api.register((a) => authRoutes(a, auth, { onNicknameClaimed: (u) => shortLinks.onNicknameClaimed(u) }), { prefix: '/auth' });
      await api.register((a) => cityLinkRoutes(a, { shortLinks }), { prefix: '/auth' });
      // The person's own account: any signed-in person may delete it, no role grant needed.
      await api.register((a) => accountRoutes(a, { auth: authService, deletion, exports: dataExports, repos }), { prefix: '/account' });
      // Organizations (TER-1247, behind `organizations`): the gate is the membership, so any signed-in person reaches
      // the plugin; creating one and moving a project in or out declare their own resource (routes/orgs.ts).
      await api.register((a) => orgRoutes(a, repos, { mailer, access }), { prefix: '/orgs' });
      // TER-1269: the guided onboarding, a plugin of its own under the same prefix and gate
      await api.register((a) => orgOnboardingRoutes(a, repos, { mailer, access }), { prefix: '/orgs' });
      // The support portal (TER-1248, behind `organizations`): gated by membership like /orgs, so a collaborator with no grant reaches it.
      await api.register((a) => supportRoutes(a, repos, supportDeps), { prefix: '/support' });
      // Acceptance of the Terms and the Privacy Policy (TER-742): any signed-in person; the versions are the `legal` resource's.
      await api.register((a) => legalRoutes(a, repos), { prefix: '/legal' });
      await guarded('legal', (a) => legalVersionRoutes(a, repos), '/legal/versions');
      await guarded('machines', (a) => machineRoutes(a, repos), '/machines');
      await guarded('projects', (a) => projectRoutes(a, repos, { simulators }), '/projects');
      await guarded('projects', (a) => projectGroupRoutes(a, repos), '/project-groups');
      await guarded('tasks', (a) => projectTaskRoutes(a, repos), '/projects');
      await guarded('notes', (a) => noteRoutes(a, repos), '/projects');
      await guarded('tasks', (a) => taskRoutes(a, repos), '/tasks');
      await guarded('tasks', (a) => projectColumnRoutes(a, repos), '/projects');
      await guarded('tasks', (a) => projectAutomationRoutes(a, repos), '/projects');
      await guarded('projects', (a) => projectAutomationEventRoutes(a, repos), '/projects');
      await guarded('projects', (a) => automationPauseRoutes(a, repos), '/automation');
      await guarded('tasks', (a) => columnRoutes(a, repos), '/columns');
      await guarded('projects', (a) => dashboardRoutes(a, repos), '/dashboard');
      await guarded('tasks', (a) => progressRoutes(a, repos), '/progress');
      // TER-1344: the project's Pipeline tab (flag `pipeline_monitor`)
      await guarded('projects', (a) => pipelineRoutes(a, repos), '/projects');
      await guarded('projects', (a) => officeRoutes(a, repos, { simulators, agents }), '/office');
      await guarded('integrations', (a) => integrationRoutes(a, repos), '/integrations');
      await guarded('integrations', (a) => whatsappRoutes(a, repos), '/whatsapp');
      await guarded('projects', (a) => setupRoutes(a, repos), '/projects');
      await guarded('projects', (a) => projectAiRoutes(a, repos), '/projects');
      await guarded('tickets', (a) => projectTicketRoutes(a, repos), '/projects');
      await guarded('tickets', (a) => taskTicketRoutes(a, repos), '/tasks');
      await guarded('terminals', (a) => tabRoutes(a, repos, { simulators, closeSimulatorTab: (id) => simWs.closeTab(id) }), '/tabs');
      // A text file an agent wrote, read on its machine when the person opens its path (spec 2026-10-04).
      // A Claude Code tab read as a conversation in the web (TER-1003): the phone's routes, typed as `web`.
      await guarded('terminals', (a) => mobileTabRoutes(a, repos, { hub: tabChat, surface: 'web' }), '/tab-chat');
      await guarded('terminals', (a) => filePreviewRoutes(a, repos), '/file-preview');
      await guarded('terminals', (a) => fileRecentRoutes(a, repos), '/file-recent');
      await guarded('terminals', (a) => transcriptionRoutes(a, { transcriptions }), '/transcriptions');
      await guarded('terminals', (a) => monitorRoutes(a, repos), '/monitor');
      await guarded('terminals', (a) => hooksRoutes(a, repos, {
          waker,
          onTabEvent: (tabId) => tabChat.poke(tabId),
          // TER-1112: a guard block in a tab whose run ended wakes the chat; a request typed there reopens a run
          postRunWaker: waker,
          reopenRun: (tab) => reopenRunInTab({ repos, instance: automation.instance, lifecycle, log: fastify.log }, tab),
        }), '/hooks');
      await guarded('ai_accounts', (a) => aiAccountRoutes(a, repos), '/ai-accounts');
      // "Refazer login" of an account (TER-1047); the app registers the same plugin.
      await guarded('ai_accounts', (a) => aiLoginRoutes(a, repos), '/ai-accounts');
      await guarded('waitlist', (a) => waitlistRoutes(a, repos), '/waitlist');
      // The landing's /enterprise contact form (TER-1268): public POST, the stored messages under the same grant as the waitlist.
      await guarded('waitlist', (a) => contactRoutes(a, repos, { mailer, to: config.email.contactTo }), '/contact');
      await guarded('roles', (a) => roleRoutes(a, repos), '/roles');
      await guarded('users', (a) => userRoutes(a, repos, { mailer, access, deletion, revoke: mobile ? (id, input) => revokeDevice({ repos, sockets: mobile.sockets, mailer, log: fastify.log }, id, input) : null }), '/users');
      await guarded('uploads', (a) => uploadRoutes(a, repos), '/uploads');
      await guarded('api_tokens', (a) => apiTokenRoutes(a, repos, { mcpUrl: config.mcpUrl }), '/api-tokens');
      await guarded('feature_flags', (a) => featureFlagRoutes(a, repos), '/feature-flags');
      // "Runs da API" in Progresso (TER-1176): the session user's own runs, 404 while runs_api is off.
      await guarded('runs', (a) => runsWebRoutes(a, repos), '/runs');
      await guarded('security_events', (a) => securityEventRoutes(a, repos, { retentionDays: config.securityEventRetentionDays }), '/security-events');
      // Support troubleshooting of one user (TER-1092): admins only, checked by the plugin itself, never a grant.
      await api.register((a) => adminTroubleshootRoutes(a, repos), { prefix: '/admin/troubleshoot' });
      await guarded('chat', (a) => chatRoutes(a, repos, { service: chat }), '/chat');
      await guarded('chat', (a) => chatAttachmentRoutes(a, repos, attachments), '/chat/attachments');
      if (mobile) {
        await guarded(
          'devices',
          (a) => deviceRoutes(a, repos, { enrolment: mobile.enrolment, revoke: (id, input) => revokeDevice({ repos, sockets: mobile.sockets, mailer }, id, input), push: mobile.push }),
          '/devices',
        );
      }
      await api.register((a) => publicCityRoutes(a, repos), { prefix: '/public' });
      await api.register((a) => publicFeatureRoutes(a, repos), { prefix: '/public' });
      api.get('/health', { config: { public: true } }, async () => ({ ok: true }));
      await api.register((a) => readyRoutes(a, { ping: () => repos.ping(), lifecycle }));
      api.setNotFoundHandler((request, reply) => sendError(request, reply, 404, 'Rota não encontrada', 'NOT_FOUND'));
    },
    { prefix: '/api' },
  );

  // --- MCP endpoint for the global terminal (public route: a personal API token authenticates each call) ---
  await fastify.register((a) => mcpRoutes(a, { repos, version: SERVER_VERSION, attachments: attachmentStore, chatFiles: { queue: extraction, quotaBytes: config.chatFiles.quotaBytes }, postRunWaker: waker }));

  // --- Personal runs API (/api/v1, TER-1176): outside /api, so no cookie, CSRF or view-as; a `runs` token only ---
  // Runs live in this process; the sweeper prunes events and old worktrees and ends orphans (a crash).
  const runService = new RunService({ repos, agents, log: fastify.log });
  triageRuns = runService;
  const stopRunSweeper = startRunSweeper({ repos, log: fastify.log, holds: (id) => runService.holds(id), active: () => !lifecycle.draining });
  await fastify.register((a) => runsV1Routes(a, repos, { service: runService }), { prefix: '/api/v1' });

  // --- Mobile app API (/api/m/v1): outside /api, so only its device-token + DPoP hook runs on it ---
  if (config.mobile && mobile) sockets.push(...(await registerMobileApi(fastify, mobile, mobileDeps)));

  // --- Frontend buildado (produção) ---
  const dirs = { ...defaultFrontendDirs(ROOT_DIR), ...opts.frontend };
  if (!(await registerFrontend(fastify, { repos, ...dirs, publicCityUrl: config.publicCityUrl }))) {
    fastify.log.warn('apps/web/dist e apps/web/dist-city não encontrados — rodando só a API (use "npm run build" e "npm run build:city -w @termhub/web" para servir os bundles)');
  }

  // Whatever was still pending when the previous process died goes back in line (spec §5.4).
  if (opts.requeuePendingOnBoot !== false) void requeuePending(extraction, repos.chatAttachments).catch((err) => fastify.log.warn({ err: failureLabel(err) }, 'attachments: could not re-queue pending rows'));

  // Limpeza periódica de sessões expiradas e de perguntas do chat que ninguém respondeu
  const purge = setInterval(() => {
    void authService.purgeExpired().catch(() => {});
    void purgeExpiredActions(repos).catch(() => {});
    // Attachments nobody sent within a day, and files on the volume that lost their row (spec 2026-09-26 §5.1)
    void sweepAttachments({ repo: repos.chatAttachments, store: attachmentStore, log: fastify.log }).catch(() => {});
    // The same for support-portal uploads (TER-1248), the organization standing where the user is in the chat's.
    void sweepAttachments({ repo: supportSweepRepo(repos.supportTickets), store: supportStore, log: fastify.log }).catch(() => {});
    // Rows a deploy left pending on the retired colour, or whisper deferred: back in line after 15 min (the queue caps the attempts)
    void requeuePending(extraction, repos.chatAttachments, new Date(Date.now() - REQUEUE_MIN_AGE_MS)).catch(() => {});
    // Mobile: stale enrolment requests expire, then device sessions, requests, trail and push history age out
    if (mobile) void purgeMobile(repos, mobile.enrolment).catch(() => {});
    // Cards whose tab vanished without a lifecycle event (the other color removed it, a crash): spec 2026-09-26 §4.7.
    void expireOrphanTabQuestions(repos, fastify.log);
    // Pending chat cards whose tab vanished the same way (TER-986).
    void expireOrphanTabActions(repos, fastify.log);
    void expireAbandonedSubagentCards(repos, fastify.log);
    // Accounts whose 30-day deletion window is over go for good (TER-720); both colors may run it, the row lock picks one.
    void deletion.runDue().catch((err: unknown) => fastify.log.warn({ err: failureLabel(err) }, 'account deletion: job failed'));
    // Data exports: build what waits (or a deploy cut short), drop archives past their 7 days (TER-741).
    void dataExports.runDue().catch((err: unknown) => fastify.log.warn({ err: failureLabel(err) }, 'data export: job failed'));
    // Automation events are kept 30 days (agentic board).
    void repos.automationEvents.purgeBefore(new Date(Date.now() - AUTOMATION_EVENT_RETENTION_MS)).catch(() => {});
    // The 30-day notice of a new version of the Terms or the Privacy Policy (TER-742); the claim picks one colour, a draining one sends nothing.
    void sendDueLegalNotices({ repos, mailer, log: fastify.log, active: () => !lifecycle.draining }).catch((err: unknown) => fastify.log.warn({ err: failureLabel(err) }, 'legal notice: job failed'));
    // The admin "view as" trail is kept a year after each period ends (TER-746).
    void repos.viewAsAudit.purgeBefore(new Date(Date.now() - VIEW_AS_AUDIT_RETENTION_MS)).catch(() => {});
    // Privacy Policy section 8 (TER-743): tab state history after 90 days, the waitlist after 12 months.
    void purgeRetention(repos).catch(() => {});
    // Access records past their 6 months (TER-744): the hourly tick is the rotation.
    void repos.accessLogs.purgeBefore(new Date(Date.now() - ACCESS_LOG_RETENTION_MS)).catch((err: unknown) => fastify.log.warn({ err: failureLabel(err) }, 'access log: purge failed'));
    // The security trail keeps SECURITY_EVENT_RETENTION_DAYS (TER-577); the purge is the only way a row leaves it.
    void repos.securityEvents.purgeBefore(securityEventCutoff(config.securityEventRetentionDays)).catch(() => {});
  }, 60 * 60 * 1000);
  const stopSync = startTicketSyncScheduler(repos, fastify.log);
  // TER-1056: after an auto-update, refresh the hooks once the agent is back on the new version
  const stopAgentUpdates = startAgentUpdateScheduler(repos, fastify.log, (m, target) => void followAgentUpdate(repos, m, target, fastify.log));
  const stopTabQuestionExpiry = startTabQuestionExpiry(repos, fastify.log);
  const stopTabGoneActionExpiry = startTabGoneActionExpiry(repos, fastify.log);
  // Claude tabs the hooks left working with nothing since: their screen says what they wait for (TER-615),
  // and one left waiting on background work that never reports ends after a timeout (TER-1053).
  const stopStaleWorking = startStaleWorkingSweeper(repos, fastify.log, config.monitorBackgroundTimeoutMs);
  // Question cards no tab can answer any more — its session died or its agent exited with no hook (TER-1140)
  const stopStuckTabQuestions = startStuckTabQuestionSweeper(repos, fastify.log);
  // TER-1138: agent tabs at rest for long are closed on the machines that opted in (Máquinas → Fechar abas paradas)
  const stopIdleTabs = startIdleTabsSweeper(repos, fastify.log);
  // TER-1171: the agent tab GC, per owner behind the tab_gc flag (dry run until tab_gc_live)
  const stopTabGc = startTabGc(repos, fastify.log);
  // TER-1230: finished worktrees, right after their card goes to done and once a day, per owner behind the
  // worktree_gc flag (test mode until worktree_gc_live)
  const stopWorktreeGc = startWorktreeGc(repos, fastify.log, () => !lifecycle.draining);
  // TER-1071: the repositories in each project's folder, on agent connect and every 10 min (spec 2026-10-07 multi-repo R3)
  const stopRepoDiscovery = startRepoDiscovery(repos, fastify.log, () => !lifecycle.draining);
  // TER-1191: revoked or expired system tokens after 30 days, a person's own revoked after 90, once a day
  const stopApiTokenPurge = startApiTokenPurge(repos, fastify.log);
  void expireOrphanTabQuestions(repos, fastify.log);
  void expireOrphanTabActions(repos, fastify.log);
  void expireAbandonedSubagentCards(repos, fastify.log);
  const stopDecisionSweeper = startDecisionSweeper(repos, fastify.log);
  const stopMemorySweeper = startMemorySweeper(repos, fastify.log);
  // TER-1137: memory writes over their hourly quota, written once their window has room
  const stopMemoryQueue = startMemoryQueueFlusher(repos, fastify.log);
  const stopAiMemoryRules = startAiMemoryRulesSweeper(repos, fastify.log);
  // Live concierge runs survive a restart or a deploy (spec 2026-09-26 panel §3): this instance proves
  // its own are alive, picks up those another instance released or left stale (once shortly after
  // boot, then on a timer), and releases its own on a graceful shutdown. Each call logs its own
  // failures by label; the `catch` only keeps them from becoming unhandled rejections.
  // TER-1249: tickets a restart left untriaged; a draining colour leaves them to the other one.
  const triageSweep = setInterval(() => {
    if (!lifecycle.draining) void supportPipeline.sweep().catch(() => {});
  }, TRIAGE_RETRY_AFTER_MS);
  const liveBeat = setInterval(() => void chat.heartbeat().catch(() => {}), HEARTBEAT_MS);
  const resumeTimer = setInterval(() => void chat.resumeSweep().catch(() => {}), SWEEP_MS);
  const firstSweep = setTimeout(() => void chat.resumeSweep().catch(() => {}), 5_000);
  liveBeat.unref();
  resumeTimer.unref();
  firstSweep.unref();
  // Agents reconnecting here (a deploy moved them from the other colour) may be the hosts of released
  // runs: sweep soon after they arrive instead of waiting for the timer. Trailing edge, one per burst.
  let onlineSweep: ReturnType<typeof setTimeout> | undefined;
  const onAgentOnline = () => {
    if (onlineSweep) return;
    onlineSweep = setTimeout(() => {
      onlineSweep = undefined;
      void chat.resumeSweep().catch(() => {});
    }, 1000);
    onlineSweep.unref();
  };
  agents.on('online', onAgentOnline);
  // Usually a no-op: the SIGTERM drain already suspended (suspendAll runs once); this covers a close without it.
  // Bounded: a hung (memoized) suspend must not keep fastify.close — and the database — from closing.
  fastify.addHook('preClose', async () => {
    await within(chat.suspendAll().catch((err: unknown) => fastify.log.warn({ err: err instanceof Error ? err.message : String(err) }, 'preClose: suspend failed')), PRE_CLOSE_SUSPEND_MS, () => fastify.log.warn({}, 'preClose: suspend budget exceeded'));
  });
  // TER-1099: the concierge's watches ("me avise quando…"). Both colours sweep; the fire and the delivery are
  // claimed in the database, and a draining colour does neither. Tab and agent changes are checked at once.
  const watches = startWatchEngine({
    repos,
    chat,
    probe: createWatchProbe({ repos, agents }),
    log: fastify.log,
    active: () => !lifecycle.draining,
    buses: {
      onTab: (listener) => {
        const offState = monitorBus.subscribe((change) => listener(change.tab.id));
        const offLifecycle = monitorBus.subscribeLifecycle((event) => {
          if (event.kind === 'removed') listener(event.tab_id);
        });
        return () => {
          offState();
          offLifecycle();
        };
      },
      onMachine: (listener) => {
        agents.on('online', listener);
        agents.on('offline', listener);
        return () => {
          agents.off('online', listener);
          agents.off('offline', listener);
        };
      },
    },
  });
  // TER-1117: a tab stuck on the folder trust dialog wakes its project's chat without a watch of the concierge's.
  const stopTrustWake = startTrustWake(repos, fastify.log, (tabId) => watches.engine.nudge('tab', tabId));
  // TER-1101: the concierge's notices outside the chat (`notify`). A notice leaves once its answer ends, by the
  // person's rules; both colours run it, the claim in the database picks one, and a draining colour sends none.
  const notices = startNoticeDispatcher({
    repos,
    log: fastify.log,
    active: () => !lifecycle.draining,
    send: async (n) => {
      chatBus.publish({ type: 'concierge_notice', user_id: n.userId, conversation_id: n.conversationId, project_id: n.projectId, message_id: n.messageId, level: n.level, headline: n.headline, count: n.count });
      // TER-1201: the same notice on the person's WhatsApp, when they set it up (never blocks the push).
      void whatsappNotice({ repos, log: fastify.log }, n);
      if (mobile) await mobile.push.conciergeNotice(n);
    },
    onAnswerDone: (listener) =>
      chatBus.subscribe((e) => {
        if (e.type === 'run_finished') listener(e.user_id, e.conversation_id, e.message_id);
      }),
  });
  // TER-1306: a support ticket that enters "Aguardando aprovação" pushes its organization's admins and approvers, by
  // their notification rules; both colours sweep, the claims pick one, and a draining colour sends none.
  const stopApprovalPushes = mobile ? startApprovalPushes({ repos, log: fastify.log, active: () => !lifecycle.draining, send: (p) => mobile.push.supportApproval(p) }) : () => {};
  // TER-1121: the project health watcher notices stalled work (a green PR left unmerged, a red base, a stuck tab…)
  // and tells the person (a needs_you notice) and the project's chat once per episode; the claims pick one colour.
  const stopHealth = startHealthWatcher({ repos, chat, log: fastify.log, active: () => !lifecycle.draining });
  // Sends due automatic answers (spec 2026-09-26 concierge memory §6); both colors run it, the claim picks one.
  // The woken chat's answer in an automatic tab meets the run's caps and cycle detector (TER-974).
  const stopAutoAnswerSweeper = startAutoAnswerSweeper(repos, fastify.log, undefined, wokenAnswerGuard({ repos, log: fastify.log }));
  // Agentic board (spec §8): the dispatcher starts agents on eligible cards of projects with automation on,
  // the follower drives the tabs of this instance's runs (resumes, restarts, the PR fallback). Both colours
  // run it; the claim row picks one per card. It reads the same `lifecycle` the SIGTERM drain flips, so a
  // draining colour claims, types and takes over nothing.
  const automation = startAutomation({ repos, lifecycle, log: fastify.log, follower: { wakeStopped: (i) => waker.wakeForStoppedTab(i) }, dispatcher: { wakeRepoUnknown: (i) => waker.wakeForRepoUnknown(i) }, merge: { wakeBaseRed: (i) => waker.wakeForBaseRed(i), wakeHeld: (i) => waker.wakeForHeldPr(i) } });
  // The CI panel's poll, then the merge executor for projects with automation on (spec §10.1); approving a
  // merge card in the chat merges that PR once (F-19).
  const stopCiSync = startCiSyncScheduler(repos, fastify.log, undefined, { merge: (projectId) => automation.merge(projectId) });
  chat.onApproved(MERGE_TOOL, (action) => automation.mergeApproved(action.id));
  // A policy proposal of "Regras vigentes" (TER-1010) changes the Setup only through these cards; the hook
  // leaves the concierge's own `set_automation_policy` cards alone (they have no `memory_rule:` key).
  chat.onApproved(POLICY_TOOL, (action) => applyPolicyCard(repos, action, { embedder: defaultEmbedder(), log: fastify.log, threshold: config.rulesSimilarityThreshold }));
  // TER-1231: a send_whatsapp an agent tab asked is sent by the server once the person approves its card;
  // the concierge's own send_whatsapp cards (no `tab:` key) are left to the concierge.
  chat.onApproved('send_whatsapp', (action) => runApprovedTabCard(repos, action));
  // The daily summary of the automatic work (spec D26): both colours tick, the claim row sends it once; a draining colour sends nothing.
  const stopSummaries = startSummaryTimer({ repos, lifecycle, log: fastify.log, push: mobile ? (...a) => mobile.push.automationSummary(...a) : undefined });
  // AI CLI logins (TER-1047): every 10 min the accounts of online agent machines are checked, and an expired
  // login pushes once to the machine's owner. Also stops the login flows' expiry sweep. A login about to
  // expire (TER-1079, read off a starting session's screen) warns once too, ahead of it.
  const stopAiLoginChecks = startAiLoginChecks({
    repos,
    log: fastify.log,
    push: mobile ? (...a) => mobile.push.aiLoginRequired(...a) : undefined,
    pushExpiring: mobile ? (...a) => mobile.push.aiLoginExpiring(...a) : undefined,
  });
  fastify.addHook('onClose', async () => {
    clearInterval(purge);
    clearInterval(triageSweep);
    clearInterval(liveBeat);
    clearInterval(resumeTimer);
    clearTimeout(firstSweep);
    agents.off('online', onAgentOnline);
    clearTimeout(onlineSweep);
    stopSync();
    watches.stop();
    stopTrustWake();
    stopHealth();
    notices.stop();
    stopApprovalPushes();
    stopCiSync();
    stopSummaries();
    stopAiLoginChecks();
    stopRunSweeper();
    stopAgentUpdates();
    stopTabQuestionExpiry();
    stopTabGoneActionExpiry();
    stopStaleWorking();
    stopStuckTabQuestions();
    stopIdleTabs();
    stopApiTokenPurge();
    stopTabGc();
    stopWorktreeGc();
    stopRepoDiscovery();
    stopDecisionSweeper();
    stopMemorySweeper();
    stopMemoryQueue();
    stopAiMemoryRules();
    // Before the database closes: a send in flight finishes (or records its failure) first.
    await stopAutoAnswerSweeper();
    await automation.stop();
    // A close without the SIGTERM drain (tests, a crash path): the runs still end before the database closes.
    await runService.shutdown();
    tabChat.close();
    await simulators.shutdownAll();
    // What is still buffered goes in before the database closes.
    await accessLog.close();
    await closePrisma();
  });

  return {
    fastify,
    repos,
    auth,
    drain: () =>
      drain({
        lifecycle,
        // API runs cannot move to the next color (v1): they end `failed` before the agents are sent away.
        suspend: async () => {
          await Promise.all([chat.suspendAll(), runService.shutdown()]);
        },
        closeAgents: () => agents.closeAll(RESTART_CLOSE, 'service restart'),
        servers: sockets,
        log: fastify.log,
      }),
  };
}
