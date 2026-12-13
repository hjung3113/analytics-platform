import { replayVisibility } from '../menu-dispatch/replay-targets.js';
import { getItemReference } from './repositories/item-read.js';
// The improvement item reads (#1328 a, design docs/design/features/improvement-items.md §3) as menu-dispatch
// declarations: the item list, one item and an item's history. Same read right and workspace rule as the other
// direct list menus (`platform:view`, `requiresScope: false`, the workspace is the session actor's, never a param).
// The dispatch outcome set has no `not_found`, so an unknown or other-workspace id answers `ok` with `data: null`.
// The reads write nothing; the item writes are item-actions.ts (#1328 b). The Quest port is a later node.

import type { z } from 'zod';
import type { EndpointResult } from '../menu-dispatch/index.js';
import { markTypedHandler, type MenuDispatchContribution, type MenuEndpointDeclaration } from '../menu-dispatch/types.js';
import { tokenDenial } from '../permissions/check-service.js';
import { maskItem, maskChanges } from './scope-mask.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import type { ImprovementItemsDeps } from './deps.js';
import { IMPROVEMENT_MENU_PERMISSION, IMPROVEMENT_PERMISSION, itemActions } from './item-actions.js';
import type { Page } from '../../lib/list-params/types.js';
import { ASSIGNEE_ME } from './domain/item-filters.js';
import { detailParams, eventParams, listParams } from './domain/item-params.js';
import { IMPROVEMENT_ITEMS_MENU_ID } from './menu.js';
import { getItemDetail, listItemEvents, listItems, type ItemEventRow } from './repositories/item-read.js';
import type { ClosedWire, WithWireInput } from './wire-shape.js';

function spec<const Id extends string, Key extends string>(id: Id, paramKeys: readonly Key[]) {
  return {
    id,
    menuId: IMPROVEMENT_ITEMS_MENU_ID,
    paramKeys,
    permission: 'platform:view',
    requiresScope: false,
    context: {},
    mergeTimeDomain: false,
  } as const;
}

type Actor = { actor_id: string; workspace_id: string };
type VisibleItem = ReturnType<typeof maskItem>;

function declareRead<const Id extends string, Key extends string, Input, Params, Data>(
  deps: ImprovementItemsDeps,
  id: Id,
  contract: {
    keys: readonly Key[];
    schema: z.ZodType<Params, z.ZodTypeDef, Input>;
    parse: (params: Record<string, unknown>) => { ok: true; value: Params } | { ok: false; message: string };
  },
  run: (actor: Actor, params: Params) => Promise<EndpointResult<Data, 'ok'>>,
) {
  const declarationSpec = spec(id, contract.keys);
  return {
    spec: declarationSpec as WithWireInput<typeof declarationSpec, Input>,
    authorize: (actor, tx) => holdsPlatformPermission(deps.checkService, actor, 'platform:view', tx ? { tx } : {}),
    validate(params) {
      const parsed = contract.parse(params);
      return parsed.ok ? { ok: true } : parsed;
    },
    async handle({ actor, params }): Promise<EndpointResult<Data, 'ok'> | EndpointResult<null, 'error'>> {
      const parsed = contract.parse(params);
      if (!parsed.ok) return { outcome: 'error', data: null, message: parsed.message };
      return run(actor, parsed.value);
    },
  } satisfies MenuEndpointDeclaration<Data | null>;
}

export function itemEndpoints(deps: ImprovementItemsDeps) {
  const grantsFor = async (actor: { actor_id: string; workspace_id: string }) => {
    // Same owner-grants intersection as Site-scoped dispatch; token credentials cannot bypass scope.read.
    if (tokenDenial('scope.read')) return [];
    try { return await deps.scopeResolver?.resolve(actor) ?? []; }
    catch { return []; } // Resolver failure hides values while keeping the scope-free rows readable.
  };
  return [
    markTypedHandler(declareRead(deps, 'improvement.items', listParams, async (actor, query) => {
      const assignee = query.conditions.assignee;
      // `me` is the signed-in actor: resolved here so the query only ever sees ids.
      const conditions = assignee
        ? {
            ...query.conditions,
            assignee: { ...assignee, values: assignee.values.map((v) => (v === ASSIGNEE_ME ? actor.actor_id : v)) },
          }
        : query.conditions;
      const page = await listItems(deps.db, { ...query, conditions, workspaceId: actor.workspace_id });
      const grants = await grantsFor(actor);
      const data = { ...page, rows: page.rows.map(row => maskItem(row, grants)) };
      return { outcome: 'ok', data: data satisfies ClosedWire<Page<VisibleItem>, typeof data> };
    })),
    markTypedHandler(declareRead(deps, 'improvement.itemDetail', detailParams, async (actor, key) => {
      const row = await getItemDetail(deps.db, actor.workspace_id, key);
      const grants = await grantsFor(actor);
      const data = row ? maskItem(row, grants) : null;
      return { outcome: 'ok', data: data satisfies ClosedWire<VisibleItem | null, typeof data> };
    })),
    markTypedHandler(declareRead(deps, 'improvement.itemEvents', eventParams, async (actor, query) => {
      const page = await listItemEvents(deps.db, actor.workspace_id, query);
      const grants = await grantsFor(actor);
      const data = { ...page, rows: page.rows.map(row => ({ ...row, changes: maskChanges(row.changes, grants) })) };
      return { outcome: 'ok', data: data satisfies ClosedWire<Page<ItemEventRow>, typeof data> };
    })),
  ] as const;
}

export function improvementItemsContribution(deps: ImprovementItemsDeps) {
  return {
    endpoints: itemEndpoints(deps),
    actions: itemActions(deps),
    replayJudges: {
      'improvement.item': async (tx, actor, id) => replayVisibility(!!await getItemReference(tx, actor.workspace_id, id)),
    },
    permissions: [{ permission: IMPROVEMENT_MENU_PERMISSION, capability: IMPROVEMENT_PERMISSION }],
  } satisfies MenuDispatchContribution;
}
