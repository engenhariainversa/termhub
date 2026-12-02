import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { DeviceEventEmitter, Dimensions, FlatList, StyleSheet } from 'react-native';
import { getAnimatedStyle } from 'react-native-reanimated';

jest.mock('@/features/session/viewmodel/useSessionStore', () => ({ useSessionStore: require('../../../../test/helpers/ui-stores').stores.store }));
jest.mock('@/features/chat/viewmodel/useChatStore', () => ({ useChatStore: require('../../../../test/helpers/ui-stores').stores.chat }));

const mockVoice = { state: 'idle' as import('../viewmodel/use-voice').VoiceState, seconds: 0, error: null as string | null, notice: null as string | null, start: jest.fn(), stop: jest.fn(), cancel: jest.fn() };
let mockOnText: ((text: string) => void) | null = null;
jest.mock('@/features/chat/viewmodel/use-voice', () => ({
  useVoice: (onText: (text: string) => void) => {
    mockOnText = onText;
    return mockVoice;
  },
  // The attachment sheet's recorder: never records here.
  useRecorder: () => ({ state: 'idle', seconds: 0, error: null, start: jest.fn(async () => undefined), stop: jest.fn(async () => null), cancel: jest.fn() }),
}));

let mockId = 'p-termhub';
const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) };
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({ id: mockId }),
  Link: ({ children }: { children: unknown }) => children,
}));

import { useChatStore } from '@/features/chat/viewmodel/useChatStore';
import { useSessionStore } from '@/features/session/viewmodel/useSessionStore';
import type { TChatAction, TChatEvent, TChatGrant, TChatMessage, TChatProjectGrant, TChatResponse, TChatStandingGrant, TSubagentView, TTabLimit, TTabQuestion, TTabSuggestion } from '@/services/api/contract';
import { ApiError } from '@/services/api/errors';
import { enrolStores, stores } from '../../../../test/helpers/ui-stores';
import { emptyFold, foldLive } from '../model/live';
import type { ChatMessage } from '../model/types';
import { ConversationScreen, ConversationView } from './conversation-screen';

/** The composer's text frame (composer.tsx `textFrame`): sharing the buttons' row, or on its own line above it. */
const BESIDE_BUTTONS = { marginLeft: 40, marginRight: 40, marginBottom: 0, height: 36 };
const ABOVE_BUTTONS = { marginLeft: 8, marginRight: 8, marginBottom: 40 };
/** A glide is 220 ms; the wait leaves room for a slow CI runner. */
const SETTLE = { timeout: 3000 };

const SEEDED_USER = 'Como estão as abas do projeto?';
const SEEDED_ASSISTANT = 'A aba api está esperando sua confirmação pra rodar `npm test`.';

function assistantRow(id: string, extra: Partial<TChatMessage> = {}): TChatMessage {
  return { id, conversation_id: 'c-termhub', role: 'assistant', text: '', usage: null, error_code: null, created_at: new Date().toISOString(), ...extra };
}

/** A `created_at` `n` seconds after the seeded thread: rows added in a test sort after it, in this order. */
const at = (n: number) => new Date(Date.now() + n * 1000).toISOString();

function delta(messageId: string, text: string): TChatEvent {
  return { type: 'delta', user_id: 'u1', conversation_id: 'c-termhub', message_id: messageId, delta: text };
}

/** Appends rows to the open project's thread, as the socket's events would. */
function addRows(rows: ChatMessage[], live: TChatEvent[]) {
  const s = useChatStore.getState();
  const slot = s.conversations['p-termhub']!;
  useChatStore.setState({ conversations: { ...s.conversations, 'p-termhub': { ...slot, messages: [...slot.messages, ...rows] } }, live: foldLive(live) });
}

/** Replaces one of the store's actions for a test. Not `jest.spyOn(getState(), …)`: zustand
 * replaces the state object on every `setState`, so a restored spy would linger on the new one. */
const realActions = { ...stores.chat.getState() };
function stubAction<K extends 'send' | 'decide' | 'decideMany' | 'reset' | 'setHost' | 'revokeGrant' | 'answerTabQuestion' | 'sendTabSuggestion' | 'dismissTabSuggestion' | 'answerTabLimit' | 'retrySend' | 'cancelSubagent'>(name: K) {
  const fn = jest.fn(async () => undefined);
  useChatStore.setState({ [name]: fn } as Partial<ReturnType<typeof useChatStore.getState>>);
  return fn;
}

/** Serves the open project's `GET chat` with its actions, grants and project grants changed — the
 * screen re-reads on open, so a slot seeded straight into the store would be overwritten by the
 * mock's answer. These tests look at one pending card: the seed's second one (`a-termhub-2`) is
 * always left out, unless `keepBoth` is set (the grouped-card tests want both pending actions on
 * screen). A patch may leave `project_grants` out: it then keeps whatever the real mock answered. */
function serveChat(patch: (res: TChatResponse) => Partial<Pick<TChatResponse, 'actions' | 'grants' | 'project_grants' | 'standing_grants' | 'subagents'>> = (res) => res, keepBoth = false) {
  const real = stores.api.chat.bind(stores.api);
  jest.spyOn(stores.api, 'chat').mockImplementation(async (auth, projectId) => {
    const res = await real(auth, projectId);
    if (projectId !== 'p-termhub') return res;
    const one = keepBoth ? res : { ...res, actions: res.actions.filter((a) => a.id !== 'a-termhub-2') };
    return { ...one, ...patch(one) };
  });
}

const GRANT: TChatGrant = { id: 'g1', tab_id: 't-api', tool: 'send_input', source_action_id: 'a-termhub-1', created_at: '2026-09-25T10:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z', tab_name: 'api' };
const PROJECT_GRANT: TChatProjectGrant = { id: 'pg1', project_id: 'p-termhub', project_name: 'termhub', source_action_id: 'a-termhub-2', created_at: '2026-09-25T10:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z', scope: 'board' };
const STANDING_GRANT: TChatStandingGrant = { id: 'sg1', project_id: 'p-termhub', project_name: 'termhub', kind: 'terminal', source_action_id: 'a-termhub-1', created_at: '2026-09-25T10:00:00.000Z' };
const SUBAGENT: TSubagentView = { id: 'sub1', description: 'Buscar CI', subagent_type: null, status: 'running', started_at: '2026-09-27T00:00:00.000Z', ended_at: null };
const withAction = (res: TChatResponse, patch: Partial<TChatAction>): TChatAction[] => res.actions.map((a) => (a.id === 'a-termhub-1' ? { ...a, ...patch } : a));

/** The first load of a file signs its first P-256 proof, slow while other suites share the CPU. */
const LOAD = { timeout: 15_000 };

beforeAll(async () => {
  await enrolStores();
  await stores.chat.getState().loadProjects();
});

/** The slots as the test found them, restored after it: rows a test put in (`addRows`, a send over a
 * mocked 202) would otherwise stay — a re-read merges by id and keeps rows newer than its snapshot,
 * so the next test's open would not wash them out. */
let conversationsBefore: ReturnType<typeof useChatStore.getState>['conversations'];

beforeEach(() => {
  mockId = 'p-termhub';
  conversationsBefore = useChatStore.getState().conversations;
  for (const fn of Object.values(mockRouter)) fn.mockClear();
  mockRouter.canGoBack.mockReturnValue(true);
  mockVoice.state = 'idle';
  mockVoice.seconds = 0;
  mockVoice.error = null;
  mockVoice.notice = null;
  // The screens are under test here, not the socket (the store's own tests cover it): no events.
  jest.spyOn(stores.api, 'events').mockReturnValue(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  useChatStore.setState({
    error: null,
    sending: false,
    connected: false,
    live: emptyFold(),
    conversations: conversationsBefore,
    send: realActions.send,
    decide: realActions.decide,
    decideMany: realActions.decideMany,
    reset: realActions.reset,
    setHost: realActions.setHost,
    revokeGrant: realActions.revokeGrant,
    answerTabQuestion: realActions.answerTabQuestion,
    sendTabSuggestion: realActions.sendTabSuggestion,
    dismissTabSuggestion: realActions.dismissTabSuggestion,
    answerTabLimit: realActions.answerTabLimit,
    retrySend: realActions.retrySend,
    cancelSubagent: realActions.cancelSubagent,
    questionErrors: {},
    suggestionErrors: {},
    answeringQuestionIds: [],
    busySuggestionIds: [],
    limitErrors: {},
    busyLimitIds: [],
  });
});

describe('Conversa', () => {
  it('renders the thread: the person in plain text, the assistant as markdown and the title; a ready project chat keeps its host line in the settings', async () => {
    await render(<ConversationScreen />);
    expect(await screen.findByText(SEEDED_USER, undefined, LOAD)).toBeTruthy();
    const markdown = screen.getAllByTestId('markdown').map((node) => node.props.children);
    expect(markdown).toContain(SEEDED_ASSISTANT);
    expect(markdown).not.toContain(SEEDED_USER);
    expect(screen.getByText('termhub')).toBeTruthy();
    // A ready host, a project's too, is shown in the conversation's settings (TER-1039), not inline.
    expect(screen.queryByText(/Esta conversa roda na máquina/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Conta e modelo' })).toBeNull();
  });

  it('shows a streaming bubble with the folded deltas, "pensando…" for a started empty row, and a failure sentence', async () => {
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);

    // A started row waits wherever it is: several answers can be pending at once (spec 2026-09-26).
    const thinking = assistantRow('m-think', { created_at: at(3) });
    await act(() =>
      addRows(
        [assistantRow('m-stream', { created_at: at(1) }), assistantRow('m-failed', { error_code: 'HOST_GONE', created_at: at(2) }), thinking],
        [delta('m-stream', 'Rodei `npm'), delta('m-stream', ' test` no jarvis'), { type: 'message', user_id: 'u1', conversation_id: 'c-termhub', message: thinking }],
      ),
    );

    expect(screen.getByText('Rodei `npm test` no jarvis')).toBeTruthy();
    expect(screen.getByText('pensando…')).toBeTruthy();
    expect(screen.getByText('A máquina do chat saiu do ar no meio da resposta. Ligue-a e mande a mensagem de novo.')).toBeTruthy();
  });

  it('a new delta re-renders only the streaming bubble, not the rest of the thread', async () => {
    const { renders } = jest.requireMock('react-native-markdown-display') as { renders: unknown[] };
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    await act(() => addRows([assistantRow('m-stream')], [delta('m-stream', 'Rodei')]));

    renders.length = 0;
    await act(() => useChatStore.setState({ live: foldLive([delta('m-stream', 'Rodei'), delta('m-stream', ' os testes')]) }));
    expect(screen.getByText('Rodei os testes')).toBeTruthy();
    expect(renders).toEqual(['Rodei os testes']);
  });

  it('renders the pending action card; Autorizar calls decide(id, approve)', async () => {
    serveChat();
    const decide = stubAction('decide');
    await render(<ConversationScreen />);
    expect(await screen.findByText('digitar `npm test` na aba api do projeto termhub, no jarvis', undefined, LOAD)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Recusar' })).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: 'Autorizar' }));
    expect(decide).toHaveBeenCalledWith('a-termhub-1', 'approve');
  });

  it('groups two pending actions into one card; toggling and approving calls decideMany, "Ver separadas" ungroups', async () => {
    serveChat(undefined, true);
    const decideMany = stubAction('decideMany');
    await render(<ConversationScreen />);
    expect(await screen.findByText('2 ações aguardando sua confirmação', undefined, LOAD)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Autorizar' })).toBeNull();

    const secondSummary = 'mover a tarefa TER-12 "Revisar o login" do projeto termhub';
    const secondRow = screen.getByRole('checkbox', { name: secondSummary });
    expect(secondRow.props.accessibilityState.checked).toBe(true);
    await fireEvent.press(secondRow);
    expect(screen.getByRole('checkbox', { name: secondSummary }).props.accessibilityState.checked).toBe(false);

    await fireEvent.press(screen.getByRole('button', { name: 'Aprovar selecionadas (1)' }));
    expect(decideMany).toHaveBeenCalledWith([
      { id: 'a-termhub-1', decision: 'approve' },
      { id: 'a-termhub-2', decision: 'deny' },
    ]);

    await fireEvent.press(screen.getByRole('button', { name: 'Ver separadas' }));
    expect(screen.getAllByRole('button', { name: 'Autorizar' })).toHaveLength(2);
  });

  it('Autorizar approves a write card at once, with no PIN sheet (TER-92)', async () => {
    serveChat();
    // Spied, not `stubAction`: the store's own `decide` logic (the thing under test) still runs,
    // it just never reaches the real mock server, so the shared fixture stays pending for later tests.
    const decide = jest.spyOn(stores.api, 'decide').mockResolvedValueOnce(undefined);
    await render(<ConversationScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Autorizar' }, LOAD));
    await waitFor(() => expect(useChatStore.getState().decidingId).toBeNull());
    expect(decide).toHaveBeenCalledWith(expect.anything(), 'a-termhub-1', { decision: 'approve' });
    expect(useSessionStore.getState().pinPrompt).toBeNull();
  });

  it('Autorizar opens the PIN sheet for an irreversible card (TER-92)', async () => {
    serveChat((res) => ({ actions: withAction(res, { class: 'irreversible' }), grants: [] }));
    await render(<ConversationScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Autorizar' }, LOAD));
    expect(useSessionStore.getState().pinPrompt).toEqual({ actionId: 'a-termhub-1', decision: 'approve' });
    await act(() => useSessionStore.getState().cancelPinPrompt());
    expect(useChatStore.getState().decidingId).toBeNull();
  });

  it('offers "Permitir sempre nesta aba" on a pending send_input; it calls decide(id, approve_tab)', async () => {
    serveChat();
    const decide = stubAction('decide');
    await render(<ConversationScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Permitir sempre nesta aba' }, LOAD));
    expect(decide).toHaveBeenCalledWith('a-termhub-1', 'approve_tab');
  });

  it('offers "Permitir sempre neste projeto" on a pending move_task; it calls decide(id, approve_project)', async () => {
    serveChat((res) => ({ actions: res.actions.filter((a) => a.id === 'a-termhub-2') }), true);
    const decide = stubAction('decide');
    await render(<ConversationScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Permitir sempre neste projeto' }, LOAD));
    expect(decide).toHaveBeenCalledWith('a-termhub-2', 'approve_project');
  });

  it("keeps the card's Revogar for an active grant; the count lives in the settings (TER-1039)", async () => {
    serveChat((res) => ({ actions: withAction(res, { status: 'approved' }), grants: [GRANT] }));
    const revokeGrant = stubAction('revokeGrant');
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Revogar' })).toHaveLength(1), LOAD);
    expect(screen.queryByRole('button', { name: /permiss(ão|ões) ativa/ })).toBeNull();
    expect(screen.queryByText(/^Enviando direto para/)).toBeNull();
    const revoke = screen.getAllByRole('button', { name: 'Revogar' });
    expect(revoke).toHaveLength(1);
    await fireEvent.press(revoke[0]!);
    expect(revokeGrant).toHaveBeenCalledWith('g1');
  });

  it('shows a standing grant on the card that created it (TER-386)', async () => {
    serveChat((res) => ({ actions: withAction(res, { status: 'approved' }), grants: [GRANT], project_grants: [], standing_grants: [STANDING_GRANT] }));
    const revokeGrant = stubAction('revokeGrant');
    await render(<ConversationScreen />);
    expect(await screen.findByText('Teclas e texto nas abas liberado neste projeto, sem prazo', undefined, LOAD)).toBeTruthy();
    const revoke = screen.getAllByRole('button', { name: 'Revogar' });
    expect(revoke).toHaveLength(2);
    await fireEvent.press(revoke[1]!);
    expect(revokeGrant).toHaveBeenCalledWith('sg1');
  });

  it('shows the project grant on the card that created it, with Revogar', async () => {
    serveChat((res) => ({ actions: res.actions.filter((a) => a.id === 'a-termhub-2'), grants: [], project_grants: [PROJECT_GRANT] }), true);
    const revokeGrant = stubAction('revokeGrant');
    await render(<ConversationScreen />);
    expect(await screen.findByText(/^Permitido neste projeto/, undefined, LOAD)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Revogar' }));
    expect(revokeGrant).toHaveBeenCalledWith('pg1');
  });

  it('the header holds only Voltar, the title and the cog, which opens the conversation settings (TER-1039)', async () => {
    serveChat((res) => ({ actions: withAction(res, { status: 'approved' }), grants: [GRANT], subagents: [] }));
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    expect(screen.queryByRole('button', { name: /permiss(ão|ões) ativa/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Subagentes/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Nova conversa' })).toBeNull();
    expect(screen.queryByTestId('conversation-settings-dot')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Configurações da conversa' }));
    expect(mockRouter.push).toHaveBeenCalledWith('/chat-settings');
  });

  it('a running subagent puts a dot on the cog', async () => {
    serveChat(() => ({ subagents: [SUBAGENT] }));
    await render(<ConversationScreen />);
    expect(await screen.findByTestId('conversation-settings-dot', undefined, LOAD)).toBeTruthy();
  });

  it('a card whose action carries a subagent shows "Pedido pelo subagente «X»"', async () => {
    serveChat((res) => ({ actions: withAction(res, { subagent: { id: 'sub1', description: 'Buscar CI' } }) }));
    await render(<ConversationScreen />);
    expect(await screen.findByText('Pedido pelo subagente «Buscar CI»', undefined, LOAD)).toBeTruthy();
  });

  it('a grouped card shows the origin line for the action a subagent proposed', async () => {
    serveChat((res) => ({ actions: withAction(res, { subagent: { id: 'sub1', description: 'Buscar CI' } }) }), true);
    await render(<ConversationScreen />);
    await screen.findByText('2 ações aguardando sua confirmação', undefined, LOAD);
    expect(screen.getByText('Pedido pelo subagente «Buscar CI»')).toBeTruthy();
  });

  it('folds a turn\'s settled cards into one closed accordion; a pending card stays out of it (TER-1024)', async () => {
    serveChat(
      (res) => ({
        actions: [
          ...res.actions.map((a) => ({ ...a, status: 'executed' as const, grant_id: 'g1' })),
          { ...res.actions[0]!, id: 'a-pending', status: 'pending' as const, grant_id: null, summary: 'digitar `y` na aba api' },
        ],
        grants: [],
      }),
      true,
    );
    await render(<ConversationScreen />);
    const toggle = await screen.findByRole('button', { name: '2 ações executadas · digitar, mover card' }, LOAD);
    expect(toggle.props.accessibilityState).toMatchObject({ expanded: false });
    expect(screen.queryByText('digitar `npm test` na aba api do projeto termhub, no jarvis')).toBeNull();
    expect(screen.getByText('digitar `y` na aba api')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Autorizar' })).toBeTruthy();

    await fireEvent.press(toggle);
    expect(screen.getByText('digitar `npm test` na aba api do projeto termhub, no jarvis')).toBeTruthy();
  });

  it('a card run under a grant reads "executada · aba confiada"', async () => {
    serveChat((res) => ({ actions: withAction(res, { status: 'executed', grant_id: 'g1' }), grants: [] }));
    await render(<ConversationScreen />);
    expect(await screen.findByText('executada · aba confiada', undefined, LOAD)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Revogar' })).toBeNull();
  });

  it('does not offer it for run_command or answering_permission', async () => {
    serveChat((res) => ({ actions: withAction(res, { tool: 'run_command', summary: 'rodar o comando `ls` na aba api' }), grants: [] }));
    await render(<ConversationScreen />);
    await screen.findByText(/rodar o comando/, undefined, LOAD);
    expect(screen.getByRole('button', { name: 'Autorizar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Permitir sempre nesta aba' })).toBeNull();
  });

  it('does not offer it for a send_input that answers a permission', async () => {
    serveChat((res) => ({ actions: withAction(res, { args: { text: '1', answering_permission: true }, summary: 'responder a permissão na aba api' }), grants: [] }));
    await render(<ConversationScreen />);
    await screen.findByText('responder a permissão na aba api', undefined, LOAD);
    expect(screen.getByRole('button', { name: 'Autorizar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Permitir sempre nesta aba' })).toBeNull();
  });

  it('an empty box offers the microphone; typing turns it into Enviar, which sends and empties the box at once', async () => {
    const sent = jest.spyOn(stores.api, 'sendMessage').mockResolvedValue({ conversation_id: 'c-termhub', user_message_id: 'u', assistant_message_id: 'a' });
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);

    const mic = screen.getByRole('button', { name: 'Gravar áudio' });
    expect(mic.props.accessibilityState.disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Enviar' })).toBeNull();

    await fireEvent.changeText(screen.getByLabelText('Mensagem'), 'como está o deploy?');
    // WhatsApp's single button: with text it is ↑ (TER-1036).
    expect(screen.queryByRole('button', { name: 'Gravar áudio' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Enviar' }));
    expect(sent).toHaveBeenCalledWith(expect.anything(), { text: 'como está o deploy?', project_id: 'p-termhub' });
    expect(screen.getByLabelText('Mensagem').props.value).toBe('');
  });

  it('Ditar (in the + menu) starts a recording; while recording the button reads Parar, and the transcription lands in the box', async () => {
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    await fireEvent.press(screen.getByRole('button', { name: 'Anexar' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Ditar' }));
    expect(mockVoice.start).toHaveBeenCalledTimes(1);

    mockVoice.state = 'recording';
    mockVoice.seconds = 65;
    await act(() => mockOnText!('roda os testes')); // a re-render: the hook's state is read again
    expect(screen.getByLabelText('Mensagem').props.value).toBe('roda os testes');
    expect(screen.getByText('1:05')).toBeTruthy();
    // Listening never sends mid-sentence: ↑ steps aside while recording, even with text in the box.
    expect(screen.queryByRole('button', { name: 'Enviar' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Parar' }));
    expect(mockVoice.stop).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Cancelar gravação' }));
    expect(mockVoice.cancel).toHaveBeenCalledTimes(1);
  });

  it('while the clip is being transcribed the button waits and the status line says so; an error shows under the box', async () => {
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    mockVoice.state = 'transcribing';
    mockVoice.error = 'Falha ao transcrever o áudio';
    // A store change the composer's props follow, so it renders again and reads the hook's new state
    // (a transcription of '' would leave the text as it is, and React would skip the render).
    await act(() => useChatStore.setState({ sending: true }));
    expect(screen.getByText('transcrevendo…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Gravar áudio' }).props.accessibilityState.disabled).toBe(true);
    expect(screen.getByText('Falha ao transcrever o áudio')).toBeTruthy();
  });

  it("shows a sent message's attachments under its text, with their status, and opens an image full screen", async () => {
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    const attachment = { id: 'att1', name: 'relatorio.pdf', mime: 'application/pdf', kind: 'pdf' as const, bytes: 2048, status: 'pending' as const, error_code: null, meta: null, created_at: new Date().toISOString() };
    const image = { ...attachment, id: 'img1', name: 'foto.jpg', mime: 'image/jpeg', kind: 'image' as const, status: 'ready' as const };
    await act(() => addRows([{ ...assistantRow('m-user'), role: 'user', text: 'leia', attachments: [attachment, image] }], []));

    expect(screen.getByText('relatorio.pdf')).toBeTruthy();
    expect(screen.getByText('2 KB')).toBeTruthy();
    expect(screen.getByText('processando…')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Abrir imagem foto.jpg' }));
    expect(await screen.findByRole('button', { name: 'Fechar imagem' })).toBeTruthy();
  });

  it('the box grows with its content between one and six lines, then scrolls; wrapping moves the text above the buttons', async () => {
    await render(<ConversationScreen />);
    const input = await screen.findByLabelText('Mensagem', undefined, LOAD);
    // NativeWind hands the host element an array of styles: flatten before reading.
    const style = () => StyleSheet.flatten(screen.getByLabelText('Mensagem').props.style);
    const scrolls = () => screen.getByLabelText('Mensagem').props.scrollEnabled;
    // The text's frame glides (composer.motion.test.tsx looks at the motion): wait for where it lands.
    const lands = (frame: object) => waitFor(() => expect(getAnimatedStyle(screen.getByTestId('composer-text'))).toMatchObject(frame), SETTLE);
    // One line: no padding of its own, the text between 📎 and the button, on their row. The input
    // has no height set: it sizes itself to its text, between one line and six.
    expect(style()).toMatchObject({ minHeight: 22, maxHeight: 132, lineHeight: 22, padding: 0, paddingTop: 0, paddingBottom: 0 });
    expect(style().height).toBeUndefined();
    expect(screen.getByLabelText('Mensagem').props.textAlignVertical).toBe('top');
    expect(scrolls()).toBe(false);
    await lands(BESIDE_BUTTONS);

    await fireEvent(input, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 66 } } });
    expect(scrolls()).toBe(false);
    await lands({ ...ABOVE_BUTTONS, height: 72 });
    // The input survived the switch: the same host element, not a remount (the keyboard stays up).
    expect(screen.getByLabelText('Mensagem')).toBe(input);

    await fireEvent(input, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 400 } } });
    expect(scrolls()).toBe(true);
    await lands({ height: 138 });
    await fireEvent(input, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 10 } } });
    expect(scrolls()).toBe(false);
    // Still above: the text only goes back beside the buttons once the box is emptied.
    await lands({ ...ABOVE_BUTTONS, height: 28 });
  });

  it('sending a long message brings the box back to one line, beside the buttons', async () => {
    jest.spyOn(stores.api, 'sendMessage').mockResolvedValue({ conversation_id: 'c-termhub', user_message_id: 'u', assistant_message_id: 'a' });
    await render(<ConversationScreen />);
    const input = await screen.findByLabelText('Mensagem', undefined, LOAD);
    await fireEvent.changeText(input, 'uma mensagem longa '.repeat(30));
    await fireEvent(input, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 400 } } });
    expect(screen.getByLabelText('Mensagem').props.scrollEnabled).toBe(true);
    await waitFor(() => expect(getAnimatedStyle(screen.getByTestId('composer-text'))).toMatchObject(ABOVE_BUTTONS), SETTLE);

    await fireEvent.press(screen.getByRole('button', { name: 'Enviar' }));
    expect(screen.getByLabelText('Mensagem').props.value).toBe('');
    expect(screen.getByLabelText('Mensagem').props.scrollEnabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Gravar áudio' })).toBeTruthy();
    await waitFor(() => expect(getAnimatedStyle(screen.getByTestId('composer-text'))).toMatchObject(BESIDE_BUTTONS), SETTLE);
  });

  it('leaves no room under the composer while the keyboard is down', async () => {
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    expect((getAnimatedStyle(screen.getByTestId('conversation-body')) as { paddingBottom: number }).paddingBottom).toBe(0);
  });

  it('keeps the composer on the keyboard through show, a QuickType frame change, a drag-dismiss and a reopen (TER-1022)', async () => {
    // Host views' native methods are jest mocks shared by every view: this one says the conversation
    // runs from 91 pt down the screen to 34 pt above its bottom (the home indicator).
    const SCREEN = Dimensions.get('screen').height;
    const nativeMethods = require('@react-native/jest-preset/jest/MockNativeMethods').default as { measureInWindow: jest.Mock };
    nativeMethods.measureInWindow.mockImplementation((cb: (x: number, y: number, w: number, h: number) => void) => cb(0, 91, 390, SCREEN - 34 - 91));
    const keyboard = (name: string, height: number, screenY = SCREEN - height) =>
      act(() => {
        DeviceEventEmitter.emit(name, {
          duration: 0,
          easing: 'keyboard',
          startCoordinates: { screenX: 0, screenY: SCREEN, width: 390, height: 0 },
          endCoordinates: { screenX: 0, screenY, width: 390, height },
          isEventFromThisApp: true,
        });
      });
    const padding = () => (getAnimatedStyle(screen.getByTestId('conversation-body')) as { paddingBottom: number }).paddingBottom;
    try {
      await render(<ConversationScreen />);
      await screen.findByText(SEEDED_USER, undefined, LOAD);
      await keyboard('keyboardWillShow', 291);
      await waitFor(() => expect(padding()).toBe(291 - 34));
      await keyboard('keyboardWillChangeFrame', 335);
      await waitFor(() => expect(padding()).toBe(335 - 34));
      // Dragging the thread takes the keyboard off screen; iOS may say so with a frame change alone.
      await keyboard('keyboardWillChangeFrame', 335, SCREEN);
      await waitFor(() => expect(padding()).toBe(0));
      await keyboard('keyboardWillShow', 335);
      await waitFor(() => expect(padding()).toBe(335 - 34));
      await keyboard('keyboardWillHide', 335, SCREEN);
      await waitFor(() => expect(padding()).toBe(0));
    } finally {
      nativeMethods.measureInWindow.mockReset();
    }
  });

  it('keeps nothing empty under the box: the dictation error and notice lines only show with text', async () => {
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    expect(screen.queryByText('Nenhuma fala reconhecida')).toBeNull();
    mockVoice.notice = 'Nenhuma fala reconhecida';
    await act(() => useChatStore.setState({ sending: true }));
    expect(screen.getByText('Nenhuma fala reconhecida')).toBeTruthy();
  });

  it('the account-wide chat, with no machine chosen, says so and offers the host sheet, which sets the machine and account', async () => {
    mockId = 'general';
    const setHost = stubAction('setHost');
    await render(<ConversationScreen />);
    expect(await screen.findByText('Chat geral', undefined, LOAD)).toBeTruthy();
    await waitFor(() => expect(useChatStore.getState().conversations['']?.loaded).toBe(true), LOAD);
    await act(async () => {
      const slot = useChatStore.getState().conversations['']!;
      useChatStore.setState({
        conversations: { ...useChatStore.getState().conversations, '': { ...slot, host: { kind: 'not_chosen', machines: [{ id: 'm-jarvis', name: 'jarvis' }, { id: 'm-hulk', name: 'hulk' }], sessionAtStake: false } } },
      });
    });
    expect(screen.getByText('Você tem mais de uma máquina: escolha em qual o chat vai rodar.')).toBeTruthy();

    await fireEvent.press(await screen.findByRole('button', { name: 'Trocar máquina ou conta' }, LOAD));
    expect(await screen.findByText('hulk', undefined, LOAD)).toBeTruthy();
    expect(screen.getByText('offline')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Claude Pedro · jarvis' }));
    expect(setHost).toHaveBeenCalledWith('m-jarvis', 'acc-1');
  });

  it('an unknown route opens the account-wide chat and says the conversation was not found', async () => {
    mockId = 'c-nowhere';
    await render(<ConversationScreen />);
    expect(await screen.findByText('Conversa não encontrada.', undefined, LOAD)).toBeTruthy();
    expect(screen.getByText('Chat geral')).toBeTruthy();
  });

  it('"Voltar" goes back when there is a screen behind, and to the tabs when the conversation is the only one (a deep link followed after unlock)', async () => {
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);

    mockRouter.canGoBack.mockReturnValue(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Voltar' }));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();

    mockRouter.canGoBack.mockReturnValue(false);
    await fireEvent.press(screen.getByRole('button', { name: 'Voltar' }));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    // The tabs' index is Home now (TER-541): a conversation falls back to the list it belongs to.
    expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)/chats');
  });

  const QUESTION_BASE = { tab_id: 't-api', tab_name: 'api', error_code: null, created_at: new Date().toISOString(), answered_at: null, closed_at: null };
  const OPEN_CHOICE = { ...QUESTION_BASE, id: 'q1', kind: 'choice', status: 'open', answer: null, payload: { questions: [{ question: 'Qual banco usamos nos testes?', header: 'Banco', multi_select: false, options: [{ label: 'Postgres', description: 'O mesmo da produção.', recommended: true }, { label: 'SQLite', description: '', recommended: false }] }] } } as TTabQuestion;
  const OPEN_PERMISSION = { ...QUESTION_BASE, id: 'q2', kind: 'permission', status: 'open', answer: null, payload: { tool_name: 'Bash' } } as TTabQuestion;
  const TWO_QUESTIONS = {
    ...QUESTION_BASE,
    id: 'q3',
    kind: 'choice',
    status: 'open',
    answer: null,
    payload: {
      questions: [
        { question: 'Qual banco usamos nos testes?', header: 'Banco', multi_select: false, options: [{ label: 'Postgres', description: 'O mesmo da produção.', recommended: true }, { label: 'SQLite', description: '', recommended: false }] },
        { question: 'Qual runner?', header: 'Runner', multi_select: false, options: [{ label: 'Vitest', description: '', recommended: false }, { label: 'Jest', description: '', recommended: false }] },
      ],
    },
  } as TTabQuestion;

  /** Serves the open project's `GET chat` with these tab questions. */
  function serveQuestions(questions: TTabQuestion[]) {
    const real = stores.api.chat.bind(stores.api);
    jest.spyOn(stores.api, 'chat').mockImplementation(async (auth, projectId) => {
      const res = await real(auth, projectId);
      return projectId === 'p-termhub' ? { ...res, tab_questions: questions } : res;
    });
  }

  it('renders a tab\'s question; picking an option and Responder answers it', async () => {
    serveQuestions([OPEN_CHOICE]);
    const answer = stubAction('answerTabQuestion');
    await render(<ConversationScreen />);
    expect(await screen.findByText('Qual banco usamos nos testes?', undefined, LOAD)).toBeTruthy();
    expect(screen.getByText('A aba «api» perguntou')).toBeTruthy();
    expect(screen.getByText('Recomendada')).toBeTruthy();
    await fireEvent.press(screen.getByRole('radio', { name: 'Postgres, recomendada' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Responder' }));
    expect(answer).toHaveBeenCalledWith('q1', { answers: [{ selected: [0] }] });
  });

  it("dragging a tab's question card answers it with a reference to the card (TER-849)", async () => {
    serveQuestions([OPEN_CHOICE]);
    const sent = jest.spyOn(stores.api, 'sendMessage').mockReturnValue(new Promise(() => undefined));
    await render(<ConversationScreen />);
    const card = await screen.findByTestId('tab-question-q1', undefined, LOAD);
    const row = screen.getAllByTestId('swipe-to-reply-row').find((r) => within(r).queryByTestId('tab-question-q1'))!;
    expect(within(row).getByTestId('tab-question-q1')).toBe(card);
    await fireEvent(row, 'accessibilityAction', { nativeEvent: { actionName: 'reply' } });
    expect(screen.getByText('Respondendo à pergunta da aba')).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText('Mensagem'), 'Postgres, como na produção');
    await fireEvent.press(screen.getByRole('button', { name: 'Enviar' }));
    expect(sent).toHaveBeenCalledWith(expect.anything(), { text: 'Postgres, como na produção', project_id: 'p-termhub', reply_to_card: { kind: 'tab_question', id: 'q1' } });
    expect(await screen.findByRole('button', { name: 'Ver card original: Pergunta da aba, Qual banco usamos nos testes?' })).toBeTruthy();
    useChatStore.setState({ sending: false });
  });

  it('"Outra resposta" answers with the text', async () => {
    serveQuestions([OPEN_CHOICE]);
    const answer = stubAction('answerTabQuestion');
    await render(<ConversationScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Outra resposta', undefined, LOAD), 'Os dois');
    await fireEvent.press(screen.getByRole('button', { name: 'Responder' }));
    expect(answer).toHaveBeenCalledWith('q1', { answers: [{ selected: [], text: 'Os dois' }] });
  });

  it('a permission card shows the live excerpt; Permitir, Negar and Negar e dizer… answer it', async () => {
    serveQuestions([OPEN_PERMISSION]);
    jest.spyOn(stores.api, 'tabQuestionScreen').mockResolvedValue({ text: 'Bash command\n  npm test\nDo you want to proceed?' });
    const answer = stubAction('answerTabQuestion');
    await render(<ConversationScreen />);
    expect(await screen.findByText('A aba «api» pede permissão para usar «Bash»', undefined, LOAD)).toBeTruthy();
    // Expanded by default: the tool's name alone does not say what is about to run.
    expect(await screen.findByText(/Do you want to proceed\?/, undefined, LOAD)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Tela da aba' }));
    expect(screen.queryByText(/Do you want to proceed\?/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Tela da aba' }));
    expect(screen.getByText(/Do you want to proceed\?/)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Permitir' }));
    expect(answer).toHaveBeenLastCalledWith('q2', { allow: true });
    await fireEvent.press(screen.getByRole('button', { name: 'Negar' }));
    expect(answer).toHaveBeenLastCalledWith('q2', { allow: false });
    await fireEvent.press(screen.getByRole('button', { name: 'Negar e dizer…' }));
    await fireEvent.changeText(screen.getByLabelText('O que dizer à aba'), 'use pnpm');
    // Scoped to the card: the composer has its own "Enviar" button on screen at the same time.
    await fireEvent.press(within(screen.getByTestId('tab-question-q2')).getByRole('button', { name: 'Enviar' }));
    expect(answer).toHaveBeenLastCalledWith('q2', { allow: false, text: 'use pnpm' });
  });

  it.each([
    [{ ...OPEN_CHOICE, id: 'closed-0', status: 'answered', answer: { answers: [{ selected: [1] }] } } as TTabQuestion, '«api» · Qual banco usamos nos testes? · respondida', ['Qual banco usamos nos testes? → SQLite', 'Respondida']],
    [{ ...OPEN_PERMISSION, id: 'closed-1', status: 'answered_in_tab' } as TTabQuestion, '«api» · Bash · respondida na aba', ['Respondida na aba']],
    [{ ...OPEN_PERMISSION, id: 'closed-2', status: 'expired' } as TTabQuestion, '«api» · Bash · encerrada, a aba foi fechada', ['Encerrada — a aba foi fechada']],
    [{ ...OPEN_PERMISSION, id: 'closed-4', status: 'expired', error_code: 'DISMISSED' } as TTabQuestion, '«api» · Bash · dispensada', ['Dispensada']],
    [{ ...OPEN_PERMISSION, id: 'closed-3', status: 'failed', error_code: 'MACHINE_OFFLINE', answer: { allow: true } } as TTabQuestion, '«api» · Bash · falhou', ['Permitido', 'Falhou — a máquina está offline']],
  ])('a closed tab question is one compact line, read-only, and opens to say how it ended (%#)', async (q, line, texts) => {
    serveQuestions([q]);
    await render(<ConversationScreen />);
    // Folded into one neutral line (TER-1108); the whole card is behind the tap.
    expect(await screen.findByText(line, undefined, LOAD)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Ver detalhes' }));
    for (const t of texts) expect(screen.getByText(t)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Responder' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Permitir' })).toBeNull();
  });

  it('consecutive settled tab cards fold into one accordion, closed by default, and open to their lines (TER-1108)', async () => {
    const codex = (id: string, n: number) => ({ ...OPEN_PERMISSION, id, tab_name: 'codex · ChatGPT', status: 'answered_in_tab', payload: { tool_name: 'Bash', agent: 'codex', question: `Posso rodar o passo ${n}?` }, created_at: new Date(Date.now() + n * 1000).toISOString() }) as TTabQuestion;
    serveQuestions([codex('cx-1', 1), codex('cx-2', 2), codex('cx-3', 3), codex('cx-4', 4)]);
    await render(<ConversationScreen />);
    const toggle = await screen.findByRole('button', { name: '4 permissões do Codex respondidas na aba' }, LOAD);
    expect(screen.queryByText('«codex · ChatGPT» · Bash · respondida na aba')).toBeNull();
    await fireEvent.press(toggle);
    expect(screen.getAllByText('«codex · ChatGPT» · Bash · respondida na aba')).toHaveLength(4);
    expect(screen.queryByText('Posso rodar o passo 1?')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Permitir' })).toBeNull();
  });

  const OPEN_SUGGESTION = { id: 's1', tab_id: 't-api', tab_name: 'api', kind: 'suggestion', payload: { text: '', context: 'Quer que eu faça o deploy?', agent: 'codex' }, status: 'open', answer: null, error_code: null, created_at: new Date().toISOString(), answered_at: null, closed_at: null } as TTabSuggestion;
  /** A Claude Code next-prompt suggestion, retired by TER-1222: a row of it (kept from before) never renders. */
  const CLAUDE_SUGGESTION = { ...OPEN_SUGGESTION, id: 's-claude', payload: { text: 'commit it' } } as TTabSuggestion;

  /** Serves the open project's `GET chat` with these tab suggestions. */
  function serveSuggestions(suggestions: TTabSuggestion[]) {
    const real = stores.api.chat.bind(stores.api);
    jest.spyOn(stores.api, 'chat').mockImplementation(async (auth, projectId) => {
      const res = await real(auth, projectId);
      return projectId === 'p-termhub' ? { ...res, tab_suggestions: suggestions } : res;
    });
  }

  const OPEN_LIMIT: TTabLimit = {
    id: 'l1',
    tab_id: 't-api',
    tab_name: 'api',
    payload: { account: { id: 'acc-1', label: 'Claude Pedro' }, machine: { id: 'm-jarvis', name: 'jarvis' }, resets_at: null, candidates: [{ id: 'acc-2', label: 'Claude Trabalho' }] },
    status: 'open',
    result: null,
    created_at: new Date().toISOString(),
    closed_at: null,
  };

  /** Serves the open project's `GET chat` with these usage-limit cards. */
  function serveLimits(limits: TTabLimit[]) {
    const real = stores.api.chat.bind(stores.api);
    jest.spyOn(stores.api, 'chat').mockImplementation(async (auth, projectId) => {
      const res = await real(auth, projectId);
      return projectId === 'p-termhub' ? { ...res, tab_limits: limits } : res;
    });
  }

  it('renders a usage-limit card in the thread; its buttons answer it, and its error shows in it (TER-589)', async () => {
    serveLimits([OPEN_LIMIT]);
    const answer = stubAction('answerTabLimit');
    await render(<ConversationScreen />);
    expect(await screen.findByText('Limite de uso da conta', undefined, LOAD)).toBeTruthy();
    expect(screen.getByText('A conta Claude Pedro da aba api atingiu o limite de uso (cota de tokens esgotada). A troca automática está desligada na máquina jarvis.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Trocar para Claude Trabalho' }));
    expect(answer).toHaveBeenCalledWith('l1', 'acc-2');
    await fireEvent.press(screen.getByRole('button', { name: 'Esperar' }));
    expect(answer).toHaveBeenLastCalledWith('l1', null);
    await act(async () => useChatStore.setState({ limitErrors: { l1: 'A máquina jarvis está offline' } }));
    expect(within(screen.getByTestId('tab-limit-l1')).getByText('A máquina jarvis está offline')).toBeTruthy();
  });

  it('a closed usage-limit card says how it ended and offers nothing', async () => {
    serveLimits([{ ...OPEN_LIMIT, status: 'swapped', result: 'acc-2' }]);
    await render(<ConversationScreen />);
    expect(await screen.findByText('Conta trocada para Claude Trabalho.', undefined, LOAD)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Esperar' })).toBeNull();
  });

  it('the account-wide chat keeps its host line hidden while ready, and never offers the project row', async () => {
    mockId = 'general';
    await render(<ConversationScreen />);
    expect(await screen.findByText('Chat geral', undefined, LOAD)).toBeTruthy();
    await waitFor(() => expect(useChatStore.getState().conversations['']?.loaded).toBe(true), LOAD);
    expect(screen.queryByText(/Esta conversa roda na máquina/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Conta e modelo' })).toBeNull();
  });

  it("renders a tab's Codex reply card; Enviar sends the typed answer, Dispensar dismisses; a Claude suggestion does not render (TER-1222)", async () => {
    serveSuggestions([OPEN_SUGGESTION, CLAUDE_SUGGESTION]);
    const sendSuggestion = stubAction('sendTabSuggestion');
    const dismissSuggestion = stubAction('dismissTabSuggestion');
    await render(<ConversationScreen />);
    expect(await screen.findByText('«api» terminou — o Codex perguntou:', undefined, LOAD)).toBeTruthy();
    expect(screen.getByText('Responda aqui ou na aba.')).toBeTruthy();
    expect(screen.queryByTestId('tab-suggestion-s-claude')).toBeNull();
    expect(screen.queryByDisplayValue('commit it')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Sua resposta'), '  sim, pode fazer ');
    // Scoped to the card: the composer has its own "Enviar" button on screen at the same time.
    await fireEvent.press(within(screen.getByTestId('tab-suggestion-s1')).getByRole('button', { name: 'Enviar' }));
    expect(sendSuggestion).toHaveBeenCalledWith('s1', 'sim, pode fazer');
    await fireEvent.press(screen.getByRole('button', { name: 'Dispensar' }));
    expect(dismissSuggestion).toHaveBeenCalledWith('s1');
  });

  it.each([
    [{ ...OPEN_SUGGESTION, status: 'answered', answer: { text: 'sim, pode fazer' } } as TTabSuggestion, ['«api» perguntou; você respondeu:', 'sim, pode fazer', 'Enviada']],
    [{ ...OPEN_SUGGESTION, status: 'dismissed' } as TTabSuggestion, ['«api» perguntou:', 'Dispensada']],
    [{ ...OPEN_SUGGESTION, status: 'answered_in_tab' } as TTabSuggestion, ['«api» perguntou:', 'Respondida na aba']],
  ])('a closed suggestion is read-only and says how it ended (%#)', async (s, texts) => {
    serveSuggestions([s]);
    await render(<ConversationScreen />);
    for (const t of texts) expect(await screen.findByText(t, undefined, LOAD)).toBeTruthy();
    expect(screen.queryByLabelText('Sua resposta')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Dispensar' })).toBeNull();
  });

  it('a11y: question tabs say which is selected; options name the recommended one and read their description as a hint (spec 2026-09-26 §4.12)', async () => {
    serveQuestions([TWO_QUESTIONS]);
    await render(<ConversationScreen />);
    expect(await screen.findByRole('tab', { name: 'Banco', selected: true }, LOAD)).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Runner', selected: false })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Postgres, recomendada' }).props.accessibilityHint).toBe('O mesmo da produção.');
    expect(screen.getByRole('radio', { name: 'SQLite' }).props.accessibilityHint).toBeUndefined();
    await fireEvent.press(screen.getByRole('tab', { name: 'Runner' }));
    expect(screen.getByRole('tab', { name: 'Runner', selected: true })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Vitest' })).toBeTruthy();
  });

  it('each question card shows its own error, and only the card in flight is busy (spec 2026-09-26 §4.13)', async () => {
    serveQuestions([OPEN_CHOICE, OPEN_PERMISSION]);
    await render(<ConversationScreen />);
    await screen.findByText('Qual banco usamos nos testes?', undefined, LOAD);
    await act(async () => useChatStore.setState({ questionErrors: { q2: 'A pergunta mudou na aba' }, answeringQuestionIds: ['q1'] }));
    expect(within(screen.getByTestId('tab-question-q2')).getByText('A pergunta mudou na aba')).toBeTruthy();
    expect(within(screen.getByTestId('tab-question-q1')).queryByText('A pergunta mudou na aba')).toBeNull();
    expect(within(screen.getByTestId('tab-question-q1')).getByRole('radio', { name: 'SQLite', disabled: true })).toBeTruthy();
    expect(within(screen.getByTestId('tab-question-q2')).getByRole('button', { name: 'Permitir', disabled: false })).toBeTruthy();
  });

  it('a suggestion card shows the message it answers, collapsed to its last paragraph, and its own error', async () => {
    serveSuggestions([{ ...OPEN_SUGGESTION, payload: { text: '', context: 'Criei o arquivo notes.txt.\n\nQuer que eu faça o commit?', agent: 'codex' } } as TTabSuggestion]);
    await render(<ConversationScreen />);
    expect(await screen.findByText('Quer que eu faça o commit?', undefined, LOAD)).toBeTruthy();
    expect(screen.queryByText(/Criei o arquivo/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Ver mensagem inteira' }));
    expect(screen.getByText(/Criei o arquivo notes\.txt\./)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Recolher' }));
    expect(screen.queryByText(/Criei o arquivo/)).toBeNull();
    await act(async () => useChatStore.setState({ suggestionErrors: { s1: 'A sugestão mudou na aba' } }));
    expect(within(screen.getByTestId('tab-suggestion-s1')).getByText('A sugestão mudou na aba')).toBeTruthy();
  });

  it('a row whose send failed shows the reason and "Tentar de novo", which calls retrySend', async () => {
    const retrySend = stubAction('retrySend');
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    await act(() =>
      addRows([{ id: 'local:1', conversation_id: 'c-termhub', role: 'user', text: 'oi de novo', usage: null, error_code: null, created_at: new Date().toISOString(), local: 'failed', local_error: 'A máquina do chat está offline.' }], []),
    );
    expect(screen.getByText('oi de novo')).toBeTruthy();
    expect(screen.getByText('A máquina do chat está offline.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(retrySend).toHaveBeenCalledWith('local:1');
  });

  it('the box empties as soon as Enviar is pressed and gets its text back when the send fails', async () => {
    let reject!: (e: unknown) => void;
    jest.spyOn(stores.api, 'sendMessage').mockImplementation(() => new Promise((_, r) => { reject = r; }));
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);

    await fireEvent.changeText(screen.getByLabelText('Mensagem'), 'oi');
    await fireEvent.press(screen.getByRole('button', { name: 'Enviar' }));
    expect(screen.getByLabelText('Mensagem').props.value).toBe('');
    await act(async () => {
      reject(new ApiError(409, 'HOST_OFFLINE', 'A máquina do chat está offline.'));
    });
    expect(screen.getByLabelText('Mensagem').props.value).toBe('oi');
  });
});

describe('Conversa: pending cards at hand (spec 2026-09-30 TER-477)', () => {
  const SECOND = 'mover a tarefa TER-12 "Revisar o login" do projeto termhub';

  it('shows the pending bar above the composer; a line scrolls the thread to the card that holds it', async () => {
    serveChat(undefined, true);
    const scrollToIndex = jest.spyOn(FlatList.prototype, 'scrollToIndex').mockImplementation(() => undefined);
    await render(<ConversationScreen />);
    expect(await screen.findByText('2 ações aguardando sua confirmação', undefined, LOAD)).toBeTruthy();
    // Nothing else waits in the seed: the two confirmations.
    await fireEvent.press(within(screen.getByTestId('pending-bar')).getByRole('button', { name: /2 pendentes$/ }));
    await fireEvent.press(within(screen.getByTestId('pending-bar')).getByText(SECOND));
    // Both are in one group card: the line finds the group that holds its id.
    const data = screen.getByTestId('conversation-thread').props.data as { kind: string }[];
    const index = data.findIndex((e) => e.kind === 'action_group');
    expect(index).toBeGreaterThanOrEqual(0);
    expect(scrollToIndex).toHaveBeenCalledWith({ index, viewPosition: 0.5, animated: true });
    // The bar folds after the jump.
    expect(within(screen.getByTestId('pending-bar')).queryByText(SECOND)).toBeNull();
  });

  it('"Aprovar as reversíveis (2)" approves both writes through decideMany', async () => {
    serveChat(undefined, true);
    const decideMany = stubAction('decideMany');
    await render(<ConversationScreen />);
    await screen.findByText('2 ações aguardando sua confirmação', undefined, LOAD);
    await fireEvent.press(within(screen.getByTestId('pending-bar')).getByRole('button', { name: /2 pendentes$/ }));
    await fireEvent.press(screen.getByRole('button', { name: 'Aprovar as reversíveis (2)' }));
    expect(decideMany).toHaveBeenCalledWith([
      { id: 'a-termhub-1', decision: 'approve' },
      { id: 'a-termhub-2', decision: 'approve' },
    ]);
  });

  it('no bar while nothing waits', async () => {
    serveChat((res) => ({ actions: withAction(res, { status: 'executed' }) }));
    await render(<ConversationScreen />);
    await screen.findByText('executada', undefined, LOAD);
    expect(screen.queryByTestId('pending-bar')).toBeNull();
  });

  it('an expired card offers "Propor de novo", which sends "Proponha de novo: <summary>" in this conversation', async () => {
    serveChat((res) => ({ actions: withAction(res, { status: 'failed', error_code: 'TAB_GONE' }) }));
    const send = stubAction('send');
    await render(<ConversationScreen />);
    expect(await screen.findByText('expirou: a aba foi fechada', undefined, LOAD)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Propor de novo' }));
    expect(send).toHaveBeenCalledWith('Proponha de novo: digitar `npm test` na aba api do projeto termhub, no jarvis');
  });
});

describe('ConversationView (iPad, spec 2026-09-28 §2.3/§2.4)', () => {
  it('embedded: shows the thread without a "Voltar" button', async () => {
    await render(<ConversationView routeId="p-termhub" embedded />);
    expect(await screen.findByText(SEEDED_USER, undefined, { timeout: 15_000 })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Voltar' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Configurações da conversa' })).toBeTruthy();
  });

  it('as the route: keeps "Voltar"', async () => {
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, { timeout: 15_000 });
    expect(screen.getByRole('button', { name: 'Voltar' })).toBeTruthy();
  });

  it('centres the thread and the composer in a readable column; the list itself fills the pane', async () => {
    await render(<ConversationView routeId="p-termhub" embedded />);
    await screen.findByText(SEEDED_USER, undefined, { timeout: 15_000 });
    const list = screen.getByTestId('conversation-thread');
    expect(StyleSheet.flatten(list.props.contentContainerStyle)).toMatchObject({ width: '100%', maxWidth: 720, alignSelf: 'center' });
    expect(StyleSheet.flatten(list.props.style)?.maxWidth).toBeUndefined();
    expect(StyleSheet.flatten(screen.getByTestId('conversation-composer-column').props.style)).toMatchObject({ width: '100%', maxWidth: 720, alignSelf: 'center' });
  });
});

describe('replies (TER-447)', () => {
  it('answering a message quotes it in the composer and sends the reference; the preview goes with the text', async () => {
    // Held open: the optimistic row is what shows the quote while the server has not answered.
    const sent = jest.spyOn(stores.api, 'sendMessage').mockReturnValue(new Promise(() => undefined));
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    const answer = useChatStore.getState().conversations['p-termhub']!.messages.find((m) => m.text === SEEDED_ASSISTANT)!;
    const rows = screen.getAllByTestId('swipe-to-reply-row');
    const row = rows.find((r) => within(r).queryAllByTestId('markdown').some((n) => n.props.children === SEEDED_ASSISTANT))!;
    await fireEvent(row, 'accessibilityAction', { nativeEvent: { actionName: 'reply' } });
    expect(screen.getByText('Respondendo a Concierge')).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText('Mensagem'), 'roda de novo');
    await fireEvent.press(screen.getByRole('button', { name: 'Enviar' }));
    expect(sent).toHaveBeenCalledWith(expect.anything(), { text: 'roda de novo', project_id: 'p-termhub', reply_to_id: answer.id });
    expect(screen.queryByText('Respondendo a Concierge')).toBeNull();
    // The new row shows what it answers, above its text, from the moment it is sent.
    expect(await screen.findByRole('button', { name: /^Ver mensagem original: Concierge,/ })).toBeTruthy();
    useChatStore.setState({ sending: false });
  });

  it('dragging a confirmation card answers it with a reference to the card (TER-849)', async () => {
    serveChat();
    const sent = jest.spyOn(stores.api, 'sendMessage').mockReturnValue(new Promise(() => undefined));
    await render(<ConversationScreen />);
    const summary = await screen.findByText('digitar `npm test` na aba api do projeto termhub, no jarvis', undefined, LOAD);
    const row = screen.getAllByTestId('swipe-to-reply-row').find((r) => within(r).queryByText('digitar `npm test` na aba api do projeto termhub, no jarvis'))!;
    expect(within(row).getByText('digitar `npm test` na aba api do projeto termhub, no jarvis')).toBe(summary);
    await fireEvent(row, 'accessibilityAction', { nativeEvent: { actionName: 'reply' } });
    expect(screen.getByText('Respondendo à confirmação')).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText('Mensagem'), 'por que essa aba?');
    await fireEvent.press(screen.getByRole('button', { name: 'Enviar' }));
    expect(sent).toHaveBeenCalledWith(expect.anything(), { text: 'por que essa aba?', project_id: 'p-termhub', reply_to_card: { kind: 'action', id: 'a-termhub-1' } });
    expect(await screen.findByRole('button', { name: 'Ver card original: Confirmação, digitar npm test na aba api do projeto termhub, no jarvis' })).toBeTruthy();
    useChatStore.setState({ sending: false });
  });

  it("a tap on a card's quote scrolls to the card; one no longer in the thread says so", async () => {
    serveChat();
    const scroll = jest.spyOn(require('react-native').FlatList.prototype, 'scrollToIndex').mockImplementation(() => undefined);
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    await act(async () =>
      addRows(
        [
          { id: 'r1', conversation_id: 'c-termhub', role: 'user', text: 'e isso?', usage: null, error_code: null, created_at: at(1), reply_to: { id: null, role: 'assistant', excerpt: 'digitar npm test', card: { kind: 'action', id: 'a-termhub-1' } } },
          { id: 'r2', conversation_id: 'c-termhub', role: 'user', text: 'e aquela?', usage: null, error_code: null, created_at: at(2), reply_to: { id: null, role: 'assistant', excerpt: 'Qual cor?', card: { kind: 'tab_question', id: 'gone' } } },
        ],
        [],
      ),
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'Ver card original: Confirmação, digitar npm test' }));
    expect(scroll).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Ver card original: Pergunta da aba, Qual cor?' }));
    expect(screen.getByText('Card original indisponível')).toBeTruthy();
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('a tap on a quote scrolls to the original; one that is not loaded says so', async () => {
    const scroll = jest.spyOn(require('react-native').FlatList.prototype, 'scrollToIndex').mockImplementation(() => undefined);
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    const original = useChatStore.getState().conversations['p-termhub']!.messages.find((m) => m.text === SEEDED_ASSISTANT)!;
    await act(async () =>
      addRows(
        [
          { id: 'r1', conversation_id: 'c-termhub', role: 'user', text: 'e isso?', usage: null, error_code: null, created_at: at(1), reply_to: { id: original.id, role: 'assistant', excerpt: 'A aba api está esperando' } },
          { id: 'r2', conversation_id: 'c-termhub', role: 'user', text: 'e aquela?', usage: null, error_code: null, created_at: at(2), reply_to: { id: 'antiga', role: 'user', excerpt: 'uma antiga' } },
        ],
        [],
      ),
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'Ver mensagem original: Concierge, A aba api está esperando' }));
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ viewPosition: 0.5, animated: true }));
    expect(screen.queryByText('Mensagem original indisponível')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Ver mensagem original: Você, uma antiga' }));
    expect(screen.getByText('Mensagem original indisponível')).toBeTruthy();
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('✕ drops the reply, and so does leaving the conversation', async () => {
    const { rerender } = await render(<ConversationView routeId="p-termhub" />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    const row = screen.getAllByTestId('swipe-to-reply-row')[0]!;
    await fireEvent(row, 'accessibilityAction', { nativeEvent: { actionName: 'reply' } });
    expect(screen.getByLabelText('Cancelar resposta')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Cancelar resposta'));
    expect(screen.queryByLabelText('Cancelar resposta')).toBeNull();

    await fireEvent(screen.getAllByTestId('swipe-to-reply-row')[0]!, 'accessibilityAction', { nativeEvent: { actionName: 'reply' } });
    expect(screen.getByLabelText('Cancelar resposta')).toBeTruthy();
    await rerender(<ConversationView routeId="general" />);
    await waitFor(() => expect(screen.queryByLabelText('Cancelar resposta')).toBeNull(), LOAD);
  });
});

describe('Conversa: the answer reads last (TER-984)', () => {
  /** Adds rows and a card to the open project's thread, as the socket's events would. */
  function addTurn(rows: ChatMessage[], cards: TChatAction[]) {
    const s = useChatStore.getState();
    const slot = s.conversations['p-termhub']!;
    useChatStore.setState({ conversations: { ...s.conversations, 'p-termhub': { ...slot, messages: [...slot.messages, ...rows], actions: [...slot.actions, ...cards] } } });
  }
  const granted = (id: string, created_at: string): TChatAction => ({
    id,
    tool: 'send_input',
    args: { tab_id: 't-app', text: 'Mensagem do Pedro' },
    class: 'write',
    status: 'executed',
    machine_id: 'm-jarvis',
    project_id: 'p-termhub',
    tab_id: 't-app',
    grant_id: 'g1',
    summary: 'digitar `Mensagem do Pedro…\nresto` na aba App',
    created_at,
  });

  it('a call granted mid-turn sits compact above the answer of its turn: the answer is the end of the thread', async () => {
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    // The answer's row is made empty when the turn starts, before the call it runs.
    await act(async () => addTurn([assistantRow('m-otas', { text: 'Publicado.', created_at: at(10) })], [granted('a-otas', at(20))]));

    const data = screen.getByTestId('conversation-thread').props.data as Array<{ kind: string; message?: { id: string }; action?: { id: string } }>;
    // Inverted: index 0 is the end of the thread.
    expect(data[0]).toMatchObject({ kind: 'message', message: { id: 'm-otas' } });
    expect(data[1]).toMatchObject({ kind: 'action', action: { id: 'a-otas' } });
    expect(screen.getByText('executada · aba confiada')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ver detalhes' })).toBeTruthy();
  });

  it('scrolled up, a new row raises "↓ 1 nova mensagem", which takes the reader back to the end', async () => {
    const toOffset = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(() => undefined);
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    const list = screen.getByTestId('conversation-thread');

    // At the end, nothing is announced: the reader sees what arrives.
    await act(async () => addTurn([assistantRow('m-near', { text: 'primeira', created_at: at(10) })], []));
    expect(screen.queryByTestId('conversation-unread')).toBeNull();

    await fireEvent.scroll(list, { nativeEvent: { contentOffset: { y: 600 }, contentSize: { height: 2000, width: 400 }, layoutMeasurement: { height: 600, width: 400 } } });
    await act(async () => addTurn([assistantRow('m-far', { text: 'segunda', created_at: at(20) })], []));
    await fireEvent.press(await screen.findByText('↓ 1 nova mensagem'));
    expect(toOffset).toHaveBeenCalledWith({ offset: 0, animated: true });
    expect(screen.queryByTestId('conversation-unread')).toBeNull();
  });
});

describe('Conversa: the reading position holds when rows arrive (TER-1001)', () => {
  const scrollTo = (y: number) => ({ nativeEvent: { contentOffset: { y }, contentSize: { height: 2000, width: 400 }, layoutMeasurement: { height: 600, width: 400 } } });

  /** Every way the screen could move the list itself: none of them may run when a row arrives. */
  function spyScrolls() {
    return [
      jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(() => undefined),
      jest.spyOn(FlatList.prototype, 'scrollToIndex').mockImplementation(() => undefined),
      jest.spyOn(FlatList.prototype, 'scrollToEnd').mockImplementation(() => undefined),
    ] as const;
  }

  it('the list keeps its first visible row in place only while the reader is more than 80 px from the end (TER-1057)', async () => {
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    const list = () => screen.getByTestId('conversation-thread');
    // At the end the inverted list follows on its own: no anchoring to throw it off.
    expect(list().props.maintainVisibleContentPosition).toBeUndefined();
    await fireEvent.scroll(list(), scrollTo(600));
    expect(list().props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 0 });
    await fireEvent.scroll(list(), scrollTo(40));
    expect(list().props.maintainVisibleContentPosition).toBeUndefined();
  });

  /** Rows and gate cards arriving together, as the socket's events would. */
  function addTurn(rows: ChatMessage[], cards: TChatAction[]) {
    const s = useChatStore.getState();
    const slot = s.conversations['p-termhub']!;
    useChatStore.setState({ conversations: { ...s.conversations, 'p-termhub': { ...slot, messages: [...slot.messages, ...rows], actions: [...slot.actions, ...cards] } } });
  }
  const settled = (id: string, created_at: string): TChatAction => ({
    id,
    tool: 'send_input',
    args: { tab_id: 't-app', text: 'oi' },
    class: 'write',
    status: 'executed',
    machine_id: 'm-jarvis',
    project_id: 'p-termhub',
    tab_id: 't-app',
    grant_id: 'g1',
    summary: 'digitar `oi` na aba App',
    created_at,
  });
  type Entry = { kind: string; message?: { id: string }; action?: { id: string }; actions?: { id: string }[] };

  it.each([
    ['at the end', 0],
    ['scrolled up', 600],
  ])('%s, a turn folding its cards into the accordion keeps the card row and moves nothing (TER-1057)', async (_where, y) => {
    const [toOffset, toIndex, toEnd] = spyScrolls();
    await render(<ConversationScreen />);
    const reading = await screen.findByText(SEEDED_USER, undefined, LOAD);
    const list = () => screen.getByTestId('conversation-thread');
    await fireEvent.scroll(list(), scrollTo(y));

    // The answer of the turn, then one call it ran: the card sits alone above the answer.
    await act(async () => addTurn([assistantRow('m-turn', { text: 'Rodando.', created_at: at(10) })], [settled('a-one', at(20))]));
    const keys = () => (list().props.data as Entry[]).map((e) => list().props.keyExtractor(e) as string);
    expect((list().props.data as Entry[])[1]).toMatchObject({ kind: 'action', action: { id: 'a-one' } });
    const before = keys();

    // A second call: the two fold into one accordion, in the very same row; then a new message arrives.
    await act(async () => addTurn([], [settled('a-two', at(30))]));
    expect((list().props.data as Entry[])[1]).toMatchObject({ kind: 'action_trail', actions: [{ id: 'a-one' }, { id: 'a-two' }] });
    expect(keys()).toEqual(before);
    await act(async () => addTurn([assistantRow('m-next', { text: 'Pronto.', created_at: at(40) })], []));
    expect(keys().slice(1)).toEqual(before);

    expect(toOffset).not.toHaveBeenCalled();
    expect(toIndex).not.toHaveBeenCalled();
    expect(toEnd).not.toHaveBeenCalled();
    expect(screen.getByText(SEEDED_USER)).toBe(reading);
    expect(list().props.maintainVisibleContentPosition).toEqual(y > 80 ? { minIndexForVisible: 0 } : undefined);
  });

  it('scrolled up, three rows arrive: nothing scrolls, nothing on screen remounts, and "↓ 3 novas mensagens" takes the reader to the end', async () => {
    const [toOffset, toIndex, toEnd] = spyScrolls();
    await render(<ConversationScreen />);
    const reading = await screen.findByText(SEEDED_USER, undefined, LOAD);
    await fireEvent.scroll(screen.getByTestId('conversation-thread'), scrollTo(600));

    await act(async () => addRows([assistantRow('m-1', { text: 'um', created_at: at(10) })], []));
    await act(async () => addRows([assistantRow('m-2', { text: 'dois', created_at: at(20) })], []));
    await act(async () => addRows([assistantRow('m-3', { text: 'três', created_at: at(30) })], []));

    expect(toOffset).not.toHaveBeenCalled();
    expect(toIndex).not.toHaveBeenCalled();
    expect(toEnd).not.toHaveBeenCalled();
    // The row being read is the very same element: no key change, no remount, no flash.
    expect(screen.getByText(SEEDED_USER)).toBe(reading);

    await fireEvent.press(screen.getByText('↓ 3 novas mensagens'));
    expect(toOffset).toHaveBeenCalledWith({ offset: 0, animated: true });
    expect(screen.queryByTestId('conversation-unread')).toBeNull();
  });

  it('a change to a row already in the thread (an answer finishing) announces nothing and moves nothing', async () => {
    const [toOffset, toIndex, toEnd] = spyScrolls();
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    await act(async () => addRows([assistantRow('m-live', { created_at: at(10) })], []));
    await fireEvent.scroll(screen.getByTestId('conversation-thread'), scrollTo(600));

    await act(async () => {
      const s = useChatStore.getState();
      const slot = s.conversations['p-termhub']!;
      useChatStore.setState({ conversations: { ...s.conversations, 'p-termhub': { ...slot, messages: slot.messages.map((m) => (m.id === 'm-live' ? { ...m, text: 'Pronto.' } : m)) } } });
    });
    expect(screen.queryByTestId('conversation-unread')).toBeNull();
    expect(toOffset).not.toHaveBeenCalled();
    expect(toIndex).not.toHaveBeenCalled();
    expect(toEnd).not.toHaveBeenCalled();
  });

  it('at the end (within 80 px), a new row shows without a pill, and the rows on screen are not remounted', async () => {
    const [toOffset] = spyScrolls();
    await render(<ConversationScreen />);
    const shown = await screen.findByText(SEEDED_USER, undefined, LOAD);
    await fireEvent.scroll(screen.getByTestId('conversation-thread'), scrollTo(60));

    await act(async () => addRows([assistantRow('m-end', { text: 'chegou', created_at: at(10) })], []));
    expect(screen.getByText('chegou')).toBeTruthy();
    expect(screen.queryByTestId('conversation-unread')).toBeNull();
    // Following the end is the inverted list's own (offset 0 is the end): the screen does not jump.
    expect(toOffset).not.toHaveBeenCalled();
    expect(screen.getByText(SEEDED_USER)).toBe(shown);
  });

  it("sending takes the reader to the end, and the sent row keeps its list key when it becomes the server's", async () => {
    const [toOffset] = spyScrolls();
    let accept!: (v: { conversation_id: string; user_message_id: string; assistant_message_id: string }) => void;
    jest.spyOn(stores.api, 'sendMessage').mockImplementation(() => new Promise((r) => { accept = r; }));
    await render(<ConversationScreen />);
    await screen.findByText(SEEDED_USER, undefined, LOAD);
    await fireEvent.scroll(screen.getByTestId('conversation-thread'), scrollTo(600));

    await fireEvent.changeText(screen.getByLabelText('Mensagem'), 'oi');
    await fireEvent.press(screen.getByRole('button', { name: 'Enviar' }));
    expect(toOffset).toHaveBeenCalledWith({ offset: 0, animated: true });
    const list = () => screen.getByTestId('conversation-thread');
    type Entry = { kind: string; message?: { id: string; text: string } };
    const keyOfMine = () => {
      const entry = (list().props.data as Entry[]).find((e) => e.kind === 'message' && e.message!.text === 'oi')!;
      return { id: entry.message!.id, key: list().props.keyExtractor(entry) as string };
    };
    const sending = keyOfMine();
    expect(sending.key).toBe(`m:${sending.id}`);
    expect(sending.id.startsWith('local:')).toBe(true);
    const row = screen.getByText('oi');

    // Live, as on the phone: with the socket up the 202 is not followed by a re-read of the thread.
    useChatStore.setState({ connected: true });
    await act(async () => accept({ conversation_id: 'c-termhub', user_message_id: 'u-sent', assistant_message_id: 'a-sent' }));
    expect(keyOfMine()).toEqual({ id: 'u-sent', key: sending.key });
    expect(screen.getByText('oi')).toBe(row);
    expect(screen.queryByTestId('conversation-unread')).toBeNull();
  });
});
