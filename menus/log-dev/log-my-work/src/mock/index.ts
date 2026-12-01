/** Synthetic mock for @ap/menu-log-my-work (`logLifecycle.vfMyQueue`, #3428). */
import { defineMockEndpoint, MockRequestError, type AnyMockEndpoint, type RoleId } from '@ap/mock-server';
import {
  VF_ITEM_DECIDE_PERMISSION,
  VF_MY_QUEUE_ORDERS,
  vfMyQueue,
  type VfMyQueueOrder,
  type VfMyQueueParams,
  type VfMyQueueResponse,
  type VfMyQueueRow,
} from '../endpoints';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const CURSOR_MAX_LENGTH = 4096;
/** Server cursor lifetime from the anchor (`VF_CURSOR_TTL_MS`, apps/platform-api log-lifecycle/vf-review-cursor.ts). */
const CURSOR_TTL_MS = 30 * 60 * 1_000;

// Literal IDs matching menus/log-dev/log-models/src/mock/fixtures.ts and vf-review/model.ts so cross-menu links open the mock Round.
const LINKED_MODEL_ID = '14470000-0000-4000-8000-000000000001';
const LINKED_SOFTWARE_ID = '14470000-0000-4000-8000-000000000031';
const LINKED_PROJECT_ID = '14470000-0000-4000-8000-000000000101';
const LINKED_ROUND_ID = '14470000-0000-4000-8000-000000000201';
const LINKED_REQUEST_ID = '14470000-0000-4000-8000-000000000301';
const LINKED_ATTEMPT_ID = '14470000-0000-4000-8000-000000000401';

const SECOND_MODEL_ID = '14470000-0000-4000-8000-000000003428';
const SECOND_SOFTWARE_ID = '14470000-0000-4000-8000-000000003402';
const SECOND_PROJECT_ID = '14470000-0000-4000-8000-000000003412';
const SECOND_ROUND_ID = '14470000-0000-4000-8000-000000003428';
const SECOND_REQUEST_ID = '14470000-0000-4000-8000-000000003438';
const SECOND_ATTEMPT_ID = '14470000-0000-4000-8000-000000003448';

type SeedWaitingRow = Omit<VfMyQueueRow, 'roundPendingCount'>;

/**
 * Decidable waiting items only: VF-002 and VF-005 are undecided, VF-004 is binding_changed on the linked mock Round
 * (`roundPendingCount` = 3); VF-003 (hold) and VF-006 (missing) never appear. VF-008 belongs to a second synthetic Round
 * so the Round count column shows distinct counts.
 */
const WAITING_ROWS: readonly SeedWaitingRow[] = [
  {
    requestId: LINKED_REQUEST_ID,
    projectId: LINKED_PROJECT_ID,
    roundId: LINKED_ROUND_ID,
    attemptId: LINKED_ATTEMPT_ID,
    modelId: LINKED_MODEL_ID,
    modelCode: 'ETCH-300',
    softwareId: LINKED_SOFTWARE_ID,
    softwareLabel: '3.2.1',
    roundSeq: 3,
    itemId: 'VF-002',
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    waitingSince: '2026-12-01T00:05:00Z',
    waitingReason: 'undecided',
  },
  {
    requestId: LINKED_REQUEST_ID,
    projectId: LINKED_PROJECT_ID,
    roundId: LINKED_ROUND_ID,
    attemptId: LINKED_ATTEMPT_ID,
    modelId: LINKED_MODEL_ID,
    modelCode: 'ETCH-300',
    softwareId: LINKED_SOFTWARE_ID,
    softwareLabel: '3.2.1',
    roundSeq: 3,
    itemId: 'VF-005',
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    waitingSince: '2026-12-01T00:05:00Z',
    waitingReason: 'undecided',
  },
  {
    requestId: SECOND_REQUEST_ID,
    projectId: SECOND_PROJECT_ID,
    roundId: SECOND_ROUND_ID,
    attemptId: SECOND_ATTEMPT_ID,
    modelId: SECOND_MODEL_ID,
    modelCode: 'MODEL-B',
    softwareId: SECOND_SOFTWARE_ID,
    softwareLabel: '3.1.0',
    roundSeq: 1,
    itemId: 'VF-008',
    itemKind: 'single',
    reviewKind: 'review_candidate',
    reviewState: 'decidable',
    waitingSince: '2026-12-01T00:16:00Z',
    waitingReason: 'undecided',
  },
  {
    requestId: LINKED_REQUEST_ID,
    projectId: LINKED_PROJECT_ID,
    roundId: LINKED_ROUND_ID,
    attemptId: LINKED_ATTEMPT_ID,
    modelId: LINKED_MODEL_ID,
    modelCode: 'ETCH-300',
    softwareId: LINKED_SOFTWARE_ID,
    softwareLabel: '3.2.1',
    roundSeq: 3,
    itemId: 'VF-004',
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    waitingSince: '2026-12-01T00:27:00Z',
    waitingReason: 'binding_changed',
  },
];

type CursorPayload = {
  binding: string;
  anchor: number;
  after: { time: number; requestId: string; itemId: string };
};

function mockDigest(value: unknown): string {
  let hash = 2166136261;
  for (const char of JSON.stringify(value)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function encodeCursor(payload: CursorPayload): string {
  const body = JSON.stringify(payload);
  const sig = mockDigest(['vfMyQueue-cursor-v1', body]);
  return `${sig}.${encodeURIComponent(body)}`;
}

function decodeCursor(raw: string, expectedBinding: string): CursorPayload | null {
  const dot = raw.indexOf('.');
  if (dot <= 0) return null;
  const sig = raw.slice(0, dot);
  let body: string;
  try {
    body = decodeURIComponent(raw.slice(dot + 1));
  } catch {
    return null;
  }
  if (sig !== mockDigest(['vfMyQueue-cursor-v1', body])) return null;
  try {
    const parsed = JSON.parse(body) as Partial<CursorPayload>;
    if (
      parsed.binding !== expectedBinding ||
      typeof parsed.anchor !== 'number' ||
      !Number.isInteger(parsed.anchor) ||
      !parsed.after ||
      typeof parsed.after.time !== 'number' ||
      typeof parsed.after.requestId !== 'string' ||
      typeof parsed.after.itemId !== 'string'
    ) {
      return null;
    }
    return parsed as CursorPayload;
  } catch {
    return null;
  }
}

function compareKey(
  a: { time: number; requestId: string; itemId: string },
  b: { time: number; requestId: string; itemId: string },
  direction: number,
) {
  const timeOrder = (a.time - b.time) * direction;
  if (timeOrder !== 0) return timeOrder;
  if (a.requestId !== b.requestId) return a.requestId < b.requestId ? -1 : 1;
  return a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0;
}

const isValidCursor = (value: unknown) =>
  value === undefined || (typeof value === 'string' && value.length >= 1 && value.length <= CURSOR_MAX_LENGTH);

export function validateVfMyQueue(params: Record<string, unknown>): string | null {
  const { order, limit, cursor } = params;
  const validOrder = order === undefined || (typeof order === 'string' && (VF_MY_QUEUE_ORDERS as readonly string[]).includes(order));
  const validLimit = limit === undefined || (typeof limit === 'number' && Number.isInteger(limit) && limit >= 1 && limit <= MAX_LIMIT);
  return validOrder && validLimit && isValidCursor(cursor) ? null : 'invalid VF queue params';
}

export function readVfMyQueue(
  params: VfMyQueueParams,
  actor: RoleId,
  sourceRows: readonly SeedWaitingRow[] = WAITING_ROWS,
): VfMyQueueResponse {
  const order: VfMyQueueOrder = params.order ?? 'oldest';
  const limit = params.limit ?? DEFAULT_LIMIT;
  const binding = mockDigest(['vfMyQueue', actor, order, limit]);

  const prior = params.cursor ? decodeCursor(params.cursor, binding) : null;
  if (params.cursor && !prior) throw new MockRequestError('cursor_invalid');

  const anchor = prior?.anchor ?? Date.now();
  // Same lifetime as the server's cursors (vf-review-cursor.ts): rejected from 30 minutes after the anchor on.
  if (prior && Date.now() >= anchor + CURSOR_TTL_MS) throw new MockRequestError('cursor_invalid');

  if (sourceRows.length === 0) return { rows: [], nextCursor: null, total: 0 };

  const roundCounts = new Map<string, number>();
  for (const row of sourceRows) {
    roundCounts.set(row.roundId, (roundCounts.get(row.roundId) ?? 0) + 1);
  }

  const direction = order === 'newest' ? -1 : 1;
  const entries = sourceRows.map(row => ({
    time: Date.parse(row.waitingSince),
    row: { ...row, roundPendingCount: roundCounts.get(row.roundId) ?? 0 },
  }));
  const key = ({ time, row: { requestId, itemId } }: (typeof entries)[number]) => ({ time, requestId, itemId });

  const window = entries
    .filter(entry => prior === null || compareKey(key(entry), prior.after, direction) > 0)
    .sort((a, b) => compareKey(key(a), key(b), direction))
    .slice(0, limit + 1);
  const hasMore = window.length > limit;
  if (hasMore) window.pop();
  const last = window.at(-1);

  return {
    rows: window.map(({ row }) => row),
    total: entries.length,
    nextCursor: hasMore && last ? encodeCursor({ binding, anchor, after: key(last) }) : null,
  };
}

export const logMyWorkMock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(vfMyQueue, {
    mart: false,
    // The real server checks platform:view and then requires a human session holding lifecycle.item.decide (ADR-0181 decision 7).
    requires: VF_ITEM_DECIDE_PERMISSION,
    validate: ({ params }) => validateVfMyQueue(params as Record<string, unknown>),
    handle: ({ params, actor }) => readVfMyQueue(params as VfMyQueueParams, actor),
  }),
];
