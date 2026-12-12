// The session store (spec 2026-10-01 tab chat §6): one per open session screen, for one tab. The first
// page over REST, then the tab's socket from that page's `live` cursor; items are merged by id. A
// `reset` (a `/clear`, an account swap) empties the conversation and loads the new session's first page,
// holding the frames that arrive meanwhile. Nothing is persisted: no `persist` middleware, no storage.
//
// Every async action captures `generation` before its first `await` and drops its result once
// `close()` bumped it, so a late answer never lands in a closed screen's store.
import { create } from 'zustand';
import { CHAT_MSG } from '@/features/chat/model/messages';
import { upsertTabQuestion } from '@/features/chat/model/events';
import type { PickedFile } from '@/features/chat/viewmodel/attachments';
import type { TabQuestionAnswerOptions } from '@/features/chat/model/types';
import { sessionEnded } from '@/features/shared/signals';
import {
  TAB_MESSAGE_MAX_CHARS,
  type TChatEvent,
  type TTabAgentOptions,
  type TTabChatAction,
  type TTabChatFrame,
  type TTabChatItem,
  type TTabChatPage,
  type TTabFileResponse,
  type TTabQuestion,
  type TTabQuestionAnswerBody,
  type TTabQuestionScreenResponse,
  type TTabSuggestion,
  type TTabSummary,
} from '@/services/api/contract';
import { ApiError } from '@/services/api/errors';
import type { Auth, MobileApi } from '@/services/api/types';
import { TAB_CHAT_MSG } from '../model/messages';
import { rememberStartedAgent, startedAgentOf, type StartedAgent } from '../model/started-agent';
import { mergeItems } from '../model/timeline';

export interface SessionApi {
  auth(): Auth;
  handleApiError(err: unknown): boolean;
}

export interface TabChatDeps {
  api: MobileApi;
  session: () => SessionApi;
  tabId: string;
}

export interface TabChatState {
  status: 'loading' | 'ready' | 'error';
  tab: TTabSummary | null;
  /** A `tabChatAvailability` value, read as a plain string (a newer server may add one). */
  availability: string;
  sessionId: string | null;
  items: TTabChatItem[];
  /** The cursor of the page before the oldest item shown; null at the start of the session. */
  before: string | null;
  /** The cursor the socket follows from; null while there is no transcript to follow. */
  live: string | null;
  mode: string | null;
  degraded: boolean;
  questions: TTabQuestion[];
  suggestions: TTabSuggestion[];
  sending: boolean;
  loadingEarlier: boolean;
  /** The last failure of the screen, in pt-BR. */
  error: string | null;
  answeringQuestionIds: string[];
  questionErrors: Record<string, string>;
  busySuggestionIds: string[];
  suggestionErrors: Record<string, string>;
  /** Why the conversation has no history (TER-1091): a `TAB_CHAT_EMPTY_REASONS` value, read as a plain string. */
  emptyReason: string | null;
  installingHooks: boolean;
  /** "Instalar hooks" succeeded on this screen: it says what happens next. */
  hooksInstalled: boolean;
  /** The accounts "Iniciar sessão" can start with (TER-1094), loaded once the page says `no_agent`; null until then. */
  agentOptions: TTabAgentOptions | null;
  agentOptionsError: string | null;
  startingAgent: boolean;
  startAgentError: string | null;
  /** "Iniciar sessão" started the agent in this tab: the screen says the conversation comes once it answers. */
  agentStarted: boolean;
  /** What "Iniciar sessão" started this tab's agent with (TER-1104), here or from a tab whose pane was busy. */
  startedWith: StartedAgent | null;

  open(): Promise<void>;
  /** "Instalar hooks" on the tab's machine, then the page again. A refusal is the screen's `error`. */
  installHooks(): Promise<void>;
  /** "Iniciar sessão" (TER-1094) with `accountId`, or the suggested account when none. Resolves the new tab's id when
   *  the agent started in another tab (the screen goes there), null otherwise; a refusal is `startAgentError`. */
  startAgent(accountId?: string): Promise<string | null>;
  close(): void;
  loadEarlier(): Promise<void>;
  /** Resolves `true` once the server typed it into the tab; `false` leaves the text with the composer. */
  send(text: string): Promise<boolean>;
  act(action: TTabChatAction): Promise<void>;
  clearError(): void;
  /** A chat socket event: the card events of this tab update `questions` / `suggestions`. */
  noteQuestionEvent(e: TChatEvent): void;
  answerTabQuestion(questionId: string, body: TTabQuestionAnswerBody, opts?: TabQuestionAnswerOptions): Promise<void>;
  cancelAutoAnswer(questionId: string): Promise<void>;
  /** "Dispensar" (TER-1140): takes the card off the pending list; the tab is not touched. */
  dismissTabQuestion(questionId: string): Promise<void>;
  loadTabQuestionScreen(questionId: string): Promise<TTabQuestionScreenResponse | null>;
  sendTabSuggestion(suggestionId: string, text: string): Promise<void>;
  dismissTabSuggestion(suggestionId: string): Promise<void>;
  /** Saves a picked file on the tab's machine; rejects when it could not. */
  uploadFile(file: PickedFile): Promise<TTabFileResponse>;
  /** The tab's pane as plain text; null when it cannot be read. */
  loadScreen(lines?: number): Promise<string | null>;
}

type Data = Omit<TabChatState, { [K in keyof TabChatState]: TabChatState[K] extends (...args: never[]) => unknown ? K : never }[keyof TabChatState]>;

const initialData = (): Data => ({
  status: 'loading',
  tab: null,
  availability: 'ready',
  sessionId: null,
  items: [],
  before: null,
  live: null,
  mode: null,
  degraded: false,
  questions: [],
  suggestions: [],
  sending: false,
  loadingEarlier: false,
  error: null,
  answeringQuestionIds: [],
  questionErrors: {},
  busySuggestionIds: [],
  suggestionErrors: {},
  emptyReason: null,
  installingHooks: false,
  hooksInstalled: false,
  agentOptions: null,
  agentOptionsError: null,
  startingAgent: false,
  startAgentError: null,
  agentStarted: false,
  startedWith: null,
});

const isApiError = (e: unknown, code?: string): e is ApiError => e instanceof ApiError && (code === undefined || e.code === code);
const isLocked = (e: unknown) => e instanceof Error && e.message === 'LOCKED';
/** The server explains its refusals (offline, an old agent, what the machine reported) in the person's language. */
const refusalOf = (e: unknown, fallback: string): string => (isApiError(e) && !e.code.startsWith('HTTP_') && e.code !== 'BAD_RESPONSE' ? e.message : fallback);
const without = (record: Record<string, string>, id: string): Record<string, string> => {
  const { [id]: _dropped, ...rest } = record;
  return rest;
};
const upsertSuggestion = (list: TTabSuggestion[], s: TTabSuggestion): TTabSuggestion[] =>
  list.some((x) => x.id === s.id) ? list.map((x) => (x.id === s.id ? s : x)) : [...list, s];

export function createTabChatStore(deps: TabChatDeps) {
  const { api, session, tabId } = deps;
  let generation = 0;
  let closeSocket: (() => void) | null = null;
  /** The socket was opened by a `reread`: its hello turning the tab readable reads the page, nothing more. */
  let socketFromReread = false;
  /** Frames held while a `reset` loads the new session's first page: applied after it, in order. */
  let held: TTabChatFrame[] | null = null;
  let unsubscribeSessionEnded: (() => void) | null = null;

  const store = create<TabChatState>()((set, get) => {
    /** The page's fields, as the store keeps them. */
    const fromPage = (page: TTabChatPage): Partial<Data> => ({
      tab: page.tab,
      availability: page.tab.availability,
      sessionId: page.session_id,
      items: page.items,
      before: page.before,
      live: page.live,
      mode: page.mode,
      degraded: page.degraded,
      questions: page.questions,
      suggestions: page.suggestions,
      emptyReason: page.empty_reason,
    });

    /** Applies a page; one that says the tab is a plain shell (TER-1094) brings the accounts an agent can start with. */
    const applyPage = (page: TTabChatPage, extra: Partial<Data> = {}): void => {
      set({ ...fromPage(page), ...extra });
      if (page.empty_reason === 'no_agent' && get().agentOptions === null) void loadAgentOptions();
    };

    let loadingOptions = false;
    const loadAgentOptions = async (): Promise<void> => {
      if (loadingOptions) return;
      loadingOptions = true;
      const gen = generation;
      try {
        const options = await api.tabAgentOptions(session().auth(), tabId);
        if (gen === generation) set({ agentOptions: options, agentOptionsError: null });
      } catch (e) {
        if (handled(gen, e)) return;
        set({ agentOptionsError: refusalOf(e, TAB_CHAT_MSG.agentOptionsFailed) });
      } finally {
        loadingOptions = false;
      }
    };

    /**
     * The tab became readable while this screen had no transcript to follow (TER-1091): its first session
     * was reported, or a missing transcript came back. The socket joined with no cursor, so the server
     * placed it at the end of the file whenever it first read it, before or after this page: a line
     * written in between (a new session's first prompt, TER-1107) came neither way. So the page is read
     * again and the socket follows again from that page's own cursor (`reread`).
     */
    const becameReadable = (availability: string): boolean => availability === 'ready' && get().availability !== 'ready' && get().live === null && get().status === 'ready';

    /** A failed action: session-ending errors go to the session store, a locked one says nothing. */
    const handled = (gen: number, e: unknown): boolean => gen !== generation || isLocked(e) || session().handleApiError(e);

    /** The cards only, re-read from the newest page: the socket carries no card events. */
    const refreshCards = async (): Promise<void> => {
      const gen = generation;
      try {
        const page = await api.tabChat(session().auth(), tabId);
        if (gen !== generation) return;
        set({ questions: page.questions, suggestions: page.suggestions });
      } catch (e) {
        handled(gen, e);
      }
    };

    const reload = async (): Promise<void> => {
      const gen = generation;
      held = [];
      set({ items: [], before: null, live: null, degraded: false });
      try {
        const page = await api.tabChat(session().auth(), tabId);
        if (gen !== generation) return;
        applyPage(page);
      } catch (e) {
        if (handled(gen, e)) return;
        set({ error: TAB_CHAT_MSG.loadFailed });
      } finally {
        if (gen === generation) {
          const frames = held ?? [];
          held = null;
          for (const f of frames) onFrame(f);
        }
      }
    };

    /** The page read again, then the socket opened again from its cursor: nothing between them is lost. */
    const reread = async (): Promise<void> => {
      const gen = generation;
      closeSocket?.();
      closeSocket = null;
      await reload();
      if (gen === generation) openSocket(true);
    };

    const onFrame = (f: TTabChatFrame): void => {
      if (held !== null && f.type !== 'reset') {
        held.push(f);
        return;
      }
      switch (f.type) {
        case 'hello': {
          const readable = becameReadable(f.availability);
          set({ availability: f.availability });
          // The hello of a socket a reread opened only reads the page: a session whose file is missing
          // says ready here and no_session on the page, and would reopen the socket forever.
          if (readable) void (socketFromReread ? reload() : reread());
          return;
        }
        case 'items':
          set((s) => ({ items: mergeItems(s.items, f.items, 'append'), live: f.live, mode: f.mode ?? s.mode }));
          return;
        case 'state': {
          const previous = get().tab;
          const readable = becameReadable(f.tab.availability);
          set({ tab: f.tab, availability: f.tab.availability });
          if (readable) {
            void reread();
            return;
          }
          // The cards come with the page, not over this socket: a tab that starts or stops needing the
          // person is when one appeared or went.
          if (previous && previous.needs_you !== f.tab.needs_you) void refreshCards();
          return;
        }
        case 'reset':
          void reload();
          return;
        case 'unavailable':
          set({ availability: f.availability });
          return;
      }
    };

    const openSocket = (fromReread = false): void => {
      if (closeSocket) return;
      socketFromReread = fromReread;
      const gen = generation;
      closeSocket = api.tabEvents(() => session().auth(), tabId, {
        after: () => get().live,
        onFrame: (f) => {
          if (gen === generation) onFrame(f);
        },
        onClose: (code, final) => {
          if (gen !== generation || !final) return;
          closeSocket = null;
          if (code === 4401) session().handleApiError(new ApiError(401, 'DEVICE_REVOKED', ''));
          else if (code === 4400) set({ error: TAB_CHAT_MSG.updateApp });
          else if (code === 4403) set({ error: TAB_CHAT_MSG.noAccess });
          else set({ error: TAB_CHAT_MSG.notFound });
        },
      });
    };

    /** Per-card flow shared by the question and suggestion cards: one action per card at a time, the
     * failure in that card, and a re-read of the cards afterwards (the chat socket may be down). */
    const onCard = async (kind: 'question' | 'suggestion', id: string, call: () => Promise<void>, changedCode: string, changed: string): Promise<void> => {
      const busyKey = kind === 'question' ? 'answeringQuestionIds' : 'busySuggestionIds';
      const errorKey = kind === 'question' ? 'questionErrors' : 'suggestionErrors';
      if (get()[busyKey].includes(id)) return;
      const gen = generation;
      set((s) => ({ [busyKey]: [...s[busyKey], id], [errorKey]: without(s[errorKey], id) }) as Partial<TabChatState>);
      try {
        await call();
        if (gen === generation) void refreshCards();
      } catch (e) {
        if (handled(gen, e)) return;
        const text = isApiError(e, changedCode) ? changed : isApiError(e) ? e.message : CHAT_MSG.network;
        set((s) => ({ [errorKey]: { ...s[errorKey], [id]: text } }) as Partial<TabChatState>);
        if (isApiError(e, changedCode)) void refreshCards();
      } finally {
        if (gen === generation) set((s) => ({ [busyKey]: s[busyKey].filter((x) => x !== id) }) as Partial<TabChatState>);
      }
    };

    return {
      ...initialData(),
      startedWith: startedAgentOf(tabId),

      async open() {
        const gen = generation;
        set({ status: 'loading', error: null });
        try {
          const page = await api.tabChat(session().auth(), tabId);
          if (gen !== generation) return;
          applyPage(page, { status: 'ready' });
          openSocket();
        } catch (e) {
          if (gen !== generation) return;
          set({ status: 'error' });
          if (handled(gen, e)) return;
          set({ error: isApiError(e) && e.status === 404 ? TAB_CHAT_MSG.notFound : isApiError(e) && e.status === 403 ? TAB_CHAT_MSG.noAccess : TAB_CHAT_MSG.loadFailed });
        }
      },

      close() {
        generation++;
        held = null;
        // The store goes with its screen: no listener outlives it.
        unsubscribeSessionEnded?.();
        unsubscribeSessionEnded = null;
        closeSocket?.();
        closeSocket = null;
      },

      async installHooks() {
        const machineId = get().tab?.machine.id;
        if (!machineId || get().installingHooks) return;
        const gen = generation;
        set({ installingHooks: true, error: null });
        try {
          await api.installMachineHooks(session().auth(), machineId);
          if (gen !== generation) return;
          set({ hooksInstalled: true });
          await reload();
        } catch (e) {
          if (handled(gen, e)) return;
          set({ error: refusalOf(e, TAB_CHAT_MSG.installFailed) });
        } finally {
          if (gen === generation) set({ installingHooks: false });
        }
      },

      async startAgent(accountId) {
        if (get().startingAgent) return null;
        const gen = generation;
        set({ startingAgent: true, startAgentError: null });
        try {
          const started = await api.startTabAgent(session().auth(), tabId, accountId ? { account_id: accountId } : {});
          if (gen !== generation) return null;
          const model = started.model ?? get().agentOptions?.choices.find((c) => c.account_id === started.account.id)?.model ?? null;
          const agent: StartedAgent = { provider: started.provider, account: started.account.label, model };
          rememberStartedAgent(started.tab_id, agent);
          if (started.new_tab) return started.tab_id;
          // Started here: the hooks report its session, and the tab turning readable reads the page again.
          set({ agentStarted: true, startedWith: agent });
          await reload();
          return null;
        } catch (e) {
          if (handled(gen, e)) return null;
          set({ startAgentError: refusalOf(e, TAB_CHAT_MSG.agentStartFailed) });
          // Someone else changed the machine's accounts meanwhile: the choices on screen are stale.
          if (isApiError(e, 'ACCOUNT_CHOICE_REQUIRED') || isApiError(e, 'ACCOUNT_REQUIRED')) void loadAgentOptions();
          return null;
        } finally {
          if (gen === generation) set({ startingAgent: false });
        }
      },

      async loadEarlier() {
        const { before, loadingEarlier, sessionId } = get();
        if (before === null || loadingEarlier || held !== null) return;
        const gen = generation;
        set({ loadingEarlier: true });
        try {
          const page = await api.tabChat(session().auth(), tabId, before);
          if (gen !== generation) return;
          // A `/clear` meanwhile: this page is the old session's.
          if (page.session_id !== sessionId || get().sessionId !== sessionId) return;
          set((s) => ({ items: mergeItems(s.items, page.items, 'prepend'), before: page.before, degraded: s.degraded || page.degraded }));
        } catch (e) {
          if (handled(gen, e)) return;
          set({ error: TAB_CHAT_MSG.loadFailed });
        } finally {
          if (gen === generation) set({ loadingEarlier: false });
        }
      },

      async send(text) {
        const body = text.trim();
        if (!body || get().sending) return false;
        if (body.length > TAB_MESSAGE_MAX_CHARS) {
          set({ error: TAB_CHAT_MSG.tooLong });
          return false;
        }
        const gen = generation;
        set({ sending: true, error: null });
        try {
          await api.sendTabMessage(session().auth(), tabId, body);
          if (gen === generation) set({ sending: false });
          return true;
        } catch (e) {
          if (gen !== generation) return false;
          set({ sending: false });
          if (handled(gen, e)) return false;
          set({ error: isApiError(e, 'WAITING_PERMISSION') ? TAB_CHAT_MSG.waitingPermission : TAB_CHAT_MSG.sendFailed });
          return false;
        }
      },

      async act(action) {
        const gen = generation;
        set({ error: null });
        try {
          const res = await api.tabAction(session().auth(), tabId, action);
          if (gen !== generation) return;
          if (action === 'cycle_mode' && res.mode !== null && res.mode !== 'unknown') set({ mode: res.mode });
        } catch (e) {
          if (handled(gen, e)) return;
          // The server explains its refusals (a dialog open, an old agent, the machine offline) in pt-BR.
          set({ error: isApiError(e) && !e.code.startsWith('HTTP_') && e.code !== 'BAD_RESPONSE' ? e.message : TAB_CHAT_MSG.actionFailed });
        }
      },

      clearError() {
        set({ error: null });
      },

      noteQuestionEvent(e) {
        switch (e.type) {
          case 'tab_question':
          case 'tab_question_answered':
          case 'tab_question_closed':
            if (e.question.tab_id === tabId) set((s) => ({ questions: upsertTabQuestion(s.questions, e.question) }));
            return;
          case 'tab_suggestion':
          case 'tab_suggestion_closed':
            if (e.suggestion.tab_id === tabId) set((s) => ({ suggestions: upsertSuggestion(s.suggestions, e.suggestion) }));
            return;
          default:
            return;
        }
      },

      answerTabQuestion(questionId, body, opts) {
        const gen = generation;
        // "Vale para todos os projetos" (TER-1319): after the answer — or after a 409 TAB_PROMPT_CHANGED, the
        // person still meant that answer. Its own failure only shows when the card has no other error.
        const everywhere = async () => {
          try {
            await api.tabQuestionEverywhere(session().auth(), questionId);
          } catch (e) {
            if (handled(gen, e)) return;
            set((s) => (s.questionErrors[questionId] ? {} : { questionErrors: { ...s.questionErrors, [questionId]: CHAT_MSG.everywhereFailed } }));
          }
        };
        const call = async () => {
          try {
            await api.answerTabQuestion(session().auth(), questionId, body);
          } catch (e) {
            if (opts?.everywhere && isApiError(e, 'TAB_PROMPT_CHANGED')) void everywhere();
            throw e;
          }
          if (opts?.everywhere) await everywhere();
        };
        return onCard('question', questionId, call, 'TAB_PROMPT_CHANGED', CHAT_MSG.tabPromptChanged);
      },

      async cancelAutoAnswer(questionId) {
        if (get().answeringQuestionIds.includes(questionId)) return;
        const gen = generation;
        set((s) => ({ answeringQuestionIds: [...s.answeringQuestionIds, questionId], questionErrors: without(s.questionErrors, questionId) }));
        try {
          const { tab_question } = await api.cancelAutoAnswer(session().auth(), questionId);
          if (gen === generation) set((s) => ({ questions: upsertTabQuestion(s.questions, tab_question) }));
        } catch (e) {
          if (handled(gen, e)) return;
          const text = isApiError(e, 'NOT_SCHEDULED') ? CHAT_MSG.autoAnswerAlreadySent : isApiError(e) ? e.message : CHAT_MSG.network;
          set((s) => ({ questionErrors: { ...s.questionErrors, [questionId]: text } }));
        } finally {
          if (gen === generation) set((s) => ({ answeringQuestionIds: s.answeringQuestionIds.filter((id) => id !== questionId) }));
        }
      },

      async dismissTabQuestion(questionId) {
        if (get().answeringQuestionIds.includes(questionId)) return;
        const gen = generation;
        set((s) => ({ answeringQuestionIds: [...s.answeringQuestionIds, questionId], questionErrors: without(s.questionErrors, questionId) }));
        try {
          const { tab_question } = await api.dismissTabQuestion(session().auth(), questionId);
          if (gen === generation) set((s) => ({ questions: upsertTabQuestion(s.questions, tab_question) }));
        } catch (e) {
          if (handled(gen, e)) return;
          set((s) => ({ questionErrors: { ...s.questionErrors, [questionId]: isApiError(e) ? e.message : CHAT_MSG.network } }));
        } finally {
          if (gen === generation) set((s) => ({ answeringQuestionIds: s.answeringQuestionIds.filter((id) => id !== questionId) }));
        }
      },

      async loadTabQuestionScreen(questionId) {
        try {
          return await api.tabQuestionScreen(session().auth(), questionId);
        } catch {
          return null;
        }
      },

      sendTabSuggestion(suggestionId, text) {
        return onCard('suggestion', suggestionId, () => api.sendTabSuggestion(session().auth(), suggestionId, { text }), 'TAB_PROMPT_CHANGED', CHAT_MSG.tabSuggestionChanged);
      },

      dismissTabSuggestion(suggestionId) {
        return onCard('suggestion', suggestionId, () => api.dismissTabSuggestion(session().auth(), suggestionId), 'TAB_PROMPT_CHANGED', CHAT_MSG.tabSuggestionChanged);
      },

      uploadFile(file) {
        return api.uploadTabFile(session().auth(), tabId, file.uri, file.name, file.mime);
      },

      async loadScreen(lines) {
        try {
          return (await api.tabScreen(session().auth(), tabId, lines)).text;
        } catch (e) {
          if (!isLocked(e)) session().handleApiError(e);
          return null;
        }
      },
    };
  });

  // The end of the session closes the socket and forgets the conversation.
  unsubscribeSessionEnded = sessionEnded.subscribe(() => {
    store.getState().close();
    store.setState(initialData());
  });

  return store;
}
