import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlContext } from '../control/context.js';
import { readScreen } from '../control/screen.js';
import type { ChatAction, InsertApprovedInput, InsertPendingInput } from '../db/repositories/chat-actions.js';
import type { ChatBlock } from '../db/repositories/chat-blocks.js';
import { chatBus } from './bus.js';
import { applyGate, applyTabGate, runApprovedTabCard, TAB_GATE_KEY_PREFIX } from './gate-runtime.js';
import { sendWhatsapp } from '../control/whatsapp.js';
import { actionClass, whatsappGrantId, WHATSAPP_WITHOUT_CARD_BUDGET, type DefaultAllowKind } from './gate.js';
import type { WhatsappSettings } from '../db/repositories/whatsapp-settings.js';
import { type BlockKind } from './open-permissions.js';

vi.mock('../control/screen.js', () => ({ readScreen: vi.fn(async () => ({ text: '$ ', lines: 40, tab_id: 't1', styled: false })) }));
vi.mock('../control/whatsapp.js', () => ({ sendWhatsapp: vi.fn(async () => ({ sent: true })) }));

const C = 'c1';
function fakeActions() {
  const rows: ChatAction[] = [];
  const open = (r: ChatAction) => r.status === 'pending' || r.status === 'approved';
  const make = (input: InsertPendingInput, status: ChatAction['status'], extra: Partial<ChatAction> = {}): ChatAction => ({
    id: `a${rows.length + 1}`, conversation_id: input.conversation_id, message_id: null, tool: input.tool, args: input.args, class: input.class, status,
    idempotency_key: input.idempotency_key ?? null, machine_id: input.machine_id ?? null, project_id: input.project_id ?? null, tab_id: input.tab_id ?? null,
    grant_id: null, error_code: input.error_code ?? null, duration_ms: null, decided_by: null, decided_at: null, injected_at: null, created_at: new Date().toISOString(), ...extra,
  });
  return {
    rows,
    findOpenByKey: vi.fn(async (c: string, k: string) => rows.find((r) => r.conversation_id === c && r.idempotency_key === k && open(r))),
    findDeniedByKey: vi.fn(async () => undefined),
    findByIdForUser: vi.fn(async (id: string) => rows.find((r) => r.id === id)),
    insertPending: vi.fn(async (i: InsertPendingInput) => { const r = make(i, 'pending'); rows.push(r); return r; }),
    insertApproved: vi.fn(async (i: InsertApprovedInput) => { const r = make(i, 'approved', { grant_id: i.grant_id, decided_by: i.decided_by, decided_at: new Date().toISOString() }); rows.push(r); return r; }),
    claimApproved: vi.fn(async (id: string) => { const r = rows.find((x) => x.id === id && x.status === 'approved'); if (!r) return false; r.status = 'executed'; return true; }),
    expireApproved: vi.fn(async () => false),
    markExecuted: vi.fn(async (id: string, ok: boolean, code?: string | null) => { const r = rows.find((x) => x.id === id)!; r.status = ok ? 'executed' : 'failed'; r.error_code = code ?? null; }),
    countForGrantSince: vi.fn(async () => 0),
    countByGrantSince: vi.fn(async (g: string, since: Date) => rows.filter((r) => r.grant_id === g && Date.parse(r.created_at) > since.getTime()).length),
    listPendingCreateTasks: vi.fn(async (_u: string, p: string) => rows.filter((r) => r.tool === 'create_task' && r.status === 'pending' && (r.args as { project_id?: string }).project_id === p)),
    expirePending: vi.fn(async (ids: string[], code: string) =>
      rows.filter((r) => ids.includes(r.id) && r.status === 'pending').map((r) => { r.status = 'expired'; r.error_code = code; return { action: r, user_id: 'u1' }; })),
  };
}

type FakeTab = { id: string; project_id: string; machine_id: string; kind: string; state: string | null; state_at: string | null; state_tool?: string | null };

let actions: ReturnType<typeof fakeActions>;
let flagOn: boolean;
let blocks: ChatBlock[];
let restricted: Set<DefaultAllowKind>;
let quotas: Map<BlockKind, number>;
let standing: { kind: string; project_id: string }[];
let tabs: Map<string, FakeTab>;
let messages: { id: string; created_at: string; conversation_id: string }[];
let whatsapp: WhatsappSettings | null;
let ctx: ControlContext;
const run = vi.fn(async () => ({ ok: 1 }));
const call = (tool: string, args: Record<string, unknown>) => applyGate(ctx, { token: { gated: true, chat_conversation_id: C }, tool, args, run });
const tab = (id: string, state: string | null, projectId = 'p1'): FakeTab => ({ id, project_id: projectId, machine_id: 'm1', kind: 'terminal', state, state_at: new Date(Date.now() - 60_000).toISOString(), state_tool: 'claude' });
const block = (kind: BlockKind, o: Partial<ChatBlock> = {}): ChatBlock => ({ id: `b${blocks.length + 1}`, user_id: 'u1', project_id: null, kind, words: [], effect: 'ask', conversation_id: null, created_at: new Date().toISOString(), revoked_at: null, ...o });

const settings = (o: Partial<WhatsappSettings> = {}): WhatsappSettings => ({
  user_id: 'u1', server_url: 'https://wpp.example.com', instance: 'i', number: '5562999998888', enabled: true, notify_needs_you: true, notify_done: true,
  send_own_without_card: false, send_others_without_card: false, last_sent_at: null, last_error: null, last_error_at: null, updated_at: new Date().toISOString(), ...o,
});
const now = () => new Date().toISOString();
const Q = whatsappGrantId('u1', 'quoted');
const S = whatsappGrantId('u1', 'setting');

async function expectAsks(tool: string, args: Record<string, unknown>) {
  expect(await call(tool, args)).toMatchObject({ ok: false, code: 'CONFIRMATION_PENDING' });
  expect(actions.rows.at(-1)).toMatchObject({ tool, status: 'pending', grant_id: null });
  expect(run).not.toHaveBeenCalled();
}
async function expectRuns(tool: string, args: Record<string, unknown>, grantId: string) {
  expect(await call(tool, args)).toEqual({ ok: true, value: { ok: 1 } });
  expect(actions.rows.at(-1)).toMatchObject({ tool, status: 'executed', grant_id: grantId });
}

beforeEach(() => {
  run.mockClear();
  vi.mocked(readScreen).mockReset();
  vi.mocked(readScreen).mockImplementation(async () => ({ text: '$ ', lines: 40, tab_id: 't1', styled: false }));
  vi.spyOn(chatBus, 'publish').mockImplementation(() => {});
  actions = fakeActions();
  flagOn = true;
  blocks = [];
  restricted = new Set();
  quotas = new Map();
  standing = [];
  messages = [];
  whatsapp = settings();
  tabs = new Map([
    ['agent', tab('agent', 'waiting_input')],
    ['shell', tab('shell', null)],
    ['perm', tab('perm', 'waiting_permission')],
    ['busy', tab('busy', 'working')],
    ['other', tab('other', 'waiting_input', 'p2')],
  ]);
  const repos = {
    featureFlags: { overrideFor: vi.fn(async () => (flagOn ? true : null)), instanceValue: vi.fn(async () => null) },
    chat: {
      getOrCreateForUser: vi.fn(),
      lastTypedAt: vi.fn(async () => null),
      findUserMessagesForUser: vi.fn(async (ids: string[]) => messages.filter((m) => ids.includes(m.id)).map((m) => ({ ...m, role: 'user' }))),
      // TER-1231: c1 is the person's chat of project p1, c2 another chat of p1, c9 a chat of p2
      findLatestActiveForProject: vi.fn(async (p: string) => (p === 'p1' ? { id: C, project_id: 'p1' } : undefined)),
      getOrCreateForProject: vi.fn(async (_u: string, p: string) => ({ id: `new-${p}`, project_id: p })),
      findByIdForUser: vi.fn(async (id: string) => ({ c1: { id, project_id: 'p1' }, c2: { id, project_id: 'p1' }, c9: { id, project_id: 'p2' } })[id as 'c1']),
    },
    users: { findById: vi.fn(async (id: string) => (id === 'u1' ? { id: 'u1', name: 'Pedro', locale: 'pt-BR' } : undefined)) },
    memoryItems: {
      findManyForOwner: vi.fn(async () => []),
      findMessagesBySource: vi.fn(async (ids: string[]) => messages.filter((m) => ids.includes(m.id)).map((m) => ({ id: `mi-${m.id}`, kind: 'message', trust: 'person', source_id: m.id }))),
    },
    chatActions: actions,
    chatBlocks: { listActive: vi.fn(async () => blocks.filter((b) => !b.revoked_at)) },
    chatGrants: { findActive: vi.fn(async () => undefined) },
    chatProjectGrants: { findActive: vi.fn(async () => undefined) },
    chatDefaultRestrictions: { listForUser: vi.fn(async () => new Set(restricted)) },
    chatOpenQuotas: { listForUser: vi.fn(async () => new Map(quotas)) },
    chatStandingGrants: { findActive: vi.fn(async (_u: string, p: string, k: string) => standing.find((g) => g.project_id === p && g.kind === k)) },
    chatCommandRules: { listActiveFor: vi.fn(async () => []) },
    chatFileGrants: { listActiveForMachine: vi.fn(async () => []) },
    projects: { findByIdsForOwner: vi.fn(async (ids: string[], o: string) => (o === 'u1' ? ids.filter((i) => i === 'p1' || i === 'p2').map((id) => ({ id, name: id })) : [])) },
    tasks: { findByIdsForOwner: vi.fn(async (ids: string[], o: string) => (o === 'u1' ? ids.filter((i) => i === 'k1').map((id) => ({ id, project_id: 'p1', ref: 'APP-1', title: 't' })) : [])) },
    taskColumns: { findByIdsForOwner: vi.fn(async () => []) },
    tabs: { findByIdsForOwner: vi.fn(async (ids: string[], o: string) => (o === 'u1' ? ids.flatMap((i) => (tabs.has(i) ? [{ ...tabs.get(i)! }] : [])) : [])) },
    machines: { findByIdsForOwner: vi.fn(async () => []) },
    integrations: { list: vi.fn(async () => []) },
    whatsapp: { get: vi.fn(async () => whatsapp) },
  };
  ctx = { repos, scope: { user: { id: 'u1' }, ownerId: 'u1' }, token: { gated: true, id: 'tok', chat_conversation_id: C } } as unknown as ControlContext;
});


describe.each([true, false])('send_whatsapp without a card (TER-1228), open model %s', (open) => {
  beforeEach(() => {
    flagOn = open;
  });

  it('asks with no authorization, to any destination', async () => {
    await expectAsks('send_whatsapp', { text: 'oi' });
    await expectAsks('send_whatsapp', { text: 'oi', group: 'Família' });
  });

  describe('the person\'s message quoted as on_behalf_of', () => {
    it('runs when it is theirs, from this conversation and recent', async () => {
      messages.push({ id: 'msg1', created_at: now(), conversation_id: C });
      await expectRuns('send_whatsapp', { text: 'reunião às 10h', group: 'Família', on_behalf_of: ['message:msg1'] }, Q);
    });

    it('asks when the message is from another conversation', async () => {
      messages.push({ id: 'msg1', created_at: now(), conversation_id: 'other-chat' });
      await expectAsks('send_whatsapp', { text: 'oi', on_behalf_of: ['message:msg1'] });
    });

    it('asks when one of the quoted messages is from another conversation', async () => {
      messages.push({ id: 'msg1', created_at: now(), conversation_id: C }, { id: 'msg2', created_at: now(), conversation_id: 'other-chat' });
      await expectAsks('send_whatsapp', { text: 'oi', on_behalf_of: ['message:msg1', 'message:msg2'] });
    });

    it('asks when the message is more than 24 h old', async () => {
      messages.push({ id: 'msg1', created_at: new Date(Date.now() - 25 * 60 * 60_000).toISOString(), conversation_id: C });
      await expectAsks('send_whatsapp', { text: 'oi', on_behalf_of: ['message:msg1'] });
    });

    it('asks when the ref is not a message of theirs', async () => {
      await expectAsks('send_whatsapp', { text: 'oi', on_behalf_of: ['message:nope'] });
    });
  });

  describe('the standing switches of Configurações → WhatsApp', () => {
    it('own number: runs for the own number only, saved or typed', async () => {
      whatsapp = settings({ send_own_without_card: true });
      await expectRuns('send_whatsapp', { text: 'lembrete' }, S);
      await expectRuns('send_whatsapp', { text: 'lembrete 2', number: '+55 (62) 99999-8888' }, S);
      run.mockClear();
      await expectAsks('send_whatsapp', { text: 'oi', number: '5511988887777' });
      await expectAsks('send_whatsapp', { text: 'oi', group: 'Família' });
    });

    it('groups and contacts: runs for them, never for the own number', async () => {
      whatsapp = settings({ send_others_without_card: true });
      await expectRuns('send_whatsapp', { text: 'oi', group: 'Família' }, S);
      await expectRuns('send_whatsapp', { text: 'oi', number: '5511988887777' }, S);
      run.mockClear();
      await expectAsks('send_whatsapp', { text: 'oi' });
    });

    it('asks while the WhatsApp is paused, or not set up', async () => {
      whatsapp = settings({ send_own_without_card: true, enabled: false });
      await expectAsks('send_whatsapp', { text: 'oi' });
      run.mockClear();
      whatsapp = null;
      await expectAsks('send_whatsapp', { text: 'oi 2' });
    });
  });

  it('the hourly brake counts both ways together; past it, the card is back', async () => {
    whatsapp = settings({ send_own_without_card: true });
    messages.push({ id: 'msg1', created_at: now(), conversation_id: C });
    for (let i = 0; i < WHATSAPP_WITHOUT_CARD_BUDGET; i++) {
      const args = i % 2 ? { text: `m${i}` } : { text: `m${i}`, group: 'Família', on_behalf_of: ['message:msg1'] };
      expect(await call('send_whatsapp', args)).toEqual({ ok: true, value: { ok: 1 } });
    }
    run.mockClear();
    await expectAsks('send_whatsapp', { text: 'one more' });
  });
});

describe('set_whatsapp_send_without_card (TER-1228)', () => {
  it('turning a switch off runs at once', async () => {
    expect(actionClass('set_whatsapp_send_without_card', { own_number: false, others: false })).toBe('self_mediated');
    expect(await call('set_whatsapp_send_without_card', { others: false })).toEqual({ ok: true, value: { ok: 1 } });
    expect(actions.rows).toHaveLength(0);
  });

  it.each([true, false])('turning one on is always a card (open model %s)', async (open) => {
    flagOn = open;
    await expectAsks('set_whatsapp_send_without_card', { own_number: true });
    await expectAsks('set_whatsapp_send_without_card', { own_number: false, others: true });
  });
});

describe('send_whatsapp from an agent tab (TER-1231)', () => {
  const TAB = { id: 'agent', project_id: 'p1' };
  const tabCall = (args: Record<string, unknown>, where = TAB, automatic = false) =>
    applyTabGate({ ...ctx, token: { id: 'tabtok', scopes: ['read', 'memory'], gated: false, tab: where } } as unknown as ControlContext, where, { token: { gated: false }, tool: 'send_whatsapp', args, run }, { automatic });

  beforeEach(() => {
    vi.mocked(sendWhatsapp).mockClear();
  });

  it('asks on a card born injected in the project chat, naming the tab, and tells the tab not to repeat', async () => {
    const out = await tabCall({ text: 'build pronto' });
    expect(out).toMatchObject({ ok: false, code: 'CONFIRMATION_PENDING' });
    expect((out as { message: string }).message).toContain('do not call again');
    expect(run).not.toHaveBeenCalled();
    expect(actions.insertPending).toHaveBeenCalledWith(expect.objectContaining({ conversation_id: C, tool: 'send_whatsapp', injected: true, tab_id: 'agent' }));
    expect(actions.rows.at(-1)!.idempotency_key!.startsWith(TAB_GATE_KEY_PREFIX)).toBe(true);
  });

  it('opens the project chat when the person has none', async () => {
    await tabCall({ text: 'oi' }, { id: 'other', project_id: 'p2' });
    expect(actions.rows.at(-1)).toMatchObject({ conversation_id: 'new-p2', status: 'pending' });
  });

  it('the same request again while the card waits asks nothing new', async () => {
    await tabCall({ text: 'oi' });
    expect(await tabCall({ text: 'oi' })).toMatchObject({ ok: false, code: 'CONFIRMATION_WAITING' });
    expect(actions.rows).toHaveLength(1);
  });

  it('leaves with no card under the standing switch, on the trail with the tab', async () => {
    whatsapp = settings({ send_own_without_card: true });
    expect(await tabCall({ text: 'lembrete' })).toEqual({ ok: true, value: { ok: 1 } });
    expect(actions.rows.at(-1)).toMatchObject({ status: 'executed', grant_id: S, tab_id: 'agent', conversation_id: C });
  });

  it('takes the person\'s quoted order from any chat of the tab\'s project, never from another project', async () => {
    messages.push({ id: 'msg1', created_at: now(), conversation_id: 'c2' }, { id: 'msg9', created_at: now(), conversation_id: 'c9' });
    expect(await tabCall({ text: 'avisa', on_behalf_of: ['message:msg1'] })).toEqual({ ok: true, value: { ok: 1 } });
    expect(actions.rows.at(-1)).toMatchObject({ grant_id: Q });
    run.mockClear();
    expect(await tabCall({ text: 'avisa 2', on_behalf_of: ['message:msg9'] })).toMatchObject({ code: 'CONFIRMATION_PENDING' });
    expect(run).not.toHaveBeenCalled();
  });

  it('shares the hourly brake with the chat', async () => {
    whatsapp = settings({ send_own_without_card: true });
    for (let i = 0; i < WHATSAPP_WITHOUT_CARD_BUDGET; i++) expect(await call('send_whatsapp', { text: `m${i}` })).toEqual({ ok: true, value: { ok: 1 } });
    expect(await tabCall({ text: 'one more' })).toMatchObject({ code: 'CONFIRMATION_PENDING' });
  });

  it('refuses a tab running automatic work, asking nothing', async () => {
    expect(await tabCall({ text: 'oi' }, TAB, true)).toMatchObject({ ok: false, code: 'NOT_FOR_AUTOMATION' });
    expect(actions.rows).toHaveLength(0);
  });

  it('on approval the server sends it once, as the person; the concierge\'s own cards are left alone', async () => {
    await tabCall({ text: 'build pronto', group: 'Família' });
    const row = actions.rows.at(-1)!;
    Object.assign(row, { status: 'approved', decided_by: 'u1', decided_at: now() });
    await runApprovedTabCard(ctx.repos, row);
    expect(sendWhatsapp).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendWhatsapp).mock.calls[0]![1]).toEqual({ text: 'build pronto', group: 'Família' });
    expect(row.status).toBe('executed');
    // a second hook (the other colour) finds it claimed
    await runApprovedTabCard(ctx.repos, { ...row, status: 'approved' });
    expect(sendWhatsapp).toHaveBeenCalledTimes(1);

    await expectAsks('send_whatsapp', { text: 'do concierge' });
    const own = actions.rows.at(-1)!;
    Object.assign(own, { status: 'approved', decided_by: 'u1', decided_at: now() });
    await runApprovedTabCard(ctx.repos, own);
    expect(sendWhatsapp).toHaveBeenCalledTimes(1);
    expect(own.status).toBe('approved');
  });

  it('a failed send closes the card as failed with its code', async () => {
    vi.mocked(sendWhatsapp).mockRejectedValueOnce(Object.assign(new (await import('../control/context.js')).ControlError('WHATSAPP_DISABLED', 'x')));
    await tabCall({ text: 'oi' });
    const row = actions.rows.at(-1)!;
    Object.assign(row, { status: 'approved', decided_by: 'u1', decided_at: now() });
    await runApprovedTabCard(ctx.repos, row);
    expect(row).toMatchObject({ status: 'failed', error_code: 'WHATSAPP_DISABLED' });
  });
});
