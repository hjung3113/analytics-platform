import { describe, expect, it } from 'vitest';

import { LOG_KNOWLEDGE_CATALOG_AUDIT_EVENT_DETAIL_SCHEMAS } from '../log-knowledge-catalog.js';

describe('log knowledge catalog audit detail schemas (ADR-0107)', () => {
  it.each([
    ['knowledge.catalog.created', { code: 'ETCH', name: 'Etch' }],
    ['knowledge.catalog.updated', { code: 'ETCH', name: 'Etch 2', changes: { name: ['Etch', 'Etch 2'] } }],
    ['knowledge.catalog.deactivated', { code: 'ETCH', name: 'Etch' }],
    ['knowledge.catalog.reactivated', { code: 'ETCH', name: 'Etch' }],
  ] as const)('%s accepts code, name and optional changes', (type, detail) => {
    expect(LOG_KNOWLEDGE_CATALOG_AUDIT_EVENT_DETAIL_SCHEMAS[type].safeParse(detail).success).toBe(true);
  });

  it.each([
    ['an extra key', { code: 'A', name: 'B', note: 'x' }],
    ['a missing name', { code: 'A' }],
    ['a changes entry that is not a before/after pair', { code: 'A', name: 'B', changes: { name: ['x'] } }],
  ])('rejects %s', (_label, detail) => {
    expect(LOG_KNOWLEDGE_CATALOG_AUDIT_EVENT_DETAIL_SCHEMAS['knowledge.catalog.updated'].safeParse(detail).success).toBe(false);
  });

  it('accepts an import source on a catalog write and the identity-mapped detail', () => {
    const source = { importJobId: 'j1', rowNo: 3 };
    expect(LOG_KNOWLEDGE_CATALOG_AUDIT_EVENT_DETAIL_SCHEMAS['knowledge.catalog.created'].safeParse({ code: 'A', name: 'B', source }).success).toBe(true);
    const mapped = { sourceSystem: 'catalog_import', sourceType: 'model', externalKey: '["V","M"]', source };
    expect(LOG_KNOWLEDGE_CATALOG_AUDIT_EVENT_DETAIL_SCHEMAS['knowledge.catalog.identity_mapped'].safeParse(mapped).success).toBe(true);
    expect(LOG_KNOWLEDGE_CATALOG_AUDIT_EVENT_DETAIL_SCHEMAS['knowledge.catalog.identity_mapped'].safeParse({ ...mapped, extra: 1 }).success).toBe(false);
    expect(LOG_KNOWLEDGE_CATALOG_AUDIT_EVENT_DETAIL_SCHEMAS['knowledge.catalog.created'].safeParse({ code: 'A', name: 'B', source: { importJobId: 'j1' } }).success).toBe(false);
  });

  it('accepts the Top View pointer detail without a document and rejects extra keys', () => {
    const detail = { linkId: 'l1', fromSoftwareId: null, layoutId: 'demo-layout', revision: `sha256:${'a'.repeat(64)}` };
    expect(LOG_KNOWLEDGE_CATALOG_AUDIT_EVENT_DETAIL_SCHEMAS['knowledge.model_topview.linked'].safeParse(detail).success).toBe(true);
    expect(LOG_KNOWLEDGE_CATALOG_AUDIT_EVENT_DETAIL_SCHEMAS['knowledge.model_topview.unlinked'].safeParse({ ...detail, document: {} }).success).toBe(false);
  });
});
