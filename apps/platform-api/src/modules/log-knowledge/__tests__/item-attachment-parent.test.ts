// #3808 f: the `knowledge_item` attachment parent, DB-free. The download asks only the reader of the row's kind (the
// attachments `parent-kinds.test.ts` pattern), and the real reader denies before any read audit when the Item is not
// visible. The end-to-end rights and the audit row are pinned by item-attachments.integration.test.ts.

import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { defined } from '../../../test-support/defined.js';
import { ATTACHMENT_PARENT_KINDS, type AttachmentParentReader } from '../../attachments/index.js';
import { createAttachmentsService } from '../../attachments/service.js';
import { knowledgeItemAttachmentParent } from '../attachment-parent.js';

const WS = '11111111-1111-4111-8111-111111111111';
const ITEM = '33333333-3333-4333-8333-333333333333';
const ATT = '44444444-4444-4444-8444-444444444444';
const actor = { actor_id: '55555555-5555-4555-8555-555555555555', workspace_id: WS, role_level: 'user' } as const;
const itemRow = { voc_id: null, comment_id: null, comment_kind: null, parent_kind: 'knowledge_item', parent_id: ITEM, uploaded_by_actor_id: 'uploader' };

function service(parents: AttachmentParentReader[]) {
  const vocReadService = { getVocDetail: vi.fn(), canReadConversationEntry: vi.fn() };
  const stored = { id: ATT, name: 'rows.tsv', size_bytes: 3, mime_type: 'text/plain', storage_key: `${WS}/${ATT}/rows.tsv`, ...itemRow };
  const get = vi.fn(async () => ({ stream: Readable.from(['abc']), mimeType: 'text/plain', size: 3 }));
  const attachments = createAttachmentsService({
    storage: { put: vi.fn(), get, delete: vi.fn(), exists: vi.fn() },
    auditService: {} as never,
    db: { execute: vi.fn(async () => ({ rows: [stored] })) } as never,
    idempotencyService: {} as never,
    vocReadService: vocReadService as never,
    parents,
  });
  return { get, vocReadService, download: () => attachments.downloadAttachment({ actor, id: ATT }) };
}

const stub = (kind: AttachmentParentReader['kind']) => ({
  kind,
  assertCanRead: vi.fn(async () => {}),
  recordRead: vi.fn(async () => {}),
}) satisfies AttachmentParentReader;

describe('knowledge_item attachment parent', () => {
  it('is in the closed set of parent kinds', () => {
    expect(ATTACHMENT_PARENT_KINDS).toContain('knowledge_item');
  });

  it('denies an Item file when no knowledge_item reader is registered, consulting no other kind', async () => {
    const others = [stub('validation_round'), stub('validation_issue')];
    const t = service(others);
    await expect(t.download()).rejects.toMatchObject({ code: 'permission.denied' });
    for (const reader of others) {
      expect(reader.assertCanRead).not.toHaveBeenCalled();
      expect(reader.recordRead).not.toHaveBeenCalled();
    }
    expect(t.vocReadService.getVocDetail).not.toHaveBeenCalled();
    expect(t.get).not.toHaveBeenCalled();
  });

  it('asks only the knowledge_item reader, which records the read once before the bytes', async () => {
    const item = stub('knowledge_item');
    const issue = stub('validation_issue');
    const t = service([issue, item]);
    await expect(t.download()).resolves.toMatchObject({ filename: 'rows.tsv' });
    expect(item.assertCanRead).toHaveBeenCalledTimes(1);
    expect(item.recordRead).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: ATT, via: 'download' }));
    expect(item.recordRead.mock.invocationCallOrder[0]).toBeLessThan(defined(t.get.mock.invocationCallOrder[0]));
    expect(issue.assertCanRead).not.toHaveBeenCalled();
  });

  describe('the real reader', () => {
    const reader = (visible: boolean) => {
      const db = { execute: vi.fn(async () => ({ rows: [{ visible }] })), transaction: vi.fn() };
      return { db, parent: knowledgeItemAttachmentParent({ db: db as never, checkService: {} as never }) };
    };

    it('allows a reader of the Item and asks the database once', async () => {
      const t = reader(true);
      await expect(t.parent.assertCanRead({ actor, row: itemRow })).resolves.toBeUndefined();
      expect(t.db.execute).toHaveBeenCalledTimes(1);
    });

    it('denies a file of an Item the actor cannot see', async () => {
      await expect(reader(false).parent.assertCanRead({ actor, row: itemRow })).rejects.toMatchObject({ code: 'permission.denied' });
    });

    it('denies a row without a parent id before any query or audit', async () => {
      const t = reader(true);
      await expect(t.parent.assertCanRead({ actor, row: { ...itemRow, parent_id: null } })).rejects.toMatchObject({ code: 'permission.denied' });
      await expect(t.parent.recordRead?.({ actor, attachmentId: ATT, row: { ...itemRow, parent_id: null }, via: 'download' })).rejects.toMatchObject({ code: 'permission.denied' });
      expect(t.db.execute).not.toHaveBeenCalled();
      expect(t.db.transaction).not.toHaveBeenCalled();
    });
  });
});
