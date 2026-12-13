/** Synthetic mock for @ap/menu-log-my-work (`logLifecycle.vfMyQueue`, #3428). */
import { compareFields, defineMockEndpoint, keysetPage, mockDigest, MockRequestError, signedCursor, type AnyMockEndpoint, type RoleId } from '@ap/mock-server';
import {
  VF_ITEM_DECIDE_PERMISSION,
  VF_MY_QUEUE_ORDERS,
  vfMyQueue,
  type VfMyQueueOrder,
  type VfMyQueueParams,
  type VfMyQueueResponse,
  type VfMyQueueRow,
} from '../endpoints';

let lookupSoftware: (modelId: string, softwareId: string) => string | null = () => null;

export function setVfMyQueueMockSoftwareLookup(lookup: typeof lookupSoftware) {
  lookupSoftware = lookup;
}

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


type SeedWaitingRow = Omit<VfMyQueueRow, 'roundPendingCount' | 'softwareLabel'>;
let readWaitingRows: (actor: RoleId) => readonly SeedWaitingRow[] = () => WAITING_ROWS;

export function setVfMyQueueMockWaitingRows(read: typeof readWaitingRows) {
  readWaitingRows = read;
}

/**
 * Standalone fixture for the pagination and permission checks. The app injects the live lifecycle projection.
 * Decidable waiting items only: VF-002 and VF-005 are undecided, VF-004 is binding_changed on the linked mock Round
 * (`roundPendingCount` = 3); VF-003 (hold) and VF-006 (missing) never appear. Every row targets the seeded
 * `log-models` mock Round so its item and Round links open real mock targets (app test `vf-my-queue-link`).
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
    roundSeq: 3,
    itemId: 'VF-002',
    checkIds: ['VF-002'],
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    waitingSince: '2026-12-01T00:05:00Z',
    waitingReason: 'undecided',
    validationIssueId: null,
    issueLink: 'none',
  },
  {
    requestId: LINKED_REQUEST_ID,
    projectId: LINKED_PROJECT_ID,
    roundId: LINKED_ROUND_ID,
    attemptId: LINKED_ATTEMPT_ID,
    modelId: LINKED_MODEL_ID,
    modelCode: 'ETCH-300',
    softwareId: LINKED_SOFTWARE_ID,
    roundSeq: 3,
    itemId: 'VF-005',
    checkIds: ['VF-005'],
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    waitingSince: '2026-12-01T00:05:00Z',
    waitingReason: 'undecided',
    validationIssueId: null,
    issueLink: 'none',
  },
  {
    requestId: LINKED_REQUEST_ID,
    projectId: LINKED_PROJECT_ID,
    roundId: LINKED_ROUND_ID,
    attemptId: LINKED_ATTEMPT_ID,
    modelId: LINKED_MODEL_ID,
    modelCode: 'ETCH-300',
    softwareId: LINKED_SOFTWARE_ID,
    roundSeq: 3,
    itemId: 'VF-004',
    checkIds: ['VF-004'],
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    waitingSince: '2026-12-01T00:27:00Z',
    waitingReason: 'binding_changed',
    validationIssueId: null,
    issueLink: 'none',
  },
];

type CursorPayload = {
  binding: string;
  anchor: number;
  after: { time: number; requestId: string; itemId: string };
};

const cursorCodec = signedCursor('vfMyQueue-cursor-v1');
const isCursorPayload = (binding: string) => (value: unknown): value is CursorPayload => {
  const parsed = value as Partial<CursorPayload> | null;
  return typeof parsed === 'object' && parsed !== null &&
    parsed.binding === binding &&
    typeof parsed.anchor === 'number' &&
    Number.isInteger(parsed.anchor) &&
    !!parsed.after &&
    typeof parsed.after.time === 'number' &&
    typeof parsed.after.requestId === 'string' &&
    typeof parsed.after.itemId === 'string';
};

type CursorKey = CursorPayload['after'];
const cursorOrder = (direction: 1 | -1) =>
  compareFields<CursorKey>([{ get: k => k.time, direction }, { get: k => k.requestId }, { get: k => k.itemId }]);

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

  const prior = params.cursor ? cursorCodec.decode(params.cursor, isCursorPayload(binding)) : null;
  if (params.cursor && !prior) throw new MockRequestError('cursor_invalid');

  const anchor = prior?.anchor ?? Date.now();
  // Same lifetime as the server's cursors (vf-review-cursor.ts): rejected from 30 minutes after the anchor on.
  if (prior && Date.now() >= anchor + CURSOR_TTL_MS) throw new MockRequestError('cursor_invalid');

  if (sourceRows.length === 0) return { rows: [], nextCursor: null, total: 0 };

  const roundCounts = new Map<string, number>();
  for (const row of sourceRows) {
    roundCounts.set(row.roundId, (roundCounts.get(row.roundId) ?? 0) + 1);
  }

  const entries = sourceRows.map(row => ({
    time: Date.parse(row.waitingSince),
    row: { ...row, roundPendingCount: roundCounts.get(row.roundId) ?? 0 },
  }));
  const { page, next } = keysetPage(entries, {
    limit,
    key: ({ time, row: { requestId, itemId } }): CursorKey => ({ time, requestId, itemId }),
    compare: cursorOrder(order === 'newest' ? -1 : 1),
    after: prior?.after ?? null,
  });

  return {
    rows: page.map(({ row }) => ({ ...row, softwareLabel: row.softwareId === null ? null : lookupSoftware(row.modelId, row.softwareId) })),
    total: entries.length,
    nextCursor: next ? cursorCodec.encode({ binding, anchor, after: next }) : null,
  };
}

export const logMyWorkMock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(vfMyQueue, {
    mart: false,
    // The real server checks platform:view and then requires a human session holding lifecycle.item.decide (ADR-0181 decision 7).
    requires: VF_ITEM_DECIDE_PERMISSION,
    validate: ({ params }) => validateVfMyQueue(params as Record<string, unknown>),
    handle: ({ params, actor }) => readVfMyQueue(params as VfMyQueueParams, actor, readWaitingRows(actor)),
  }),
];
