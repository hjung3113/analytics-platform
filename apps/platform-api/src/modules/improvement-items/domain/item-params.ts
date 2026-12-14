// Param judgments of the improvement item reads. Every refusal is a message for the engine's params judgment
// (`error` outcome), never an empty page.

import { IMPROVEMENT_TARGET_KINDS, type ImprovementItemStatus, type ImprovementTargetKind } from '@ap/feature-shared/enums';
import { unsafeText } from '../../../lib/text-safety.js';
import type { CatalogFilterOp, FilterCondition } from '../../../lib/list-params/catalog-filters.js';
import { PAGE_SIZE_MAX, parseListParams } from '../../../lib/list-params/list-params.js';
import type { ListQuery, PageSort } from '../../../lib/list-params/types.js';
import type { WithWireInput } from '../../menu-dispatch/types.js';
import { ITEM_FILTER_SPECS, TEXT_FIELD_MAX } from './item-filters.js';

export const ITEM_SORT_IDS = ['itemNo', 'createdAt', 'updatedAt', 'status'] as const;
export const ITEM_DEFAULT_SORT = { id: 'createdAt', desc: true } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ITEM_NO_MAX = 2_147_483_647;

type Fail = { ok: false; message: string };
const fail = (message: string): Fail => ({ ok: false, message });

export interface ItemListQuery extends Omit<ListQuery, 'conditions'> {
  conditions: {
    status: (Omit<FilterCondition, 'values'> & { values: ImprovementItemStatus[] }) | undefined;
    assignee?: FilterCondition;
    questId?: FilterCondition;
    questLinked?: FilterCondition;
    origin?: FilterCondition;
  };
  target: { kind: ImprovementTargetKind; externalKey: string } | null;
}
export type ItemListParse = { ok: true; value: ItemListQuery } | Fail;

type CatalogFilter =
  | { id: string; op: Extract<CatalogFilterOp, 'in' | 'notIn'>; value: string[] }
  | { id: string; op: Extract<CatalogFilterOp, 'isEmpty' | 'isNotEmpty'> };

type ListWire = {
  q?: string | null;
  page?: number;
  pageSize?: number;
  sorting?: PageSort[];
  filters?: CatalogFilter[];
  targetKind?: ImprovementTargetKind;
  targetKey?: string;
};

/** `targetKind` + `targetKey` are the per-equipment history filter: both or neither. */
export function parseItemListParams(params: Record<string, unknown>): ItemListParse {
  const parsed = parseListParams(params, ITEM_SORT_IDS, ITEM_FILTER_SPECS, ITEM_DEFAULT_SORT);
  if (!parsed.ok) return parsed;
  const { status, ...otherConditions } = parsed.value.conditions;
  // ITEM_FILTER_SPECS validates every status value against IMPROVEMENT_ITEM_STATUSES.
  const conditions: ItemListQuery['conditions'] = { ...otherConditions, status: status as ItemListQuery['conditions']['status'] };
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
}

export const listParams = readParams<ListWire>()({
  keys: ['q', 'page', 'pageSize', 'sorting', 'filters', 'targetKind', 'targetKey'],
  parse: parseItemListParams,
});

export type DetailKey = { itemId: string } | { itemNo: number };
export type DetailParse = { ok: true; value: DetailKey } | Fail;

type DetailWire = { itemId?: string; itemNo?: number | string };

/** Exactly one of `itemId` (uuid) or `itemNo` (positive integer, or `IM-12` / `12` text). */
export function parseDetailParams(params: Record<string, unknown>): DetailParse {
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
}

export const detailParams = readParams<DetailWire>()({
  keys: ['itemId', 'itemNo'],
  parse: parseDetailParams,
});

export interface EventQuery {
  itemId: string;
  page: number;
  pageSize: number;
  order: 'asc' | 'desc';
}
export type EventParse = { ok: true; value: EventQuery } | Fail;

type EventWire = { itemId: string; page?: number; pageSize?: number; order?: 'asc' | 'desc' };

export function parseEventParams(params: Record<string, unknown>): EventParse {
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
}

export const eventParams = readParams<EventWire>()({
  keys: ['itemId', 'page', 'pageSize', 'order'],
  parse: parseEventParams,
});

type ReadParams<Key extends string, Value> = {
  keys: readonly Key[];
  parse: (params: Record<string, unknown>) => { ok: true; value: Value } | Fail;
};

/** Check the key list against the phantom wire type and return the original parser unchanged. */
function readParams<Input>() {
  return <Key extends keyof Input & string, Value>(
    contract: ReadParams<Key, Value> & (Exclude<keyof Input, Key> extends never ? unknown : never),
  ): WithWireInput<ReadParams<Key, Value>, Input> => contract;
}
