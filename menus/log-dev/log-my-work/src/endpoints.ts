/** logLifecycle.vfMyQueue read mirror for @ap/menu-log-my-work (#3428). */
import { defineEndpoint, menuPermission } from '@ap/contracts';

export const VF_MY_QUEUE_ORDERS = ['oldest', 'newest'] as const;
export type VfMyQueueOrder = (typeof VF_MY_QUEUE_ORDERS)[number];

export type VfReviewKind = 'defect_candidate' | 'review_candidate';
export type VfReviewState = 'decidable' | 'hold' | 'missing';
export type VfWaitingReason = 'undecided' | 'binding_changed';

/** Extra human-session capability required by the server handler on top of `platform:view` (ADR-0181 decision 7). */
export const VF_ITEM_DECIDE_PERMISSION = menuPermission('lifecycle:item-decide');

export type VfMyQueueRow = {
  requestId: string;
  projectId: string;
  roundId: string;
  attemptId: string;
  modelId: string;
  modelCode: string;
  softwareId: string | null;
  softwareLabel: string | null;
  roundSeq: number;
  itemId: string;
  itemKind: string;
  reviewKind: VfReviewKind;
  reviewState: VfReviewState;
  waitingSince: string;
  waitingReason: VfWaitingReason;
  roundPendingCount: number;
  /** The 사람 등록 항목 that carries the item's discussion (#3809 d), or `null` when unlinked or not visible to the viewer. */
  validationIssueId: string | null;
};

export type VfMyQueueParams = {
  order?: VfMyQueueOrder;
  limit?: number;
  cursor?: string;
};

export type VfMyQueueResponse = {
  rows: VfMyQueueRow[];
  total: number;
  nextCursor: string | null;
};

export const vfMyQueue = defineEndpoint<VfMyQueueParams, VfMyQueueResponse>({
  id: 'logLifecycle.vfMyQueue',
  menuId: 'log-my-queue',
  permission: 'platform:view',
  requiresScope: false,
  context: {},
  kinds: [],
  mergeTimeDomain: false,
  paramKeys: {
    limit: true,
    cursor: true,
    order: true,
  },
});
