// The knowledge item reads of the log knowledge hub (ADR-0109, #1197 a) as menu-dispatch declarations: explore
// models, a model's profile, the item list and one item. Same read right and workspace rule as the catalog reads
// (`platform:view`, `requiresScope: false`, the workspace is the session actor's, never a param). The dispatch
// outcome set has no `not_found`, so an unknown or other-workspace id answers `ok` with `data: null`.

import { KNOWLEDGE_ITEM_ACTIVITY_CATEGORIES, KNOWLEDGE_ITEM_ACTIVITY_KINDS_BY_CATEGORY, KNOWLEDGE_ITEM_ACTIVITY_LIMITS } from '@ap/feature-shared';
import { z } from 'zod';

import { markTypedHandler, type EndpointResult, type MenuEndpointDeclaration, type ParamsJudgment } from '../menu-dispatch/types.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import {
  LOG_KNOWLEDGE_ITEMS_MENU_ID,
  LOG_KNOWLEDGE_MODELS_MENU_ID,
} from './catalog-menu.js';
import { CATALOG_FILTER_SPECS } from './domain/catalog-filters.js';
import { ITEM_FILTER_SPECS } from './domain/item-filters.js';
import { createSealedCursor, SEALED_CURSOR_TTL_MS } from '../../lib/cursor/sealed-cursor.js';
import { pgTimestampText } from '../../lib/pg-timestamp.js';
import { parseListParams } from '../../lib/list-params/list-params.js';
import type { LogKnowledgeDeps } from './deps.js';
import type { Viewer } from './repositories/access-visibility.js';
import { MODEL_SORT_IDS, listExploreModels } from './repositories/catalog-read.js';
import { readItemActivity, type ItemActivityPosition } from './repositories/item-activity-read.js';
import { ITEM_SORT_IDS, getItemDetail, getModelProfile, listItems } from './repositories/item-read.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REVISION_NO_MAX = 1_000_000;
const LIST_PARAM_KEYS = ['q', 'page', 'pageSize', 'sorting', 'filters'] as const;
const ITEM_DEFAULT_SORT = { id: 'updatedAt', desc: true } as const;

function spec<Id extends string>(id: Id, menuId: string, paramKeys: readonly string[]) {
  return {
    id,
    menuId,
    paramKeys,
    permission: 'platform:view',
    requiresScope: false,
    context: {},
    mergeTimeDomain: false,
  } as const;
}

export type Judge = (params: Record<string, unknown>) => { ok: true } | { ok: false; message: string };

export function declareRead<Id extends string, Result extends EndpointResult>(
  deps: LogKnowledgeDeps,
  id: Id,
  menuId: string,
  paramKeys: readonly string[],
  judge: Judge,
  run: (viewer: Viewer, params: Record<string, unknown>) => Promise<Result>,
) {
  return {
    spec: spec(id, menuId, paramKeys),
    authorize: (actor, tx) => holdsPlatformPermission(deps.checkService, actor, 'platform:view', tx ? { tx } : {}),
    validate(params): ParamsJudgment {
      const judged = judge(params);
      return judged.ok ? { ok: true } : judged;
    },
    async handle(args) {
      const judged = judge(args.params);
      if (!judged.ok) return { outcome: 'error', data: null, message: judged.message };
      return run({ workspaceId: args.actor.workspace_id, actorId: args.actor.actor_id }, args.params);
    },
  } satisfies MenuEndpointDeclaration;
}

const exploreJudge: Judge = (params) =>
  parseListParams(params, MODEL_SORT_IDS, CATALOG_FILTER_SPECS.models);
const itemsJudge: Judge = (params) =>
  parseListParams(params, ITEM_SORT_IDS, ITEM_FILTER_SPECS, ITEM_DEFAULT_SORT);

const uuidParam = (params: Record<string, unknown>, key: string): string | null => {
  const value = params[key];
  return typeof value === 'string' && UUID.test(value) ? value : null;
};

const modelProfileJudge: Judge = (params) =>
  uuidParam(params, 'modelId') === null ? { ok: false, message: 'modelId must be a uuid string' } : { ok: true };

/** `revisionNo` is optional (absent = the latest); an explicit null or a non-positive integer is a refusal. */
function revisionNoOf(params: Record<string, unknown>): number | null | 'invalid' {
  if (params.revisionNo === undefined) return null;
  const n = params.revisionNo;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= REVISION_NO_MAX ? n : 'invalid';
}
const itemDetailJudge: Judge = (params) => {
  if (uuidParam(params, 'itemId') === null) return { ok: false, message: 'itemId must be a uuid string' };
  if (revisionNoOf(params) === 'invalid') return { ok: false, message: 'revisionNo must be a positive integer' };
  return { ok: true };
};

export const ITEM_ACTIVITY_ID = 'logKnowledge.itemActivity';

const ACTIVITY_PARAM_KEYS = ['itemId', 'categories', 'cursor', 'limit'] as const;
const activityParams = z.object({
  itemId: z.string().regex(UUID).transform((id) => id.toLowerCase()),
  categories: z.array(z.enum(KNOWLEDGE_ITEM_ACTIVITY_CATEGORIES)).min(1)
    .refine((categories) => new Set(categories).size === categories.length)
    .transform((categories) => categories.sort()).optional(),
  cursor: z.string().min(1).max(KNOWLEDGE_ITEM_ACTIVITY_LIMITS.cursorMax).optional(),
  limit: z.number().int().min(1).max(KNOWLEDGE_ITEM_ACTIVITY_LIMITS.pageMax).default(KNOWLEDGE_ITEM_ACTIVITY_LIMITS.pageDefault),
}).strict();

const ACTIVITY_KINDS: readonly unknown[] = Object.values(KNOWLEDGE_ITEM_ACTIVITY_KINDS_BY_CATEGORY).flat();
const activityCursorSchema = z.object({
  after: z.object({
    at: pgTimestampText,
    kind: z.custom<ItemActivityPosition['kind']>((kind) => ACTIVITY_KINDS.includes(kind)),
    id: z.string().min(1),
    snapshot: pgTimestampText,
  }).strict(),
  expires: z.number(),
}).strict();

export function itemActivityEndpoint(deps: LogKnowledgeDeps): MenuEndpointDeclaration {
  // Authentication proves the payload was encoded by this instance for this exact query; the schema checks its shape.
  const cursors = createSealedCursor(activityCursorSchema);

  const invalidParams = { ok: false, message: 'invalid Item activity params' } as const;
  const judge: Judge = (params) => activityParams.safeParse(params).success ? { ok: true } : invalidParams;
  return declareRead(deps, ITEM_ACTIVITY_ID, LOG_KNOWLEDGE_ITEMS_MENU_ID, ACTIVITY_PARAM_KEYS, judge, async (viewer, params) => {
    const { itemId, categories, cursor, limit } = activityParams.parse(params);
    const binding = Buffer.from(JSON.stringify([viewer.workspaceId, viewer.actorId, itemId, limit, categories ?? null]));
    const prior = cursor ? cursors.decode(binding, cursor) : null;
    if (cursor && !prior) return { outcome: 'error', data: null, message: 'cursor_invalid' };
    const result = await readItemActivity(deps.db, viewer, { itemId, categories, limit, before: prior?.after ?? null });
    if (!result) return { outcome: 'ok', data: null };
    const { page, olderAfter } = result;
    const expires = prior?.expires ?? Date.now() + SEALED_CURSOR_TTL_MS;
    return {
      outcome: 'ok',
      data: olderAfter ? { ...page, olderCursor: cursors.encode(binding, { after: olderAfter, expires }) } : page,
    };
  });
}

export function itemEndpoints(deps: LogKnowledgeDeps) {
  return [
    markTypedHandler(declareRead(deps, 'logKnowledge.exploreModels', LOG_KNOWLEDGE_MODELS_MENU_ID, LIST_PARAM_KEYS, exploreJudge, async (viewer, params) => {
      const { workspaceId } = viewer;
      const parsed = parseListParams(params, MODEL_SORT_IDS, CATALOG_FILTER_SPECS.models);
      if (!parsed.ok) return { outcome: 'error', data: null, message: parsed.message };
      const page = await deps.db.transaction(tx => listExploreModels(tx, { ...parsed.value, workspaceId }, viewer),
        { isolationLevel: 'repeatable read', accessMode: 'read only' });
      return { outcome: 'ok', data: page };
    })),
    markTypedHandler(declareRead(deps, 'logKnowledge.modelProfile', LOG_KNOWLEDGE_MODELS_MENU_ID, ['modelId'], modelProfileJudge, async (viewer, params) => {
      const modelId = uuidParam(params, 'modelId') as string;
      const profile = await deps.db.transaction(tx => getModelProfile(tx, viewer, viewer.workspaceId, modelId),
        { isolationLevel: 'repeatable read', accessMode: 'read only' });
      return { outcome: 'ok', data: profile };
    })),
    markTypedHandler(declareRead(deps, 'logKnowledge.items', LOG_KNOWLEDGE_ITEMS_MENU_ID, LIST_PARAM_KEYS, itemsJudge, async (viewer, params) => {
      const { workspaceId } = viewer;
      const parsed = parseListParams(params, ITEM_SORT_IDS, ITEM_FILTER_SPECS, ITEM_DEFAULT_SORT);
      if (!parsed.ok) return { outcome: 'error', data: null, message: parsed.message };
      const page = await listItems(deps.db, { ...parsed.value, workspaceId }, viewer);
      return { outcome: 'ok', data: page };
    })),
    markTypedHandler(declareRead(deps, 'logKnowledge.itemDetail', LOG_KNOWLEDGE_ITEMS_MENU_ID, ['itemId', 'revisionNo'], itemDetailJudge, async (viewer, params) => {
      const revisionNo = revisionNoOf(params);
      const detail = await getItemDetail(
        deps.db,
        viewer,
        viewer.workspaceId,
        uuidParam(params, 'itemId') as string,
        revisionNo === 'invalid' ? null : revisionNo,
      );
      return { outcome: 'ok', data: detail };
    })),
  ];
}
