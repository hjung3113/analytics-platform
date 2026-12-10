import { gzipSync } from 'node:zlib';

import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import FormData from 'form-data';
import { describe, expect, it, vi } from 'vitest';

import { defined } from '../../../test-support/defined.js';
import { memoryStorage } from '../../../test-support/memory-storage.js';
import { readRoundLogUploads } from '../round-log-uploads.js';
import { createAttachmentsService } from '../service.js';

const actor = { actor_id: '22222222-2222-4222-8222-222222222222', workspace_id: '11111111-1111-4111-8111-111111111111' };

it('stores the receipt manifest and archive hash in one attachment insert, and skips refused uploads', async () => {
  const insert = vi.fn(async (statement: SQL) => {
    const { params } = new PgDialect().sqlToQuery(statement);
    return { rows: [{
      id: params[0], name: params[1], size_bytes: params[2], mime_type: params[3],
      uploaded_by_actor_id: actor.actor_id, created_at: new Date(),
    }] };
  });
  const storage = memoryStorage();
  const service = createAttachmentsService({
    storage,
    db: { transaction: async (work: (tx: unknown) => Promise<unknown>) => work({ execute: (statement: SQL) => new PgDialect().sqlToQuery(statement).sql.includes('insert into voc.voc_attachments')
      ? insert(statement) : undefined }) } as never,
    auditService: { record: vi.fn() } as never,
    idempotencyService: { lookup: async () => ({ kind: 'miss' }), record: vi.fn() } as never,
    vocReadService: {} as never,
  });
  const app = Fastify();
  await app.register(multipart);
  app.post('/', req => service.intakeLogArchive(req, { actor, idempotencyKey: 'key', fingerprint: file => file.sha256 }));
  async function upload(bytes: Buffer) {
    const form = new FormData();
    form.append('file', bytes, { filename: 'hour.gz' });
    return app.inject({ method: 'POST', url: '/', headers: form.getHeaders(), payload: form.getBuffer() });
  }
  try {
    const archive = gzipSync('one\ntwo\n');
    const response = (await upload(archive)).json();
    expect(response).toMatchObject({ ok: true });
    const statement = defined(insert.mock.calls[0], 'attachment insert')[0];
    const { sql, params } = new PgDialect().sqlToQuery(statement);
    expect(sql).toMatch(/insert into voc\.voc_attachments[\s\S]+archive_entries\)[\s\S]+returning/);
    expect(params).toContain(response.file.sha256);
    expect(params).toContain(JSON.stringify(response.entries));
    expect([...storage.store.values()][0]?.bytes).toEqual(archive);
    expect((await upload(gzipSync('binary\0'))).json()).toEqual({ ok: false, reason: 'unsupported_text' });
    expect(insert).toHaveBeenCalledOnce();
    expect(storage.store.size).toBe(1);
  } finally {
    await app.close();
  }
});

it('builds one metadata read with UUID-ordered locks and a wall-clock cutoff for opening', async () => {
  const id = '44444444-4444-4444-8444-444444444444';
  const execute = vi.fn<(statement: SQL) => Promise<{ rows: never[] }>>(async () => ({ rows: [] }));
  const rows = await readRoundLogUploads({ execute } as never, actor, [id], { lock: 'for-open' });
  expect(rows).toMatchObject([{ attachmentId: id, ok: false, error: { code: 'not_found' } }]);
  expect(execute).toHaveBeenCalledOnce();
  const [statement] = defined(execute.mock.calls[0], 'staged attachment read');
  const { sql } = new PgDialect().sqlToQuery(statement);
  expect(sql).toMatch(/order by id for no key update\s+\), cutoff as materialized/);
  expect(sql).toMatch(/clock_timestamp\(\) - interval '24 hours' as oldest\s+from owned having count\(\*\) >= 0/);
  expect(sql).toMatch(/created_at > \(select oldest from cutoff\)/);
});

const MiB = 1024 * 1024;

function stagedArchives(count: number, totals: (index: number) => { files: number; bytes: number; inflatedBytes: number }) {
  const archives = Array.from({ length: count }, (_, index) => {
    const { files, bytes, inflatedBytes } = totals(index);
    return {
      id: `44444444-4444-4444-8444-${String(index).padStart(12, '0')}`,
      name: 'received.zip', size_bytes: String(bytes), sha256: 'a'.repeat(64),
      files, inflated_bytes: String(inflatedBytes), intake_profile: 'log-archive', linked: false, owned: true,
    };
  });
  const execute = vi.fn(async (statement: SQL) => {
    const { sql, params } = new PgDialect().sqlToQuery(statement);
    if (sql.includes('jsonb_array_length')) return { rows: archives };
    expect(sql).toMatch(/select id, archive_entries\s+from voc\.voc_attachments\s+where id = any\(/);
    const requestedIds = params[0] as string[];
    return { rows: archives.filter(({ id }) => requestedIds.includes(id)).map(({ id, files, inflated_bytes }) => ({
      id, archive_entries: Array.from({ length: files }, (_, index) => ({
        name: `log-${index}.txt`, order: index + 1, sha256: 'b'.repeat(64), lineCount: 1,
        inflatedBytes: Number(inflated_bytes) / files,
      })),
    })) };
  });
  return { ids: archives.map(({ id }) => id), execute };
}

describe.each([
  { operation: 'inspect', options: undefined },
  { operation: 'open', options: { lock: 'for-open' } as const },
])('$operation staged logs', ({ options }) => {
  it.each([
    { budget: 'compressed bytes', count: 32, totals: { files: 1, bytes: 32 * MiB, inflatedBytes: 32 * MiB }, extra: { files: 1, bytes: 1, inflatedBytes: 1 } },
    { budget: 'inflated bytes', count: 16, totals: { files: 1, bytes: MiB, inflatedBytes: 128 * MiB }, extra: { files: 1, bytes: MiB, inflatedBytes: 1 } },
  ])('accepts exactly the $budget budget and refuses one byte over', async ({ count, totals, extra }) => {
    const { ids, execute } = stagedArchives(count + 1, index => index < count ? totals : extra);
    const rows = await readRoundLogUploads({ execute } as never, actor, ids, options);
    expect(rows.slice(0, count)).toMatchObject(ids.slice(0, count).map(attachmentId => ({ attachmentId, ok: true, totals })));
    expect(rows[count]).toMatchObject({ attachmentId: ids[count], ok: false, error: { code: 'log_total_too_large' } });
    const [projection] = defined(execute.mock.calls[1], 'full manifest read');
    expect(new PgDialect().sqlToQuery(projection).params[0]).toEqual(ids.slice(0, count));
  });

  it('reads compact totals for the batch and full manifests for at most 1,000 entries', async () => {
    const { ids, execute } = stagedArchives(40, () => ({ files: 100, bytes: 100, inflatedBytes: 100 }));
    const rows = await readRoundLogUploads({ execute } as never, actor, ids, options);
    expect(execute).toHaveBeenCalledTimes(2);
    const [metadata] = defined(execute.mock.calls[0], 'compact totals read');
    const [projection] = defined(execute.mock.calls[1], 'full manifest read');
    const compact = new PgDialect().sqlToQuery(metadata);
    expect(compact.params).toContainEqual(ids);
    expect(compact.sql).toMatch(/select id, name, size_bytes, sha256,\s+jsonb_array_length\(archive_entries\) as files/);
    expect(compact.sql).toMatch(/sum\(\(entry->>'inflatedBytes'\)::bigint\)/);
    const compactProjection = compact.sql.split('\n    select id, name, size_bytes, sha256,')[1]?.split('\n    from owned')[0];
    expect(compactProjection?.match(/\barchive_entries\b/g)).toHaveLength(2);
    expect(new PgDialect().sqlToQuery(projection).params[0]).toEqual(ids.slice(0, 10));
    expect(rows.slice(0, 10).flatMap(row => row.entries)).toHaveLength(1_000);
    expect(rows.slice(10)).toMatchObject(ids.slice(10).map(attachmentId => ({
      attachmentId, ok: false, entries: [], error: { code: 'log_total_too_large' },
    })));
  });
});
