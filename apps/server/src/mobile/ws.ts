import type { FastifyBaseLogger } from 'fastify';
import { WebSocketServer, WebSocket } from 'ws';
import { MOBILE_API_VERSION } from '@termhub/mobile-api';
import { canAccess } from '../auth/permissions.js';
import { chatBus } from '../chat/bus.js';
import { automationBus } from '../automation/events.js';
import { monitorBus } from '../monitor/bus.js';
import { rejectUpgrade, type createUpgradeRouter } from '../ws/router.js';
import type { MobileSocketRegistry } from './revocation.js';
import { authenticateMobileUpgrade, type MobileUpgradeDeps } from './ws-auth.js';

/** `progress_changed` frames are coalesced per project for this long: a working agent reports often. */
export const PROGRESS_CHANGED_COALESCE_MS = 1_000;

/**
 * Collects the projects whose Progresso changed and flushes each one once per `ms` (TER-1233): a burst of
 * tab states or card writes becomes one `{ type: 'progress_changed', project_id }` per project.
 */
export function progressChangedCoalescer(send: (frame: { type: 'progress_changed'; project_id: string }) => void, ms = PROGRESS_CHANGED_COALESCE_MS) {
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    add(projectId: string) {
      pending.add(projectId);
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        const ids = [...pending];
        pending.clear();
        for (const project_id of ids) send({ type: 'progress_changed', project_id });
      }, ms);
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending.clear();
    },
  };
}

export interface MobileChatWsDeps extends MobileUpgradeDeps {
  sockets: MobileSocketRegistry;
  log: FastifyBaseLogger;
}

/**
 * `/ws/m/chat`: the phone's server → client chat stream. A public upgrade route that authenticates
 * itself like the REST prefix does — `Authorization: Bearer thb_mob_…` plus a DPoP proof over
 * `GET <publicUrl>/ws/m/chat` bound to that token — then pushes `hello`, the user's own chat
 * events, the automation events of their own projects and `progress_changed` when one of them changed. Registered in the device's socket registry so a revoke closes it with 4401.
 * Never log a token or a proof.
 */
export function registerMobileChatWs(router: ReturnType<typeof createUpgradeRouter>, deps: MobileChatWsDeps): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const log = deps.log.child({ mod: 'mobile-chat-ws' });

  router.addPublic(/^\/ws\/m\/chat\/?$/, async ({ req, socket, head, url }) => {
    const who = await authenticateMobileUpgrade(deps, { req, socket, url });
    if (!who) return;
    const { user, deviceId } = who;
    if (!(await canAccess(deps.repos, user, 'chat', 'read'))) return rejectUpgrade(socket, 403, 'Forbidden');
    // Automation events (agentic board) name projects and cards: only for someone who may read projects.
    const seesAutomation = await canAccess(deps.repos, user, 'projects', 'read');

    wss.handleUpgrade(req, socket, head, async (ws) => {
      // Closed after the upgrade so the app reads a close code, not an opaque HTTP failure.
      if (url.searchParams.get('v') !== String(MOBILE_API_VERSION)) return ws.close(4400, 'protocol');
      wss.emit('connection', ws, req);
      const w = ws as WebSocket & { isAlive?: boolean };
      w.isAlive = true;
      ws.on('pong', () => (w.isAlive = true));

      // Register first, then re-check the device: a revoke that lands after `add` is closed by
      // `closeDevice`, one that landed during the awaits above is caught by the re-check below.
      const release = deps.sockets.add(deviceId, ws, user.id);
      let closed = false;
      let unsubscribe = () => {};
      const done = () => {
        closed = true;
        unsubscribe();
        release();
      };
      ws.on('close', (code: number) => {
        done();
        log.info({ userId: user.id, deviceId, code }, 'mobile chat disconnected');
      });
      ws.on('error', done);

      let active: unknown;
      try {
        active = await deps.repos.devices.findActiveById(deviceId);
      } catch (err) {
        log.warn({ err: err instanceof Error ? err.name : typeof err, deviceId }, 'mobile chat device re-check failed');
        return ws.close(1011, 'server error');
      }
      if (closed) return;
      if (!active) return ws.close(4401, 'device revoked');

      ws.send(JSON.stringify({ type: 'hello', protocol: MOBILE_API_VERSION, server_time: new Date().toISOString() }));
      const offChat = chatBus.subscribe((event) => {
        if (event.user_id !== user.id) return;
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(event));
      });
      // `{ type: 'automation', event }`: pauses, runs and PRs of the user's own projects (an older app drops it).
      const offAutomation = seesAutomation
        ? automationBus.subscribe(({ owner_id, ...event }) => {
            if (owner_id !== user.id) return;
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'automation', event }));
          })
        : () => {};
      // `{ type: 'progress_changed', project_id }` (TER-1233): a card, a column or an agent of one of the user's
      // projects changed, so the Progresso tab re-reads. Only the project id travels; an older app drops it.
      const progress = progressChangedCoalescer((frame) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
      });
      const mine = (owner: string | null, projectId: string) => {
        if (owner === user.id) progress.add(projectId);
      };
      const offProgress = seesAutomation
        ? [
            monitorBus.subscribeBoard((c) => mine(c.owner_id, c.project_id)),
            monitorBus.subscribeLifecycle((e) => mine(e.owner_id, e.project_id)),
            monitorBus.subscribe((c) => mine(c.owner_id, c.project_id)),
          ]
        : [];
      // `{ type: 'projects_changed' }` (TER-1317): the user's Favoritos or groups changed (the chat, the web, another
      // phone), so the project list re-reads. Groups belong to the user: no permission beyond the chat's. An older app drops it.
      const offGroups = monitorBus.subscribeGroups((c) => {
        if (c.user_id === user.id && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'projects_changed' }));
      });
      unsubscribe = () => {
        offGroups();
        offChat();
        offAutomation();
        offProgress.forEach((off) => off());
        progress.stop();
      };
      log.info({ userId: user.id, deviceId }, 'mobile chat connected');
    });
  });

  const interval = setInterval(() => {
    for (const ws of wss.clients) {
      const w = ws as WebSocket & { isAlive?: boolean };
      if (w.isAlive === false) {
        w.terminate();
        continue;
      }
      w.isAlive = false;
      w.ping();
    }
  }, 30_000);
  interval.unref();
  wss.on('close', () => clearInterval(interval));
  return wss;
}
