// The improvement item write actions (#1328 b, design docs/design/features/improvement-items.md §1/§3, ADR-0106
// amendment 2): create, update, set status, reopen, assign, link Quest. Right: `improvement.manage` (workspace-scoped;
// Admin passes through the module bypass, a User role is refused by the supported-scope policy). Rules: the workspace
// is the actor's; every write is one transaction holding the row change, the `item_event` rows and the audit row;
// every change bumps `row_version`; a save that changes nothing answers `ok` with the current version and writes no
// event. No improvement status is sealed (each has a legal exit), so `currentVersion` is the plain row version and
// every status-dependent refusal is a `MenuActionInvalidError` thrown from `handle` after the lock.
// Notification (node e1): `improvement.assigned_to_me` to a new assignee, in the same transaction. Not here: the home
// count card (e2), the Quest port (node c), bulk edit (node f).

import { randomUUID } from 'node:crypto';

import type {
  ImprovementItemEventType,
  ImprovementItemStatus,
} from '@ap/feature-shared/enums';

import type { ActionHandlerResult } from '../menu-dispatch/index.js';
import { replayField, replayTargetsOf } from '../menu-dispatch/replay-targets.js';
import { createAuditService } from '../core/audit/audit-service.js';
import type { Tx } from '../../db/tx.js';
import {
  type FieldError,
  type MenuActionDeclaration,
  markTypedHandler,
  MenuActionInvalidError,
} from '../menu-dispatch/types.js';
import type { NotificationNotifier } from '../notifications/index.js';
import { type CheckService, applyAdminModuleBypass } from '../permissions/check-service.js';
import type { PlatformActor } from '../platform-port/permissions.js';
import {
  ITEM_INPUT_KEYS,
  type ItemInput,
  type ItemOp,
  type ItemWireInput,
  type OriginInput,
  type TargetInput,
  parseItemInput,
  validateItemInput,
} from './domain/item-input.js';
import {
  assigneeNotificationRecipient,
  hasQuestLinkChanged,
  judgeAssigneeChange,
  originOrTargetErrors,
  reopenStatus,
  statusRequirementsErrors,
  statusTransitionErrors,
  updatedItemErrors,
} from './domain/item-state.js';
import { IMPROVEMENT_ITEMS_MENU_ID } from './menu.js';
import { allocateImprovementItemNo } from './repositories/item-number.js';
import {
  type ItemPatch,
  type ItemWriteRow,
  type TargetSnapshot,
  actorInWorkspace,
  insertEvent,
  insertItem,
  insertTargets,
  lockItem,
  mapViolations,
  patchItem,
  replaceTargets,
  settleOriginOrTarget,
  targetsOfItem,
} from './repositories/item-write.js';
import type { ClosedWire, WithWireInput } from './wire-shape.js';

export const IMPROVEMENT_PERMISSION = 'improvement.manage';
/** The menu permission the six actions declare: bootstrap lists it exactly for the users `IMPROVEMENT_PERMISSION` lets write (`platform-port/permissions.ts`). */
export const IMPROVEMENT_MENU_PERMISSION = 'improvement:manage';

/** The three reads of the same menu (node a) that show what a write changes. */
const INVALIDATES = ['improvement.items', 'improvement.itemDetail', 'improvement.itemEvents'] as const;

export interface ItemActionDeps {
  checkService: CheckService;
  notify: NotificationNotifier;
}

const invalid = (...errors: FieldError[]) => new MenuActionInvalidError(errors);

const sameTargets = (a: readonly TargetSnapshot[], b: readonly TargetSnapshot[]): boolean => {
  const key = (x: TargetSnapshot) => JSON.stringify([x.kind, x.externalKey, x.displayName]);
  const left = a.map(key).sort();
  const right = b.map(key).sort();
  return left.length === right.length && left.every((k, n) => k === right[n]);
};
const sortedTargets = (targets: readonly TargetInput[]): TargetSnapshot[] =>
  targets.map((x) => ({ kind: x.kind, externalKey: x.externalKey, displayName: x.displayName }));

const originOf = (row: ItemWriteRow): OriginInput | null =>
  row.originMenuId === null ? null : { menuId: row.originMenuId, context: (row.originContext ?? {}) as Record<string, unknown> };
/** Structural JSON equality, used to answer whether an update really changed the origin (the no-op contract):
 * object key order is not meaningful (the stored `origin_context` is JSONB, which reorders keys), array order is
 * data and is preserved. Primitives compare by value. */
const jsonEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bArray = b as unknown[];
    return a.length === bArray.length && a.every((child, i) => jsonEqual(child, bArray[i]));
  }
  const aKeys = Object.keys(a as Record<string, unknown>).sort();
  const bKeys = Object.keys(b as Record<string, unknown>).sort();
  const bRecord = b as Record<string, unknown>;
  return (
    aKeys.length === bKeys.length &&
    aKeys.every((key, i) => {
      const bKey = bKeys[i];
      return bKey !== undefined && key === bKey && jsonEqual((a as Record<string, unknown>)[key], bRecord[bKey]);
    })
  );
};

type ItemVersionData = { version: string };
type ItemCreatedData = ItemVersionData & { itemId: string; itemNo: number };
const VERSIONED_ITEM_KEY = 'itemId' satisfies keyof ItemInput<Exclude<ItemOp, 'itemCreate'>>;

export function itemActions(deps: ItemActionDeps) {
  const audit = createAuditService();

  const authorize = async (actor: PlatformActor, tx: Tx) =>
    applyAdminModuleBypass(
      actor.role_level,
      IMPROVEMENT_PERMISSION,
      await deps.checkService.checkCapability(actor, IMPROVEMENT_PERMISSION, { workspace_id: actor.workspace_id }, { tx }),
    ).allow;

  const record = (
    tx: Tx,
    actor: PlatformActor,
    type: ImprovementItemEventType,
    item: { id: string; itemNo: number },
    detail: Record<string, unknown>,
  ) =>
    audit.record(tx, {
      workspace_id: actor.workspace_id,
      actor_id: actor.actor_id,
      event_type: `improvement.item.${type}`,
      subject_type: 'improvement_item',
      subject_id: item.id,
      summary: `IM-${item.itemNo} ${type}`,
      detail: { itemNo: item.itemNo, ...detail },
    });

  /** `improvement.assigned_to_me` to the new assignee, in the write transaction. None for self-assignment; the
   * dispatcher drops a recipient outside the workspace. Ids and the item number only: no problem/action text. */
  const notifyAssigned = async (tx: Tx, actor: PlatformActor, item: { id: string; itemNo: number; status: ImprovementItemStatus }, assigneeId: string | null) => {
    const recipient = assigneeNotificationRecipient(actor.actor_id, assigneeId);
    if (recipient === null) return;
    await deps.notify(tx, 'improvement.assigned_to_me', {
      workspace_id: actor.workspace_id,
      actor_ids: [recipient],
      subject_id: item.id,
      correlation_id: randomUUID(),
      detail: { item_id: item.id, item_no: item.itemNo, actor_id: actor.actor_id, status: item.status },
      params: { item_no: item.itemNo },
    });
  };

  /** The parsed, normalised input; `validate` ran before the handler, so a failure here is a bug. */
  function parsed<Op extends ItemOp>(op: Op, input: Record<string, unknown>): ItemInput<Op> {
    const result = parseItemInput(op, input);
    if (!result.ok) throw new Error(`action ${op}: validate passed but parse failed`);
    return result.value;
  }

  /** Locks the item row; its row version is the concurrency token. `null` = missing or another workspace's. */
  const currentVersion = async (tx: Tx, actor: PlatformActor, input: Record<string, unknown>) => {
    const row = await lockItem(tx, actor.workspace_id, input[VERSIONED_ITEM_KEY] as ItemInput<'itemUpdate'>[typeof VERSIONED_ITEM_KEY]);
    return row ? String(row.rowVersion) : null;
  };

  async function lockExisting(tx: Tx, actor: PlatformActor, itemId: string, action: string): Promise<ItemWriteRow> {
    const row = await lockItem(tx, actor.workspace_id, itemId);
    if (!row) throw new Error(`action ${action}: currentVersion judged not_found first`);
    return row;
  }

  function actionContract<Op extends ItemOp>(op: Op, concurrency: 'none' | 'version') {
    const spec = {
      id: `improvement.${op}` as const,
      menuId: IMPROVEMENT_ITEMS_MENU_ID,
      inputKeys: ITEM_INPUT_KEYS[op],
      permission: IMPROVEMENT_MENU_PERMISSION,
      requiresScope: false,
      concurrency,
      invalidates: INVALIDATES,
    };
    return {
      spec: spec as WithWireInput<typeof spec, ItemWireInput<Op>>,
      validate: (input: Record<string, unknown>) => validateItemInput(op, input),
      parse: (input: Record<string, unknown>) => parsed(op, input),
    };
  }

  const done = (version: number): ActionHandlerResult<ItemVersionData> => {
    const data = { version: String(version) };
    return { data: data satisfies ClosedWire<ItemVersionData, typeof data>, version: String(version) };
  };

  // ---- create -------------------------------------------------------------------------------------------------
  const { parse: parseCreate, ...itemCreateContract } = actionContract('itemCreate', 'none');
  const itemCreate = markTypedHandler({
    ...itemCreateContract,
    receiptPaths: { targets: ['itemId'], fixed: ['version'] },
    replayTargets: (_input, receipt) => replayTargetsOf(['improvement.item', replayField(receipt, 'itemId')]),
    authorize,
    validate(input) {
      const errors = itemCreateContract.validate(input);
      if (errors.length > 0) return errors;
      // Q2 (design §1): an item names where it came from or what it concerns. DB-free, so judged before the lock.
      return originOrTargetErrors(parseCreate(input));
    },
    async handle(tx, actor, input): Promise<ActionHandlerResult<ItemCreatedData>> {
      const ws = actor.workspace_id;
      const value = parseCreate(input);
      // The number is allocated first; a refusal below rolls the whole transaction (counter included) back.
      const itemNo = await allocateImprovementItemNo(tx, ws);
      const assigneeId = value.assigneeId ?? null;
      const inWorkspace = assigneeId !== null && await actorInWorkspace(tx, ws, assigneeId);
      const assignment = judgeAssigneeChange(null, assigneeId, { inWorkspace });
      if (assignment.kind === 'invalid') throw invalid(assignment.error);
      const targets = sortedTargets(value.targets ?? []);
      const item = await mapViolations(
        async () => {
          const row = await insertItem(tx, {
            workspaceId: ws,
            actorId: actor.actor_id,
            itemNo,
            problem: value.problem,
            action: value.action ?? null,
            actionDate: value.actionDate ?? null,
            assigneeId,
            questId: value.questId ?? null,
            questTitle: value.questTitle ?? null,
            origin: value.origin ?? null,
          });
          await insertTargets(tx, ws, row.id, targets);
          await settleOriginOrTarget(tx);
          return row;
        },
        (error) => invalid(error),
      );
      await insertEvent(tx, {
        workspaceId: ws,
        itemId: item.id,
        actorId: actor.actor_id,
        eventType: 'created',
        changes: {
          before: {},
          after: {
            problem: item.problem,
            action: item.action,
            actionDate: item.actionDate,
            assigneeId: item.assigneeId,
            questId: item.questId,
            origin: originOf(item),
            targets,
          },
        },
      });
      await record(tx, actor, 'created', item, {
        hasOrigin: item.originMenuId !== null,
        targetCount: targets.length,
        assigned: item.assigneeId !== null,
        questLinked: item.questId !== null,
      });
      await notifyAssigned(tx, actor, item, item.assigneeId);
      const data = { itemId: item.id, itemNo: item.itemNo, version: String(item.rowVersion) };
      return { data: data satisfies ClosedWire<ItemCreatedData, typeof data>, version: null };
    },
  } satisfies MenuActionDeclaration<ItemCreatedData>);

  // ---- update -------------------------------------------------------------------------------------------------
  const { parse: parseUpdate, ...itemUpdateContract } = actionContract('itemUpdate', 'version');
  const itemUpdate = markTypedHandler({
    ...itemUpdateContract,
    receiptPaths: { fixed: ['version'] },
    replayTargets: (input) => replayTargetsOf(['improvement.item', input[VERSIONED_ITEM_KEY]]),
    authorize,
    currentVersion,
    async handle(tx, actor, input): Promise<ActionHandlerResult<ItemVersionData>> {
      const ws = actor.workspace_id;
      const value = parseUpdate(input);
      const row = await lockExisting(tx, actor, value.itemId, 'itemUpdate');
      const currentTargets = await targetsOfItem(tx, ws, row.id);

      const next = {
        problem: value.problem ?? row.problem,
        action: value.action === undefined ? row.action : value.action,
        actionDate: value.actionDate === undefined ? row.actionDate : value.actionDate,
        origin: value.origin === undefined ? originOf(row) : value.origin,
        targets: value.targets === undefined ? currentTargets : sortedTargets(value.targets).sort((a, b) => (a.kind + a.externalKey < b.kind + b.externalKey ? -1 : 1)),
      };
      // Cumulative rules and Q2, reported as field errors before any SQL CHECK can fire.
      const errors = updatedItemErrors(row.status, next);
      if (errors.length > 0) throw new MenuActionInvalidError(errors);

      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      const patch: ItemPatch = {};
      if (next.problem !== row.problem) {
        patch.problem = next.problem;
        before.problem = row.problem;
        after.problem = next.problem;
      }
      if (next.action !== row.action) {
        patch.action = next.action;
        before.action = row.action;
        after.action = next.action;
      }
      if (next.actionDate !== row.actionDate) {
        patch.actionDate = next.actionDate;
        before.actionDate = row.actionDate;
        after.actionDate = next.actionDate;
      }
      if (!jsonEqual(next.origin, originOf(row))) {
        patch.originMenuId = next.origin?.menuId ?? null;
        patch.originContext = next.origin?.context ?? null;
        before.origin = originOf(row);
        after.origin = next.origin;
      }
      const targetsChanged = !sameTargets(next.targets, currentTargets);
      if (targetsChanged) {
        before.targets = currentTargets;
        after.targets = next.targets;
      }
      const changed = Object.keys(after);
      // Nothing changed: ok with the current version, no event, no bump.
      if (changed.length === 0) return done(row.rowVersion);

      const version = await mapViolations(
        async () => {
          const v = await patchItem(tx, ws, row.id, actor.actor_id, patch);
          if (targetsChanged) await replaceTargets(tx, ws, row.id, next.targets);
          await settleOriginOrTarget(tx);
          return v;
        },
        (error) => invalid(error),
      );
      await insertEvent(tx, { workspaceId: ws, itemId: row.id, actorId: actor.actor_id, eventType: 'updated', changes: { before, after } });
      await record(tx, actor, 'updated', row, { changed, targetCount: next.targets.length });
      return done(version);
    },
  } satisfies MenuActionDeclaration<ItemVersionData>);

  // ---- set status ---------------------------------------------------------------------------------------------
  const { parse: parseSetStatus, ...itemSetStatusContract } = actionContract('itemSetStatus', 'version');
  const itemSetStatus = markTypedHandler({
    ...itemSetStatusContract,
    receiptPaths: { fixed: ['version'] },
    replayTargets: (input) => replayTargetsOf(['improvement.item', input[VERSIONED_ITEM_KEY]]),
    authorize,
    currentVersion,
    async handle(tx, actor, input): Promise<ActionHandlerResult<ItemVersionData>> {
      const ws = actor.workspace_id;
      const value = parseSetStatus(input);
      const row = await lockExisting(tx, actor, value.itemId, 'itemSetStatus');
      const from = row.status;
      const to = value.status;
      // The reopen pairs (`done → in_progress` …) and a repeat of the current status are illegal here, the same
      // answer whatever version the caller holds: a conflict replay lands on `invalid`, never on `conflict` again.
      const transitionErrors = statusTransitionErrors(from, value);
      if (transitionErrors.length > 0) throw new MenuActionInvalidError(transitionErrors);

      const action = value.action === undefined ? row.action : value.action;
      const actionDate = value.actionDate === undefined ? row.actionDate : value.actionDate;
      const effect = to === 'verified' ? (value.effect ?? null) : null;
      const dropReason = to === 'dropped' ? (value.reason ?? null) : row.dropReason;
      const errors = statusRequirementsErrors(to, { action, actionDate, freshEffect: effect, dropReason });
      if (errors.length > 0) throw new MenuActionInvalidError(errors);

      const patch: ItemPatch = { status: to };
      const before: Record<string, unknown> = { status: from };
      const after: Record<string, unknown> = { status: to };
      if (action !== row.action) {
        patch.action = action;
        before.action = row.action;
        after.action = action;
      }
      if (actionDate !== row.actionDate) {
        patch.actionDate = actionDate;
        before.actionDate = row.actionDate;
        after.actionDate = actionDate;
      }
      if (effect) {
        patch.effectResult = effect.result;
        patch.effectNote = effect.note;
        patch.effectCompareLink = effect.compareLink;
        before.effect = { result: row.effectResult, note: row.effectNote, compareLink: row.effectCompareLink };
        after.effect = { result: effect.result, note: effect.note, compareLink: effect.compareLink };
      }
      if (to === 'dropped') patch.dropReason = dropReason;

      const version = await mapViolations(
        () => patchItem(tx, ws, row.id, actor.actor_id, patch),
        (error) => invalid(error),
      );
      await insertEvent(tx, {
        workspaceId: ws,
        itemId: row.id,
        actorId: actor.actor_id,
        eventType: 'status_changed',
        changes: { before, after },
        reason: to === 'dropped' ? dropReason : null,
      });
      await record(tx, actor, 'status_changed', row, { from, to });
      return done(version);
    },
  } satisfies MenuActionDeclaration<ItemVersionData>);

  // ---- reopen -------------------------------------------------------------------------------------------------
  const { parse: parseReopen, ...itemReopenContract } = actionContract('itemReopen', 'version');
  const itemReopen = markTypedHandler({
    ...itemReopenContract,
    receiptPaths: { fixed: ['version'] },
    replayTargets: (input) => replayTargetsOf(['improvement.item', input[VERSIONED_ITEM_KEY]]),
    authorize,
    currentVersion,
    async handle(tx, actor, input): Promise<ActionHandlerResult<ItemVersionData>> {
      const ws = actor.workspace_id;
      const value = parseReopen(input);
      const row = await lockExisting(tx, actor, value.itemId, 'itemReopen');
      const from = row.status;
      const to = reopenStatus(from);
      if (to === undefined) throw invalid({ path: ['status'], code: 'illegal_transition' });
      // `effect_*` and `drop_reason` stay as they are: the history lives in `item_event`.
      const version = await mapViolations(
        () => patchItem(tx, ws, row.id, actor.actor_id, { status: to }),
        (error) => invalid(error),
      );
      await insertEvent(tx, {
        workspaceId: ws,
        itemId: row.id,
        actorId: actor.actor_id,
        eventType: 'reopened',
        changes: { before: { status: from }, after: { status: to } },
        reason: value.reason,
      });
      await record(tx, actor, 'reopened', row, { from, to });
      return done(version);
    },
  } satisfies MenuActionDeclaration<ItemVersionData>);

  // ---- assign -------------------------------------------------------------------------------------------------
  const { parse: parseAssign, ...itemAssignContract } = actionContract('itemAssign', 'version');
  const itemAssign = markTypedHandler({
    ...itemAssignContract,
    receiptPaths: { fixed: ['version'] },
    replayTargets: (input) => replayTargetsOf(['improvement.item', input[VERSIONED_ITEM_KEY]]),
    authorize,
    currentVersion,
    async handle(tx, actor, input): Promise<ActionHandlerResult<ItemVersionData>> {
      const ws = actor.workspace_id;
      const value = parseAssign(input);
      const row = await lockExisting(tx, actor, value.itemId, 'itemAssign');
      const inWorkspace = value.assigneeId !== null && await actorInWorkspace(tx, ws, value.assigneeId);
      const assignment = judgeAssigneeChange(row.assigneeId, value.assigneeId, { inWorkspace });
      if (assignment.kind === 'invalid') throw invalid(assignment.error);
      if (assignment.kind === 'unchanged') return done(row.rowVersion);
      const version = await patchItem(tx, ws, row.id, actor.actor_id, { assigneeId: value.assigneeId });
      await insertEvent(tx, {
        workspaceId: ws,
        itemId: row.id,
        actorId: actor.actor_id,
        eventType: 'assigned',
        changes: { before: { assigneeId: row.assigneeId }, after: { assigneeId: value.assigneeId } },
      });
      await record(tx, actor, 'assigned', row, { assigneeId: value.assigneeId, previousAssigneeId: row.assigneeId });
      await notifyAssigned(tx, actor, row, value.assigneeId);
      return done(version);
    },
  } satisfies MenuActionDeclaration<ItemVersionData>);

  // ---- link Quest ---------------------------------------------------------------------------------------------
  const { parse: parseLinkQuest, ...itemLinkQuestContract } = actionContract('itemLinkQuest', 'version');
  const itemLinkQuest = markTypedHandler({
    ...itemLinkQuestContract,
    receiptPaths: { fixed: ['version'] },
    replayTargets: (input) => replayTargetsOf(['improvement.item', input[VERSIONED_ITEM_KEY]]),
    authorize,
    currentVersion,
    async handle(tx, actor, input): Promise<ActionHandlerResult<ItemVersionData>> {
      const ws = actor.workspace_id;
      const value = parseLinkQuest(input);
      const row = await lockExisting(tx, actor, value.itemId, 'itemLinkQuest');
      if (!hasQuestLinkChanged(row, value)) return done(row.rowVersion);
      const version = await mapViolations(
        () => patchItem(tx, ws, row.id, actor.actor_id, { questId: value.questId, questTitleSnapshot: value.questTitle }),
        (error) => invalid(error),
      );
      await insertEvent(tx, {
        workspaceId: ws,
        itemId: row.id,
        actorId: actor.actor_id,
        eventType: 'quest_linked',
        changes: {
          before: { questId: row.questId, questTitle: row.questTitleSnapshot },
          after: { questId: value.questId, questTitle: value.questTitle },
        },
      });
      await record(tx, actor, 'quest_linked', row, { questId: value.questId, previousQuestId: row.questId });
      return done(version);
    },
  } satisfies MenuActionDeclaration<ItemVersionData>);

  return [itemCreate, itemUpdate, itemSetStatus, itemReopen, itemAssign, itemLinkQuest] as const;
}
