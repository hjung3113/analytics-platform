import { createHash } from 'node:crypto';
import { crc32, gzipSync } from 'node:zlib';

import { logArchiveInspectionSchema } from '@ap/contract-schemas';
import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import { dbOnClient } from '../../../db/client.js';
import { CORE_AUDIT_EVENTS, createAuditService } from '../../core/audit/index.js';
import { createIdempotencyService } from '../../core/idempotency/idempotency-service.js';
import type { DataFileUploadSteps } from '../data-file-intake.js';
import * as attachments from '../index.js';
import { zipFixture } from './log-archive-fixture.js';

const { inspectLogArchive, intakeLogArchive } = attachments;
const text = Buffer.from('one\r\ntwo\n세\rfour');
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const mib = 1024 * 1024;

describe('inspectLogArchive', () => {
  it('inspects 24 hourly archives in entry order with physical lines and independent content hashes', async () => {
    for (let hour = 0; hour < 24; hour++) {
      const filename = `hour-${hour}.${hour % 2 === 0 ? 'gz' : 'zip'}`;
      const log = Buffer.from(`\uFEFF${hour}\t\r\nempty\nold\rfinal`);
      const entries = [{ name: hour % 2 === 0 ? filename : 'logs/한글 #%.txt', bytes: log, lineCount: 4 }];
      if (hour === 23) {
        entries.push({ name: 'a.txt', bytes: Buffer.from('\n\r\r\n'), lineCount: 3 });
        entries.push({ name: 'empty.txt', bytes: Buffer.alloc(0), lineCount: 0 });
      }
      const archive = hour % 2 === 0 ? gzipSync(log) : zipFixture(entries);
      expect(await inspectLogArchive(filename, archive)).toEqual({
        ok: true,
        entries: entries.map(({ name, bytes, lineCount }, i) => ({
          name, order: i + 1, sha256: hash(bytes), lineCount, inflatedBytes: bytes.length,
        })),
      });
    }
  });

  it.each([
    { name: '../log.txt', reason: 'entry_name_invalid' },
    { name: 'log.txt ', reason: 'entry_name_invalid' },
    { name: '/log.txt', reason: 'entry_name_invalid' },
    { name: 'x\\..\\log.txt', reason: 'entry_name_invalid' },
    { name: 'C:/log.txt', reason: 'entry_name_invalid' },
    { name: 'log\u0001.txt', reason: 'entry_name_invalid' },
    { name: 'a'.repeat(988), reason: 'entry_name_invalid' },
    { name: 'log.txt', flags: 1, reason: 'encrypted_entry' },
    { name: 'log.txt', mode: 0o120777, reason: 'symlink_entry' },
    { name: 'log.txt', bytes: gzipSync(text), reason: 'nested_archive' },
    { name: 'log.txt', bytes: Buffer.from([0xff, 0xfe, 0x43, 0x44]), reason: 'unsupported_text' },
    { name: 'log.txt', bytes: Buffer.from('text\0'), reason: 'unsupported_text' },
  ])('refuses $reason for $name', async ({ reason, ...entry }) => {
    expect(await inspectLogArchive('hour.zip', zipFixture([{ bytes: text, ...entry }]))).toEqual({ ok: false, reason });
  });

  it('inspects small ZIP64 files produced by streaming writers', async () => {
    const archive = zipFixture([{ name: 'log.txt', bytes: text }], { zip64: true });
    expect(await inspectLogArchive('hour.zip', archive)).toEqual({
      ok: true,
      entries: [{ name: 'log.txt', order: 1, sha256: hash(text), lineCount: 4, inflatedBytes: text.length }],
    });
  });

  // libarchive 3.7.4: bsdtar --format zip --options zip:zip64 -cf small.zip log.txt
  // This writer emits a ZIP64 end/locator and descriptor alongside exact classic end fields.
  const libarchiveZip = 'UEsDBC0ACAAIAFC/il0AAAAAAAAAAAAAAAAHACAAbG9nLnR4dHV4CwABBPUBAAAEAAAAAFVUDQAHGL4aaxi+GmsYvhpry89L5eUqKc/netOygzctv7QIAFBLBwjAOWrLEwAAAAAAAAARAAAAAAAAAFBLAQItAy0ACAAIAFC/il3AOWrLEwAAABEAAAAHABgAAAAAAAAAAACkgQAAAABsb2cudHh0dXgLAAEE9QEAAAQAAAAAVVQFAAEYvhprUEsGBiwAAAAAAAAALQAtAAAAAAAAAAAAAQAAAAAAAAABAAAAAAAAAE0AAAAAAAAAcAAAAAAAAABQSwYHAAAAAL0AAAAAAAAAAQAAAFBLBQYAAAAAAQABAE0AAABwAAAAAAA=';
  const classicFixture = () => zipFixture([{ name: 'log.txt', bytes: text, stored: true }]);
  const centralStart = (archive: Buffer) => archive.readUInt32LE(archive.length - 6);

  it('returns a typed inspection for every fixture truncation and seeded bit flip', async () => {
    const entries = [
      { name: 'logs/한글.txt', bytes: text },
      { name: 'empty.txt', bytes: Buffer.alloc(0) },
    ];
    const fixtures = [
      ['hour.gz', gzipSync(text)],
      ['stored.zip', classicFixture()],
      ['deflated.zip', zipFixture(entries)],
      ['zip64.zip', zipFixture(entries, { zip64: true })],
      ['libarchive.zip', Buffer.from(libarchiveZip, 'base64')],
    ] as const;
    let seed = 0x3933d;
    for (const [name, archive] of fixtures) {
      expect(await inspectLogArchive(name, archive)).toMatchObject({ ok: true });
      for (let index = 0; index < archive.length; index++) {
        seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
        const flipped = Buffer.from(archive);
        flipped[index] = archive.readUInt8(index) ^ (1 << (seed >>> 29));
        for (const [variant, bytes] of [
          ['truncation', archive.subarray(0, index)],
          ['bit flip', flipped],
        ] as const) {
          const context = name + ' ' + variant + ' at byte ' + index;
          const result = await inspectLogArchive(name, bytes);
          expect(logArchiveInspectionSchema.safeParse(result).success, context).toBe(true);
        }
      }
    }
  });

  it('accepts the exact classic directory fields written alongside ZIP64 records by libarchive', async () => {
    expect(await inspectLogArchive('hour.zip', Buffer.from(libarchiveZip, 'base64'))).toEqual({
      ok: true,
      entries: [{ name: 'log.txt', order: 1, sha256: hash(text), lineCount: 4, inflatedBytes: text.length }],
    });
  });

  it('refuses two ZIP local offsets outside the compressed file with a typed result', async () => {
    const archive = zipFixture([{ name: 'a.txt', bytes: text }, { name: 'b.txt', bytes: text }]);
    const central = centralStart(archive);
    archive.writeUInt32LE(archive.length, central + 42);
    archive.writeUInt32LE(archive.length + 30, central + 46 + 'a.txt'.length + 42);
    expect(await inspectLogArchive('hour.zip', archive)).toEqual({ ok: false, reason: 'invalid_archive' });
  });

  it.each([
    ['missing descriptor', classicFixture, (zip: Buffer) => {
      zip.writeUInt16LE(8, 6);
      zip.writeUInt16LE(8, centralStart(zip) + 8);
    }],
    ['local CRC mismatch', classicFixture, (zip: Buffer) => zip.writeUInt32LE(0, 14)],
    ['local size mismatch', classicFixture, (zip: Buffer) => zip.writeUInt32LE(text.length + 1, 18)],
    ['ZIP64 descriptor size mismatch', () => Buffer.from(libarchiveZip, 'base64'), (zip: Buffer) => {
      zip.writeBigUInt64LE(1n, centralStart(zip) - 8);
    }],
    ['ZIP64 end mismatch', () => Buffer.from(libarchiveZip, 'base64'), (zip: Buffer) => {
      zip.writeUInt32LE(0, zip.length - 10);
    }],
  ] as const)('refuses %s', async (_label, fixture, damage) => {
    const archive = fixture();
    damage(archive);
    expect(await inspectLogArchive('hour.zip', archive)).toEqual({ ok: false, reason: 'invalid_archive' });
  });

  it.each([false, true])('validates ZIP32 descriptors (signature: %s)', async signed => {
    const archive = classicFixture();
    const central = centralStart(archive);
    const descriptor = Buffer.alloc(signed ? 16 : 12);
    const offset = signed ? 4 : 0;
    if (signed) descriptor.writeUInt32LE(0x08074b50);
    descriptor.writeUInt32LE(crc32(text), offset);
    descriptor.writeUInt32LE(text.length, offset + 4);
    descriptor.writeUInt32LE(text.length, offset + 8);
    archive.writeUInt16LE(8, 6);
    archive.writeUInt16LE(8, central + 8);
    archive.writeUInt32LE(central + descriptor.length, archive.length - 6);
    const zip = Buffer.concat([archive.subarray(0, central), descriptor, archive.subarray(central)]);
    expect(await inspectLogArchive('hour.zip', zip)).toMatchObject({ ok: true });
    zip.writeUInt32LE(0, central + offset);
    expect(await inspectLogArchive('hour.zip', zip)).toEqual({ ok: false, reason: 'invalid_archive' });
  });

  it('refuses space outside the indexed local records', async () => {
    const archive = classicFixture();
    const central = centralStart(archive);
    archive.writeUInt32LE(central + 1, archive.length - 6);
    const zip = Buffer.concat([archive.subarray(0, central), Buffer.alloc(1), archive.subarray(central)]);
    expect(await inspectLogArchive('hour.zip', zip)).toEqual({ ok: false, reason: 'invalid_archive' });
  });

  it.each(['local', 'central'] as const)('refuses a conflicting Unicode path in the %s extra field', async placement => {
    const archive = classicFixture();
    const central = centralStart(archive);
    const name = Buffer.from('log.txt');
    const alternate = Buffer.from('other.txt');
    const extra = Buffer.alloc(9 + alternate.length);
    extra.writeUInt16LE(0x7075);
    extra.writeUInt16LE(extra.length - 4, 2);
    extra[4] = 1;
    extra.writeUInt32LE(crc32(name), 5);
    alternate.copy(extra, 9);
    let at: number;
    if (placement === 'local') {
      archive.writeUInt16LE(extra.length, 28);
      archive.writeUInt32LE(central + extra.length, archive.length - 6);
      at = 30 + name.length;
    } else {
      archive.writeUInt16LE(extra.length, central + 30);
      archive.writeUInt32LE(46 + name.length + extra.length, archive.length - 10);
      at = central + 46 + name.length;
    }
    const zip = Buffer.concat([archive.subarray(0, at), extra, archive.subarray(at)]);
    expect(await inspectLogArchive('hour.zip', zip)).toEqual({ ok: false, reason: 'invalid_archive' });
  });

  it.each([
    ['PKWARE Unix', 0x000d, Buffer.concat([Buffer.alloc(12), Buffer.from('target.txt')])],
    ['ASi Unix', 0x756e, Buffer.concat([Buffer.from([0, 0, 0, 0, 0xff, 0xa1]), Buffer.alloc(8), Buffer.from('target.txt')])],
  ] as const)('refuses a link named by the %s extra field', async (_label, kind, data) => {
    const zip = classicFixture();
    const at = centralStart(zip);
    if (kind === 0x756e) data.writeUInt32LE(crc32(data.subarray(4)));
    const extra = Buffer.alloc(4);
    extra.writeUInt16LE(kind);
    extra.writeUInt16LE(data.length, 2);
    zip.writeUInt16LE(extra.length + data.length, at + 30);
    zip.writeUInt32LE(46 + 'log.txt'.length + extra.length + data.length, zip.length - 10);
    const nameEnd = at + 46 + 'log.txt'.length;
    const bytes = Buffer.concat([zip.subarray(0, nameEnd), extra, data, zip.subarray(nameEnd)]);
    expect(await inspectLogArchive('hour.zip', bytes)).toEqual({ ok: false, reason: 'symlink_entry' });
  });

  it.each([
    ['concatenated members', Buffer.concat([gzipSync(text), gzipSync(text)])],
    ['padding after the member', Buffer.concat([gzipSync(text), Buffer.alloc(1)])],
  ] as const)('refuses gzip with %s', async (_label, bytes) => {
    expect(await inspectLogArchive('hour.gz', bytes)).toEqual({ ok: false, reason: 'invalid_archive' });
  });

  it('refuses an archive with 101 directory records', async () => {
    const entries = Array.from({ length: 101 }, (_, i) => ({ name: `${i}.txt`, bytes: text }));
    expect(await inspectLogArchive('hour.zip', zipFixture(entries))).toEqual({ ok: false, reason: 'too_many_entries' });
  });

  it('uses actual output for the ratio, even with an understated central and local size', async () => {
    const archive = zipFixture([{ name: 'log.txt', bytes: Buffer.alloc(mib, 0x61), declaredSize: 1 }]);
    expect(await inspectLogArchive('hour.zip', archive)).toEqual({ ok: false, reason: 'inflate_ratio' });
  });

  it('excludes a large optional gzip comment from the expansion ratio', async () => {
    const member = gzipSync(Buffer.alloc(mib, 0x61));
    const header = member.subarray(0, 10);
    header[3] = 0x10; // FCOMMENT
    const comment = Buffer.from('x'.repeat(8 * 1024) + '\0');
    const archive = Buffer.concat([header, comment, member.subarray(header.length)]);
    expect(await inspectLogArchive('hour.gz', archive)).toEqual({ ok: false, reason: 'inflate_ratio' });
  });

  it.each([
    { limits: { entryBytes: 8, totalBytes: 20 }, firstDeclaredSize: 1, reason: 'entry_too_large' },
    { limits: { entryBytes: 10, totalBytes: 17 }, firstDeclaredSize: 9, reason: 'archive_too_large' },
  ])('counts actual inflated bytes for $reason', async ({ limits, firstDeclaredSize, reason }) => {
    const bytes = Buffer.from('eight...\n');
    const archive = zipFixture([{ name: 'a.txt', bytes, declaredSize: firstDeclaredSize }, { name: 'b.txt', bytes }]);
    expect(await inspectLogArchive('hour.zip', archive, { limits })).toEqual({ ok: false, reason });
  });

  it.each([
    ['hour.txt', gzipSync(text), 'unsupported_type'],
    ['hour.zip', gzipSync(text), 'type_mismatch'],
    ['hour.gz', Buffer.from([0x1f, 0x8b, 0x08]), 'invalid_archive'],
    ['hour.gz', Buffer.alloc(32 * mib + 1), 'too_large'],
  ] as const)('refuses an invalid %s upload (%#)', async (name, bytes, reason) => {
    expect(await inspectLogArchive(name, bytes)).toEqual({ ok: false, reason });
  });

  it('counts CRLF across decompression chunks and treats a BOM-only entry as empty', async () => {
    // zlib output defaults to 16 KiB chunks. Use stored ZIP to cover the same split in the stored-entry path.
    const bytes = Buffer.concat([Buffer.alloc(16 * 1024 - 1, 0x61), Buffer.from('\r\nlast\r')]);
    const archive = zipFixture([{ name: 'chunk.txt', bytes, stored: true }, { name: 'bom.txt', bytes: Buffer.from('\uFEFF') }]);
    expect(await inspectLogArchive('hour.zip', archive)).toMatchObject({ ok: true, entries: [{ lineCount: 2 }, { lineCount: 0 }] });
  });
});

describe('intakeLogArchive', () => {
  const boundary = 'log-archive-test';
  const header = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="hour.gz"\r\nContent-Type: application/octet-stream\r\n\r\n`;
  const end = `\r\n--${boundary}--\r\n`;
  const headers = { 'content-type': `multipart/form-data; boundary=${boundary}` };
  const actor = { actor_id: '22222222-2222-4222-8222-222222222222', workspace_id: '11111111-1111-4111-8111-111111111111' };

  async function intakeHarness() {
    const app = Fastify();
    const objects = new Map<string, Buffer>();
    const record = vi.fn<DataFileUploadSteps['recordUpload']>(async args => ({
      status: 201, replayed: false,
      body: { id: args.object.attachmentId, name: args.filename, size_bytes: args.sizeBytes, mime_type: args.mimeType } as never,
    }));
    const steps: DataFileUploadSteps = {
      newUploadObject: () => ({ attachmentId: 'id', storageKey: 'staged' }),
      async putObject({ storageKey, bytes }) {
        const chunks: Buffer[] = [];
        for await (const chunk of bytes) chunks.push(chunk);
        objects.set(storageKey, Buffer.concat(chunks));
      },
      async discardObject(key) { objects.delete(key); },
      recordUpload: record,
    };
    await app.register(multipart, { limits: { fileSize: attachments.MULTIPART_CEILING_BYTES, files: 1 } });
    app.post('/', req => intakeLogArchive(steps, req, {
      actor, idempotencyKey: 'key', fingerprint: file => file.sha256,
    }));
    return { app, objects, record };
  }

  it('stores original bytes and records their SHA-256 and profile after a complete upload', async () => {
    const { app, objects, record } = await intakeHarness();
    const compressed = gzipSync(text);
    try {
      const reply = await app.inject({ method: 'POST', url: '/', headers, payload: Buffer.concat([Buffer.from(header), compressed, Buffer.from(end)]) });
      expect(reply.json()).toMatchObject({ ok: true, entries: [{ lineCount: 4, sha256: hash(text) }] });
      expect(objects.get('staged')).toEqual(compressed);
      expect(record).toHaveBeenCalledWith(expect.objectContaining({ sha256: hash(compressed), intakeProfile: 'log-archive' }));
    } finally { await app.close(); }
  });

  it('refuses a 32 MiB + 1 multipart file before staging', async () => {
    const { app, objects, record } = await intakeHarness();
    try {
      const reply = await app.inject({ method: 'POST', url: '/', headers, payload: Buffer.concat([Buffer.from(header), Buffer.alloc(32 * mib + 1), Buffer.from(end)]) });
      expect(reply.json()).toEqual({ ok: false, reason: 'too_large' });
      expect(objects.size).toBe(0);
      expect(record).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('rolls back all upload writes and removes the object when cancellation arrives just before commit', async () => {
    const abort = new AbortController();
    const objects = new Set<string>();
    const writes: string[] = [];
    let rolledBack: string[] = [];
    const db = dbOnClient({
      async query({ text: sql }: { text: string }, params: readonly unknown[]) {
        const statement = sql.trim().toLowerCase();
        if (statement.startsWith('insert into voc.voc_attachments')) {
          writes.push('attachment');
          const [id, name, size_bytes, mime_type, , uploaded_by_actor_id] = params;
          return { rows: [{ id, name, size_bytes, mime_type, uploaded_by_actor_id, created_at: new Date(0) }] };
        }
        if (statement.startsWith('insert into "core"."audit_log"')) writes.push('audit');
        if (statement.startsWith('insert into "core"."idempotency_keys"')) {
          writes.push('idempotency');
          abort.abort();
        }
        if (statement === 'rollback') rolledBack = writes.splice(0);
        return { rows: [] };
      },
    } as unknown as Parameters<typeof dbOnClient>[0]);
    const service = attachments.createAttachmentsService({
      db, auditService: createAuditService(CORE_AUDIT_EVENTS), idempotencyService: createIdempotencyService(),
      storage: {
        async put({ key, bytes }) {
          for await (const _chunk of bytes) { /* Consume staged bytes. */ }
          objects.add(key);
          return { key };
        },
        async delete(key) { objects.delete(key); },
        get: vi.fn(), exists: vi.fn(),
      },
      vocReadService: {} as never,
    });
    const app = Fastify();
    await app.register(multipart);
    app.post('/', req => service.intakeLogArchive(req, { actor, idempotencyKey: 'key', fingerprint: file => file.sha256, signal: abort.signal }));
    try {
      const response = await app.inject({
        method: 'POST', url: '/', headers, payload: Buffer.concat([Buffer.from(header), gzipSync(text), Buffer.from(end)]),
      });
      expect(response.json()).toEqual({ ok: false, reason: 'aborted' });
      expect(rolledBack).toEqual(['attachment', 'audit', 'idempotency']);
      expect(writes).toEqual([]);
      expect(objects.size).toBe(0);
    } finally { await app.close(); }
  });
});
