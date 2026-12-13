// Param judgments of the improvement item reads. Every refusal is a message for the engine's params judgment
// (`error` outcome), never an empty page.

import { z } from 'zod';

import { IMPROVEMENT_TARGET_KINDS, type ImprovementTargetKind } from '@ap/feature-shared/enums';
import { unsafeText } from '../../../lib/text-safety.js';
import type { CatalogFilterOp, FilterCondition } from '../../../lib/list-params/catalog-filters.js';
import { PAGE_SIZE_MAX, parseListParams } from '../../../lib/list-params/list-params.js';
import type { ListQuery, PageSort } from '../../../lib/list-params/types.js';
import { ITEM_FILTER_SPECS, TEXT_FIELD_MAX } from './item-filters.js';

export const ITEM_SORT_IDS = ['itemNo', 'createdAt', 'updatedAt', 'status'] as const;
export const ITEM_DEFAULT_SORT = { id: 'createdAt', desc: true } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ITEM_NO_MAX = 2_147_483_647;

type Fail = { ok: false; message: string };
const fail = (message: string): Fail => ({ ok: false, message });

export interface ItemListQuery extends ListQuery {
  conditions: ListQuery['conditions'] & {
    status?: Omit<FilterCondition, 'values'> & { values: (typeof ITEM_FILTER_SPECS)['status']['allowed'][number][] };
  };
  target: { kind: ImprovementTargetKind; externalKey: string } | null;
}
export type ItemListParse = { ok: true; value: ItemListQuery } | Fail;

type CatalogFilter =
  | { id: string; op: Extract<CatalogFilterOp, 'in' | 'notIn'>; value: string[] }
  | { id: string; op: Extract<CatalogFilterOp, 'isEmpty' | 'isNotEmpty'> };

/** `targetKind` + `targetKey` are the per-equipment history filter: both or neither. */
export const listParams = readParams(z.object({
  q: wireField<string | null>(),
  page: wireField<number>(),
  pageSize: wireField<number>(),
  sorting: wireField<PageSort[]>(),
  filters: wireField<CatalogFilter[]>(),
  targetKind: wireField<ImprovementTargetKind>(),
  targetKey: wireField<string>(),
}), (params): ItemListParse => {
  const parsed = parseListParams(params, ITEM_SORT_IDS, ITEM_FILTER_SPECS, ITEM_DEFAULT_SORT);
  if (!parsed.ok) return parsed;
  // ITEM_FILTER_SPECS validates every status value against IMPROVEMENT_ITEM_STATUSES.
  const conditions = parsed.value.conditions as ItemListQuery['conditions'];
  const { targetKind, targetKey } = params;
  if (targetKind === undefined && targetKey === undefined) return { ok: true, value: { ...parsed.value, conditions, target: null } };
  if (targetKind === undefined || targetKey === undefined) return fail('targetKind and targetKey come together');
  const kind = IMPROVEMENT_TARGET_KINDS.find((value) => value === targetKind);
  if (kind === undefined) {
    return fail(`targetKind must be one of ${IMPROVEMENT_TARGET_KINDS.join(', ')}`);
  }
  if (
    typeof targetKey !== 'string' ||
    targetKey.trim() === '' ||
    targetKey.length > TEXT_FIELD_MAX ||
    unsafeText(targetKey)
  ) {
    return fail(`targetKey must be non-blank text of at most ${TEXT_FIELD_MAX} characters`);
  }
  return { ok: true, value: { ...parsed.value, conditions, target: { kind, externalKey: targetKey } } };
});

export type DetailKey = { itemId: string } | { itemNo: number };
export type DetailParse = { ok: true; value: DetailKey } | Fail;

/** Exactly one of `itemId` (uuid) or `itemNo` (positive integer, or `IM-12` / `12` text). */
export const detailParams = readParams(z.object({
  itemId: wireField<string>(),
  itemNo: wireField<number | string>(),
}), (params): DetailParse => {
  const { itemId, itemNo } = params;
  if ((itemId === undefined) === (itemNo === undefined)) return fail('give exactly one of itemId or itemNo');
  if (itemId !== undefined) {
    return typeof itemId === 'string' && UUID.test(itemId) ? { ok: true, value: { itemId } } : fail('itemId must be a uuid string');
  }
  let no: number | null = null;
  if (typeof itemNo === 'number') no = Number.isInteger(itemNo) ? itemNo : null;
  else if (typeof itemNo === 'string') {
    const match = /^(?:im-?)?(\d{1,10})$/i.exec(itemNo.trim());
    no = match ? Number(match[1]) : null;
  }
  if (no === null || no < 1 || no > ITEM_NO_MAX) return fail('itemNo must be a positive integer or IM-<n>');
  return { ok: true, value: { itemNo: no } };
});

export interface EventQuery {
  itemId: string;
  page: number;
  pageSize: number;
  order: 'asc' | 'desc';
}
export type EventParse = { ok: true; value: EventQuery } | Fail;

export const eventParams = readParams(z.object({
  itemId: wireField<string>(),
  page: wireField<number>(),
  pageSize: wireField<number>(),
  order: wireField<'asc' | 'desc'>(),
}), (params): EventParse => {
  const { itemId } = params;
  if (typeof itemId !== 'string' || !UUID.test(itemId)) return fail('itemId must be a uuid string');
  const page = params.page === undefined ? 0 : params.page;
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 0 || page > 1_000_000) {
    return fail('page must be a non-negative integer (0-based)');
  }
  const pageSize = params.pageSize === undefined ? 50 : params.pageSize;
  if (typeof pageSize !== 'number' || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > PAGE_SIZE_MAX) {
    return fail(`pageSize must be an integer from 1 to ${PAGE_SIZE_MAX}`);
  }
  const order = params.order === undefined ? 'desc' : params.order;
  if (order !== 'asc' && order !== 'desc') return fail("order must be 'asc' or 'desc'");
  return { ok: true, value: { itemId, page, pageSize, order } };
});

export const { parse: parseItemListParams } = listParams;
export const { parse: parseDetailParams } = detailParams;
export const { parse: parseEventParams } = eventParams;

// The transform judges unknown values in the existing refusal order. This describes the accepted
// wire types without adding an earlier Zod field judgment.
function wireField<Input>() {
  return z.unknown() as z.ZodType<unknown, z.ZodTypeDef, Input | undefined>;
}

/** Keep the dispatch messages and first-failure order while deriving keys and parsed values from one schema. */
function readParams<Shape extends z.ZodRawShape, Value>(
  shape: z.ZodObject<Shape>,
  judge: (parsed: Partial<Record<keyof Shape, unknown>>) => { ok: true; value: Value } | Fail,
) {
  const schema = shape.transform((input, ctx) => {
    const result = judge(input);
    if (result.ok) return result.value;
    ctx.addIssue({ code: 'custom', message: result.message });
    return z.NEVER;
  });
  return {
    schema,
    keys: shape.keyof().options,
    parse(input: Record<string, unknown>): { ok: true; value: z.output<typeof schema> } | Fail {
      const parsed = schema.safeParse(input);
      return parsed.success ? { ok: true, value: parsed.data } : fail(parsed.error.issues[0]?.message ?? parsed.error.message);
    },
  };
}
