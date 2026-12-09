// The approvers' dashboard of one organization in the app (TER-1294, web TER-1250): every ticket with its triage,
// PR and CI, the filters, and the two decisions. Approving merges the PR within the project's autonomy level, so it
// asks for the PIN (an irreversible approval, like every one in the app); refusing does not. A factory over
// injected services, like the portal's store: the screen builds one per organization.
import { create } from 'zustand';
import { supportApproveActionId, type PinDecision } from '@termhub/mobile-api';
import { t } from '@/i18n';
import type { TSupportDashboardTicket } from '@/services/api/contract';
import type { Auth, MobileApi } from '@/services/api/types';
import { NO_FILTERS, type DashboardFilters } from '../model/dashboard';

export type SupportDashboardApi = Pick<MobileApi, 'supportDashboard' | 'approveSupportTicket' | 'refuseSupportTicket'>;

export interface SupportDashboardDeps {
  api: SupportDashboardApi;
  session(): {
    auth(): Auth;
    handleApiError(e: unknown): boolean;
    requestPinProof(actionId: string, perform: (proof: { challenge: string; pin_proof: string }) => Promise<void>, decision?: PinDecision, title?: string): Promise<void>;
  };
  orgId: string;
}

type Loaded<T> = { phase: 'loading' } | { phase: 'ok'; data: T } | { phase: 'error'; text: string };

export interface SupportDashboardState {
  tickets: Loaded<TSupportDashboardTicket[]>;
  refreshing: boolean;
  filters: DashboardFilters;
  /** The ticket a decision is being sent for. */
  busyId: string | null;
  /** What the last decision left to say (a PR termhub could not close), or why it failed. */
  notice: { tone: 'info' | 'danger'; text: string } | null;
  /** `quiet`: the 30 s refresh, which never shows a spinner nor replaces the list with an error. */
  load(opts?: { refresh?: boolean; quiet?: boolean }): Promise<void>;
  setFilters(patch: Partial<DashboardFilters>): void;
  approve(id: string): Promise<boolean>;
  refuse(id: string, reason: string): Promise<boolean>;
  clearNotice(): void;
}

const isCancelled = (e: unknown) => e instanceof Error && (e.message === 'CANCELLED' || e.message === 'LOCKED');
const textOf = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export function createSupportDashboardStore({ api, session, orgId }: SupportDashboardDeps) {
  let generation = 0;
  return create<SupportDashboardState>()((set, get) => {
    const replace = (ticket: TSupportDashboardTicket) => {
      const s = get().tickets;
      if (s.phase === 'ok') set({ tickets: { phase: 'ok', data: s.data.map((x) => (x.id === ticket.id ? ticket : x)) } });
    };

    return {
      tickets: { phase: 'loading' },
      refreshing: false,
      filters: NO_FILTERS,
      busyId: null,
      notice: null,

      async load(opts) {
        const gen = ++generation;
        const shown = get().tickets.phase === 'ok';
        if (!opts?.quiet) set(opts?.refresh && shown ? { refreshing: true } : { tickets: { phase: 'loading' }, refreshing: false });
        try {
          const data = await api.supportDashboard(session().auth(), orgId);
          if (gen === generation) set({ tickets: { phase: 'ok', data }, refreshing: false });
        } catch (e) {
          if (gen !== generation) return;
          set({ refreshing: false });
          if (isCancelled(e) || session().handleApiError(e) || (opts?.quiet && shown)) return;
          set({ tickets: { phase: 'error', text: textOf(e, t('Não foi possível carregar os chamados.')) } });
        }
      },

      setFilters: (patch) => set({ filters: { ...get().filters, ...patch } }),
      clearNotice: () => set({ notice: null }),

      async approve(id) {
        set({ busyId: id, notice: null });
        try {
          await session().requestPinProof(
            supportApproveActionId(id),
            async (proof) => {
              replace(await api.approveSupportTicket(session().auth(), orgId, id, proof));
            },
            'support_approve',
            t('Aprovar chamado'),
          );
          return true;
        } catch (e) {
          if (!isCancelled(e) && !session().handleApiError(e)) set({ notice: { tone: 'danger', text: textOf(e, t('Não foi possível aprovar o chamado.')) } });
          // someone else may have decided it: the list catches up
          void get().load({ quiet: true });
          return false;
        } finally {
          set({ busyId: null });
        }
      },

      async refuse(id, reason) {
        set({ busyId: id, notice: null });
        try {
          const res = await api.refuseSupportTicket(session().auth(), orgId, id, reason.trim());
          replace(res.ticket);
          const lost = res.pulls_not_closed.map((p) => t('Não consegui fechar o PR #{{number}} no GitHub; feche por lá.', { number: p.number }));
          if (lost.length > 0) set({ notice: { tone: 'info', text: lost.join('\n') } });
          return true;
        } catch (e) {
          if (!isCancelled(e) && !session().handleApiError(e)) set({ notice: { tone: 'danger', text: textOf(e, t('Não foi possível recusar o chamado.')) } });
          void get().load({ quiet: true });
          return false;
        } finally {
          set({ busyId: null });
        }
      },
    };
  });
}

export type SupportDashboardStore = ReturnType<typeof createSupportDashboardStore>;
