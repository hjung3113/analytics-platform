import { z } from 'zod';

import type { DrizzleTx, Tx } from '../../db/tx.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { viewerOf, type Viewer } from '../log-knowledge/index.js';
import { markTypedHandler, type EndpointResult, type MenuEndpointDeclaration } from '../menu-dispatch/types.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import type { LogLifecycleDeps } from './deps.js';
import { vfRowId } from './domain/vf-human-input.js';
import { readVfDecisionClass } from './domain/vf-item-decision.js';
import { deriveVfReviewItem } from './domain/vf-review-derive.js';
import { vfQueueReconfirmation } from './domain/vf-workspace-queue.js';
import { actorIsHuman } from './repositories/gate.js';
import {
  readWorkspaceVfQueue,
  type WorkspaceVfDecisionRow, type WorkspaceVfItemClassification, type WorkspaceVfTip,
} from './repositories/vf-review-read.js';
import { vfItemIssueLinkStates } from './repositories/vf-item-issue-links.js';
import { VF_ITEM_DECIDE_PERMISSION } from './vf-item-decision-action.js';
import { createSealedCursor } from '../../lib/cursor/sealed-cursor.js';
import { VF_CURSOR_MAX_LENGTH, vfReviewCursorExpiry, vfReviewCursorSchema } from './vf-review-cursor.js';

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

export class VfQueueInvariantError extends Error {
  readonly list: 'confirmed' | 'reconfirm' | 'pending';
  readonly requestId: string;
  readonly itemId: string;

  constructor(list: 'confirmed' | 'reconfirm' | 'pending', requestId: string, itemId: string, reason: string) {
    super(`VF queue invariant violation (${list}) for ${requestId}/${itemId}: ${reason}`);
    this.name = 'VfQueueInvariantError';
    this.list = list;
    this.requestId = requestId;
    this.itemId = itemId;
  }
}

type Cursor = z.infer<typeof timedCursorSchema>;
type CursorCodec = ReturnType<typeof createSealedCursor<Cursor>>;
type RowKey = Omit<Cursor['after'], 'time'>;
type TimedRow<Row extends RowKey> = { row: Row; time: number };

function slicePage<Row extends RowKey>(
  window: TimedRow<Row>[], limit: number, total: number,
  cursors: CursorCodec, binding: readonly unknown[], anchor: number,
) {
  const hasMore = window.length > limit;
  const rows = hasMore ? window.slice(0, limit) : window;
  const last = rows.at(-1);
  return {
    rows: rows.map(({ row }) => row), total,
    nextCursor: hasMore && last ? cursors.encode(binding, {
      after: { time: last.time, requestId: last.row.requestId, itemId: last.row.itemId },
      anchor, expires: vfReviewCursorExpiry(anchor),
    }) : null,
  };
}

function rowFields(tip: WorkspaceVfTip, item: WorkspaceVfItemClassification) {
  const { requestId, projectId, roundId, attemptId, modelId, modelCode, softwareId, softwareLabel, roundSeq } = tip;
  const { itemId, title, itemKind, reviewKind, reviewState } = item;
  return { requestId, projectId, roundId, attemptId, modelId, modelCode, softwareId, softwareLabel, roundSeq,
    itemId, ...(title === undefined ? {} : { title }), itemKind, reviewKind, reviewState };
}

function decisionSummary(decision: WorkspaceVfDecisionRow, displayName: string | null) {
  return {
    decisionId: decision.decisionId, choice: decision.choice, classification: readVfDecisionClass(decision), version: decision.decisionVersion,
    actor: { id: decision.actorId, displayName: displayName ?? '' }, recordedAt: decision.recordedAt.toISOString(),
  };
}

function queueEndpoint<const Id extends string, const MenuId extends string, Shape extends z.ZodRawShape, Result extends EndpointResult>(
  deps: LogLifecycleDeps, id: Id, menuId: MenuId, schema: z.ZodObject<Shape, 'strict'>,
  read: (tx: DrizzleTx, viewer: Viewer, params: z.output<typeof schema>) => Promise<Result>,
  { humanOnly = false }: { humanOnly?: boolean } = {},
) {
  return {
    spec: {
      id, menuId, paramKeys: Object.keys(schema.shape), permission: 'platform:view',
      requiresScope: false, context: {}, mergeTimeDomain: false,
    },
    async authorize(actor, tx?: Tx) {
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
  } satisfies MenuEndpointDeclaration<Result['data'] | null>;
}

function vfDefectsEndpoint(deps: LogLifecycleDeps) {
  const cursors = createSealedCursor(timedCursorSchema);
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
    const periodStartMs = period === 'all' ? null : anchor - periodDays[period] * DAY_MS;

    const queue = await readWorkspaceVfQueue(tx, viewer, { openOnly: false });
    if (queue.tips.length === 0) {
      return { outcome: 'ok', data: {
        rows: [], nextCursor: null, total: 0, modelCounts: [],
        reconfirm: { rows: [], nextCursor: null, total: 0, closedTotal: 0 },
      } };
    }
    const tips = new Map(queue.tips.map(tip => [tip.requestId, tip]));
    const modelCodes = new Map(queue.tips.map(tip => [tip.modelId, tip.modelCode]));
    const snapshot = await queue.defectsPage({
      modelId, periodStartMs, anchorMs: anchor, order, limit,
      afterConfirmed: prior?.after ?? null, afterReconfirm: priorReconfirm?.after ?? null,
    });
    const pageRequestIds = [...new Set([
      ...snapshot.confirmed.slice(0, limit).map(({ item }) => item.requestId),
      ...snapshot.reconfirm.slice(0, limit).map(({ item }) => item.requestId),
    ])];
    const lastApplies = pageRequestIds.length > 0
      ? await queue.lastApplies(pageRequestIds)
      : [];
    // #3809 d/e: each row's link state and visible issue; one statement for both lists, none (all `none`) without links.
    const linkOf = await vfItemIssueLinkStates(tx, viewer, [...snapshot.confirmed, ...snapshot.reconfirm].flatMap(row => row.hasIssueLink ? [row.item] : []));
    const frozen = new Map(lastApplies.map(apply =>
      [apply.requestId, new Map(apply.frozenDecisions?.map(decision => [decision.itemId, decision]))]));

    const confirmed = [];
    for (const { item, decision, displayName } of snapshot.confirmed) {
      const tip = tips.get(item.requestId);
      if (!tip) throw new VfQueueInvariantError('confirmed', item.requestId, item.itemId, 'missing visible tip');
      const derived = deriveVfReviewItem(item, decision, tip.roundStatus, frozen.get(tip.requestId)?.get(item.itemId));
      if (!derived.confirmedDefect) {
        throw new VfQueueInvariantError('confirmed', item.requestId, item.itemId, 'SQL confirmed row failed TS confirmedDefect check');
      }
      confirmed.push({
        time: decision.recordedAt.getTime(),
        row: {
          ...rowFields(tip, item), reason: decision.reason, applyState: derived.applyState,
          ...linkOf(item), confirmation: decisionSummary(decision, displayName),
        },
      });
    }
    const stale = [];
    for (const { item, decision, displayName } of snapshot.reconfirm) {
      const tip = tips.get(item.requestId);
      if (!tip) throw new VfQueueInvariantError('reconfirm', item.requestId, item.itemId, 'missing visible tip');
      const derived = deriveVfReviewItem(item, decision, tip.roundStatus, frozen.get(tip.requestId)?.get(item.itemId));
      const reconfirm = vfQueueReconfirmation(derived, tip.roundStatus);
      if (!reconfirm) {
        throw new VfQueueInvariantError('reconfirm', item.requestId, item.itemId, 'SQL reconfirm row failed TS reconfirmation check');
      }
      stale.push({
        time: decision.recordedAt.getTime(),
        row: {
          ...rowFields(tip, item), reason: decision.reason, applyState: derived.applyState,
          ...linkOf(item), previousDecision: decisionSummary(reconfirm.decision, displayName),
          roundClosed: reconfirm.roundClosed,
        },
      });
    }
    const modelCounts = snapshot.modelCounts
      .map(({ modelId: id, count }) => ({ modelId: id, modelCode: modelCodes.get(id) ?? '', count }))
      .sort((a, b) => a.modelId.localeCompare(b.modelId));
    const confirmedTotal = modelId === undefined
      ? modelCounts.reduce((sum, entry) => sum + entry.count, 0)
      : (modelCounts.find(entry => entry.modelId === modelId)?.count ?? 0);

    return { outcome: 'ok', data: {
      ...slicePage(confirmed, limit, confirmedTotal, cursors, defectsBinding, anchor),
      modelCounts,
      reconfirm: {
        ...slicePage(stale, limit, snapshot.reconfirmTotal, cursors, reconfirmBinding, anchor),
        closedTotal: snapshot.closedTotal,
      },
    } };
  });
}

function vfMyQueueEndpoint(deps: LogLifecycleDeps) {
  const cursors = createSealedCursor(timedCursorSchema);
  return queueEndpoint(deps, 'logLifecycle.vfMyQueue', 'log-my-queue', myQueueSchema, async (tx, viewer, params) => {
    const { cursor, order, limit } = params;
    const binding = ['vfMyQueue', viewer.workspaceId, viewer.actorId, order, limit];
    const prior = cursor ? cursors.decode(binding, cursor) : null;
    if (cursor && !prior) return invalidCursor;
    const anchor = prior?.anchor ?? Date.now();

    const queue = await readWorkspaceVfQueue(tx, viewer, { openOnly: true });
    if (queue.tips.length === 0) return { outcome: 'ok', data: { rows: [], nextCursor: null, total: 0 } };
    const tips = new Map(queue.tips.map(tip => [tip.requestId, tip]));

    const { rows: pageEntries, requestCounts } = await queue.pendingPage({
      order, limit, after: prior?.after ?? null,
    });
    const roundCounts = new Map<string, number>();
    let total = 0;
    for (const { requestId, pendingCount } of requestCounts) {
      const tip = tips.get(requestId);
      if (!tip) throw new VfQueueInvariantError('pending', requestId, '*', 'missing visible tip for pending count');
      total += pendingCount;
      roundCounts.set(tip.roundId, (roundCounts.get(tip.roundId) ?? 0) + pendingCount);
    }

    // #3809 d/e: each row's link state and visible issue; one statement for the page, none (all `none`) without links.
    const linkOf = await vfItemIssueLinkStates(tx, viewer, pageEntries.flatMap(row => row.hasIssueLink ? [row.item] : []));
    const rows = [];
    for (const { item, checkIds, waitingSince, decision } of pageEntries) {
      const tip = tips.get(item.requestId);
      if (!tip) throw new VfQueueInvariantError('pending', item.requestId, item.itemId, 'missing visible tip');
      const { waitingReason } = deriveVfReviewItem(item, decision, tip.roundStatus);
      if (waitingReason === null) {
        throw new VfQueueInvariantError('pending', item.requestId, item.itemId, 'SQL pending row failed TS waitingReason check');
      }
      // Page keys and counts share the pending set in this read snapshot.
      const roundPendingCount = roundCounts.get(tip.roundId);
      if (roundPendingCount === undefined) {
        throw new VfQueueInvariantError('pending', item.requestId, item.itemId, 'missing count for visible Round');
      }
      rows.push({
        time: waitingSince.getTime(),
        row: {
          ...rowFields(tip, item),
          checkIds,
          waitingSince: waitingSince.toISOString(),
          waitingReason,
          roundPendingCount,
          ...linkOf(item),
        },
      });
    }
    return { outcome: 'ok', data: slicePage(rows, limit, total, cursors, binding, anchor) };
  }, { humanOnly: true });
}

export function vfWorkspaceQueueEndpoints(deps: LogLifecycleDeps) {
  return [markTypedHandler(vfDefectsEndpoint(deps)), markTypedHandler(vfMyQueueEndpoint(deps))];
}
