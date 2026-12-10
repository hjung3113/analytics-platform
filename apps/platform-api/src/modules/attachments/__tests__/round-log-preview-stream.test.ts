import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';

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

it('bounds the heap retained by clipped cells from large requested records', () => {
  // Run the shared parser on its own heap so unrelated test allocations cannot affect the reading.
  const output = execFileSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { readRoundLogWindow } from '@ap/contract-schemas/log-archive-inspector';
    const lineCount = 24;
    const prefix = 'x'.repeat(1999);
    async function* records() {
      for (let i = 0; i < lineCount; i++) {
        yield 'head\\t' + prefix + '😀' + 'z'.repeat(2 * 1024 * 1024) + i + '\\n';
      }
    }
    global.gc();
    const before = process.memoryUsage().heapUsed;
    const start = performance.now();
    const preview = await readRoundLogWindow(records(), { from: 1, limit: lineCount, lineCount });
    const elapsedMs = performance.now() - start;
    global.gc();
    console.log(JSON.stringify({ retainedBytes: process.memoryUsage().heapUsed - before, elapsedMs }));
    assert(preview.ok);
    assert.equal(preview.rows.length, lineCount);
    assert.deepEqual(preview.rows.at(-1), { row: lineCount, cells: ['head', prefix] });
    assert(preview.truncated.cells);
  `], { encoding: 'utf8', timeout: 10_000 });
  const { retainedBytes } = JSON.parse(output) as { retainedBytes: number };
  // Allow the final decoded record and VM bookkeeping. Keeping the requested records costs about 96 MiB.
  expect(retainedBytes, output).toBeLessThan(8 * 1024 * 1024);
});

it('queues behind two active archive previews and times out before opening storage', async () => {
  const entryName = 'received.gz';
  const bytes = Buffer.from('one\n');
  const archive = gzipSync(bytes);
  const digest = (value: Buffer) => createHash('sha256').update(value).digest('hex');
  const input = {
    filename: entryName, archiveSha256: digest(archive), archiveBytes: archive.length,
    entry: { entryName, contentSha256: digest(bytes), byteCount: bytes.length, lineCount: 1 },
    window: { from: 1, limit: 1 },
  };
  let unblock!: () => void;
  const blocked = new Promise<void>(resolve => { unblock = resolve; });
  const openSource = vi.fn(async () => {
    await blocked;
    return Readable.from([archive]);
  });
  const previews = Array.from({ length: 2 }, () =>
    previewRoundLogArchive({ ...input, openSource, expiresAt: performance.now() + 4_000 }));
  try {
    await vi.waitFor(() => expect(openSource).toHaveBeenCalledTimes(2));
    const queuedOpen = vi.fn(async () => Readable.from([archive]));
    await expect(previewRoundLogArchive({ ...input, openSource: queuedOpen, expiresAt: performance.now() + 50 }))
      .resolves.toEqual({ ok: false, code: 'preview.timeout' });
    expect(queuedOpen).not.toHaveBeenCalled();
    unblock();
    for (const preview of await Promise.all(previews)) expect(preview).toMatchObject({ ok: true });
    await expect(previewRoundLogArchive({ ...input, openSource: queuedOpen, expiresAt: performance.now() + 500 }))
      .resolves.toMatchObject({ ok: true });
    expect(queuedOpen).toHaveBeenCalledTimes(1);
  } finally {
    unblock();
    await Promise.allSettled(previews);
  }
});
