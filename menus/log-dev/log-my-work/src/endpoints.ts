/** logLifecycle.vfMyQueue read mirror for @ap/menu-log-my-work (#3428). */
import { defineEndpoint, menuPermission } from '@ap/contracts';

export const VF_MY_QUEUE_ORDERS = ['oldest', 'newest'] as const;
export type VfMyQueueOrder = (typeof VF_MY_QUEUE_ORDERS)[number];

export type VfReviewKind = 'defect_candidate' | 'review_candidate';
export type VfReviewState = 'decidable' | 'hold' | 'missing';
export type VfWaitingReason = 'undecided' | 'binding_changed';

/** The queue menu's permission: open to every signed-in user (#252); its denial card requests the menu's declared capability (L-03). */
export const MY_QUEUE_PERMISSION = 'platform:view' as const;

/** Extra human-session capability required by the server handler on top of `platform:view` (ADR-0181 decision 7). */
export const VF_ITEM_DECIDE_PERMISSION = menuPermission('lifecycle:item-decide');

/**
 * #3809 e: the item's discussion-issue link state, as `logLifecycle.vfReviewItems` reports it: `visible` carries
 * `validationIssueId`; `hidden` is a link to an issue the viewer cannot see (null id); `none` is no link.
 */
export type VfIssueLink = 'none' | 'visible' | 'hidden';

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
  title?: string;
  itemKind: string;
  reviewKind: VfReviewKind;
  checkIds: string[];
  reviewState: VfReviewState;
  waitingSince: string;
  waitingReason: VfWaitingReason;
  roundPendingCount: number;
  /** The 사람 등록 항목 that carries the item's discussion (#3809 d), or `null` when unlinked or not visible to the viewer. */
  validationIssueId: string | null;
  /** #3809 e: the link state; offer create and link only for `none`. */
  issueLink: VfIssueLink;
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

export const VF_MY_QUEUE_INVALIDATED_BY = ['logLifecycle.vfReviewItems'] as const;

export const vfMyQueue = defineEndpoint<VfMyQueueParams, VfMyQueueResponse>({
  id: 'logLifecycle.vfMyQueue',
  menuId: 'log-my-queue',
  permission: MY_QUEUE_PERMISSION,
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
