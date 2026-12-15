/** Synthetic mock for @ap/menu-log-cross (`logLifecycle.vfDefects`, #3427). */
import { compareFields, defineMockEndpoint, keysetPage, mockDigest, MockRequestError, signedCursor, type AnyMockEndpoint, type RoleId } from '@ap/mock-server';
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

let lookupSoftware: (modelId: string, softwareId: string) => string | null = () => null;

export function setVfDefectsMockSoftwareLookup(lookup: typeof lookupSoftware) {
  lookupSoftware = lookup;
}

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

const CONFIRMED_ROWS: readonly Omit<VfDefectRow, 'softwareLabel'>[] = [
  {
    requestId: LINKED_REQUEST_ID,
    projectId: LINKED_PROJECT_ID,
    roundId: LINKED_ROUND_ID,
    attemptId: LINKED_ATTEMPT_ID,
    modelId: LINKED_MODEL_ID,
    modelCode: 'ETCH-300',
    softwareId: LINKED_SOFTWARE_ID,
    roundSeq: 3,
    itemId: 'VF-001',
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    reason: '두 이벤트의 순서가 명세와 다릅니다.',
    applyState: 'applied',
    issueLink: 'none',
    validationIssueId: null,
    confirmation: {
      decisionId: '14470000-0000-4000-8000-000000342651',
      choice: 'confirm',
      classification: 'defect',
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
    roundSeq: 1,
    itemId: 'VF-007',
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    reason: '동일한 이벤트가 두 번 기록됐습니다.',
    applyState: 'unapplied',
    issueLink: 'none',
    validationIssueId: null,
    confirmation: {
      decisionId: '14470000-0000-4000-8000-000000342707',
      choice: 'confirm',
      classification: 'defect',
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
    roundSeq: 2,
    itemId: 'VF-012',
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    reason: '센서 종료 이벤트가 기준 시각을 초과했습니다.',
    applyState: 'changed',
    issueLink: 'none',
    validationIssueId: null,
    confirmation: {
      decisionId: '14470000-0000-4000-8000-000000342712',
      choice: 'confirm',
      classification: 'defect',
      version: 2,
      actor: { id: ACTOR_A_ID, displayName: '검토자 A' },
      recordedAt: '2026-10-15T04:10:00Z',
    },
  },
];

const RECONFIRM_ROWS: readonly Omit<VfReconfirmRow, 'softwareLabel'>[] = [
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
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    reason: '필드 값이 허용 범위를 벗어납니다.',
    applyState: 'changed',
    issueLink: 'none',
    validationIssueId: null,
    previousDecision: {
      decisionId: '14470000-0000-4000-8000-000000342654',
      choice: 'confirm',
      classification: 'defect',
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
    roundSeq: 1,
    itemId: 'VF-009',
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    reason: '종료된 차수에서 재병합한 뒤 이전 확인 근거가 바뀌었습니다.',
    applyState: 'unapplied',
    issueLink: 'none',
    validationIssueId: null,
    previousDecision: {
      decisionId: '14470000-0000-4000-8000-000000342709',
      choice: 'confirm',
      classification: 'defect',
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

const cursorCodec = signedCursor('vfDefects-cursor-v1');
const isCursorPayload = (kind: CursorPayload['kind'], binding: string) => (value: unknown): value is CursorPayload => {
  const parsed = value as Partial<CursorPayload> | null;
  return typeof parsed === 'object' && parsed !== null &&
    parsed.kind === kind &&
    parsed.binding === binding &&
    typeof parsed.anchor === 'number' &&
    Number.isInteger(parsed.anchor) &&
    !!parsed.after &&
    typeof parsed.after.time === 'number' &&
    typeof parsed.after.requestId === 'string' &&
    typeof parsed.after.itemId === 'string';
};
const decodeCursor = (raw: string, kind: CursorPayload['kind'], binding: string) => cursorCodec.decode(raw, isCursorPayload(kind, binding));

type CursorKey = CursorPayload['after'];
const cursorOrder = (direction: 1 | -1) =>
  compareFields<CursorKey>([{ get: k => k.time, direction }, { get: k => k.requestId }, { get: k => k.itemId }]);

function pageEntries<Row extends { requestId: string; itemId: string; modelId: string; softwareId: string | null }>(
  entries: { time: number; row: Row }[],
  limit: number,
  order: VfDefectsOrder,
  kind: CursorPayload['kind'],
  binding: string,
  prior: CursorPayload | null,
  anchor: number,
) {
  const { page, next } = keysetPage(entries, {
    limit,
    key: ({ time, row: { requestId, itemId } }): CursorKey => ({ time, requestId, itemId }),
    compare: cursorOrder(order === 'newest' ? -1 : 1),
    after: prior?.after ?? null,
  });
  return {
    rows: page.map(({ row }) => ({ ...row, softwareLabel: row.softwareId === null ? null : lookupSoftware(row.modelId, row.softwareId) })),
    total: entries.length,
    nextCursor: next ? cursorCodec.encode({ kind, binding, anchor, after: next }) : null,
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
  const confirmed: { time: number; row: Omit<VfDefectRow, 'softwareLabel'> }[] = [];
  for (const row of CONFIRMED_ROWS) {
    const time = Date.parse(row.confirmation.recordedAt);
    if (!inPeriod(time)) continue;
    const current = modelCounts.get(row.modelId) ?? { modelId: row.modelId, modelCode: row.modelCode, count: 0 };
    current.count++;
    modelCounts.set(row.modelId, current);
    if (modelId === undefined || modelId === row.modelId) confirmed.push({ time, row });
  }

  const stale: { time: number; row: Omit<VfReconfirmRow, 'softwareLabel'> }[] = [];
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
