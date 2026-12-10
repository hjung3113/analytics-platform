import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';

import { LOG_ARCHIVE_MAX_BYTES } from '@ap/contract-schemas/log-archive-inspector';
import { describe, expect, it, vi } from 'vitest';

import { HttpError } from '../../../lib/errors.js';
import { PREVIEW_BUDGET_MS } from '../preview-window.js';
import { createAttachmentsService } from '../service.js';
import { sheet, workbookZip, zipBytes } from './fixtures/preview-xlsx/workbook.js';

const workspace_id = randomUUID();
const actor = { actor_id: randomUUID(), workspace_id, role_level: 'admin' } as const;
const roundId = randomUUID();
const attachmentId = randomUUID();
const entryName = 'received.gz';
const sha = (body: Buffer) => createHash('sha256').update(body).digest('hex');

function fixture(options: {
  deny?: boolean;
  failAudit?: boolean;
  revokeDuringLookup?: boolean;
  xlsx?: Buffer;
  metadata?: { name?: string; size_bytes?: number; sha256?: null };
} = {}) {
  const bytes = Buffer.from('\ufeffone\r\ntwo\t2\rthree\t3\nfour');
  const archive = options.xlsx ?? gzipSync(bytes);
  const name = options.xlsx ? 'report.xlsx' : entryName;
  const parent = { kind: options.xlsx ? 'validation_issue' : 'validation_round_log', id: roundId } as const;
  const row = {
    id: attachmentId, name, size_bytes: archive.length, sha256: sha(archive),
    storage_key: `${workspace_id}/${attachmentId}/${name}`, parent_kind: parent.kind, parent_id: roundId,
    ...options.metadata,
  };
  const effects: string[] = [];
  const order: string[] = [];
  let storageHold: Promise<void> | undefined;
  const get = vi.fn(async () => {
    effects.push('storage open');
    order.push('storage.get');
    await storageHold;
    return { stream: Readable.from([archive]), mimeType: 'application/gzip', size: archive.length };
  });
  const recordRead = vi.fn(async () => {
    await Promise.resolve();
    if (options.failAudit) throw new Error('audit failed');
    effects.push('audit committed');
    order.push('audit');
  });
  let denied = options.deny;
  const assertCanRead = vi.fn(async () => {
    order.push('judge');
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
      kind: parent.kind,
      assertCanRead,
      recordRead,
    }],
  });
  const entry = { attachmentId, entryName, contentSha256: sha(bytes), lineCount: 4, byteCount: bytes.length };
  const read = (from = 2, { known = true } = {}) =>
    service.previewRoundLogEntry({ actor, roundId, attachmentId, entry: known ? entry : undefined, window: { from, limit: 1 } });
  const preview = () => options.xlsx
    ? service.previewAttachment({ actor, parent, request: { attachmentId, from: 2, limit: 1 } })
    : read();
  return {
    read, preview, get, recordRead, effects, order, assertCanRead,
    setDenied: (value: boolean) => { denied = value; },
    holdStorage: (hold: Promise<void>) => { storageHold = hold; },
  };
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


async function queuedFixture(kind: 'Round' | 'XLSX') {
  if (kind === 'Round') return fixture();
  const workbook = workbookZip(['Log']);
  workbook.file('xl/worksheets/sheet1.xml', sheet('<row r="2"><c r="A2"><v>2</v></c></row>'));
  return fixture({ xlsx: await zipBytes(workbook) });
}

async function withBothSlots(t: ReturnType<typeof fixture>, run: (unblock: () => void) => Promise<void>) {
  let unblock!: () => void;
  const hold = new Promise<void>(resolve => { unblock = resolve; });
  t.holdStorage(hold);
  const active = [t.preview(), t.preview()];
  try {
    await vi.waitFor(() => expect(t.get).toHaveBeenCalledTimes(2), { timeout: 500 });
    await run(unblock);
    unblock();
    for (const result of await Promise.all(active)) expect(result).toMatchObject({ ok: true });
  } finally {
    unblock();
    await Promise.allSettled(active);
  }
}

describe.each(['Round', 'XLSX'] as const)('%s slot admission', kind => {
  it('conceals access revoked while queued and releases the denied slot', async () => {
    const t = await queuedFixture(kind);
    await withBothSlots(t, async unblock => {
      const priorJudgments = t.assertCanRead.mock.calls.length;
      const queued = t.preview().catch((error: unknown) => error);
      try {
        await vi.waitFor(() => expect(t.assertCanRead).toHaveBeenCalledTimes(priorJudgments + 1));
        await setImmediate();
        const auditsWhileQueued = t.recordRead.mock.calls.length;
        t.setDenied(true);
        unblock();
        expect(await queued).toMatchObject({ code: 'permission.denied' });
        expect(auditsWhileQueued).toBe(2);
        expect(t.get).toHaveBeenCalledTimes(2);
        expect(t.recordRead).toHaveBeenCalledTimes(2);
      } finally {
        unblock();
        await queued;
      }
    });

    t.setDenied(false);
    t.get.mockClear();
    await withBothSlots(t, async unblock => { unblock(); });
  });

  it('judges again after the queue, then commits one audit before storage opens', async () => {
    const t = await queuedFixture(kind);
    const { order } = t;
    await withBothSlots(t, async unblock => {
      order.length = 0;
      const queued = t.preview();
      try {
        await vi.waitFor(() => expect(order[0]).toBe('judge'));
        await setImmediate();
        expect([...order]).toEqual(['judge']);
      } finally {
        unblock();
        await Promise.allSettled([queued]);
      }
      await expect(queued).resolves.toMatchObject({ ok: true });
      expect(order).toEqual(['judge', 'judge', 'audit', 'storage.get']);
    });
  });

  it('times out while queued without auditing or opening storage', async () => {
    const t = await queuedFixture(kind);
    await withBothSlots(t, async () => {
      const now = vi.spyOn(performance, 'now').mockReturnValueOnce(performance.now() - PREVIEW_BUDGET_MS + 200);
      const queued = t.preview();
      now.mockRestore();
      await expect(queued).resolves.toEqual({ ok: false, code: 'preview.timeout' });
      expect(t.recordRead).toHaveBeenCalledTimes(2);
      expect(t.get).toHaveBeenCalledTimes(2);
    });
  });
});

it('releases the Round slot when the audit fails after admission', async () => {
  const t = fixture();
  t.recordRead.mockRejectedValueOnce(new Error('audit failed inside slot'));
  await expect(t.preview()).rejects.toThrow('audit failed inside slot');
  expect(t.get).not.toHaveBeenCalled();
  await withBothSlots(t, async unblock => { unblock(); });
});

it.each([
  { label: 'unsupported archive', options: { metadata: { name: 'received.tar' } }, code: 'preview.unsupported' },
  { label: 'oversized archive', options: { metadata: { size_bytes: LOG_ARCHIVE_MAX_BYTES + 1 } }, code: 'preview.too_large' },
  { label: 'XLSX without a hash', options: { xlsx: Buffer.alloc(0), metadata: { sha256: null } }, code: 'preview.unsupported' },
] as const)('judges a metadata refusal for $label without auditing or opening storage', async ({ options, code }) => {
  const t = fixture(options);
  await expect(t.preview()).resolves.toEqual({ ok: false, code });
  expect(t.assertCanRead).toHaveBeenCalledTimes(1);
  expect(t.recordRead).not.toHaveBeenCalled();
  expect(t.get).not.toHaveBeenCalled();
});
