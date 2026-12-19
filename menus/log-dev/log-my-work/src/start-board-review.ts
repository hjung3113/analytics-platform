import { VF_MY_QUEUE_INVALIDATED_BY, vfMyQueue, type VfWaitingReason } from './endpoints';
import { MY_QUEUE_LABELS as messages, REVIEW_KIND_KEY, WAITING_REASON_KEY } from './manifestLabels';
import { reviewRowLabels } from './review-row-labels';

export const startBoardReviewSource = {
  endpoint: vfMyQueue,
  alsoInvalidatedBy: VF_MY_QUEUE_INVALIDATED_BY,
  itemLabels: reviewRowLabels,
  reviewKindText: (kind: string) => Object.hasOwn(REVIEW_KIND_KEY, kind)
    ? messages[REVIEW_KIND_KEY[kind as keyof typeof REVIEW_KIND_KEY]] : undefined,
  waitingText: (reason: string) => Object.hasOwn(WAITING_REASON_KEY, reason)
    ? messages[WAITING_REASON_KEY[reason as VfWaitingReason]] : undefined,
};
