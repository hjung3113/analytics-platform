import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

import { expect, it, vi } from 'vitest';

import { previewRoundLogArchive } from '../round-log-preview.js';
import { zipFixture } from './log-archive-fixture.js';

it('keeps the compressed ZIP and an oversized unrequested line out of memory while reading one entry', async () => {
  const MiB = 1024 * 1024;
  const bytes = Buffer.alloc(12 * MiB, 'a');
  bytes.write('\r\nend', bytes.length - 5);
  const archive = zipFixture([
    { name: 'skip.txt', bytes: Buffer.alloc(MiB), stored: true },
    { name: 'path/part:2.txt', bytes, stored: true },
  ], { zip64: true });
  const digest = (value: Buffer) => createHash('sha256').update(value).digest('hex');
  const archiveSha256 = digest(archive);
  const contentSha256 = digest(bytes);
  // Measure explicit buffer assembly while the read runs, using a chunked storage source.
  const concat = vi.spyOn(Buffer, 'concat');
  try {
    const result = await previewRoundLogArchive({
      filename: 'received.zip', archiveSha256, archiveBytes: archive.length,
      entry: { entryName: 'path/part:2.txt', contentSha256, byteCount: bytes.length, lineCount: 2 },
      window: { from: 2, limit: 1 },
      expiresAt: performance.now() + 10_000,
      openSource: async () => Readable.from((function* () {
        const chunkBytes = 64 * 1024;
        for (let i = 0; i < archive.length; i += chunkBytes) yield archive.subarray(i, i + chunkBytes);
      })()),
    });
    const largestConcat = Math.max(0, ...concat.mock.calls.map(([chunks]) => chunks.reduce((sum, chunk) => sum + chunk.length, 0)));
    expect(largestConcat).toBeLessThan(MiB);
    expect(result).toMatchObject({ ok: true, rows: [{ row: 2, cells: ['end'] }], nextFrom: null });
  } finally {
    concat.mockRestore();
  }
});
