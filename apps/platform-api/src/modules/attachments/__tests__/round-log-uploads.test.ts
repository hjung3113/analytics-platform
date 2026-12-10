import { gzipSync } from 'node:zlib';

import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import FormData from 'form-data';
import { expect, it, vi } from 'vitest';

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
