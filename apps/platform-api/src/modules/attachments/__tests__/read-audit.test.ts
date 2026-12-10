// ATT-12: `recordAttachmentRead` is the one writer of the `attachment_read` audit row. It writes ids, the parent kind and
// the way of reading in its own transaction, never the file name, and refuses a row with no parent.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const record = vi.fn();
vi.mock('../../core/audit/audit-service.js', () => ({ createAuditService: () => ({ record: (...args: unknown[]) => record(...args) }) }));

const { recordAttachmentRead } = await import('../read-audit.js');

const own = { tx: 'own' };
const transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(own));
const db = { transaction } as unknown as Parameters<typeof recordAttachmentRead>[0];
const actor = { workspace_id: 'ws-1', actor_id: 'actor-1' } as Parameters<typeof recordAttachmentRead>[2]['actor'];
const row = { voc_id: null, comment_id: null, parent_kind: 'knowledge_item', parent_id: 'item-1', uploaded_by_actor_id: 'actor-2' } as Parameters<typeof recordAttachmentRead>[2]['row'];

beforeEach(() => { record.mockReset(); transaction.mockClear(); });

describe('recordAttachmentRead', () => {
  it.each(['download', 'preview'] as const)('writes one body-free row with the parent kind and via %s in its own transaction', async (via) => {
    await recordAttachmentRead(db, 'knowledge_item', { actor, attachmentId: 'att-1', row, via });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(own, {
      workspace_id: 'ws-1',
      actor_id: 'actor-1',
      event_type: 'attachment_read',
      subject_type: 'attachment',
      subject_id: 'att-1',
      summary: 'attachment read',
      detail: { attachment_id: 'att-1', parent_kind: 'knowledge_item', parent_id: 'item-1', via },
    });
  });

  it('refuses a row with no parent and writes nothing', async () => {
    await expect(recordAttachmentRead(db, 'validation_issue', { actor, attachmentId: 'att-1', row: { ...row, parent_id: null }, via: 'download' }))
      .rejects.toMatchObject({ code: 'permission.denied' });
    expect(record).not.toHaveBeenCalled();
  });

  it('skips the audit insert if cancelled while starting the transaction', async () => {
    const caller = new AbortController();
    const reason = new Error('cancelled while starting transaction');
    transaction.mockImplementationOnce(async fn => {
      caller.abort(reason);
      return fn(own);
    });
    const read = { actor, attachmentId: 'att-1', row, via: 'preview', signal: caller.signal } as const;
    const outcome = await recordAttachmentRead(db, 'knowledge_item', read).catch((error: unknown) => error);
    expect(record).not.toHaveBeenCalled();
    expect(outcome).toBe(reason);
  });

  it('rejects the audit transaction before commit if cancelled during the insert', async () => {
    const caller = new AbortController();
    const reason = new Error('cancelled during audit insert');
    record.mockImplementationOnce(async () => { caller.abort(reason); });
    const read = { actor, attachmentId: 'att-1', row, via: 'preview', signal: caller.signal } as const;
    await expect(recordAttachmentRead(db, 'knowledge_item', read)).rejects.toBe(reason);
    expect(record).toHaveBeenCalledOnce();
  });
});
