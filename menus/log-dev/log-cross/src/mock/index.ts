/** Synthetic mock for @ap/menu-log-cross (`logLifecycle.vfDefects`, #3427). */
import { defineMockEndpoint, MockRequestError, type AnyMockEndpoint, type RoleId } from '@ap/mock-server';
import {
  isUuid,
  vfDefects,
  VF_DEFECTS_ORDERS,
  VF_DEFECTS_PERIODS,
  type VfDefectRow,
  type VfDefectsOrder,
  type VfDefectsParams,
  type VfDefectsPeriod,
  type VfDefectsResponse,
  type VfReconfirmRow,
} from '../endpoints';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const CURSOR_MAX_LENGTH = 4096;
const DAY_MS = 24 * 60 * 60 * 1_000;
/** Server cursor lifetime from the anchor (`VF_CURSOR_TTL_MS`, apps/platform-api log-lifecycle/vf-review-cursor.ts). */
const CURSOR_TTL_MS = 30 * 60 * 1_000;
const PERIOD_DAYS: Record<Exclude<VfDefectsPeriod, 'all'>, number> = { '7d': 7, '30d': 30 };

// Literal IDs matching menus/log-dev/log-models/src/mock/fixtures.ts so cross-menu links open the mock Round.
const LINKED_MODEL_ID = '14470000-0000-4000-8000-000000000001';
const LINKED_SOFTWARE_ID = '14470000-0000-4000-8000-000000000031';
const LINKED_PROJECT_ID = '14470000-0000-4000-8000-000000000101';
const LINKED_ROUND_ID = '14470000-0000-4000-8000-000000000201';
const LINKED_REQUEST_ID = '14470000-0000-4000-8000-000000000301';
const LINKED_ATTEMPT_ID = '14470000-0000-4000-8000-000000000401';

const MODEL_B_ID = '14470000-0000-4000-8000-000000003427';
const MODEL_C_ID = '14470000-0000-4000-8000-000000000003';
const ACTOR_A_ID = '14470000-0000-4000-8000-000000342641';
const ACTOR_B_ID = '14470000-0000-4000-8000-000000342642';

const CONFIRMED_ROWS: readonly VfDefectRow[] = [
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
    itemId: 'VF-001',
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    reason: '두 이벤트의 순서가 명세와 다릅니다.',
    applyState: 'applied',
    validationIssueId: null,
    confirmation: {
      decisionId: '14470000-0000-4000-8000-000000342651',
      choice: 'confirm',
      version: 1,
      actor: { id: ACTOR_A_ID, displayName: '검토자 A' },
      recordedAt: '2026-12-01T00:20:00Z',
    },
  },
  {
    requestId: '14470000-0000-4000-8000-000000003431',
    projectId: '14470000-0000-4000-8000-000000003411',
    roundId: '14470000-0000-4000-8000-000000003421',
    attemptId: '14470000-0000-4000-8000-000000003441',
    modelId: MODEL_B_ID,
    modelCode: 'MODEL-B',
    softwareId: '14470000-0000-4000-8000-000000003401',
    softwareLabel: '3.1.0',
    roundSeq: 1,
    itemId: 'VF-007',
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    reason: '동일한 이벤트가 두 번 기록됐습니다.',
    applyState: 'unapplied',
    validationIssueId: null,
    confirmation: {
      decisionId: '14470000-0000-4000-8000-000000342707',
      choice: 'confirm',
      version: 1,
      actor: { id: ACTOR_B_ID, displayName: '검토자 B' },
      recordedAt: '2026-11-21T09:32:00Z',
    },
  },
  {
    requestId: '14470000-0000-4000-8000-000000003432',
    projectId: '14470000-0000-4000-8000-000000000102',
    roundId: '14470000-0000-4000-8000-000000003422',
    attemptId: '14470000-0000-4000-8000-000000003442',
    modelId: MODEL_C_ID,
    modelCode: 'CMP-120',
    softwareId: null,
    softwareLabel: null,
    roundSeq: 2,
    itemId: 'VF-012',
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    reason: '센서 종료 이벤트가 기준 시각을 초과했습니다.',
    applyState: 'changed',
    validationIssueId: null,
    confirmation: {
      decisionId: '14470000-0000-4000-8000-000000342712',
      choice: 'confirm',
      version: 2,
      actor: { id: ACTOR_A_ID, displayName: '검토자 A' },
      recordedAt: '2026-10-15T04:10:00Z',
    },
  },
];

const RECONFIRM_ROWS: readonly VfReconfirmRow[] = [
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
    reason: '필드 값이 허용 범위를 벗어납니다.',
    applyState: 'changed',
    validationIssueId: null,
    previousDecision: {
      decisionId: '14470000-0000-4000-8000-000000342654',
      choice: 'confirm',
      version: 1,
      actor: { id: ACTOR_A_ID, displayName: '검토자 A' },
      recordedAt: '2026-12-01T00:20:00Z',
    },
    roundClosed: false,
  },
  {
    requestId: '14470000-0000-4000-8000-000000003439',
    projectId: '14470000-0000-4000-8000-000000003411',
    roundId: '14470000-0000-4000-8000-000000003429',
    attemptId: '14470000-0000-4000-8000-000000003449',
    modelId: MODEL_B_ID,
    modelCode: 'MODEL-B',
    softwareId: '14470000-0000-4000-8000-000000003401',
    softwareLabel: '3.1.0',
    roundSeq: 1,
    itemId: 'VF-009',
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    reason: '닫힌 Round에서 재병합 뒤 이전 확인 근거가 변경되었습니다.',
    applyState: 'unapplied',
    validationIssueId: null,
    previousDecision: {
      decisionId: '14470000-0000-4000-8000-000000342709',
      choice: 'confirm',
      version: 1,
      actor: { id: ACTOR_B_ID, displayName: '검토자 B' },
      recordedAt: '2026-11-28T06:00:00Z',
    },
    roundClosed: true,
  },
];

type CursorPayload = {
  kind: 'defects' | 'reconfirm';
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
  const sig = mockDigest(['vfDefects-cursor-v1', body]);
  return `${sig}.${encodeURIComponent(body)}`;
}

function decodeCursor(raw: string, expectedKind: CursorPayload['kind'], expectedBinding: string): CursorPayload | null {
  const dot = raw.indexOf('.');
  if (dot <= 0) return null;
  const sig = raw.slice(0, dot);
  let body: string;
  try {
    body = decodeURIComponent(raw.slice(dot + 1));
  } catch {
    return null;
  }
  if (sig !== mockDigest(['vfDefects-cursor-v1', body])) return null;
  try {
    const parsed = JSON.parse(body) as Partial<CursorPayload>;
    if (
      parsed.kind !== expectedKind ||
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

function pageEntries<Row extends { requestId: string; itemId: string }>(
  entries: { time: number; row: Row }[],
  limit: number,
  order: VfDefectsOrder,
  kind: CursorPayload['kind'],
  binding: string,
  prior: CursorPayload | null,
  anchor: number,
) {
  const direction = order === 'newest' ? -1 : 1;
  const key = ({ time, row: { requestId, itemId } }: { time: number; row: Row }) => ({ time, requestId, itemId });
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
    nextCursor: hasMore && last ? encodeCursor({ kind, binding, anchor, after: key(last) }) : null,
  };
}

const isValidCursor = (value: unknown) =>
  value === undefined || (typeof value === 'string' && value.length >= 1 && value.length <= CURSOR_MAX_LENGTH);

export function validateVfDefects(params: Record<string, unknown>): string | null {
  const { modelId, period, order, limit, cursor, reconfirmCursor } = params;
  const validModel = modelId === undefined || (typeof modelId === 'string' && isUuid(modelId));
  const validPeriod = period === undefined || (typeof period === 'string' && (VF_DEFECTS_PERIODS as readonly string[]).includes(period));
  const validOrder = order === undefined || (typeof order === 'string' && (VF_DEFECTS_ORDERS as readonly string[]).includes(order));
  const validLimit = limit === undefined || (typeof limit === 'number' && Number.isInteger(limit) && limit >= 1 && limit <= MAX_LIMIT);
  return validModel && validPeriod && validOrder && validLimit && isValidCursor(cursor) && isValidCursor(reconfirmCursor)
    ? null
    : 'invalid VF queue params';
}

export function readVfDefects(params: VfDefectsParams, actor: RoleId): VfDefectsResponse {
  const modelId = params.modelId?.toLowerCase();
  const period: VfDefectsPeriod = params.period ?? 'all';
  const order: VfDefectsOrder = params.order ?? 'newest';
  const limit = params.limit ?? DEFAULT_LIMIT;
  const scope = [actor, modelId ?? null, period, order, limit];
  const defectsBinding = mockDigest(['vfDefects', ...scope]);
  const reconfirmBinding = mockDigest(['vfDefects.reconfirm', ...scope]);

  const prior = params.cursor ? decodeCursor(params.cursor, 'defects', defectsBinding) : null;
  const priorReconfirm = params.reconfirmCursor ? decodeCursor(params.reconfirmCursor, 'reconfirm', reconfirmBinding) : null;
  if (
    (params.cursor && !prior) ||
    (params.reconfirmCursor && !priorReconfirm) ||
    (prior && priorReconfirm && prior.anchor !== priorReconfirm.anchor)
  ) {
    throw new MockRequestError('cursor_invalid');
  }

  const anchor = prior?.anchor ?? priorReconfirm?.anchor ?? Date.now();
  // Same lifetime as the server's cursors (vf-review-cursor.ts): rejected from 30 minutes after the anchor on.
  if ((prior || priorReconfirm) && Date.now() >= anchor + CURSOR_TTL_MS) throw new MockRequestError('cursor_invalid');
  const inPeriod = (time: number) =>
    period === 'all' || (time >= anchor - PERIOD_DAYS[period] * DAY_MS && time <= anchor);

  const modelCounts = new Map<string, { modelId: string; modelCode: string; count: number }>();
  const confirmed: { time: number; row: VfDefectRow }[] = [];
  for (const row of CONFIRMED_ROWS) {
    const time = Date.parse(row.confirmation.recordedAt);
    if (!inPeriod(time)) continue;
    const current = modelCounts.get(row.modelId) ?? { modelId: row.modelId, modelCode: row.modelCode, count: 0 };
    current.count++;
    modelCounts.set(row.modelId, current);
    if (modelId === undefined || modelId === row.modelId) confirmed.push({ time, row });
  }

  const stale: { time: number; row: VfReconfirmRow }[] = [];
  for (const row of RECONFIRM_ROWS) {
    const time = Date.parse(row.previousDecision.recordedAt);
    if (!inPeriod(time)) continue;
    if (modelId === undefined || modelId === row.modelId) stale.push({ time, row });
  }

  return {
    ...pageEntries(confirmed, limit, order, 'defects', defectsBinding, prior, anchor),
    modelCounts: [...modelCounts.values()].sort((a, b) => a.modelId.localeCompare(b.modelId)),
    reconfirm: {
      ...pageEntries(stale, limit, order, 'reconfirm', reconfirmBinding, priorReconfirm, anchor),
      closedTotal: stale.filter(({ row }) => row.roundClosed).length,
    },
  };
}

export const logCrossMock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(vfDefects, {
    mart: false,
    validate: ({ params }) => validateVfDefects(params as Record<string, unknown>),
    handle: ({ params, actor }) => readVfDefects(params as VfDefectsParams, actor),
  }),
];
