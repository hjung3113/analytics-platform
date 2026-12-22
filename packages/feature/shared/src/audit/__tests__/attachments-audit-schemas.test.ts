// Schema-level tests for the attachments audit detail vocab (PLAN-22 C3a).
//
// Locks the privacy invariant: `filename` must never appear in the audit
// detail. The `.strict()` mode on the schema is what enforces it; this test
// pins that behavior so a future refactor cannot silently relax it.

import { describe, expect, it } from 'vitest';

import {
  ATTACHMENT_AUDIT_EVENT_DETAIL_SCHEMAS,
  ATTACHMENT_AUDIT_EVENT_TYPES,
  attachmentReadDetailSchema,
  attachmentUploadedDetailSchema,
} from '../../core/audit/attachments.js';

const U = '01919b8c-0000-7000-8000-000000000001';
const V = '01919b8c-0000-7000-8000-000000000002';

const canonical = {
  attachment_id: U,
  actor_id: V,
  storage_key: 'ws-1/01919b8c-0000-7000-8000-000000000003/photo.png',
  size_bytes: 12345,
  mime_type: 'image/png',
};

describe('attachmentUploadedDetailSchema', () => {
  it('parses canonical detail', () => {
    expect(attachmentUploadedDetailSchema.parse(canonical)).toEqual(canonical);
  });

  it('rejects detail with filename field (privacy invariant — .strict())', () => {
    expect(() =>
      attachmentUploadedDetailSchema.parse({ ...canonical, filename: 'photo.png' }),
    ).toThrow();
  });

  it('rejects missing attachment_id', () => {
    const { attachment_id: _drop, ...rest } = canonical;
    expect(() => attachmentUploadedDetailSchema.parse(rest)).toThrow();
  });

  it('rejects missing storage_key', () => {
    const { storage_key: _drop, ...rest } = canonical;
    expect(() => attachmentUploadedDetailSchema.parse(rest)).toThrow();
  });

  it('rejects negative size_bytes', () => {
    expect(() =>
      attachmentUploadedDetailSchema.parse({ ...canonical, size_bytes: -1 }),
    ).toThrow();
  });
});

describe('ATTACHMENT_AUDIT_EVENT_TYPES — attachment_uploaded', () => {
  it('includes attachment_uploaded', () => {
    expect(ATTACHMENT_AUDIT_EVENT_TYPES).toContain('attachment_uploaded');
  });

  it('is registered with attachmentUploadedDetailSchema', () => {
    expect(ATTACHMENT_AUDIT_EVENT_DETAIL_SCHEMAS.attachment_uploaded).toBe(attachmentUploadedDetailSchema);
  });
});

// #3807 b (ADR-0182): a read of a person-attached issue file is audited with ids and the way of reading only.
describe('attachmentReadDetailSchema', () => {
  const read = { attachment_id: U, parent_kind: 'validation_issue', parent_id: V, via: 'download' };

  it.each(['download', 'preview'])('parses a %s read', (via) => {
    expect(attachmentReadDetailSchema.parse({ ...read, via })).toEqual({ ...read, via });
  });

  it.each([
    ['a filename', { ...read, filename: 'photo.png' }],
    ['a name', { ...read, name: 'photo.png' }],
    ['an unknown way of reading', { ...read, via: 'export' }],
    ['a kind that does not audit reads', { ...read, parent_kind: 'voc' }],
    ['a missing parent id', { ...read, parent_id: null }],
  ])('rejects %s', (_label, detail) => {
    expect(attachmentReadDetailSchema.safeParse(detail).success).toBe(false);
  });

  // #3808 f: a 지식 Item file is audited the same way, under its own kind.
  it('parses a knowledge_item read without a filename', () => {
    const item = { ...read, parent_kind: 'knowledge_item' };
    expect(attachmentReadDetailSchema.parse(item)).toEqual(item);
    expect(attachmentReadDetailSchema.safeParse({ ...item, filename: 'rows.tsv' }).success).toBe(false);
  });

  it('is registered as attachment_read', () => {
    expect(ATTACHMENT_AUDIT_EVENT_TYPES).toContain('attachment_read');
    expect(ATTACHMENT_AUDIT_EVENT_DETAIL_SCHEMAS.attachment_read).toBe(attachmentReadDetailSchema);
  });
});

// #3807 c1: a preview read also names the window it asked for (row numbers only), never a cell, sheet or name.
describe('attachmentReadDetailSchema window', () => {
  const preview = { attachment_id: U, parent_kind: 'validation_issue', parent_id: V, via: 'preview', window: { from: 1, limit: 500 } };

  it('parses a preview read with its window', () => {
    expect(attachmentReadDetailSchema.parse(preview)).toEqual(preview);
  });

  it.each([
    ['a window on a download', { ...preview, via: 'download' }],
    ['a cell in the window', { ...preview, window: { from: 1, limit: 500, cells: ['x'] } }],
    ['a sheet in the window', { ...preview, window: { from: 1, limit: 500, sheet: 'Sheet1' } }],
    ['a row before the first', { ...preview, window: { from: 0, limit: 500 } }],
    ['an empty window', { ...preview, window: { from: 1, limit: 0 } }],
  ])('rejects %s', (_label, detail) => {
    expect(attachmentReadDetailSchema.safeParse(detail).success).toBe(false);
  });
});
