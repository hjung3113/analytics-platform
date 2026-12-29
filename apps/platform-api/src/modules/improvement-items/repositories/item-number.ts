// Display number of an improvement item (`IM-<n>`); the counter rules are in Log Knowledge's `item-counter.ts`.

import { improvementItemCounters } from '../../../db/schema/improvement.js';
import type { Tx } from '../../../db/tx.js';
import { nextItemNo } from '../../log-knowledge/index.js';

export async function allocateImprovementItemNo(tx: Tx, workspaceId: string): Promise<number> {
  const itemNo = await nextItemNo(tx, improvementItemCounters, workspaceId);
  if (itemNo === undefined) throw new Error('improvement item number allocation returned no row');
  return itemNo;
}
