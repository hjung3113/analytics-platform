import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockRequestError } from '@ap/mock-server';
import { readVfDefects, setVfDefectsMockSoftwareLookup, validateVfDefects } from '../index';

const MODEL_ETCH = '14470000-0000-4000-8000-000000000001';
const MODEL_EMPTY = '14470000-0000-4000-8000-000000000002';
const PROJECT_ID = '14470000-0000-4000-8000-000000000101';
const ROUND_ID = '14470000-0000-4000-8000-000000000201';
const REQUEST_ID = '14470000-0000-4000-8000-000000000301';
const ATTEMPT_ID = '14470000-0000-4000-8000-000000000401';

describe('logCrossMock vfDefects', () => {
  beforeEach(() => {
    setVfDefectsMockSoftwareLookup((modelId, softwareId) =>
      modelId === MODEL_ETCH && softwareId === '14470000-0000-4000-8000-000000000031' ? '3.2.1' : null);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('seeds confirmed defects linking to the log-models mock Round and reconfirm rows including a closed Round', () => {
    const result = readVfDefects({}, 'engineer');
    expect(result.total).toBeGreaterThanOrEqual(2);
    const linked = result.rows.find(row => row.itemId === 'VF-001');
    expect(linked).toMatchObject({
      projectId: PROJECT_ID,
      roundId: ROUND_ID,
      requestId: REQUEST_ID,
      attemptId: ATTEMPT_ID,
      modelId: MODEL_ETCH,
      modelCode: 'ETCH-300',
      softwareLabel: '3.2.1',
      roundSeq: 3,
      reviewKind: 'defect_candidate',
      reviewState: 'decidable',
      validationIssueId: null,
      confirmation: { choice: 'confirm' },
    });
    expect(result.modelCounts).toContainEqual({ modelId: MODEL_ETCH, modelCode: 'ETCH-300', count: 1 });
    expect(result.reconfirm.rows).toContainEqual(expect.objectContaining({
      projectId: PROJECT_ID,
      roundId: ROUND_ID,
      requestId: REQUEST_ID,
      attemptId: ATTEMPT_ID,
      itemId: 'VF-004',
      roundClosed: false,
      previousDecision: expect.objectContaining({ choice: 'confirm' }),
    }));
    expect(result.reconfirm.rows.some(row => row.roundClosed)).toBe(true);
    expect(result.reconfirm.closedTotal).toBe(result.reconfirm.rows.filter(row => row.roundClosed).length);
  });

  it('reports no link on every seeded row of both lists (#3809 e)', () => {
    const result = readVfDefects({}, 'engineer');
    const rows = [...result.rows, ...result.reconfirm.rows];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map(row => [row.issueLink, row.validationIssueId])).toEqual(rows.map(() => ['none', null]));
  });

  it('filters by period and modelId while keeping modelCounts before model filtering', () => {
    const recent7d = readVfDefects({ period: '7d' }, 'engineer');
    expect(recent7d.rows.map(r => r.itemId)).toEqual(['VF-001']);
    expect(recent7d.modelCounts).toEqual([{ modelId: MODEL_ETCH, modelCode: 'ETCH-300', count: 1 }]);

    const emptyModel = readVfDefects({ modelId: MODEL_EMPTY, period: 'all' }, 'engineer');
    expect(emptyModel.rows).toEqual([]);
    expect(emptyModel.total).toBe(0);
    expect(emptyModel.reconfirm.rows).toEqual([]);
    expect(emptyModel.reconfirm.total).toBe(0);
    expect(emptyModel.reconfirm.closedTotal).toBe(0);
    expect(emptyModel.modelCounts.length).toBeGreaterThan(0);
  });

  it('sorts newest by default and supports oldest order', () => {
    const newest = readVfDefects({ order: 'newest' }, 'engineer');
    const oldest = readVfDefects({ order: 'oldest' }, 'engineer');
    expect(newest.rows.map(r => r.itemId)).toEqual([...oldest.rows.map(r => r.itemId)].reverse());
  });

  it('pages both cursors on one anchor and rejects unknown, swapped or mismatched cursors', () => {
    const page1 = readVfDefects({ limit: 1 }, 'engineer');
    expect(page1.rows).toHaveLength(1);
    expect(page1.nextCursor).toBeTruthy();
    expect(page1.reconfirm.rows).toHaveLength(1);
    expect(page1.reconfirm.nextCursor).toBeTruthy();

    const page2 = readVfDefects({ limit: 1, cursor: page1.nextCursor!, reconfirmCursor: page1.reconfirm.nextCursor! }, 'engineer');
    expect(page2.rows).toHaveLength(1);
    expect(page2.rows[0]?.itemId).not.toBe(page1.rows[0]?.itemId);
    expect(page2.reconfirm.rows).toHaveLength(1);
    expect(page2.reconfirm.rows[0]?.itemId).not.toBe(page1.reconfirm.rows[0]?.itemId);

    expect(() => readVfDefects({ limit: 1, cursor: 'unknown-cursor' }, 'engineer')).toThrow(MockRequestError);
    expect(() => readVfDefects({ limit: 1, cursor: page1.reconfirm.nextCursor! }, 'engineer')).toThrow(MockRequestError);
    expect(() => readVfDefects({ limit: 1, order: 'oldest', cursor: page1.nextCursor! }, 'engineer')).toThrow(MockRequestError);
    expect(() => readVfDefects({ limit: 1, cursor: page1.nextCursor! }, 'admin')).toThrow(MockRequestError);

    vi.advanceTimersByTime(5_000);
    const later = readVfDefects({ limit: 1 }, 'engineer');
    expect(() => readVfDefects({
      limit: 1,
      cursor: page1.nextCursor!,
      reconfirmCursor: later.reconfirm.nextCursor!,
    }, 'engineer')).toThrow(MockRequestError);
  });

  it('accepts both cursors until 30 minutes after the anchor and rejects them at the boundary, like the server', () => {
    const page1 = readVfDefects({ limit: 1 }, 'engineer');
    const cursors = { limit: 1, cursor: page1.nextCursor!, reconfirmCursor: page1.reconfirm.nextCursor! };

    vi.advanceTimersByTime(30 * 60 * 1000 - 1);
    expect(readVfDefects(cursors, 'engineer').rows).toHaveLength(1);
    expect(readVfDefects({ limit: 1, cursor: cursors.cursor }, 'engineer').rows).toHaveLength(1);
    expect(readVfDefects({ limit: 1, reconfirmCursor: cursors.reconfirmCursor }, 'engineer').reconfirm.rows).toHaveLength(1);

    vi.advanceTimersByTime(1);
    expect(() => readVfDefects(cursors, 'engineer')).toThrow(MockRequestError);
    expect(() => readVfDefects({ limit: 1, cursor: cursors.cursor }, 'engineer')).toThrow(MockRequestError);
    expect(() => readVfDefects({ limit: 1, reconfirmCursor: cursors.reconfirmCursor }, 'engineer')).toThrow(MockRequestError);
  });

  it('validates parameters like the server schema', () => {
    expect(validateVfDefects({})).toBeNull();
    expect(validateVfDefects({ modelId: MODEL_ETCH, period: '7d', order: 'oldest', limit: 50 })).toBeNull();
    expect(validateVfDefects({ period: '365d' })).not.toBeNull();
    expect(validateVfDefects({ order: 'random' })).not.toBeNull();
    expect(validateVfDefects({ limit: 0 })).not.toBeNull();
    expect(validateVfDefects({ limit: 101 })).not.toBeNull();
    expect(validateVfDefects({ limit: 1.5 })).not.toBeNull();
    expect(validateVfDefects({ modelId: 'not-a-uuid' })).not.toBeNull();
    expect(validateVfDefects({ cursor: '' })).not.toBeNull();
  });
});
