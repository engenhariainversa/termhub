import { sha256 } from '@noble/hashes/sha2.js';
import { b64url, fromB64url, fromUtf8, utf8 } from '../crypto/encoding';
import { SoftwareDeviceKey } from '../key/software';
import type { VaultKey } from '../vault';
import { createHttpMobileApi } from './client';
import type { Transport } from './transport';
import { socketWake } from './wake';

function scripted(answers: Array<{ status: number; headers?: Record<string, string>; body?: unknown; text?: string }>) {
  const calls: Array<{ method: string; url: string; headers: Record<string, string>; body?: string }> = [];
  const transport: Transport = {
    fetch: async (req) => {
      calls.push(req);
      const a = answers.shift()!;
      return {
        status: a.status,
        headers: { date: new Date(NOW * 1000).toUTCString(), ...(a.headers ?? {}) },
        text: a.text ?? JSON.stringify(a.body),
      };
    },
    connect: () => {
      throw new Error('not in this test');
    },
    upload: () => {
      throw new Error('not in this test');
    },
  };
  return { transport, calls };
}

/** A transport whose `fetch` never resolves on its own: the test drives exactly when each
 * request's response arrives, by index, so a renewal race can be staged deterministically
 * instead of relying on incidental microtask ordering. */
function deferredTransport() {
  const calls: Array<{ method: string; url: string; headers: Record<string, string>; body?: string }> = [];
  const resolvers: Array<(r: { status: number; headers: Record<string, string>; text: string }) => void> = [];
  const transport: Transport = {
    fetch: (req) =>
      new Promise((resolve) => {
        calls.push(req);
        resolvers.push(resolve);
      }),
    connect: () => {
      throw new Error('not in this test');
    },
    upload: () => {
      throw new Error('not in this test');
    },
  };
  const respond = (index: number, answer: { status: number; headers?: Record<string, string>; body?: unknown }) => {
    const resolve = resolvers[index];
    if (!resolve) throw new Error(`no fetch call at index ${index} yet`);
    resolve({ status: answer.status, headers: { date: new Date(NOW * 1000).toUTCString(), ...(answer.headers ?? {}) }, text: JSON.stringify(answer.body) });
  };
  return { transport, calls, respond };
}

const tick = () => new Promise<void>((resolve) => setImmediate(() => resolve()));
/** Polls `cond` a few ticks at a time — used to wait for async work (proof signing, ...) to reach
 * `deferredTransport`'s `fetch` before the test decides which response to release next. */
async function waitFor(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await tick();
  if (!cond()) throw new Error('condition never became true');
}

const NOW = 1_800_000_000;
// Any vault slot works under the fake secure store; `key.create()` below seeds it.
const key = new SoftwareDeviceKey('pin.salt' as VaultKey);

beforeAll(async () => {
  await key.create();
});

const make = (t: Transport, onTokenExpired = jest.fn(async () => null as string | null)) =>
  createHttpMobileApi({ transport: t, baseUrl: 'https://termhub.dev', app: 'ios/0.1.0+1', key, onTokenExpired, now: () => NOW * 1000 });

const dpopPayload = (dpop: string) => JSON.parse(fromUtf8(fromB64url(dpop.split('.')[1]!))) as Record<string, unknown>;

it('sends the app header, bearer and a DPoP proof bound to method, canonical url and token hash', async () => {
  const { transport, calls } = scripted([{ status: 200, body: { projects: [] } }]);
  const api = make(transport);
  await api.chatProjects({ accessToken: 'tok' });
  expect(calls[0]!.headers['X-Termhub-App']).toBe('ios/0.1.0+1');
  expect(calls[0]!.headers.Authorization).toBe('Bearer tok');
  const payload = dpopPayload(calls[0]!.headers.DPoP!);
  expect(payload).toMatchObject({ htm: 'GET', htu: 'https://termhub.dev/api/m/v1/chat/projects', ath: b64url(sha256(utf8('tok'))) });
  expect(calls[0]!.url).toBe('https://termhub.dev/api/m/v1/chat/projects');
});

it('sends the phone time zone, for the chat origin line (TER-1088)', async () => {
  const { transport, calls } = scripted([{ status: 200, body: { projects: [] } }]);
  await make(transport).chatProjects({ accessToken: 'tok' });
  expect(calls[0]!.headers['X-Termhub-Time-Zone']).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
});

it('sends Accept-Language with the language the app shows, read on every call (i18n spec §2)', async () => {
  const { transport, calls } = scripted([
    { status: 200, body: { projects: [] } },
    { status: 200, body: { projects: [] } },
  ]);
  let language = 'pt-BR';
  const api = createHttpMobileApi({ transport, baseUrl: 'https://termhub.dev', app: 'ios/0.1.0+1', key, onTokenExpired: async () => null, now: () => NOW * 1000, language: () => language });
  await api.chatProjects({ accessToken: 'tok' });
  language = 'en';
  await api.chatProjects({ accessToken: 'tok' });
  expect(calls.map((c) => c.headers['Accept-Language'])).toEqual(['pt-BR', 'en']);
});

it('corrects iat by the skew learned from the Date header', async () => {
  const { transport, calls } = scripted([
    { status: 200, headers: { date: new Date((NOW + 180) * 1000).toUTCString() }, body: { projects: [] } },
    { status: 200, headers: { date: new Date((NOW + 180) * 1000).toUTCString() }, body: { projects: [] } },
    { status: 200, body: { projects: [] } },
  ]);
  const api = make(transport);
  await api.chatProjects({ accessToken: 'tok' });
  await api.chatProjects({ accessToken: 'tok' });
  const second = dpopPayload(calls[1]!.headers.DPoP!);
  expect(second.iat).toBe(NOW + 180);
  expect(api.skewSeconds).toBe(180);
  // The latest response wins: a later reply carrying the device's own (unskewed) time brings the
  // estimate back down, rather than being pinned to the largest correction ever observed.
  await api.chatProjects({ accessToken: 'tok' });
  expect(api.skewSeconds).toBe(0);
});

it('renews once on TOKEN_EXPIRED and retries with the new token; a second 401 surfaces', async () => {
  const { transport, calls } = scripted([
    { status: 401, body: { error: 'x', code: 'TOKEN_EXPIRED' } },
    { status: 200, body: { projects: [] } },
  ]);
  const renew = jest.fn(async () => 'tok2');
  await make(transport, renew).chatProjects({ accessToken: 'tok' });
  expect(renew).toHaveBeenCalledTimes(1);
  expect(calls[1]!.headers.Authorization).toBe('Bearer tok2');
});

it('only TOKEN_EXPIRED triggers renewal: DEVICE_REVOKED, PROOF_REPLAYED, PROOF_INVALID and APP_TOO_OLD surface untouched', async () => {
  for (const [status, code] of [
    [401, 'DEVICE_REVOKED'],
    [401, 'PROOF_REPLAYED'],
    [401, 'PROOF_INVALID'],
    [426, 'APP_TOO_OLD'],
  ] as const) {
    const renew = jest.fn(async () => 'tok2');
    const { transport } = scripted([{ status, body: { error: 'x', code } }]);
    await expect(make(transport, renew).chatProjects({ accessToken: 'tok' })).rejects.toMatchObject({ status, code });
    expect(renew).not.toHaveBeenCalled();
  }
});

it('reports every 403 ACCOUNT_PENDING_DELETION, and only that, to onAccountPendingDeletion', async () => {
  const { transport } = scripted([
    { status: 403, body: { error: 'Conta desativada', code: 'ACCOUNT_PENDING_DELETION' } },
    { status: 403, body: { error: 'Sem permissão', code: 'FORBIDDEN' } },
  ]);
  const onAccountPendingDeletion = jest.fn();
  const api = createHttpMobileApi({ transport, baseUrl: 'https://termhub.dev', app: 'ios/0.1.0+1', key, onTokenExpired: async () => null, now: () => NOW * 1000, onAccountPendingDeletion });
  await expect(api.chatProjects({ accessToken: 'tok' })).rejects.toMatchObject({ status: 403, code: 'ACCOUNT_PENDING_DELETION' });
  await expect(api.chatProjects({ accessToken: 'tok' })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
  expect(onAccountPendingDeletion).toHaveBeenCalledTimes(1);
});

it('account deletion: GET, POST and DELETE on /account/deletion, validated against the contract', async () => {
  const pending = { pending: true, requested_at: '2026-10-01T12:00:00.000Z', scheduled_at: '2026-10-31T12:00:00.000Z' };
  const none = { pending: false, requested_at: null, scheduled_at: null };
  const { transport, calls } = scripted([{ status: 200, body: none }, { status: 200, body: pending }, { status: 200, body: none }, { status: 200, body: { pending: 'yes' } }]);
  const api = make(transport);
  const a = { accessToken: 'tok' };
  await expect(api.accountDeletion(a)).resolves.toEqual(none);
  await expect(api.requestAccountDeletion(a, { challenge: 'c1', pin_proof: 'p1' })).resolves.toEqual(pending);
  await expect(api.cancelAccountDeletion(a)).resolves.toEqual(none);
  await expect(api.accountDeletion(a)).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
  expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
    'GET https://termhub.dev/api/m/v1/account/deletion',
    'POST https://termhub.dev/api/m/v1/account/deletion',
    'DELETE https://termhub.dev/api/m/v1/account/deletion',
    'GET https://termhub.dev/api/m/v1/account/deletion',
  ]);
  expect(JSON.parse(calls[1]!.body!)).toEqual({ challenge: 'c1', pin_proof: 'p1' });
});

it('legal acceptance (TER-742): GET /legal and POST /legal/accept, validated against the contract', async () => {
  const terms = { id: 'v1', document: 'terms', version: '2.0', effective_at: '2026-10-07T12:00:00.000Z', url: 'https://termhub.dev/termos', requires_acceptance: true, summary: null };
  const { transport, calls } = scripted([{ status: 200, body: { pending: [terms], upcoming: [] } }, { status: 200, body: { pending: [], upcoming: [] } }, { status: 200, body: { pending: 'none' } }]);
  const api = make(transport);
  const a = { accessToken: 'tok' };
  await expect(api.legalStatus(a)).resolves.toEqual({ pending: [terms], upcoming: [] });
  await expect(api.acceptLegal(a, ['v1'])).resolves.toEqual({ pending: [], upcoming: [] });
  await expect(api.legalStatus(a)).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
  expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
    'GET https://termhub.dev/api/m/v1/legal',
    'POST https://termhub.dev/api/m/v1/legal/accept',
    'GET https://termhub.dev/api/m/v1/legal',
  ]);
  expect(JSON.parse(calls[1]!.body!)).toEqual({ version_ids: ['v1'] });
});

it('owner profile (TER-1319): everywhere, the "Perfil" notes and a note edit, validated against the contract', async () => {
  const n = { id: 'n1', project_id: 'p1', project_name: 'termhub', question: 'Usar worktree?', decision: 'Sim', reason: 'r', scope: 'user', created_at: '2026-12-11T12:00:00.000Z', status: 'current', expires_at: null, superseded_by: null };
  const { transport, calls } = scripted([{ status: 200, body: { promoted: 2 } }, { status: 200, body: { notes: [n], next_cursor: null } }, { status: 200, body: { notes: [], next_cursor: null } }, { status: 200, body: { note: n } }]);
  const api = make(transport);
  const a = { accessToken: 'tok' };
  await expect(api.tabQuestionEverywhere(a, 'q 1')).resolves.toEqual({ promoted: 2 });
  await expect(api.chatNotes(a, null, 'user')).resolves.toMatchObject({ notes: [{ id: 'n1', scope: 'user' }] });
  await api.chatNotes(a, 'c2');
  await expect(api.editChatNote(a, 'n1', { scope: 'user', decision: 'Sim' })).resolves.toMatchObject({ id: 'n1', scope: 'user' });
  expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
    'POST https://termhub.dev/api/m/v1/chat/tab-questions/q%201/everywhere',
    'GET https://termhub.dev/api/m/v1/chat/notes?scope=user',
    'GET https://termhub.dev/api/m/v1/chat/notes?cursor=c2',
    'PATCH https://termhub.dev/api/m/v1/chat/notes/n1',
  ]);
  expect(JSON.parse(calls[3]!.body!)).toEqual({ scope: 'user', decision: 'Sim' });
});

it('refuses a body that does not match the contract', async () => {
  const { transport } = scripted([{ status: 200, body: { nope: 1 } }]);
  await expect(make(transport).chatProjects({ accessToken: 'tok' })).rejects.toMatchObject({ status: 502, code: 'BAD_RESPONSE' });
});

it('refuses a non-JSON 2xx body as BAD_RESPONSE instead of surfacing the raw parse error', async () => {
  const { transport } = scripted([{ status: 200, text: '<html>' }]);
  await expect(make(transport).chatProjects({ accessToken: 'tok' })).rejects.toMatchObject({ status: 502, code: 'BAD_RESPONSE' });
});

it('a second 401 on the retry surfaces without a second renew', async () => {
  const { transport } = scripted([
    { status: 401, body: { error: 'x', code: 'TOKEN_EXPIRED' } },
    { status: 401, body: { error: 'y', code: 'TOKEN_EXPIRED' } },
  ]);
  const renew = jest.fn(async () => 'tok2');
  await expect(make(transport, renew).chatProjects({ accessToken: 'tok' })).rejects.toMatchObject({ status: 401, code: 'TOKEN_EXPIRED' });
  expect(renew).toHaveBeenCalledTimes(1);
});

it('renewer returns null: the original TOKEN_EXPIRED error surfaces', async () => {
  const { transport } = scripted([{ status: 401, body: { error: 'x', code: 'TOKEN_EXPIRED' } }]);
  const renew = jest.fn(async () => null as string | null);
  await expect(make(transport, renew).chatProjects({ accessToken: 'tok' })).rejects.toMatchObject({ status: 401, code: 'TOKEN_EXPIRED' });
  expect(renew).toHaveBeenCalledTimes(1);
});

it('two parallel calls that both fail with TOKEN_EXPIRED renew only once, even when the second call\'s 401 arrives after the first has already renewed and cleared the in-flight renewal', async () => {
  const { transport, calls, respond } = deferredTransport();
  const renew = jest.fn(async () => 'tok2');
  const api = make(transport, renew);

  const p1 = api.chatProjects({ accessToken: 'tok' });
  const p2 = api.chatProjects({ accessToken: 'tok' });

  // Both calls' first attempts are in flight, both still holding the stale token.
  await waitFor(() => calls.length === 2);

  // A's attempt fails and its whole renew-then-retry cycle completes, clearing the single-flight.
  respond(0, { status: 401, body: { error: 'x', code: 'TOKEN_EXPIRED' } });
  await waitFor(() => calls.length === 3);
  respond(2, { status: 200, body: { projects: [] } });
  await p1;

  // Only now does B's 401 get answered — `renewing` is already back to null.
  respond(1, { status: 401, body: { error: 'x', code: 'TOKEN_EXPIRED' } });
  await waitFor(() => calls.length === 4);
  respond(3, { status: 200, body: { projects: [] } });
  await p2;

  expect(renew).toHaveBeenCalledTimes(1);
  expect(calls[2]!.headers.Authorization).toBe('Bearer tok2');
  expect(calls[3]!.headers.Authorization).toBe('Bearer tok2');
});

it('forgetTokens drops the renewed token: a later TOKEN_EXPIRED renews again instead of reusing it', async () => {
  const { transport, calls } = scripted([
    { status: 401, body: { error: 'x', code: 'TOKEN_EXPIRED' } },
    { status: 200, body: { projects: [] } },
    { status: 401, body: { error: 'x', code: 'TOKEN_EXPIRED' } },
    { status: 200, body: { projects: [] } },
  ]);
  const renew = jest.fn<Promise<string | null>, []>().mockResolvedValueOnce('tok2').mockResolvedValueOnce('tok3');
  const api = make(transport, renew);
  await api.chatProjects({ accessToken: 'tok' });
  api.forgetTokens();
  await api.chatProjects({ accessToken: 'tok' });
  expect(renew).toHaveBeenCalledTimes(2);
  expect(calls[3]!.headers.Authorization).toBe('Bearer tok3');
});

it('activate and token carry no ath; token carries chal', async () => {
  const { transport, calls } = scripted([
    { status: 200, body: { device_id: 'd1', pin_secret: 'ps', access_token: 'at1', expires_in: 900 } },
    { status: 200, body: { access_token: 'at2', expires_in: 900 } },
  ]);
  const api = make(transport);

  await api.activate({ request_id: 'r1', request_secret: 's1' });
  const activatePayload = dpopPayload(calls[0]!.headers.DPoP!);
  expect(activatePayload.ath).toBeUndefined();
  expect(activatePayload.chal).toBeUndefined();
  expect(calls[0]!.headers.Authorization).toBeUndefined();

  await api.token({ device_id: 'd1', challenge: 'chal123', pin_proof: 'proof123' });
  const tokenPayload = dpopPayload(calls[1]!.headers.DPoP!);
  expect(tokenPayload.ath).toBeUndefined();
  expect(tokenPayload.chal).toBe('chal123');
  expect(calls[1]!.headers.Authorization).toBeUndefined();
});

describe('events()', () => {
  function connectableTransport() {
    const connects: Array<{ url: string; headers: Record<string, string> }> = [];
    let handlers: import('./transport').TransportSocketHandlers | undefined;
    const close = jest.fn();
    const transport: Transport = {
      fetch: () => {
        throw new Error('not in this test');
      },
      connect: (url, headers, h) => {
        connects.push({ url, headers });
        handlers = h;
        return { close };
      },
      upload: () => {
        throw new Error('not in this test');
      },
    };
    return { transport, connects, close, handlers: () => handlers! };
  }

  const hello = (server_time: string) => JSON.stringify({ type: 'hello', protocol: 1, server_time });

  it('connects to the ws url derived from baseUrl, with Authorization and a DPoP proof for GET /ws/m/chat carrying ath', async () => {
    const { transport, connects } = connectableTransport();
    const api = make(transport);
    const close = api.events({ accessToken: 'tok' }, { onEvent: jest.fn(), onReconnect: jest.fn(), onClose: jest.fn() });
    await waitFor(() => connects.length > 0);

    expect(connects[0]!.url).toBe('wss://termhub.dev/ws/m/chat?v=1');
    expect(connects[0]!.headers.Authorization).toBe('Bearer tok');
    const payload = dpopPayload(connects[0]!.headers.DPoP!);
    expect(payload).toMatchObject({ htm: 'GET', htu: 'https://termhub.dev/ws/m/chat', ath: b64url(sha256(utf8('tok'))) });
    close();
  });

  it('sends Accept-Language on the socket upgrade', async () => {
    const { transport, connects } = connectableTransport();
    const api = createHttpMobileApi({ transport, baseUrl: 'https://termhub.dev', app: 'ios/0.1.0+1', key, onTokenExpired: async () => null, now: () => NOW * 1000, language: () => 'en' });
    const close = api.events({ accessToken: 'tok' }, { onEvent: jest.fn(), onReconnect: jest.fn(), onClose: jest.fn() });
    await waitFor(() => connects.length > 0);
    expect(connects[0]!.headers['Accept-Language']).toBe('en');
    close();
    const closeTab = api.tabEvents(() => ({ accessToken: 'tok' }), 'tab-1', { after: () => null, onFrame: jest.fn(), onClose: jest.fn() });
    await waitFor(() => connects.length > 1);
    expect(connects[1]!.headers['Accept-Language']).toBe('en');
    closeTab();
  });

  it("feeds hello.server_time into the client's skew, delivers later frames, and passes onReconnect/onClose through", async () => {
    const { transport, connects, handlers } = connectableTransport();
    const api = make(transport);
    const onEvent = jest.fn();
    const onReconnect = jest.fn();
    const onClose = jest.fn();
    const close = api.events({ accessToken: 'tok' }, { onEvent, onReconnect, onClose });
    await waitFor(() => connects.length > 0);

    handlers().onOpen();
    expect(onReconnect).toHaveBeenCalledTimes(1);

    handlers().onMessage(hello(new Date((NOW + 42) * 1000).toISOString()));
    expect(api.skewSeconds).toBe(42);

    handlers().onMessage(
      JSON.stringify({
        type: 'message',
        user_id: 'u1',
        conversation_id: 'c1',
        message: { id: 'm1', conversation_id: 'c1', role: 'assistant', text: 'oi', usage: null, error_code: null, created_at: '2026-09-24T00:00:00.000Z' },
      }),
    );
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent.mock.calls[0]![0]).toMatchObject({ type: 'message' });

    handlers().onClose(4401);
    expect(onClose).toHaveBeenCalledWith(4401, true);

    close();
  });

  it('reads the current token from an auth factory on every connect', async () => {
    const { transport, connects, handlers } = connectableTransport();
    const api = make(transport);
    let token = 'tok-1';
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const close = api.events(() => ({ accessToken: token }), { onEvent: jest.fn(), onReconnect: jest.fn(), onClose: jest.fn() });
      await waitFor(() => connects.length > 0);
      expect(connects[0]!.headers.Authorization).toBe('Bearer tok-1');

      token = 'tok-2';
      handlers().onClose(1006);
      await jest.advanceTimersByTimeAsync(1000);
      await waitFor(() => connects.length > 1);
      expect(connects[1]!.headers.Authorization).toBe('Bearer tok-2');
      close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a 1008 close renews the token once before the next attempt, which carries the new bearer', async () => {
    const { transport, connects, handlers } = connectableTransport();
    const onTokenExpired = jest.fn(async () => 'fresh' as string | null);
    const api = make(transport, onTokenExpired);
    const onClose = jest.fn();
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const close = api.events({ accessToken: 'stale' }, { onEvent: jest.fn(), onReconnect: jest.fn(), onClose });
      await waitFor(() => connects.length > 0);

      handlers().onClose(1008);
      expect(onClose).toHaveBeenCalledWith(1008, false);
      await jest.advanceTimersByTimeAsync(1000);
      await waitFor(() => connects.length > 1);
      expect(onTokenExpired).toHaveBeenCalledTimes(1);
      expect(connects[1]!.headers.Authorization).toBe('Bearer fresh');
      close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a 1008 close with no renewal (locked) keeps backing off and never reports a final close', async () => {
    const { transport, connects, handlers } = connectableTransport();
    const onTokenExpired = jest.fn(async () => null as string | null);
    const api = make(transport, onTokenExpired);
    const onClose = jest.fn();
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const close = api.events({ accessToken: 'stale' }, { onEvent: jest.fn(), onReconnect: jest.fn(), onClose });
      await waitFor(() => connects.length > 0);
      handlers().onClose(1008);
      await jest.advanceTimersByTimeAsync(1000);
      await waitFor(() => connects.length > 1);
      expect(onTokenExpired).toHaveBeenCalledTimes(1);
      expect(onClose).not.toHaveBeenCalledWith(expect.anything(), true);
      close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a close before the socket ever opened (a refused upgrade) renews the token once before the next attempt', async () => {
    const { transport, connects, handlers } = connectableTransport();
    const onTokenExpired = jest.fn(async () => 'fresh' as string | null);
    const api = make(transport, onTokenExpired);
    const onClose = jest.fn();
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const close = api.events({ accessToken: 'stale' }, { onEvent: jest.fn(), onReconnect: jest.fn(), onClose });
      await waitFor(() => connects.length > 0);

      handlers().onClose(1006); // never opened: the server answered the upgrade with a 401
      expect(onClose).toHaveBeenCalledWith(1006, false);
      await jest.advanceTimersByTimeAsync(1000);
      await waitFor(() => connects.length > 1);
      expect(onTokenExpired).toHaveBeenCalledTimes(1);
      expect(connects[1]!.headers.Authorization).toBe('Bearer fresh');
      close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a refused upgrade with a fresh token only backs off: no renewal', async () => {
    const { transport, connects, handlers } = connectableTransport();
    const onTokenExpired = jest.fn(async () => 'fresh' as string | null);
    const api = createHttpMobileApi({
      transport,
      baseUrl: 'https://termhub.dev',
      app: 'ios/0.1.0+1',
      key,
      onTokenExpired,
      now: () => NOW * 1000,
      tokenStale: () => false,
    });
    const onClose = jest.fn();
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const close = api.events({ accessToken: 'stale' }, { onEvent: jest.fn(), onReconnect: jest.fn(), onClose });
      await waitFor(() => connects.length > 0);

      handlers().onClose(1006); // never opened: the server answered the upgrade with a 401
      expect(onClose).toHaveBeenCalledWith(1006, false);
      await jest.advanceTimersByTimeAsync(1000);
      await waitFor(() => connects.length > 1);
      expect(onTokenExpired).not.toHaveBeenCalled();
      expect(connects[1]!.headers.Authorization).toBe('Bearer stale');
      close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a refused upgrade with a stale token renews before the next attempt', async () => {
    const { transport, connects, handlers } = connectableTransport();
    const onTokenExpired = jest.fn(async () => 'fresh' as string | null);
    const api = createHttpMobileApi({
      transport,
      baseUrl: 'https://termhub.dev',
      app: 'ios/0.1.0+1',
      key,
      onTokenExpired,
      now: () => NOW * 1000,
      tokenStale: () => true,
    });
    const onClose = jest.fn();
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const close = api.events({ accessToken: 'stale' }, { onEvent: jest.fn(), onReconnect: jest.fn(), onClose });
      await waitFor(() => connects.length > 0);

      handlers().onClose(1006); // never opened: the server answered the upgrade with a 401
      expect(onClose).toHaveBeenCalledWith(1006, false);
      await jest.advanceTimersByTimeAsync(1000);
      await waitFor(() => connects.length > 1);
      expect(onTokenExpired).toHaveBeenCalledTimes(1);
      expect(connects[1]!.headers.Authorization).toBe('Bearer fresh');
      close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a 1008 close with a fresh token only backs off: no renewal', async () => {
    const { transport, connects, handlers } = connectableTransport();
    const onTokenExpired = jest.fn(async () => 'fresh' as string | null);
    const api = createHttpMobileApi({
      transport,
      baseUrl: 'https://termhub.dev',
      app: 'ios/0.1.0+1',
      key,
      onTokenExpired,
      now: () => NOW * 1000,
      tokenStale: () => false,
    });
    const onClose = jest.fn();
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const close = api.events({ accessToken: 'stale' }, { onEvent: jest.fn(), onReconnect: jest.fn(), onClose });
      await waitFor(() => connects.length > 0);

      handlers().onClose(1008);
      expect(onClose).toHaveBeenCalledWith(1008, false);
      await jest.advanceTimersByTimeAsync(1000);
      await waitFor(() => connects.length > 1);
      expect(onTokenExpired).not.toHaveBeenCalled();
      expect(connects[1]!.headers.Authorization).toBe('Bearer stale');
      close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a 1008 close with a stale token renews once before the next attempt, which carries the new bearer', async () => {
    const { transport, connects, handlers } = connectableTransport();
    const onTokenExpired = jest.fn(async () => 'fresh' as string | null);
    const api = createHttpMobileApi({
      transport,
      baseUrl: 'https://termhub.dev',
      app: 'ios/0.1.0+1',
      key,
      onTokenExpired,
      now: () => NOW * 1000,
      tokenStale: () => true,
    });
    const onClose = jest.fn();
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const close = api.events({ accessToken: 'stale' }, { onEvent: jest.fn(), onReconnect: jest.fn(), onClose });
      await waitFor(() => connects.length > 0);

      handlers().onClose(1008);
      expect(onClose).toHaveBeenCalledWith(1008, false);
      await jest.advanceTimersByTimeAsync(1000);
      await waitFor(() => connects.length > 1);
      expect(onTokenExpired).toHaveBeenCalledTimes(1);
      expect(connects[1]!.headers.Authorization).toBe('Bearer fresh');
      close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a close after the socket opened does not renew the token', async () => {
    const { transport, connects, handlers } = connectableTransport();
    const onTokenExpired = jest.fn(async () => 'fresh' as string | null);
    const api = make(transport, onTokenExpired);
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const close = api.events({ accessToken: 'tok' }, { onEvent: jest.fn(), onReconnect: jest.fn(), onClose: jest.fn() });
      await waitFor(() => connects.length > 0);
      handlers().onOpen();
      handlers().onClose(1006);
      await jest.advanceTimersByTimeAsync(1000);
      await waitFor(() => connects.length > 1);
      expect(onTokenExpired).not.toHaveBeenCalled();
      expect(connects[1]!.headers.Authorization).toBe('Bearer tok');
      close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('refused upgrades with no renewal (locked) renew once per attempt and keep backing off', async () => {
    const { transport, connects, handlers } = connectableTransport();
    const onTokenExpired = jest.fn(async () => null as string | null);
    const api = make(transport, onTokenExpired);
    const onClose = jest.fn();
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const close = api.events({ accessToken: 'stale' }, { onEvent: jest.fn(), onReconnect: jest.fn(), onClose });
      await waitFor(() => connects.length > 0);
      handlers().onClose(1006);
      await jest.advanceTimersByTimeAsync(1000);
      await waitFor(() => connects.length > 1);
      handlers().onClose(1006);
      await jest.advanceTimersByTimeAsync(2000);
      await waitFor(() => connects.length > 2);
      expect(onTokenExpired).toHaveBeenCalledTimes(2);
      expect(connects[2]!.headers.Authorization).toBe('Bearer stale');
      expect(onClose).not.toHaveBeenCalledWith(expect.anything(), true);
      close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('the foreground option reaches the socket: a socketWake while closed reconnects at once, without waiting out the backoff', async () => {
    const { transport, connects, handlers } = connectableTransport();
    const api = createHttpMobileApi({
      transport,
      baseUrl: 'https://termhub.dev',
      app: 'ios/0.1.0+1',
      key,
      onTokenExpired: async () => null,
      now: () => NOW * 1000,
      backoff: { min: 60_000, max: 60_000 },
      foreground: { subscribe: socketWake.subscribe },
    });
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const close = api.events({ accessToken: 'tok' }, { onEvent: jest.fn(), onReconnect: jest.fn(), onClose: jest.fn() });
      await waitFor(() => connects.length > 0);
      handlers().onClose(1006);
      await jest.advanceTimersByTimeAsync(1000);
      expect(connects).toHaveLength(1); // still backing off (60 s)

      socketWake.emit();
      await waitFor(() => connects.length > 1);
      expect(connects).toHaveLength(2);
      close();
      socketWake.emit(); // closed: the subscription is gone
      await tick();
      expect(connects).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
  });
});

it('transcribe uploads the clip as a raw POST with the bearer, a DPoP proof over the bare path and the audio mime; the accepted job comes back', async () => {
  const uploads: Array<{ url: string; fileUri: string; mime: string; headers: Record<string, string> }> = [];
  const transport: Transport = {
    fetch: async () => {
      throw new Error('not in this test');
    },
    connect: () => {
      throw new Error('not in this test');
    },
    upload: async (url, fileUri, mime, headers, onProgress) => {
      uploads.push({ url, fileUri, mime, headers });
      onProgress?.(1);
      return { status: 202, body: JSON.stringify({ transcription: { id: 'job1', status: 'pending' } }) };
    },
  };
  const api = make(transport);
  const progress: number[] = [];
  const job = await api.transcribe({ accessToken: 'tok' }, 'file:///cache/clip.m4a', 'audio/m4a', 12.4, (f) => progress.push(f));
  expect(job).toEqual({ id: 'job1', status: 'pending' });
  expect(uploads[0]).toMatchObject({ url: 'https://termhub.dev/api/m/v1/transcriptions?seconds=12', fileUri: 'file:///cache/clip.m4a', mime: 'audio/m4a' });
  expect(uploads[0]!.headers['X-Termhub-App']).toBe('ios/0.1.0+1');
  expect(uploads[0]!.headers.Authorization).toBe('Bearer tok');
  expect(dpopPayload(uploads[0]!.headers.DPoP!)).toMatchObject({ htm: 'POST', htu: 'https://termhub.dev/api/m/v1/transcriptions', ath: b64url(sha256(utf8('tok'))) });
  expect(progress).toEqual([1]);
});

it('a non-2xx upload answer is an ApiError from its body; a 401 TOKEN_EXPIRED renews once and retries', async () => {
  const statuses = [400];
  const bodies: unknown[] = [{ error: 'Formato de áudio não aceito', code: 'BAD_REQUEST' }];
  const uploads: string[] = [];
  const transport: Transport = {
    fetch: async () => {
      throw new Error('not in this test');
    },
    connect: () => {
      throw new Error('not in this test');
    },
    upload: async (_url, _fileUri, _mime, headers) => {
      uploads.push(headers.Authorization!);
      return { status: statuses.shift()!, body: JSON.stringify(bodies.shift()) };
    },
  };
  const renew = jest.fn(async () => 'fresh' as string | null);
  const api = make(transport, renew);
  await expect(api.transcribe({ accessToken: 'tok' }, 'file:///cache/clip.m4a', 'audio/m4a', 1)).rejects.toMatchObject({ status: 400, code: 'BAD_REQUEST', message: 'Formato de áudio não aceito' });

  statuses.push(401, 202);
  bodies.push({ error: 'Sessão expirada.', code: 'TOKEN_EXPIRED' }, { transcription: { id: 'job2', status: 'pending' } });
  await expect(api.transcribe({ accessToken: 'tok' }, 'file:///cache/clip.m4a', 'audio/m4a', 1)).resolves.toEqual({ id: 'job2', status: 'pending' });
  expect(renew).toHaveBeenCalledTimes(1);
  expect(uploads).toEqual(['Bearer tok', 'Bearer tok', 'Bearer fresh']);
});

describe('attachments', () => {
  const attachment = { id: 'att1', name: 'relatorio.pdf', mime: 'application/pdf', kind: 'pdf', bytes: 10, status: 'pending', error_code: null, meta: null, created_at: '2026-09-26T00:00:00.000Z' };

  function uploadTransport(answers: Array<{ status: number; body: unknown }>) {
    const uploads: Array<{ url: string; fileUri: string; mime: string; headers: Record<string, string> }> = [];
    const transport: Transport = {
      fetch: async () => {
        throw new Error('not in this test');
      },
      connect: () => {
        throw new Error('not in this test');
      },
      upload: async (url, fileUri, mime, headers, onProgress) => {
        uploads.push({ url, fileUri, mime, headers });
        onProgress?.(0.5);
        const a = answers.shift()!;
        return { status: a.status, body: JSON.stringify(a.body) };
      },
    };
    return { transport, uploads };
  }

  it('uploads through the transport with the bearer, a DPoP proof for the bare path, and the name and project in the query', async () => {
    const { transport, uploads } = uploadTransport([{ status: 201, body: { attachment } }]);
    const progress: number[] = [];
    const api = make(transport);
    const result = await api.uploadAttachment({ accessToken: 'tok' }, { uri: 'file:///tmp/relatorio.pdf', name: 'relatório.pdf', mime: 'application/pdf' }, 'p-termhub', (f) => progress.push(f));
    expect(result).toEqual(attachment);
    expect(progress).toEqual([0.5]);
    expect(uploads[0]!.url).toBe('https://termhub.dev/api/m/v1/chat/attachments?name=relat%C3%B3rio.pdf&project_id=p-termhub');
    expect(uploads[0]!.fileUri).toBe('file:///tmp/relatorio.pdf');
    expect(uploads[0]!.mime).toBe('application/pdf');
    expect(uploads[0]!.headers['X-Termhub-App']).toBe('ios/0.1.0+1');
    expect(uploads[0]!.headers.Authorization).toBe('Bearer tok');
    expect(dpopPayload(uploads[0]!.headers.DPoP!)).toMatchObject({ htm: 'POST', htu: 'https://termhub.dev/api/m/v1/chat/attachments', ath: b64url(sha256(utf8('tok'))) });
  });

  it('surfaces a refusal as an ApiError and renews once on TOKEN_EXPIRED', async () => {
    const refused = uploadTransport([{ status: 415, body: { error: 'Tipo de arquivo não suportado', code: 'ATTACHMENT_TYPE' } }]);
    await expect(make(refused.transport).uploadAttachment({ accessToken: 'tok' }, { uri: 'file:///x', name: 'x.exe', mime: 'application/octet-stream' }, null)).rejects.toMatchObject({ status: 415, code: 'ATTACHMENT_TYPE' });

    const expired = uploadTransport([
      { status: 401, body: { error: 'x', code: 'TOKEN_EXPIRED' } },
      { status: 201, body: { attachment } },
    ]);
    const renew = jest.fn(async () => 'tok2');
    await make(expired.transport, renew).uploadAttachment({ accessToken: 'tok' }, { uri: 'file:///x', name: 'a.pdf', mime: 'application/pdf' }, null);
    expect(renew).toHaveBeenCalledTimes(1);
    expect(expired.uploads[1]!.headers.Authorization).toBe('Bearer tok2');
    expect(expired.uploads[1]!.url).toBe('https://termhub.dev/api/m/v1/chat/attachments?name=a.pdf');
  });

  it('builds an image source with the download url and signed headers', async () => {
    const { transport } = uploadTransport([]);
    const source = await make(transport).attachmentSource({ accessToken: 'tok' }, 'att1');
    expect(source.uri).toBe('https://termhub.dev/api/m/v1/chat/attachments/att1');
    expect(source.headers.Authorization).toBe('Bearer tok');
    expect(dpopPayload(source.headers.DPoP!)).toMatchObject({ htm: 'GET', htu: 'https://termhub.dev/api/m/v1/chat/attachments/att1' });
  });

  it('deletes an unsent attachment', async () => {
    const { transport, calls } = scripted([{ status: 200, body: { ok: true } }]);
    await make(transport).deleteAttachment({ accessToken: 'tok' }, 'att1');
    expect(calls[0]!.method).toBe('DELETE');
    expect(calls[0]!.url).toBe('https://termhub.dev/api/m/v1/chat/attachments/att1');
  });
});

describe('tab chat (spec 2026-10-01 tab chat §5.4)', () => {
  const summary = {
    id: 't 1',
    name: 'api',
    project: { id: 'p-termhub', key: 'TER', name: 'termhub' },
    machine: { id: 'm-jarvis', name: 'jarvis' },
    state: 'working',
    background: false,
    finished: false,
    state_at: null,
    needs_you: false,
    activity: 'Bash',
    activity_verb: null,
    availability: 'ready',
  };
  const page = { tab: summary, session_id: 's1', items: [{ kind: 'user', id: 'u1', at: '', text: 'oi', images: 0 }, { kind: 'hologram', id: 'x' }], before: 's1.10', live: 's1.99', mode: 'default', degraded: false, questions: [], suggestions: [] };

  it('tabs lists the summaries', async () => {
    const { transport, calls } = scripted([{ status: 200, body: { tabs: [summary] } }]);
    const res = await make(transport).tabs({ accessToken: 'tok' });
    expect(calls[0]).toMatchObject({ method: 'GET', url: 'https://termhub.dev/api/m/v1/tabs' });
    expect(res.tabs[0]!.name).toBe('api');
  });

  it('startSession posts the body and answers the new tab id', async () => {
    const { transport, calls } = scripted([{ status: 200, body: { tab_id: 't9' } }]);
    const res = await make(transport).startSession({ accessToken: 'tok' }, { project_id: 'p-termhub', prompt: 'oi' });
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://termhub.dev/api/m/v1/tabs' });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ project_id: 'p-termhub', prompt: 'oi' });
    expect(res).toEqual({ tab_id: 't9' });
  });

  it('tabChat reads a page, encodes the id and the cursor, and drops an item kind it does not know', async () => {
    const { transport, calls } = scripted([
      { status: 200, body: page },
      { status: 200, body: page },
    ]);
    const api = make(transport);
    const first = await api.tabChat({ accessToken: 'tok' }, 't 1');
    expect(calls[0]).toMatchObject({ method: 'GET', url: 'https://termhub.dev/api/m/v1/tabs/t%201/chat' });
    expect(first.items).toEqual([{ kind: 'user', id: 'u1', at: '', text: 'oi', images: 0 }]);
    await api.tabChat({ accessToken: 'tok' }, 't 1', 's1.10');
    expect(calls[1]!.url).toBe('https://termhub.dev/api/m/v1/tabs/t%201/chat?before=s1.10');
  });

  it('sendTabMessage posts the text; a 409 surfaces its code', async () => {
    const { transport, calls } = scripted([
      { status: 204, text: '' },
      { status: 409, body: { error: 'Responda a pergunta acima antes de enviar uma mensagem', code: 'WAITING_PERMISSION' } },
    ]);
    const api = make(transport);
    await api.sendTabMessage({ accessToken: 'tok' }, 't1', 'faz o deploy');
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://termhub.dev/api/m/v1/tabs/t1/chat/messages' });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ text: 'faz o deploy' });
    await expect(api.sendTabMessage({ accessToken: 'tok' }, 't1', 'x')).rejects.toMatchObject({ status: 409, code: 'WAITING_PERMISSION' });
  });

  it('tabAction posts the action and answers the mode', async () => {
    const { transport, calls } = scripted([{ status: 200, body: { done: true, mode: 'plan' } }]);
    const res = await make(transport).tabAction({ accessToken: 'tok' }, 't1', 'cycle_mode');
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://termhub.dev/api/m/v1/tabs/t1/chat/actions' });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ action: 'cycle_mode' });
    expect(res).toEqual({ done: true, mode: 'plan' });
  });

  it('tabScreen reads the pane, with the line count', async () => {
    const { transport, calls } = scripted([{ status: 200, body: { text: '$ ls' } }]);
    const res = await make(transport).tabScreen({ accessToken: 'tok' }, 't1', 80);
    expect(calls[0]).toMatchObject({ method: 'GET', url: 'https://termhub.dev/api/m/v1/tabs/t1/screen?lines=80' });
    expect(res.text).toBe('$ ls');
  });

  it('uploadTabFile posts the file as raw bytes (octet-stream, so a JSON file is not parsed), the name in the query', async () => {
    const uploads: Array<{ url: string; fileUri: string; mime: string; headers: Record<string, string> }> = [];
    const transport: Transport = {
      fetch: async () => {
        throw new Error('not in this test');
      },
      connect: () => {
        throw new Error('not in this test');
      },
      upload: async (url, fileUri, mime, headers) => {
        uploads.push({ url, fileUri, mime, headers });
        return { status: 200, body: JSON.stringify({ path: '/tmp/termhub/foto.png', name: 'foto.png' }) };
      },
    };
    const res = await make(transport).uploadTabFile({ accessToken: 'tok' }, 't1', 'file:///x/dados.json', 'foto ü.png', 'application/json');
    expect(res).toEqual({ path: '/tmp/termhub/foto.png', name: 'foto.png' });
    expect(uploads[0]!.url).toBe('https://termhub.dev/api/m/v1/tabs/t1/chat/files?name=foto%20%C3%BC.png');
    expect(uploads[0]!.mime).toBe('application/octet-stream');
    expect(dpopPayload(uploads[0]!.headers.DPoP!)).toMatchObject({ htm: 'POST', htu: 'https://termhub.dev/api/m/v1/tabs/t1/chat/files' });
  });

  it('tabEvents connects to /ws/m/tabs/:id with the cursor, signs the bare path and hands over the frames', async () => {
    const connects: Array<{ url: string; headers: Record<string, string>; handlers: import('./transport').TransportSocketHandlers }> = [];
    const transport: Transport = {
      fetch: () => {
        throw new Error('not in this test');
      },
      connect: (url, headers, handlers) => {
        connects.push({ url, headers, handlers });
        return { close: jest.fn() };
      },
      upload: () => {
        throw new Error('not in this test');
      },
    };
    const api = make(transport);
    const onFrame = jest.fn();
    const close = api.tabEvents(() => ({ accessToken: 'tok' }), 't 1', { after: () => 's1.99', onFrame, onClose: jest.fn() });
    await waitFor(() => connects.length > 0);
    expect(connects[0]!.url).toBe('wss://termhub.dev/ws/m/tabs/t%201?v=1&after=s1.99');
    expect(dpopPayload(connects[0]!.headers.DPoP!)).toMatchObject({ htm: 'GET', htu: 'https://termhub.dev/ws/m/tabs/t%201', ath: b64url(sha256(utf8('tok'))) });
    connects[0]!.handlers.onOpen();
    connects[0]!.handlers.onMessage(JSON.stringify({ type: 'hello', protocol: 1, server_time: new Date((NOW + 7) * 1000).toISOString(), availability: 'ready' }));
    expect(api.skewSeconds).toBe(7);
    expect(onFrame).toHaveBeenCalledWith({ type: 'hello', protocol: 1, server_time: expect.any(String), availability: 'ready' });
    close();
  });
});
