// The support portal of one organization in the app (TER-1281, spec 2026-12-09-support-portal-design.md): the
// projects that take tickets, the form with its attachments (each uploaded as soon as it is picked, unbound until
// the ticket is sent, like the web), and the person's own tickets with their status. A factory over injected
// services, like the other feature stores: the screen builds one per organization.
import { create } from 'zustand';
import { SUPPORT_MAX_ATTACHMENTS } from '@termhub/mobile-api';
import { t } from '@/i18n';
import type { TSupportAttachment, TSupportProjectsResponse, TSupportTicket } from '@/services/api/contract';
import type { Auth, MobileApi, UploadFile } from '@/services/api/types';

export type SupportApi = Pick<MobileApi, 'supportProjects' | 'supportTickets' | 'uploadSupportAttachment' | 'deleteSupportAttachment' | 'createSupportTicket'>;

export interface SupportPortalDeps {
  api: SupportApi;
  session(): { auth(): Auth; handleApiError(e: unknown): boolean };
  orgId: string;
}

type Loaded<T> = { phase: 'loading' } | { phase: 'ok'; data: T } | { phase: 'error'; text: string };

/** A picked file on its way to the server: `bytes` is null when the picker did not say. */
export interface SupportDraftFile {
  key: string;
  name: string;
  mime: string;
  bytes: number | null;
  phase: 'uploading' | 'uploaded' | 'failed';
  /** 0..1 while uploading */
  progress: number;
  attachment?: TSupportAttachment;
  error?: string;
}

export interface SupportPortalState {
  projects: Loaded<TSupportProjectsResponse['projects']>;
  tickets: Loaded<TSupportTicket[]>;
  /** A pull-to-refresh keeps the list on screen while it reloads. */
  refreshing: boolean;
  projectId: string | null;
  title: string;
  description: string;
  files: SupportDraftFile[];
  sending: boolean;
  /** Why the form could not be sent (or a file not added), in the app's language. */
  error: string | null;
  /** "Chamado enviado (ACME-7)." after a send, until the next edit. */
  sent: string | null;
  load(opts?: { refresh?: boolean }): Promise<void>;
  setProjectId(id: string): void;
  setTitle(text: string): void;
  setDescription(text: string): void;
  /** Uploads each file at once; the ones past the limit of a ticket are left out with a notice. */
  addFiles(files: Array<UploadFile & { bytes?: number | null }>): void;
  removeFile(key: string): void;
  /** Sends the ticket; true when it went. */
  submit(): Promise<boolean>;
}

const isLocked = (e: unknown) => e instanceof Error && e.message === 'LOCKED';
const textOf = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/** Whether the form can go: every field filled and every attachment on the server. */
export function readyToSend(s: Pick<SupportPortalState, 'projectId' | 'title' | 'description' | 'files' | 'sending'>): boolean {
  return !s.sending && !!s.projectId && s.title.trim().length > 0 && s.description.trim().length > 0 && s.files.every((f) => f.phase === 'uploaded');
}

export function createSupportPortalStore({ api, session, orgId }: SupportPortalDeps) {
  let generation = 0;
  let nextKey = 0;
  /** Files removed while still uploading: deleted on the server once their upload answers. */
  const dropped = new Set<string>();

  return create<SupportPortalState>()((set, get) => {
    const patchFile = (key: string, patch: Partial<SupportDraftFile>) => set({ files: get().files.map((f) => (f.key === key ? { ...f, ...patch } : f)) });

    const upload = async (key: string, file: UploadFile) => {
      try {
        const attachment = await api.uploadSupportAttachment(session().auth(), orgId, file, (progress) => {
          if (!dropped.has(key)) patchFile(key, { progress });
        });
        if (dropped.has(key)) {
          dropped.delete(key);
          void api.deleteSupportAttachment(session().auth(), orgId, attachment.id).catch(() => undefined);
          return;
        }
        patchFile(key, { phase: 'uploaded', progress: 1, attachment, bytes: attachment.bytes });
      } catch (e) {
        if (dropped.delete(key)) return;
        if (isLocked(e) || session().handleApiError(e)) {
          patchFile(key, { phase: 'failed', error: t('Não foi possível enviar o arquivo.') });
          return;
        }
        patchFile(key, { phase: 'failed', error: textOf(e, t('Não foi possível enviar o arquivo.')) });
      }
    };

    return {
      projects: { phase: 'loading' },
      tickets: { phase: 'loading' },
      refreshing: false,
      projectId: null,
      title: '',
      description: '',
      files: [],
      sending: false,
      error: null,
      sent: null,

      async load(opts) {
        const gen = ++generation;
        const keep = opts?.refresh === true && get().tickets.phase === 'ok';
        set(keep ? { refreshing: true } : { refreshing: false, tickets: { phase: 'loading' }, ...(get().projects.phase === 'ok' ? {} : { projects: { phase: 'loading' } }) });
        const auth = session().auth();
        const [projects, tickets] = await Promise.allSettled([api.supportProjects(auth, orgId), api.supportTickets(auth, orgId)]);
        if (gen !== generation) return;
        const failed = (r: PromiseRejectedResult, fallback: string): Loaded<never> => {
          if (!isLocked(r.reason)) session().handleApiError(r.reason);
          return { phase: 'error', text: textOf(r.reason, fallback) };
        };
        const projectsState: SupportPortalState['projects'] = projects.status === 'fulfilled' ? { phase: 'ok', data: projects.value } : failed(projects, t('Não foi possível carregar os projetos.'));
        const list = projectsState.phase === 'ok' ? projectsState.data : [];
        // One project: picked for the person. A project that no longer takes tickets is let go.
        const current = get().projectId;
        const projectId = current && list.some((p) => p.id === current) ? current : list.length === 1 ? list[0]!.id : null;
        set({
          refreshing: false,
          projects: projectsState,
          tickets: tickets.status === 'fulfilled' ? { phase: 'ok', data: tickets.value } : failed(tickets, t('Não foi possível carregar seus chamados.')),
          projectId,
        });
      },

      setProjectId: (projectId) => set({ projectId, sent: null, error: null }),
      setTitle: (title) => set({ title, sent: null }),
      setDescription: (description) => set({ description, sent: null }),

      addFiles(picked) {
        const room = SUPPORT_MAX_ATTACHMENTS - get().files.length;
        const taken = picked.slice(0, Math.max(0, room));
        const added = taken.map((f) => ({ file: { uri: f.uri, name: f.name, mime: f.mime }, draft: { key: `f${++nextKey}`, name: f.name, mime: f.mime, bytes: f.bytes ?? null, phase: 'uploading' as const, progress: 0 } }));
        set({
          files: [...get().files, ...added.map((a) => a.draft)],
          sent: null,
          error: picked.length > taken.length ? t('No máximo {{max}} anexos por chamado', { max: SUPPORT_MAX_ATTACHMENTS }) : null,
        });
        for (const a of added) void upload(a.draft.key, a.file);
      },

      removeFile(key) {
        const file = get().files.find((f) => f.key === key);
        if (!file) return;
        set({ files: get().files.filter((f) => f.key !== key), error: null });
        if (file.phase === 'uploading') dropped.add(key);
        else if (file.attachment) void api.deleteSupportAttachment(session().auth(), orgId, file.attachment.id).catch(() => undefined);
      },

      async submit() {
        const s = get();
        if (s.files.some((f) => f.phase === 'failed')) {
          set({ error: t('Remova os anexos que falharam antes de enviar.') });
          return false;
        }
        if (!readyToSend(s) || !s.projectId) return false;
        set({ sending: true, error: null, sent: null });
        try {
          const ticket = await api.createSupportTicket(session().auth(), orgId, {
            project_id: s.projectId,
            title: s.title.trim(),
            description: s.description.trim(),
            attachment_ids: s.files.flatMap((f) => (f.attachment ? [f.attachment.id] : [])),
          });
          const tickets = get().tickets;
          set({
            sending: false,
            title: '',
            description: '',
            files: [],
            sent: ticket.card_ref ? t('Chamado enviado ({{ref}}).', { ref: ticket.card_ref }) : t('Chamado enviado.'),
            tickets: tickets.phase === 'ok' ? { phase: 'ok', data: [ticket, ...tickets.data.filter((x) => x.id !== ticket.id)] } : tickets,
          });
          return true;
        } catch (e) {
          if (!isLocked(e)) session().handleApiError(e);
          set({ sending: false, error: textOf(e, t('Não foi possível enviar o chamado.')) });
          return false;
        }
      },
    };
  });
}

export type SupportPortalStore = ReturnType<typeof createSupportPortalStore>;
