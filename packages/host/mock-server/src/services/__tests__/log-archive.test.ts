// @vitest-environment node
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import { menuPermission } from '@ap/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installWorld, WORLD_PERMISSIONS } from '../../world';
import { readUploadAs, resetUploads, storedUploads, uploadFile } from '../services';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const upload = (bytes: Uint8Array<ArrayBuffer>, name = 'hour.gz') =>
  uploadFile({
    name, file: new Blob([bytes]), profile: 'log-archive', idempotencyKey: '00000000-0000-4000-8000-000000000001',
  }, undefined, { role: 'engineer', latency: 0 });

beforeEach(() => { installWorld([...WORLD_PERMISSIONS, menuPermission('lifecycle:round-manage')]); });
afterEach(() => {
  resetUploads();
  installWorld();
});

describe('mock log-archive intake', () => {
  it('preserves both digests and reports physical lines with incremental hashing and replay', async () => {
    const content = Buffer.from(Array.from({ length: 15_000 }, (_, i) => `line ${i}\r\n`).join('') + 'last');
    const bytes = gzipSync(content);
    const stored = await upload(bytes);
    expect(stored).toMatchObject({
      outcome: 'ok',
      data: { id: expect.any(String), sha256: hash(bytes), archiveEntries: [{ name: 'hour.gz', order: 1, sha256: hash(content), lineCount: 15_001, inflatedBytes: content.length }] },
    });
    expect(await upload(bytes)).toEqual({ ...stored, replayed: true });
    expect(storedUploads()).toHaveLength(1);
    expect(readUploadAs('engineer', stored.data?.id ?? '')).toBeNull();
  });

  it.each([
    ['concatenated members', Buffer.concat([gzipSync('text'), gzipSync('text')])],
    ['padding after the member', Buffer.concat([gzipSync('text'), Buffer.alloc(1)])],
  ] as const)('refuses gzip with %s without storing it', async (_label, bytes) => {
    expect(await upload(new Uint8Array(bytes))).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['file'], code: 'invalid_archive' }] });
    expect(storedUploads()).toHaveLength(0);
  });

  it('refuses excessive gzip expansion even with a large optional comment', async () => {
    const member = gzipSync(Buffer.alloc(1024 * 1024, 0x61));
    const header = member.subarray(0, 10);
    header[3] = 0x10; // FCOMMENT
    const comment = Buffer.from('x'.repeat(8 * 1024) + '\0');
    const archive = Buffer.concat([header, comment, member.subarray(header.length)]);
    expect(await upload(archive)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['file'], code: 'inflate_ratio' }] });
    expect(storedUploads()).toHaveLength(0);
  });

  it.each([
    { name: 'hour.txt', bytes: gzipSync('text'), code: 'unsupported_type' },
    { name: 'hour.zip', bytes: gzipSync('text'), code: 'type_mismatch' },
    { name: 'hour.gz', bytes: gzipSync('text\0'), code: 'unsupported_text' },
    { name: 'hour.gz', bytes: gzipSync(Buffer.alloc(1024 * 1024, 0x61)), code: 'inflate_ratio' },
  ])('returns $code as a file error and stores nothing', async ({ name, bytes, code }) => {
    expect(await upload(bytes, name)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['file'], code }] });
    expect(storedUploads()).toHaveLength(0);
  });
});
