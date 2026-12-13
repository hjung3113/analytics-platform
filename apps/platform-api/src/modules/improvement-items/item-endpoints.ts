import { replayVisibility } from '../menu-dispatch/replay-targets.js';
import { getItemReference } from './repositories/item-read.js';
// The improvement item reads (#1328 a, design docs/design/features/improvement-items.md §3) as menu-dispatch
// declarations: the item list, one item and an item's history. Same read right and workspace rule as the other
// direct list menus (`platform:view`, `requiresScope: false`, the workspace is the session actor's, never a param).
// The dispatch outcome set has no `not_found`, so an unknown or other-workspace id answers `ok` with `data: null`.
// The reads write nothing; the item writes are item-actions.ts (#1328 b). The Quest port is a later node.

import type { EndpointResult } from '../menu-dispatch/index.js';
import type { MenuDispatchContribution, MenuEndpointDeclaration } from '../menu-dispatch/types.js';
import { tokenDenial } from '../permissions/check-service.js';
import { maskItem, maskChanges } from './scope-mask.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import type { ImprovementItemsDeps } from './deps.js';
import { IMPROVEMENT_MENU_PERMISSION, IMPROVEMENT_PERMISSION, itemActions } from './item-actions.js';
import type { Page } from '../../lib/list-params/types.js';
import { ASSIGNEE_ME } from './domain/item-filters.js';
import {
  DETAIL_PARAM_KEYS,
  EVENT_PARAM_KEYS,
  LIST_PARAM_KEYS,
  parseDetailParams,
  parseEventParams,
  parseItemListParams,
  type DetailKey,
  type EventQuery,
  type ItemListQuery,
} from './domain/item-params.js';
import { IMPROVEMENT_ITEMS_MENU_ID } from './menu.js';
import { getItemDetail, listItemEvents, listItems, type ItemEventRow } from './repositories/item-read.js';

function spec(id: string, paramKeys: readonly string[]) {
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

function declareRead<Params, Data>(
  deps: ImprovementItemsDeps,
  id: string,
  paramKeys: readonly string[],
  parse: (params: Record<string, unknown>) => { ok: true; value: Params } | { ok: false; message: string },
  run: (actor: Actor, params: Params) => Promise<EndpointResult<Data, 'ok'>>,
) {
  return {
    spec: spec(id, paramKeys),
    authorize: (actor, tx) => holdsPlatformPermission(deps.checkService, actor, 'platform:view', tx ? { tx } : {}),
    validate(params) {
      const parsed = parse(params);
      return parsed.ok ? { ok: true } : parsed;
    },
    async handle({ actor, params }): Promise<EndpointResult<Data, 'ok'> | EndpointResult<null, 'error'>> {
      const parsed = parse(params);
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
    declareRead<ItemListQuery, Page<VisibleItem>>(deps, 'improvement.items', LIST_PARAM_KEYS, parseItemListParams, async (actor, query) => {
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
      return { outcome: 'ok', data: { ...page, rows: page.rows.map(row => maskItem(row, grants)) } };
    }),
    declareRead<DetailKey, VisibleItem | null>(deps, 'improvement.itemDetail', DETAIL_PARAM_KEYS, parseDetailParams, async (actor, key) => {
      const row = await getItemDetail(deps.db, actor.workspace_id, key);
      const grants = await grantsFor(actor);
      return { outcome: 'ok', data: row ? maskItem(row, grants) : null };
    }),
    declareRead<EventQuery, Page<ItemEventRow>>(deps, 'improvement.itemEvents', EVENT_PARAM_KEYS, parseEventParams, async (actor, query) => {
      const page = await listItemEvents(deps.db, actor.workspace_id, query);
      const grants = await grantsFor(actor);
      return { outcome: 'ok', data: { ...page, rows: page.rows.map(row => ({ ...row, changes: maskChanges(row.changes, grants) })) } };
    }),
  ] as const;
}

export function improvementItemsContribution(deps: ImprovementItemsDeps): MenuDispatchContribution {
  return {
    endpoints: itemEndpoints(deps),
    actions: itemActions(deps),
    replayJudges: {
      'improvement.item': async (tx, actor, id) => replayVisibility(!!await getItemReference(tx, actor.workspace_id, id)),
    },
    permissions: [{ permission: IMPROVEMENT_MENU_PERMISSION, capability: IMPROVEMENT_PERMISSION }],
  };
}
