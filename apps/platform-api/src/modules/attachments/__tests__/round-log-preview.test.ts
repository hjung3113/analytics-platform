import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';

import { expect, it, vi } from 'vitest';

import { HttpError } from '../../../lib/errors.js';
import { createAttachmentsService } from '../service.js';

const workspace_id = randomUUID();
const actor = { actor_id: randomUUID(), workspace_id, role_level: 'admin' } as const;
const roundId = randomUUID();
const attachmentId = randomUUID();
const entryName = 'received.gz';
const sha = (body: Buffer) => createHash('sha256').update(body).digest('hex');

function fixture(options: { deny?: boolean; failAudit?: boolean; revokeDuringLookup?: boolean } = {}) {
  const bytes = Buffer.from('\ufeffone\r\ntwo\t2\rthree\t3\nfour');
  const archive = gzipSync(bytes);
  const row = {
    id: attachmentId, name: entryName, size_bytes: archive.length, sha256: sha(archive),
    storage_key: `${workspace_id}/${attachmentId}/${entryName}`, parent_kind: 'validation_round_log', parent_id: roundId,
  };
  const effects: string[] = [];
  const get = vi.fn(async () => {
    effects.push('storage open');
    return { stream: Readable.from([archive]), mimeType: 'application/gzip', size: archive.length };
  });
  const recordRead = vi.fn(async () => {
    await Promise.resolve();
    if (options.failAudit) throw new Error('audit failed');
    effects.push('audit committed');
  });
  let denied = options.deny;
  const assertCanRead = vi.fn(async () => {
    if (denied) throw new HttpError('permission.denied', 'hidden Round');
  });
  const service = createAttachmentsService({
    storage: { put: vi.fn(), get, delete: vi.fn(), exists: vi.fn() },
    auditService: {} as never, idempotencyService: {} as never, vocReadService: {} as never,
    db: { execute: async () => {
      if (options.revokeDuringLookup) denied = true;
      return { rows: [row] };
    } } as never,
    parents: [{
      kind: 'validation_round_log',
      assertCanRead,
      recordRead,
    }],
  });
  const entry = { attachmentId, entryName, contentSha256: sha(bytes), lineCount: 4, byteCount: bytes.length };
  const read = (from = 2, { known = true } = {}) =>
    service.previewRoundLogEntry({ actor, roundId, attachmentId, entry: known ? entry : undefined, window: { from, limit: 1 } });
  return { read, get, recordRead, effects, assertCanRead };
}

it('commits exactly one body-free audit with the requested window before opening storage', async () => {
  const { read, effects, recordRead } = fixture();
  expect(await read()).toMatchObject({
    ok: true, preview: { rows: [{ row: 2, cells: ['two', '2'] }], nextFrom: 3 },
  });
  expect(effects).toEqual(['audit committed', 'storage open']);
  expect(recordRead).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    attachmentId, via: 'preview', window: { from: 2, limit: 1 },
  }));
});

it('fails the read before opening storage when the audit fails', async () => {
  const { read, get } = fixture({ failAudit: true });
  await expect(read()).rejects.toThrow('audit failed');
  expect(get).not.toHaveBeenCalled();
});

it('refuses a hidden Round before auditing or opening storage', async () => {
  const { read, get, recordRead } = fixture({ deny: true });
  await expect(read()).rejects.toMatchObject({ code: 'permission.denied' });
  expect(get).not.toHaveBeenCalled();
  expect(recordRead).not.toHaveBeenCalled();
});

it('conceals the line bound when access is revoked after the manifest was read', async () => {
  const { read, get, recordRead } = fixture({ revokeDuringLookup: true });
  await expect(read(5)).rejects.toMatchObject({ code: 'permission.denied' });
  expect(recordRead).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});

it.each([
  { known: true, code: 'preview.line_out_of_range' },
  { known: false, code: 'preview.not_found' },
])('authorizes $code against the Round without auditing or fetching bytes', async ({ known, code }) => {
  const { read, get, recordRead, assertCanRead } = fixture();
  await expect(read(5, { known })).resolves.toEqual({ ok: false, code });
  expect(assertCanRead).toHaveBeenCalledTimes(1);
  expect(recordRead).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});
