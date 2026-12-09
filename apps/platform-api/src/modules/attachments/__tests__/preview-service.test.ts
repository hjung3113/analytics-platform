import { createHash, createHmac } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';

import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import { HttpError } from '../../../lib/errors.js';
import { StorageUnavailableError, type StorageReadRange } from '../../../lib/storage/index.js';
import { platformErrorHandler } from '../../platform-port/transport.js';
import { PREVIEW_TEXT_BUDGET_MS, PREVIEW_TEXT_DETECT_BYTES } from '../preview-text.js';
import { createAttachmentsService, type PreviewAttachmentInput } from '../service.js';

const FILE = 'evidence';
const WORKSPACE = 'workspace';
const KEY = `${WORKSPACE}/${FILE}/evidence.csv`;
const SIGNING_KEY = 'synthetic-preview-test-key';
const HEAD = 'name,note\r\n1,"one\ntwo"\r\n';
const BODY = Buffer.from(`${HEAD}2,three\n3,four`);
const NEXT_OFFSET = Buffer.byteLength(HEAD);
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function fixture(bytes = BODY, { chunkSize = 64 * 1024 } = {}) {
  const row = {
    id: FILE, storage_key: KEY, size_bytes: bytes.length, sha256: sha256(bytes), name: 'evidence.csv',
    parent_kind: 'validation_issue', parent_id: 'issue', voc_id: null, comment_id: null, comment_kind: null,
    uploaded_by_actor_id: 'writer',
  };
  const recordRead = vi.fn();
  const assertCanRead = vi.fn();
  const get = vi.fn(async (_key: string, range?: { start: number; end?: number }) => {
    const start = range?.start ?? 0;
    const end = range?.end === undefined ? bytes.length : range.end + 1;
    function* chunks() {
      for (let at = start; at < end; at += chunkSize) yield bytes.subarray(at, Math.min(at + chunkSize, end));
    }
    return { stream: Readable.from(chunks()), size: end - start, mimeType: 'text/csv' };
  });
  const storageGet = vi.fn((key: string, range?: StorageReadRange, _signal?: AbortSignal) =>
    range ? get(key, range) : get(key));
  const service = createAttachmentsService({
    storage: { put: vi.fn(), get: storageGet, delete: vi.fn(), exists: vi.fn() },
    auditService: {} as never,
    db: { execute: vi.fn(async () => ({ rows: [row] })) } as never,
    idempotencyService: {} as never,
    vocReadService: {} as never,
    parents: [{ kind: 'validation_issue', assertCanRead, recordRead }],
    previewSigningKey: SIGNING_KEY,
  });
  const read = (request: Partial<PreviewAttachmentInput['request']>, signal?: AbortSignal) =>
    service.previewAttachment({
      actor: { actor_id: 'reader', workspace_id: WORKSPACE, role_level: 'user' },
      parent: { kind: 'validation_issue', id: 'issue' },
      request: { attachmentId: row.id, from: 1, limit: 2, ...request },
      ...(signal ? { signal } : {}),
    });
  const preview = async (request: Partial<PreviewAttachmentInput['request']> = {}) => {
    const result = await read(request);
    if (!result.ok) throw new Error(result.code);
    if (result.preview.format !== 'text') throw new Error('expected a text preview');
    return result.preview;
  };
  return { preview, read, get, storageGet, row, recordRead, assertCanRead };
}

function continuation(window: Awaited<ReturnType<ReturnType<typeof fixture>['preview']>>) {
  expect(window).toMatchObject({ resume: expect.any(String), nextFrom: expect.any(Number) });
  if (window.nextFrom === null || !window.resume) throw new Error('expected a preview continuation');
  return { from: window.nextFrom, resume: window.resume };
}

/** Sign a synthetic offset to exercise the physical check separately from the signature check. */
function withOffset(token: string, offset: number): string {
  const payload = token.slice(0, token.indexOf('.'));
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
  const encoded = Buffer.from(JSON.stringify({ ...data, offset })).toString('base64url');
  const mac = createHmac('sha256', SIGNING_KEY).update('attachment-preview-v1.').update(encoded).digest('base64url');
  return `${encoded}.${mac}`;
}

describe('attachment preview storage', () => {
  it('continues auto-detected TSV from its signed byte offset without inspecting the suffix', async () => {
    const head = 'name\tvalue\nEQ-A01\t1\nEQ-A01\t2\nEQ-A01\t3\nEQ-A01\t4\n';
    const { preview, get, row } = fixture(Buffer.from(head + 'plain continuation\nEQ-A02\t2'));
    row.name = 'evidence.txt';
    const first = await preview({ limit: 5 });
    const next = continuation(first);
    get.mockClear();

    expect(first.delimiter).toBe('tab');
    expect(next.from).toBe(6);
    expect(await preview(next)).toMatchObject({
      delimiter: 'tab', rows: [{ row: 6, cells: ['plain continuation'] }, { row: 7, cells: ['EQ-A02', '2'] }],
    });
    const offset = Buffer.byteLength(head);
    expect(get.mock.calls).toEqual([[KEY, { start: offset - 1, end: offset }], [KEY, { start: offset }]]);
  });

  it('redetects from the head if a previous explicit override is omitted', async () => {
    const { preview, get, row } = fixture(Buffer.from('name\tvalue\nEQ-A01\t1\nEQ-A02\t2'));
    row.name = 'evidence.log';
    const next = continuation(await preview({ delimiter: 'none' }));
    get.mockClear();
    expect(await preview(next)).toMatchObject({ delimiter: 'tab', rows: [{ row: 3, cells: ['EQ-A02', '2'] }] });
    expect(get.mock.calls).toEqual([[KEY]]);
  });

  it.each([
    ['.txt', 'range'],
    ['.log', 'from start'],
  ] as const)('preserves a legacy %s checkpoint through a %s read and the next continuation', async (extension, mode) => {
    const head = 'name\tvalue\nEQ-A01\t1\n';
    const bytes = Buffer.from(head + 'EQ-A02\t2\nEQ-A03\t3');
    const { preview, get, row, recordRead } = fixture(bytes);
    row.name = 'evidence' + extension;
    const offset = Buffer.byteLength(head);
    // The pre-detection token format had no delimiter provenance field.
    const payload = Buffer.from(JSON.stringify({
      attachmentId: row.id, sha256: row.sha256, size: bytes.length, delimiter: 'none', row: 3, offset, encoding: 'utf-8',
    })).toString('base64url');
    const mac = createHmac('sha256', SIGNING_KEY).update('attachment-preview-v1.').update(payload).digest('base64url');
    const probe = [KEY, { start: offset - 1, end: offset }];
    const suffix = [KEY, { start: offset }];
    if (mode === 'from start') {
      // The reader rejects a suffix whose reported length differs from the requested range.
      get.mockImplementationOnce(async () => ({
        stream: Readable.from([bytes.subarray(offset - 1, offset + 1)]), size: 2, mimeType: 'text/plain',
      })).mockResolvedValueOnce({ stream: Readable.from([]), size: 0, mimeType: 'text/plain' });
    }

    const window = await preview({ from: 3, limit: 1, resume: `${payload}.${mac}` });
    expect(window).toMatchObject({ delimiter: 'none', rows: [{ row: 3, cells: ['EQ-A02\t2'] }] });
    expect(get.mock.calls).toEqual(mode === 'range' ? [probe, suffix] : [probe, suffix, [KEY]]);
    expect(recordRead).toHaveBeenCalledBefore(get);

    const next = continuation(window);
    get.mockClear();
    expect(await preview(next)).toMatchObject({ delimiter: 'none', rows: [{ row: 4, cells: ['EQ-A03\t3'] }] });
    const nextOffset = offset + Buffer.byteLength('EQ-A02\t2\n');
    expect(get.mock.calls).toEqual([[KEY, { start: nextOffset - 1, end: nextOffset }], [KEY, { start: nextOffset }]]);
  });

  it.each([
    ['at', '', 'tab'],
    ['beyond', 'x', 'none'],
  ] as const)('uses only complete detection lines when EOF is %s the byte cut', async (_position, tail, delimiter) => {
    const prefix = Buffer.alloc(PREVIEW_TEXT_DETECT_BYTES, 'x');
    prefix.write('name\tvalue\nEQ-A01\t');
    const { row, preview } = fixture(Buffer.concat([prefix, Buffer.from(tail)]));
    row.name = 'evidence.txt';
    const window = await preview();
    expect(window.delimiter).toBe(delimiter);
    expect(window.rows[0]?.cells).toEqual(delimiter === 'tab' ? ['name', 'value'] : ['name\tvalue']);
  });

  it('preserves the signed encoding on an exact-cut legacy checkpoint after a full-read fallback', async () => {
    const head = Buffer.from('name,value\nfirst,1\n');
    const offset = head.length;
    const bytes = Buffer.alloc(PREVIEW_TEXT_DETECT_BYTES, 'x');
    head.copy(bytes);
    bytes.write('second,2\nlast,', offset);
    // The older UTF-8 prefix detector left this incomplete sequence pending. At EOF it detects CP949.
    bytes.set([0xe1, 0xa1], bytes.length - 2);
    const { preview, get, row } = fixture(bytes);
    const payload = Buffer.from(JSON.stringify({
      attachmentId: row.id, sha256: row.sha256, size: bytes.length, delimiter: 'comma', row: 3, offset, encoding: 'utf-8',
    })).toString('base64url');
    const mac = createHmac('sha256', SIGNING_KEY).update('attachment-preview-v1.').update(payload).digest('base64url');
    const request = { from: 3, limit: 1, resume: `${payload}.${mac}` };
    const probe = { start: offset - 1, end: offset };
    const suffix = { start: offset };

    const ranged = await preview(request);
    expect(get.mock.calls).toEqual([[KEY, probe], [KEY, suffix]]);
    expect(ranged).toMatchObject({ encoding: 'utf-8', rows: [{ row: 3, cells: ['second', '2'] }], nextFrom: 4 });
    const next = continuation(ranged);

    get.mockClear();
    get.mockImplementationOnce(async () => ({
      stream: Readable.from([bytes.subarray(probe.start, probe.end + 1)]), size: 2, mimeType: 'text/csv',
    })).mockResolvedValueOnce({ stream: Readable.from([]), size: 0, mimeType: 'text/csv' });
    const fallback = await preview(request);
    expect(get.mock.calls).toEqual([[KEY, probe], [KEY, suffix], [KEY]]);
    expect({ encoding: fallback.encoding, rows: fallback.rows, next: continuation(fallback) })
      .toEqual({ encoding: ranged.encoding, rows: ranged.rows, next });
  });

  it('keeps row coordinates and the full read for requests without a token', async () => {
    const { preview, get } = fixture();
    const answer = await preview({ from: 3 });
    expect(answer.rows).toEqual([{ row: 4, cells: ['2', 'three'] }, { row: 5, cells: ['3', 'four'] }]);
    expect(answer.nextFrom).toBeNull();
    expect(get.mock.calls).toEqual([[KEY]]);
  });

  it('reads a resumed window at the parser’s byte offset and audits the requested window before storage', async () => {
    const { preview, get, recordRead } = fixture();
    const next = continuation(await preview());
    const fromStart = await preview({ from: next.from });
    get.mockClear();
    recordRead.mockClear();
    expect(await preview(next)).toEqual(fromStart);
    expect(get.mock.calls).toEqual([[KEY, { start: NEXT_OFFSET - 1, end: NEXT_OFFSET }], [KEY, { start: NEXT_OFFSET }]]);
    expect(recordRead).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ via: 'preview', window: { from: 4, limit: 2 } }));
    expect(recordRead).toHaveBeenCalledBefore(get);
  });

  it.each(['timeout', 'disconnect'] as const)('destroys a one-byte stalled probe on %s before opening another read', async (cancel) => {
    const { preview, read, get, storageGet } = fixture();
    const next = continuation(await preview());
    get.mockClear();
    storageGet.mockClear();
    let firstByte = () => {};
    const started = new Promise<void>(resolve => { firstByte = resolve; });
    let sent = false;
    const probe = new Readable({
      read() {
        if (sent) return;
        sent = true;
        this.push(BODY.subarray(NEXT_OFFSET - 1, NEXT_OFFSET));
        firstByte();
      },
    });
    get.mockResolvedValueOnce({ stream: probe, size: 2, mimeType: 'text/csv' });
    const caller = new AbortController();
    const disconnected = new Error('client disconnected');
    vi.useFakeTimers();
    const pending = read(next, caller.signal);
    const settled = pending.catch((error: unknown) => error);
    try {
      await started;
      if (cancel === 'timeout') await vi.advanceTimersByTimeAsync(PREVIEW_TEXT_BUDGET_MS);
      else caller.abort(disconnected);
      expect(probe.destroyed).toBe(true);
      expect(storageGet.mock.lastCall?.[2]?.aborted).toBe(true);
      expect(await settled).toEqual(cancel === 'timeout' ? { ok: false, code: 'preview.timeout' } : disconnected);
      expect(get.mock.calls).toEqual([[KEY, { start: NEXT_OFFSET - 1, end: NEXT_OFFSET }]]);
    } finally {
      probe.destroy();
      await settled;
      vi.useRealTimers();
    }
  });

  it('limits the suffix read to the budget left after the probe', async () => {
    const { preview, read, get, storageGet } = fixture();
    const next = continuation(await preview());
    storageGet.mockClear();
    const probe = new PassThrough();
    const suffix = new PassThrough();
    let openSuffix = () => {};
    const opened = new Promise<void>(resolve => { openSuffix = resolve; });
    get.mockResolvedValueOnce({ stream: probe, size: 2, mimeType: 'text/csv' });
    get.mockImplementationOnce(async () => {
      openSuffix();
      return { stream: suffix, size: BODY.length - NEXT_OFFSET, mimeType: 'text/csv' };
    });

    vi.useFakeTimers();
    const pending = read(next);
    const settled = pending.catch((error: unknown) => error);
    try {
      await vi.advanceTimersByTimeAsync(PREVIEW_TEXT_BUDGET_MS - 1);
      probe.end(BODY.subarray(NEXT_OFFSET - 1, NEXT_OFFSET + 1));
      await opened;
      await vi.advanceTimersByTimeAsync(1);
      expect(suffix.destroyed).toBe(true);
      const [probeRead, suffixRead] = storageGet.mock.calls;
      expect(suffixRead?.[2]).toBe(probeRead?.[2]);
      expect(await settled).toEqual({ ok: false, code: 'preview.timeout' });
    } finally {
      probe.destroy();
      suffix.destroy();
      await settled;
      vi.useRealTimers();
    }
  });

  it('stops reading buffered chunks when the wall-clock budget expires before the timer can fire', async () => {
    const { read, get } = fixture();
    let elapsed = 0;
    let chunksRead = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    const chunks = 5;
    const source = Readable.from((function* () {
      for (let index = 0; index < chunks; index += 1) {
        chunksRead += 1;
        elapsed += PREVIEW_TEXT_BUDGET_MS;
        yield Buffer.from('x\n');
      }
    })());
    get.mockResolvedValueOnce({ stream: source, size: 2 * chunks, mimeType: 'text/csv' });

    try {
      expect(await read({ from: chunks })).toEqual({ ok: false, code: 'preview.timeout' });
      expect(source.destroyed).toBe(true);
      expect(chunksRead).toBeLessThan(chunks);
    } finally {
      clock.mockRestore();
    }
  });

  it('reports a timed-out storage open before the deadline timer fires', async () => {
    const { read, storageGet } = fixture();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    storageGet.mockImplementationOnce(async (_key, _range, signal) => {
      clock.mockReturnValue(PREVIEW_TEXT_BUDGET_MS + 1);
      expect(vi.getTimerCount()).toBe(1);
      expect(signal?.aborted).toBe(false);
      throw new StorageUnavailableError('storage open failed');
    });

    try {
      await expect(read({})).resolves.toEqual({ ok: false, code: 'preview.timeout' });
    } finally {
      clock.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each(['probe', 'suffix'] as const)('returns a safe 502 when opening the %s fails', async (failedRead) => {
    const { preview, read, get, row } = fixture();
    const next = continuation(await preview());
    if (failedRead === 'suffix') {
      get.mockResolvedValueOnce({
        stream: Readable.from([BODY.subarray(NEXT_OFFSET - 1, NEXT_OFFSET + 1)]),
        size: 2, mimeType: 'text/csv',
      });
    }
    get.mockRejectedValueOnce(new StorageUnavailableError(`storage: get failed for key=${KEY}`));

    const app = Fastify();
    app.setErrorHandler(platformErrorHandler);
    app.get('/preview', () => read(next));
    try {
      const response = await app.inject('/preview');
      expect(response.statusCode).toBe(502);
      expect(response.json()).toEqual({ code: 'storage.unavailable', message: 'storage.unavailable' });
      expect(response.body).not.toContain(KEY);
      expect(response.body).not.toContain(row.name);
    } finally {
      await app.close();
    }
  });

  it('judges access again before touching storage', async () => {
    const { preview, get, assertCanRead, recordRead } = fixture();
    const next = continuation(await preview());
    get.mockClear();
    recordRead.mockClear();
    assertCanRead.mockRejectedValueOnce(new HttpError('permission.denied', 'hidden issue'));
    await expect(preview(next)).rejects.toMatchObject({ code: 'permission.denied' });
    expect(get).not.toHaveBeenCalled();
    expect(recordRead).not.toHaveBeenCalled();
  });

  it.each([
    'file', 'sha256', 'size', 'encoding', 'delimiter', 'from', 'MAC', 'past the end', 'inside a record', 'inside CRLF',
  ] as const)(
    'falls back to the same from-start window after a mismatch in %s',
    async (changed) => {
      const { preview, get, row } = fixture();
      const next = continuation(await preview());
      const request: Partial<PreviewAttachmentInput['request']> = { ...next };
      switch (changed) {
        case 'file': row.id = 'other-file'; break;
        case 'sha256': row.sha256 = 'f'.repeat(64); break;
        case 'size': row.size_bytes += 1; break;
        case 'encoding': request.encoding = 'cp949'; break;
        case 'delimiter': request.delimiter = 'none'; break;
        case 'from': request.from = 5; break;
        case 'MAC': {
          const signature = next.resume.indexOf('.') + 1;
          const replacement = next.resume[signature] === 'A' ? 'B' : 'A';
          request.resume = next.resume.slice(0, signature) + replacement + next.resume.slice(signature + 1);
          break;
        }
        case 'past the end': request.resume = withOffset(next.resume, BODY.length + 1); break;
        case 'inside a record': request.resume = withOffset(next.resume, NEXT_OFFSET + 1); break;
        case 'inside CRLF': request.resume = withOffset(next.resume, NEXT_OFFSET - 1); break;
      }
      const { resume: _resume, ...fromStart } = request;
      const expected = await preview(fromStart);
      get.mockClear();
      expect(await preview(request)).toEqual(expected);
      const calls = get.mock.calls;
      expect(calls.at(-1)).toEqual([KEY]);
      if (changed !== 'inside a record' && changed !== 'inside CRLF') expect(calls).toEqual([[KEY]]);
    },
  );
});
