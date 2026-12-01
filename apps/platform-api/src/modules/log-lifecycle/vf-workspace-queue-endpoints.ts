import { z } from 'zod';

import type { DrizzleTx } from '../../db/tx.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { viewerOf, type Viewer } from '../log-knowledge/index.js';
import type { EndpointResult, MenuEndpointDeclaration } from '../menu-dispatch/types.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import type { LogLifecycleDeps } from './deps.js';
import { vfRowId } from './domain/vf-human-input.js';
import { compareVfItemId, deriveVfReviewItem } from './domain/vf-review-derive.js';
import { vfQueueReconfirmation, vfWaitingSince } from './domain/vf-workspace-queue.js';
import { actorIsHuman } from './repositories/gate.js';
import { readWorkspaceVfQueue } from './repositories/vf-review-read.js';
import { VF_ITEM_DECIDE_PERMISSION } from './vf-item-decision-action.js';
import { createVfReviewCursorCodec, VF_CURSOR_MAX_LENGTH, vfReviewCursorExpiry, vfReviewCursorSchema } from './vf-review-cursor.js';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const DAY_MS = 24 * 60 * 60 * 1_000;
const periodDays = { '7d': 7, '30d': 30 };
const orderSchema = z.enum(['oldest', 'newest']);
const cursorParam = z.string().min(1).max(VF_CURSOR_MAX_LENGTH).optional();
const paging = { limit: z.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE), cursor: cursorParam };
const defectsSchema = z.object({
  ...paging, modelId: vfRowId.optional(), period: z.enum(['all', '7d', '30d']).default('all'),
  order: orderSchema.default('newest'), reconfirmCursor: cursorParam,
}).strict();
const myQueueSchema = z.object({ ...paging, order: orderSchema.default('oldest') }).strict();
const timedCursorSchema = vfReviewCursorSchema.extend({
  after: vfReviewCursorSchema.shape.after.extend({ time: z.number().int() }),
  anchor: z.number().int(),
});
const invalidParams = { outcome: 'error', data: null, message: 'invalid VF queue params' } as const;
const invalidCursor = { outcome: 'error', data: null, message: 'cursor_invalid' } as const;

type Order = z.infer<typeof orderSchema>;
type Cursor = z.infer<typeof timedCursorSchema>;
type CursorCodec = ReturnType<typeof createVfReviewCursorCodec<Cursor>>;
type RowKey = Omit<Cursor['after'], 'time'>;
type TimedRow<Row extends RowKey> = { row: Row; time: number };
type WorkspaceQueue = Awaited<ReturnType<typeof readWorkspaceVfQueue>>;
type Tip = WorkspaceQueue['tips'][number];
type TipItem = WorkspaceQueue['items'][number];
type Decision = NonNullable<TipItem['decision']>;

function compareKey(a: Cursor['after'], b: Cursor['after'], direction: number) {
  const timeOrder = (a.time - b.time) * direction;
  if (timeOrder !== 0) return timeOrder;
  if (a.requestId !== b.requestId) return a.requestId < b.requestId ? -1 : 1;
  return compareVfItemId(a, b);
}

function pageRows<Row extends RowKey>(
  entries: TimedRow<Row>[], params: { limit: number; order: Order },
  cursors: CursorCodec, binding: readonly unknown[], prior: Cursor | null, anchor: number,
) {
  const direction = params.order === 'newest' ? -1 : 1;
  const key = ({ time, row: { requestId, itemId } }: TimedRow<Row>) => ({ time, requestId, itemId });
  const window = entries
    .filter(entry => prior === null || compareKey(key(entry), prior.after, direction) > 0)
    .sort((a, b) => compareKey(key(a), key(b), direction))
    .slice(0, params.limit + 1);
  const hasMore = window.length > params.limit;
  if (hasMore) window.pop();
  const last = window.at(-1);
  return {
    rows: window.map(({ row }) => row), total: entries.length,
    nextCursor: hasMore && last ? cursors.encode(binding, {
      after: key(last), anchor, expires: vfReviewCursorExpiry(anchor),
    }) : null,
  };
}

function rowFields(tip: Tip, item: TipItem['item']) {
  const { requestId, projectId, roundId, attemptId, modelId, modelCode, softwareId, softwareLabel, roundSeq } = tip;
  const { itemId, itemKind, reviewKind, reviewState } = item;
  return { requestId, projectId, roundId, attemptId, modelId, modelCode, softwareId, softwareLabel, roundSeq,
    itemId, itemKind, reviewKind, reviewState };
}

function decisionSummary(decision: Decision, displayName: string | null) {
  return {
    decisionId: decision.decisionId, choice: decision.choice, version: decision.decisionVersion,
    actor: { id: decision.actorId, displayName: displayName ?? '' }, recordedAt: decision.recordedAt.toISOString(),
  };
}

function queueEndpoint<Shape extends z.ZodRawShape>(
  deps: LogLifecycleDeps, id: string, menuId: string, schema: z.ZodObject<Shape, 'strict'>,
  read: (tx: DrizzleTx, viewer: Viewer, params: z.output<typeof schema>) => Promise<EndpointResult>,
  { humanOnly = false }: { humanOnly?: boolean } = {},
): MenuEndpointDeclaration {
  return {
    spec: {
      id, menuId, paramKeys: Object.keys(schema.shape), permission: 'platform:view',
      requiresScope: false, context: {}, mergeTimeDomain: false,
    },
    async authorize(actor, tx) {
      if (humanOnly && currentAuthContext().kind === 'token') return false;
      const options = tx ? { tx } : {};
      if (!await holdsPlatformPermission(deps.checkService, actor, 'platform:view', options)) return false;
      if (!humanOnly) return true;
      if (!await actorIsHuman(tx ?? deps.db, actor.workspace_id, actor.actor_id)) return false;
      const scope = { workspace_id: actor.workspace_id };
      return (await deps.checkService.checkCapability(actor, VF_ITEM_DECIDE_PERMISSION.capability, scope, options)).allow;
    },
    validate: params => schema.safeParse(params).success ? { ok: true } : { ok: false, message: invalidParams.message },
    async handle({ actor, params }) {
      const parsed = schema.safeParse(params);
      if (!parsed.success) return invalidParams;
      return deps.db.transaction(tx => read(tx, viewerOf(actor), parsed.data),
        { isolationLevel: 'repeatable read', accessMode: 'read only' });
    },
  };
}

function vfDefectsEndpoint(deps: LogLifecycleDeps) {
  const cursors = createVfReviewCursorCodec(timedCursorSchema);
  return queueEndpoint(deps, 'logLifecycle.vfDefects', 'log-defects', defectsSchema, async (tx, viewer, params) => {
    const { modelId, period, order, limit, cursor, reconfirmCursor } = params;
    const scope = [viewer.workspaceId, viewer.actorId, modelId ?? null, period, order, limit];
    const defectsBinding = ['vfDefects', ...scope];
    const reconfirmBinding = ['vfDefects.reconfirm', ...scope];
    const prior = cursor ? cursors.decode(defectsBinding, cursor) : null;
    const priorReconfirm = reconfirmCursor ? cursors.decode(reconfirmBinding, reconfirmCursor) : null;
    if ((cursor && !prior) || (reconfirmCursor && !priorReconfirm) ||
        (prior && priorReconfirm && prior.anchor !== priorReconfirm.anchor)) return invalidCursor;
    const anchor = prior?.anchor ?? priorReconfirm?.anchor ?? Date.now();
    const inPeriod = (time: number) => period === 'all' || (time >= anchor - periodDays[period] * DAY_MS && time <= anchor);

    const queue = await readWorkspaceVfQueue(tx, viewer, { openOnly: false });
    const tips = new Map(queue.tips.map(tip => [tip.requestId, tip]));
    const lastApplies = await queue.lastApplies();
    const frozen = new Map(lastApplies.map(apply =>
      [apply.requestId, new Map(apply.frozenDecisions?.map(decision => [decision.itemId, decision]))]));

    type DefectRow = ReturnType<typeof rowFields> & { reason: string; applyState: ReturnType<typeof deriveVfReviewItem>['applyState']; validationIssueId: null };
    type Summary = ReturnType<typeof decisionSummary>;
    const confirmed: TimedRow<DefectRow & { confirmation: Summary }>[] = [];
    const stale: TimedRow<DefectRow & { previousDecision: Summary; roundClosed: boolean }>[] = [];
    const modelCounts = new Map<string, { modelId: string; modelCode: string; count: number }>();
    for (const { item, decision, displayName } of queue.items) {
      const tip = tips.get(item.requestId);
      if (!tip || !decision) continue;
      const time = decision.recordedAt.getTime();
      if (!inPeriod(time)) continue;
      const { roundStatus } = tip;
      const matchesModel = modelId === undefined || modelId === tip.modelId;
      const derived = deriveVfReviewItem(item, tip, decision, roundStatus, frozen.get(tip.requestId)?.get(item.itemId));
      const row = { ...rowFields(tip, item), reason: decision.reason, applyState: derived.applyState, validationIssueId: null };
      if (derived.confirmedDefect) {
        const count = modelCounts.get(tip.modelId) ?? { modelId: tip.modelId, modelCode: tip.modelCode, count: 0 };
        count.count++;
        modelCounts.set(tip.modelId, count);
        if (matchesModel) confirmed.push({ time, row: { ...row, confirmation: decisionSummary(decision, displayName) } });
      } else if (matchesModel) {
        const reconfirm = vfQueueReconfirmation(derived, roundStatus);
        if (reconfirm) stale.push({ time, row: { ...row, previousDecision: decisionSummary(reconfirm.decision, displayName), roundClosed: reconfirm.roundClosed } });
      }
    }
    return { outcome: 'ok', data: {
      ...pageRows(confirmed, params, cursors, defectsBinding, prior, anchor),
      modelCounts: [...modelCounts.values()].sort((a, b) => a.modelId.localeCompare(b.modelId)),
      reconfirm: {
        ...pageRows(stale, params, cursors, reconfirmBinding, priorReconfirm, anchor),
        closedTotal: stale.filter(({ row }) => row.roundClosed).length,
      },
    } };
  });
}

function vfMyQueueEndpoint(deps: LogLifecycleDeps) {
  const cursors = createVfReviewCursorCodec(timedCursorSchema);
  return queueEndpoint(deps, 'logLifecycle.vfMyQueue', 'log-my-queue', myQueueSchema, async (tx, viewer, params) => {
    const { cursor, order, limit } = params;
    const binding = ['vfMyQueue', viewer.workspaceId, viewer.actorId, order, limit];
    const prior = cursor ? cursors.decode(binding, cursor) : null;
    if (cursor && !prior) return invalidCursor;
    const anchor = prior?.anchor ?? Date.now();

    const queue = await readWorkspaceVfQueue(tx, viewer, { openOnly: true });
    const tips = new Map(queue.tips.map(tip => [tip.requestId, tip]));
    const pending = [];
    const roundCounts = new Map<string, number>();
    for (const { item, decision } of queue.items) {
      const tip = tips.get(item.requestId);
      if (!tip) continue;
      const { waitingReason } = deriveVfReviewItem(item, tip, decision, tip.roundStatus);
      if (waitingReason === null) continue;
      pending.push({ tip, item, waitingReason });
      roundCounts.set(tip.roundId, (roundCounts.get(tip.roundId) ?? 0) + 1);
    }
    if (pending.length === 0) return { outcome: 'ok', data: { rows: [], nextCursor: null, total: 0 } };

    const key = ({ requestId, itemId }: RowKey) => `${requestId}:${itemId}`;
    const ancestors = await queue.waitingHistory(pending.map(({ item: { requestId, itemId } }) => ({ requestId, itemId })));
    const history = new Map<string, typeof ancestors>();
    for (const ancestor of ancestors) {
      const id = key(ancestor);
      const entries = history.get(id);
      if (entries) entries.push(ancestor);
      else history.set(id, [ancestor]);
    }
    const rows = pending.map(({ tip, item, waitingReason }) => {
      const since = vfWaitingSince({ ...tip, ...item }, history.get(key(item)) ?? []);
      return { time: since.getTime(), row: {
        ...rowFields(tip, item), waitingSince: since.toISOString(), waitingReason, roundPendingCount: roundCounts.get(tip.roundId),
      } };
    });
    return { outcome: 'ok', data: pageRows(rows, params, cursors, binding, prior, anchor) };
  }, { humanOnly: true });
}

export function vfWorkspaceQueueEndpoints(deps: LogLifecycleDeps) {
  return [vfDefectsEndpoint(deps), vfMyQueueEndpoint(deps)];
}
