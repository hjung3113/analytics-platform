import { createContext } from 'react';
import type { ApprovalRequestInfo, SavedView } from '@ap/contracts';
import type { ScreenVisit } from '@ap/kernel/host';
import type { ApprovalReviewFrameProps } from './ApprovalReviewFrame';

export type ReviewCopy = { view: Extract<SavedView, { kind: 'menu-view' }>; href: string };
export type LiveRequester = {
  get: () => string;
  subscribe: (listener: () => void) => () => void;
};
export type ApprovalReviewOrigin = { visit: ScreenVisit; entry: string };
export function originCurrent(origin: ApprovalReviewOrigin, platform: { visit: ScreenVisit; appliedUrl: string | null }): boolean {
  return origin.visit === platform.visit && origin.entry === platform.appliedUrl && origin.visit.isCurrent();
}
export type ApprovalReview = {
  proposal: ReviewCopy | { view: ReviewCopy['view']; reason: string };
  approved?: ReviewCopy;
  request?: ApprovalRequestInfo;
  requester: string | LiveRequester;
  origin: ApprovalReviewOrigin;
  frame: Pick<ApprovalReviewFrameProps, 'scope' | 'canDecide' | 'canApprove' | 'canWithdraw' | 'onAction'>;
};
export const OpenApprovalReview = createContext<((review: ApprovalReview) => boolean) | null>(null);
