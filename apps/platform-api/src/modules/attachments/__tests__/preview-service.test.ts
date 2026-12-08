import { createHash, createHmac } from 'node:crypto';
import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { HttpError } from '../../../lib/errors.js';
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
  const service = createAttachmentsService({
    storage: { put: vi.fn(), get, delete: vi.fn(), exists: vi.fn() },
    auditService: {} as never,
    db: { execute: vi.fn(async () => ({ rows: [row] })) } as never,
    idempotencyService: {} as never,
    vocReadService: {} as never,
    parents: [{ kind: 'validation_issue', assertCanRead, recordRead }],
    previewSigningKey: SIGNING_KEY,
  });
  const preview = async (request: Partial<PreviewAttachmentInput['request']> = {}) => {
    const result = await service.previewAttachment({
      actor: { actor_id: 'reader', workspace_id: WORKSPACE, role_level: 'user' },
      parent: { kind: 'validation_issue', id: 'issue' },
      request: { attachmentId: row.id, from: 1, limit: 2, ...request },
    });
    if (!result.ok) throw new Error(result.code);
    if (result.preview.format !== 'text') throw new Error('expected a text preview');
    return result.preview;
  };
  return { preview, get, row, recordRead, assertCanRead };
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
