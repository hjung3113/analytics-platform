/** Labels the manifest and panel declarations name before any screen mounts. The message tables in `messages.ts` spread these, so each label is written once (#4380). */
import type { Text } from '@ap/kernel';
import type { VfReviewKind, VfWaitingReason } from './endpoints';

export const MY_QUEUE_LABELS = {
  title: { ko: '검수 대기', en: 'Review queue' },
  reviewKindDefect: { ko: '결함 후보', en: 'Defect candidate' },
  reviewKindReview: { ko: '검토 후보', en: 'Review candidate' },
  waitingReasonUndecided: { ko: '결정 필요', en: 'Decision needed' },
  waitingReasonBindingChanged: { ko: '근거 변경 · 다시 결정', en: 'Evidence changed · Re-decide' },
  requestDiscriminator: { ko: '요청 {prefix}', en: 'request {prefix}' },
} as const satisfies Record<string, Text>;

/** The message key of each review kind and waiting reason: the start board source reads them before any screen mounts. */
export const REVIEW_KIND_KEY: Record<VfReviewKind, keyof typeof MY_QUEUE_LABELS> = {
  defect_candidate: 'reviewKindDefect',
  review_candidate: 'reviewKindReview',
};

export const WAITING_REASON_KEY: Record<VfWaitingReason, keyof typeof MY_QUEUE_LABELS> = {
  undecided: 'waitingReasonUndecided',
  binding_changed: 'waitingReasonBindingChanged',
};
