import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, NO_FEATURES } from '@ap/contracts';
import { createMockAdapter, getRole, MockRequestError, setRole } from '@ap/mock-server';
import { VF_ITEM_DECIDE_PERMISSION, vfMyQueue } from '../../endpoints';
import { logMyWorkMock, readVfMyQueue, setVfMyQueueMockSoftwareLookup, validateVfMyQueue } from '../index';

const MODEL_ETCH = '14470000-0000-4000-8000-000000000001';
const PROJECT_ID = '14470000-0000-4000-8000-000000000101';
const ROUND_ID = '14470000-0000-4000-8000-000000000201';
const REQUEST_ID = '14470000-0000-4000-8000-000000000301';
const ATTEMPT_ID = '14470000-0000-4000-8000-000000000401';

describe('logMyWorkMock vfMyQueue', () => {
  const previousRole = getRole();

  beforeEach(() => {
    setVfMyQueueMockSoftwareLookup((modelId, softwareId) =>
      modelId === MODEL_ETCH && softwareId === '14470000-0000-4000-8000-000000000031' ? '3.2.1' : null);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    setRole(previousRole);
  });

  it('seeds decidable rows for the linked log-models Round, excluding hold/missing', () => {
    const result = readVfMyQueue({}, 'engineer');
    expect(result.total).toBe(3);
    expect(result.nextCursor).toBeNull();
    expect(result.rows.map(row => row.itemId)).toEqual(['VF-002', 'VF-005', 'VF-004']);

    const linkedRows = result.rows.filter(row => row.roundId === ROUND_ID);
    expect(linkedRows).toHaveLength(3);
    for (const row of linkedRows) {
      expect(row).toMatchObject({
        projectId: PROJECT_ID,
        roundId: ROUND_ID,
        requestId: REQUEST_ID,
        attemptId: ATTEMPT_ID,
        modelId: MODEL_ETCH,
        modelCode: 'ETCH-300',
        softwareLabel: '3.2.1',
        roundSeq: 3,
        reviewState: 'decidable',
        roundPendingCount: 3,
      });
    }
    expect(linkedRows.find(row => row.itemId === 'VF-002')?.waitingReason).toBe('undecided');
    expect(linkedRows.find(row => row.itemId === 'VF-005')?.waitingReason).toBe('undecided');
    expect(linkedRows.find(row => row.itemId === 'VF-004')?.waitingReason).toBe('binding_changed');
    expect(result.rows.some(row => row.itemId === 'VF-003' || row.itemId === 'VF-006')).toBe(false);

    expect(result.rows).toHaveLength(3);
  });

  it('sorts oldest first by default and supports newest order with stable tie-breaks', () => {
    const oldest = readVfMyQueue({}, 'engineer');
    const explicitOldest = readVfMyQueue({ order: 'oldest' }, 'engineer');
    const newest = readVfMyQueue({ order: 'newest' }, 'engineer');

    expect(oldest.rows.map(row => row.itemId)).toEqual(['VF-002', 'VF-005', 'VF-004']);
    expect(explicitOldest.rows.map(row => row.itemId)).toEqual(oldest.rows.map(row => row.itemId));
    // Tie at 00:05Z breaks by requestId, itemId ascending even in newest order (matching server compareKey).
    expect(newest.rows.map(row => row.itemId)).toEqual(['VF-004', 'VF-002', 'VF-005']);
  });

  it('answers every seeded row without a discussion issue (#3809 d)', () => {
    const { rows } = readVfMyQueue({}, 'engineer');
    expect(rows.map(row => [row.itemId, row.validationIssueId])).toEqual([['VF-002', null], ['VF-005', null], ['VF-004', null]]);
  });

  it('reports no link on every seeded row (#3809 e)', () => {
    const { rows } = readVfMyQueue({}, 'engineer');
    expect(rows.map(row => [row.itemId, row.issueLink])).toEqual([['VF-002', 'none'], ['VF-005', 'none'], ['VF-004', 'none']]);
  });

  it('returns the empty shape when no waiting rows exist', () => {
    expect(readVfMyQueue({}, 'engineer', [])).toEqual({ rows: [], nextCursor: null, total: 0 });
  });

  it('pages with cursors, keeps full roundPendingCount across pages, and rejects invalid/expired cursors', () => {
    const page1 = readVfMyQueue({ limit: 2 }, 'engineer');
    expect(page1.total).toBe(3);
    expect(page1.rows.map(row => row.itemId)).toEqual(['VF-002', 'VF-005']);
    expect(page1.rows.every(row => row.roundPendingCount === 3)).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2 = readVfMyQueue({ limit: 2, cursor: page1.nextCursor! }, 'engineer');
    expect(page2.total).toBe(3);
    expect(page2.rows.map(row => row.itemId)).toEqual(['VF-004']);
    expect(page2.rows.find(row => row.itemId === 'VF-004')?.roundPendingCount).toBe(3);
    expect(page2.nextCursor).toBeNull();

    expect(() => readVfMyQueue({ limit: 2, cursor: 'unknown-cursor' }, 'engineer')).toThrow(MockRequestError);
    expect(() => readVfMyQueue({ limit: 2, order: 'newest', cursor: page1.nextCursor! }, 'engineer')).toThrow(MockRequestError);
    expect(() => readVfMyQueue({ limit: 2, cursor: page1.nextCursor! }, 'admin')).toThrow(MockRequestError);

    vi.advanceTimersByTime(30 * 60 * 1000 - 1);
    expect(readVfMyQueue({ limit: 2, cursor: page1.nextCursor! }, 'engineer').rows).toHaveLength(1);

    vi.advanceTimersByTime(1);
    expect(() => readVfMyQueue({ limit: 2, cursor: page1.nextCursor! }, 'engineer')).toThrow(MockRequestError);
  });

  it('validates parameters like the server schema', () => {
    expect(validateVfMyQueue({})).toBeNull();
    expect(validateVfMyQueue({ order: 'oldest', limit: 50 })).toBeNull();
    expect(validateVfMyQueue({ order: 'newest', limit: 1 })).toBeNull();
    expect(validateVfMyQueue({ order: 'random' })).not.toBeNull();
    expect(validateVfMyQueue({ limit: 0 })).not.toBeNull();
    expect(validateVfMyQueue({ limit: 101 })).not.toBeNull();
    expect(validateVfMyQueue({ limit: 1.5 })).not.toBeNull();
    expect(validateVfMyQueue({ cursor: '' })).not.toBeNull();
  });

  it('requires lifecycle:item-decide so engineer succeeds and viewer is answered forbidden', async () => {
    vi.useRealTimers();
    const adapter = createMockAdapter({
      registry: {
        menus: [{
          id: 'log-my-queue',
          label: { ko: '내 로그 검증 대기', en: 'My log validation queue' },
          description: { ko: '내가 결정할 수 있는 로그 검증 항목', en: 'Log validation items I can decide' },
          path: '/log/my-queue',
          permission: 'platform:view',
          requiresScope: false,
          pageType: 'overview',
          context: contextCapabilities(),
          features: NO_FEATURES,
          pageKeys: [],
        }],
      },
      permissions: ['platform:view', VF_ITEM_DECIDE_PERMISSION],
      endpoints: logMyWorkMock,
      latency: 0,
    });
    const req = { endpoint: vfMyQueue.id, context: {}, params: {} };

    setRole('engineer');
    expect(await adapter.menuQuery(req)).toMatchObject({ outcome: 'ok', data: { total: 3 } });

    setRole('viewer');
    expect(await adapter.menuQuery(req)).toMatchObject({ outcome: 'forbidden', data: null });
  });
});
