import type { Tx } from '../db/tx.js';
import type { ListQuery } from '../lib/list-params/types.js';
import type { listItems } from '../modules/improvement-items/repositories/item-read.js';
import type { listDatasets } from '../modules/log-datasets/repositories/dataset-read.js';
import type { listRules } from '../modules/log-rules/repositories/catalog-read.js';

// Compiled by the API typecheck. These calls are never executed.
export function checkClosedListFilters(
  items: typeof listItems,
  datasets: typeof listDatasets,
  rules: typeof listRules,
  tx: Tx,
  base: Omit<ListQuery, 'conditions'>,
  arbitraryValues: string[],
) {
  const filter = { op: 'in' as const, values: arbitraryValues };
  const byStatus: ListQuery = { ...base, conditions: { status: filter } };
  const bySupport: ListQuery = { ...base, conditions: { support: filter } };

  // @ts-expect-error item status requires the closed item status union
  void items(tx, { ...base, target: null, conditions: { status: filter } });
  // @ts-expect-error a generic query cannot supply a typed item status
  void items(tx, { ...byStatus, target: null });

  // @ts-expect-error dataset status requires the closed dataset status union
  void datasets(tx, { ...base, conditions: { status: filter } }, 'actor');
  // @ts-expect-error a generic query cannot supply a typed dataset status
  void datasets(tx, byStatus, 'actor');

  // @ts-expect-error rule support requires the closed rule support union
  void rules(tx, { ...base, targetQ: null, conditions: { support: filter } });
  // @ts-expect-error a generic query cannot supply typed rule support
  void rules(tx, { ...bySupport, targetQ: null });
}
