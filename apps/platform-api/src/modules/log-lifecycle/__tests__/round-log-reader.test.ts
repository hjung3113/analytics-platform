import { Readable } from 'node:stream';

import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';

import { defined } from '../../../test-support/defined.js';
import { createAttachmentsService } from '../../attachments/service.js';
import * as readers from '../attachment-parent.js';

const { holdsPlatformPermission, record } = vi.hoisted(() => ({
  holdsPlatformPermission: vi.fn(), record: vi.fn(),
}));
vi.mock('../../platform-port/permissions.js', async (original) => ({
  ...await original<typeof import('../../platform-port/permissions.js')>(), holdsPlatformPermission,
}));
vi.mock('../../core/audit/audit-service.js', () => ({ createAuditService: () => ({ record }) }));

const actor = { actor_id: 'reader', workspace_id: 'workspace', role_level: 'user' } as const;
const row = {
  id: 'file', parent_kind: 'validation_round_log', parent_id: 'round', voc_id: null, comment_id: null,
  comment_kind: null, uploaded_by_actor_id: 'writer', storage_key: 'workspace/file/spec.txt', name: 'spec.txt',
  mime_type: 'text/plain', size_bytes: 4,
};

function fixture({ visible = true, allowed = true, registered = true, foreign = false, failAudit = false } = {}) {
  holdsPlatformPermission.mockReset().mockResolvedValue(allowed);
  record.mockReset();
  if (failAudit) record.mockRejectedValue(new Error('audit failed'));
  const where = vi.fn((_statement: import('drizzle-orm').SQL) => ({ limit: async () => visible ? [{ id: row.parent_id }] : [] }));
  const db = {
    select: () => ({ from: () => ({ where }) }),
    execute: vi.fn()
      .mockResolvedValueOnce({ rows: [{ ...row, storage_key: foreign ? 'foreign/file/spec.txt' : row.storage_key }] }),
    transaction: vi.fn(async (run: (tx: unknown) => Promise<void>) => run({})),
  };
  const deps = { db: db as never, checkService: {} as never };
  const get = vi.fn(async () => ({ stream: Readable.from(['spec']), mimeType: 'text/plain', size: 4 }));
  const service = createAttachmentsService({
    ...deps, storage: { put: vi.fn(), get, delete: vi.fn(), exists: vi.fn() }, auditService: {} as never,
    idempotencyService: {} as never, vocReadService: {} as never,
    parents: registered ? [readers.roundLogAttachmentParent(deps)] : [],
  });
  return { read: () => service.downloadAttachment({ actor, id: row.id }), get, db, where };
}

describe('received Round log byte reads', () => {
  it('admits a Round viewer and records one body-free audit before each download', async () => {
    const { read, get, db, where } = fixture();
    for (let i = 0; i < 2; i++) {
      if (i) db.execute.mockResolvedValueOnce({ rows: [row] });
      await expect(read()).resolves.toMatchObject({ filename: row.name });
    }
    expect(holdsPlatformPermission).toHaveBeenCalledWith(expect.anything(), actor, 'platform:view');
    const query = new PgDialect().sqlToQuery(defined(where.mock.calls[0]?.[0]));
    expect(query.sql).toContain('acl_r');
    expect(query.params).toContain(actor.workspace_id);
    expect(record).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalledTimes(2);
    for (const [i, call] of record.mock.calls.entries()) {
      expect(call[1]).toMatchObject({ event_type: 'attachment_read', detail: {
        attachment_id: row.id, parent_kind: row.parent_kind, parent_id: row.parent_id, via: 'download',
      } });
      expect(JSON.stringify(call[1])).not.toContain(row.name);
      expect(record.mock.invocationCallOrder[i]).toBeLessThan(defined(get.mock.invocationCallOrder[i]));
    }
  });

  it.each([
    ['other workspace', { foreign: true }, 'not_found.record'],
    ['unregistered parent', { registered: false }, 'permission.denied'],
    ['hidden or missing Round', { visible: false }, 'permission.denied'],
    ['missing platform permission', { allowed: false }, 'permission.denied'],
  ] as const)('refuses %s without audit or storage access', async (_case, options, code) => {
    const { read, get } = fixture(options);
    await expect(read()).rejects.toMatchObject({ code });
    expect(record).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it('fails closed when the audit fails', async () => {
    const { read, get } = fixture({ failAudit: true });
    await expect(read()).rejects.toThrow('audit failed');
    expect(get).not.toHaveBeenCalled();
  });
});
