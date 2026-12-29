// Display number of a knowledge item (`KI-<n>`); the counter rules are in `item-counter.ts`.

import { itemCounters } from '../../../db/schema/knowledge.js';
import type { Tx } from '../../../db/tx.js';
import { nextItemNo } from './item-counter.js';

export async function allocateItemNo(tx: Tx, workspaceId: string): Promise<number> {
  const itemNo = await nextItemNo(tx, itemCounters, workspaceId);
  if (itemNo === undefined) throw new Error('item number allocation returned no row');
  return itemNo;
}
