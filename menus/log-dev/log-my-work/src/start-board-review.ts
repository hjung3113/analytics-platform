import { VF_MY_QUEUE_INVALIDATED_BY, vfMyQueue, type VfWaitingReason } from './endpoints';
import { messages, WAITING_REASON_KEY } from './messages';

export const startBoardReviewSource = {
  endpoint: vfMyQueue,
  alsoInvalidatedBy: VF_MY_QUEUE_INVALIDATED_BY,
  waitingText: (reason: string) => Object.hasOwn(WAITING_REASON_KEY, reason)
    ? messages[WAITING_REASON_KEY[reason as VfWaitingReason]] : undefined,
};
