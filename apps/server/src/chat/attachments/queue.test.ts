import { describe, expect, it, vi } from 'vitest';
import { minimalDocx } from '../../../test/zip.js';
import type { AttachmentRow, ChatAttachmentsRepo } from '../../db/repositories/chat-attachments.js';
import { ExtractError, extract } from './extract.js';
import { MAX_PARSE_ATTEMPTS, MAX_TRANSCRIPTION_ATTEMPTS, REQUEUE_MIN_AGE_MS, createExtractionQueue, requeuePending } from './queue.js';

const row = (over: Partial<AttachmentRow> = {}): AttachmentRow => ({
  id: 'at1', user_id: 'u1', conversation_id: 'c1', message_id: null, name: 'a.pdf', mime: 'application/pdf', kind: 'pdf', bytes: 3, sha256: 'h',
  status: 'pending', error_code: null, extracted_text: null, meta: null, created_at: '2026-09-26T12:00:00.000Z', ...over,
});

function build(rows: AttachmentRow[], extractImpl: typeof extract) {
  const store = new Map(rows.map((r) => [r.id, { ...r }]));
  const repo = {
    findById: vi.fn(async (id: string) => store.get(id) ?? null),
    setExtracted: vi.fn(async (id: string, text: string | null, meta: Record<string, unknown> | null) => {
      const r = store.get(id);
      if (!r) return null;
      Object.assign(r, { status: 'ready', extracted_text: text, meta, error_code: null });
      return { ...r };
    }),
    setFailed: vi.fn(async (id: string, code: string) => {
      const r = store.get(id);
      if (!r) return null;
      Object.assign(r, { status: 'failed', error_code: code });
      return { ...r };
    }),
    listPending: vi.fn(async (olderThan?: Date) => [...store.values()].filter((r) => r.status === 'pending' && (!olderThan || new Date(r.created_at) < olderThan))),
    markAttempt: vi.fn(async (id: string) => {
      const r = store.get(id);
      if (!r || r.status !== 'pending') return null;
      const attempts = (Number(r.meta?.attempts) || 0) + 1;
      r.meta = { ...(r.meta ?? {}), attempts };
      return attempts;
    }),
  } as unknown as ChatAttachmentsRepo;
  const files = { read: vi.fn(async (_u: string, id: string) => (id === 'gone' ? Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })) : Buffer.from('abc'))) };
  const onDone = vi.fn();
  const log = { warn: vi.fn(), info: vi.fn() };
  const queue = createExtractionQueue({ repo, store: files, extract: extractImpl, whisper: { whisperUrl: 'http://w', language: 'pt' }, onDone, log });
  return { queue, repo, files, onDone, log, store };
}

describe('extraction queue', () => {
  it('runs one job at a time, in order, and publishes the updated row', async () => {
    const order: string[] = [];
    let release!: () => void;
    const first = new Promise<void>((r) => (release = r));
    const extractImpl = vi.fn(async (kind: string, _f: Buffer, _m: string) => {
      order.push(`start:${kind}`);
      if (kind === 'pdf') await first;
      order.push(`end:${kind}`);
      return { text: `texto ${kind}`, meta: { truncated: false } };
    }) as unknown as typeof extract;
    const { queue, onDone } = build([row({ id: 'a', kind: 'pdf' }), row({ id: 'b', kind: 'text' })], extractImpl);
    queue.enqueue('a');
    queue.enqueue('b');
    await new Promise((r) => setTimeout(r, 5));
    expect(order).toEqual(['start:pdf']);
    release();
    await queue.idle();
    expect(order).toEqual(['start:pdf', 'end:pdf', 'start:text', 'end:text']);
    expect(onDone.mock.calls.map((c) => [c[0].id, c[0].status, c[0].extracted_text])).toEqual([['a', 'ready', 'texto pdf'], ['b', 'ready', 'texto text']]);
    expect(extractImpl).toHaveBeenCalledWith('pdf', Buffer.from('abc'), 'application/pdf', { whisperUrl: 'http://w', language: 'pt' });
  });

  it('a pending video share_file published is settled without whisper and keeps its source; the person\'s own is transcribed (TER-1362)', async () => {
    const extractImpl = vi.fn(async () => ({ text: 'fala', meta: { duration_s: 3 } })) as unknown as typeof extract;
    const shared = { source: 'machine', machine_id: 'm1' };
    const { queue, onDone, store } = build([row({ id: 'a', kind: 'video', meta: { ...shared } }), row({ id: 'b', kind: 'video' })], extractImpl);
    queue.enqueue('a');
    queue.enqueue('b');
    await queue.idle();
    expect(extractImpl).toHaveBeenCalledTimes(1);
    expect(store.get('a')).toMatchObject({ status: 'ready', extracted_text: null, meta: shared });
    expect(store.get('b')).toMatchObject({ status: 'ready', extracted_text: 'fala' });
    expect(onDone.mock.calls.map((c) => c[0].id)).toEqual(['a', 'b']);
  });

  it('an ExtractError becomes the row failure code; anything else is ATTACHMENT_INVALID and logged by name only', async () => {
    const extractImpl = vi.fn(async (kind: string) => {
      if (kind === 'audio') throw new ExtractError('TRANSCRIPTION_UNAVAILABLE');
      throw new Error('pg: connection refused at 10.0.0.1 while parsing SEGREDO');
    }) as unknown as typeof extract;
    const { queue, onDone, log, repo } = build([row({ id: 'a', kind: 'audio' }), row({ id: 'b', kind: 'pdf' })], extractImpl);
    queue.enqueue('a');
    queue.enqueue('b');
    await queue.idle();
    expect(repo.setFailed).toHaveBeenCalledWith('a', 'TRANSCRIPTION_UNAVAILABLE');
    expect(repo.setFailed).toHaveBeenCalledWith('b', 'ATTACHMENT_INVALID');
    expect(onDone.mock.calls.map((c) => [c[0].id, c[0].status, c[0].error_code])).toEqual([['a', 'failed', 'TRANSCRIPTION_UNAVAILABLE'], ['b', 'failed', 'ATTACHMENT_INVALID']]);
    expect(JSON.stringify(log.warn.mock.calls)).not.toMatch(/SEGREDO|10\.0\.0\.1/);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('the reason an unavailable transcription carries goes to the row (TER-1035)', async () => {
    const extractImpl = vi.fn(async () => {
      throw new ExtractError('TRANSCRIPTION_UNAVAILABLE', 'refused', { reason: 'refused' });
    }) as unknown as typeof extract;
    const { queue, repo } = build([row({ id: 'a', kind: 'audio' })], extractImpl);
    queue.enqueue('a');
    await queue.idle();
    expect(repo.setFailed).toHaveBeenCalledWith('a', 'TRANSCRIPTION_UNAVAILABLE', 'refused');
  });

  it('hands whisper the language hints stored on the row at upload (TER-1096)', async () => {
    const extractImpl = vi.fn(async () => ({ text: 'hello', meta: { language: 'en' } })) as unknown as typeof extract;
    const { queue } = build([row({ id: 'a', kind: 'audio', meta: { language_hints: ['en', 'pt'] } })], extractImpl);
    queue.enqueue('a');
    await queue.idle();
    expect(extractImpl).toHaveBeenCalledWith('audio', expect.any(Buffer), 'application/pdf', { whisperUrl: 'http://w', language: 'pt', hints: ['en', 'pt'] });
  });

  it('a file that is gone fails the row as ATTACHMENT_INVALID; a row that is gone or already done is skipped', async () => {
    const extractImpl = vi.fn(async () => ({ text: 'x', meta: {} })) as unknown as typeof extract;
    const { queue, onDone, repo } = build([row({ id: 'gone' }), row({ id: 'done', status: 'ready' })], extractImpl);
    queue.enqueue('gone');
    queue.enqueue('done');
    queue.enqueue('missing');
    await queue.idle();
    expect(repo.setFailed).toHaveBeenCalledWith('gone', 'ATTACHMENT_INVALID');
    expect(extractImpl).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('a job whose row was deleted mid-extraction publishes nothing', async () => {
    const { queue, onDone, store } = build([row({ id: 'a' })], (async () => {
      store.delete('a');
      return { text: 'x', meta: {} };
    }) as unknown as typeof extract);
    queue.enqueue('a');
    await queue.idle();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('marks the attempt before parsing, so a file that kills the process is not parsed forever: past the cap the row fails without a parse', async () => {
    const extractImpl = vi.fn(async () => ({ text: 'x', meta: {} })) as unknown as typeof extract;
    const { queue, repo, onDone } = build([row({ id: 'a' }), row({ id: 'poison', meta: { attempts: MAX_PARSE_ATTEMPTS } }), row({ id: 'clip', kind: 'audio', meta: { attempts: MAX_TRANSCRIPTION_ATTEMPTS } })], extractImpl);
    queue.enqueue('a');
    queue.enqueue('poison');
    queue.enqueue('clip');
    await queue.idle();
    expect(repo.markAttempt).toHaveBeenCalledWith('a');
    // Written before the parse: a process the parse kills leaves the attempt on the row.
    expect(vi.mocked(repo.markAttempt).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(extractImpl).mock.invocationCallOrder[0]);
    expect(extractImpl).toHaveBeenCalledTimes(1);
    expect(repo.setFailed).toHaveBeenCalledWith('poison', 'ATTACHMENT_INVALID');
    // A day of whisper out of reach says so (TER-1035).
    expect(repo.setFailed).toHaveBeenCalledWith('clip', 'TRANSCRIPTION_UNAVAILABLE', 'unreachable');
    expect(onDone.mock.calls.map((c) => [c[0].id, c[0].status])).toEqual([['a', 'ready'], ['poison', 'failed'], ['clip', 'failed']]);
  });

  it('a retryable failure (whisper still loading its model) leaves the row pending for the next re-queue, until the attempts run out', async () => {
    const extractImpl = vi.fn(async () => {
      throw new ExtractError('TRANSCRIPTION_UNAVAILABLE', 'whisper is loading', { retryable: true });
    }) as unknown as typeof extract;
    const { queue, repo, onDone, store, log } = build([row({ id: 'clip', kind: 'audio' }), row({ id: 'last', kind: 'audio', meta: { attempts: MAX_TRANSCRIPTION_ATTEMPTS - 1 } })], extractImpl);
    queue.enqueue('clip');
    queue.enqueue('last');
    await queue.idle();
    expect(store.get('clip')!.status).toBe('pending');
    expect(repo.setFailed).not.toHaveBeenCalledWith('clip', expect.anything());
    expect(repo.setFailed).toHaveBeenCalledWith('last', 'TRANSCRIPTION_UNAVAILABLE');
    expect(onDone.mock.calls.map((c) => c[0].id)).toEqual(['last']);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('never runs the id that is running: a re-queue while a job is in flight is dropped, so a row left pending is not retried at once', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const extractImpl = vi.fn(async () => {
      await gate;
      throw new ExtractError('TRANSCRIPTION_UNAVAILABLE', 'whisper is loading', { retryable: true });
    }) as unknown as typeof extract;
    const { queue, store } = build([row({ id: 'a', kind: 'audio' })], extractImpl);
    queue.enqueue('a');
    await new Promise((r) => setTimeout(r, 5));
    queue.enqueue('a'); // the hourly re-queue, mid-job
    release();
    await queue.idle();
    expect(extractImpl).toHaveBeenCalledTimes(1);
    expect(store.get('a')!.meta).toEqual({ attempts: 1 });
  });

  it('requeuePending with an age re-enqueues only the pending rows older than it (the hourly pass)', async () => {
    const extractImpl = vi.fn(async () => ({ text: 'x', meta: {} })) as unknown as typeof extract;
    const now = new Date('2026-09-26T13:00:00.000Z');
    const { queue, repo } = build([row({ id: 'old', created_at: new Date(now.getTime() - 2 * REQUEUE_MIN_AGE_MS).toISOString() }), row({ id: 'fresh', created_at: new Date(now.getTime() - 1000).toISOString() })], extractImpl);
    const olderThan = new Date(now.getTime() - REQUEUE_MIN_AGE_MS);
    expect(await requeuePending(queue, repo, olderThan)).toBe(1);
    expect(repo.listPending).toHaveBeenCalledWith(olderThan);
    await queue.idle();
    expect(extractImpl).toHaveBeenCalledTimes(1);
  });

  it('requeuePending re-enqueues every pending row on boot and dedupes an id already queued', async () => {
    const extractImpl = vi.fn(async () => ({ text: 'x', meta: {} })) as unknown as typeof extract;
    const { queue, repo } = build([row({ id: 'a' }), row({ id: 'b' }), row({ id: 'c', status: 'ready' })], extractImpl);
    queue.enqueue('a');
    expect(await requeuePending(queue, repo)).toBe(2);
    await queue.idle();
    expect(extractImpl).toHaveBeenCalledTimes(2);
  });
});

describe('extraction queue with the real worker (TER-196)', () => {
  const SPIN = new URL('../../../test/workers/spin.ts', import.meta.url);
  const MISSING = new URL('../../../test/workers/missing.ts', import.meta.url);

  it('a parse that runs out of time fails its row, and the next job runs and extracts', async () => {
    const extractImpl = ((kind, file, mime, w) => extract(kind, file, mime, kind === 'pdf' ? { ...w, workerUrl: SPIN, timeoutMs: 1_000 } : w)) as typeof extract;
    const { queue, files, onDone } = build([row({ id: 'hang', kind: 'pdf' }), row({ id: 'doc', kind: 'docx', name: 'a.docx' })], extractImpl);
    files.read.mockImplementation(async (_u: string, id: string) => (id === 'doc' ? minimalDocx(['Olá mundo']) : Buffer.from('%PDF-1.4')));
    queue.enqueue('hang');
    queue.enqueue('doc');
    await queue.idle();
    expect(onDone.mock.calls.map((c) => [c[0].id, c[0].status, c[0].error_code, c[0].extracted_text])).toEqual([
      ['hang', 'failed', 'ATTACHMENT_INVALID', null],
      ['doc', 'ready', null, 'Olá mundo'],
    ]);
  }, 30_000);

  it('a worker that cannot start leaves the row pending for the hourly re-queue, then fails it when the attempts run out', async () => {
    const extractImpl = ((kind, file, mime, w) => extract(kind, file, mime, { ...w, workerUrl: MISSING })) as typeof extract;
    const { queue, repo, store, log } = build([row({ id: 'first' }), row({ id: 'last', meta: { attempts: MAX_PARSE_ATTEMPTS - 1 } })], extractImpl);
    queue.enqueue('first');
    queue.enqueue('last');
    await queue.idle();
    expect(store.get('first')!.status).toBe('pending');
    expect(repo.setFailed).toHaveBeenCalledWith('last', 'ATTACHMENT_INVALID');
    expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'first', kind: 'pdf', code: 'ATTACHMENT_INVALID' }), 'attachment extraction deferred');
  }, 30_000);
});
