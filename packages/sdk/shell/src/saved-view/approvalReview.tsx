import { createContext } from 'react';
import type { ApprovalRequestInfo, SavedView } from '@ap/contracts';
import type { HostPlatform, ScreenVisit } from '@ap/kernel/host';
import type { ApprovalReviewFrameProps } from './ApprovalReviewFrame';
import type { REVIEW_PARTS } from './reviewParts';

export type ReviewCopy = { view: Extract<SavedView, { kind: 'menu-view' }>; href: string };
export type LiveRequester = {
  get: () => string;
  subscribe: (listener: () => void) => () => void;
};
export type ApprovalReviewOrigin = { visit: ScreenVisit; entry: string };
/** Event-time check: the origin visit is live and its address owner accepted `origin.entry`. */
export const originLive = (origin: ApprovalReviewOrigin): boolean => origin.visit.isCurrentAt(origin.entry);
/** Render-time check: compare the rendered snapshot by identity and value only (no liveness). */
export const originShown = (origin: ApprovalReviewOrigin, platform: { visit: ScreenVisit; appliedUrl: string }): boolean =>
  origin.visit === platform.visit && origin.entry === platform.appliedUrl;
/** Shared admission and render check: a required Scope must be valid. */
export const reviewShowable = (platform: Pick<HostPlatform, 'route' | 'scope'>): boolean =>
  !platform.route?.menu.requiresScope || platform.scope.status === 'valid';
export type ReviewHandle = { isOpen: () => boolean };
export type ApprovalReview = {
  proposal: ReviewCopy | { view: ReviewCopy['view']; reason: string };
  approved?: ReviewCopy;
  request?: ApprovalRequestInfo;
  requester: string | LiveRequester;
  origin: ApprovalReviewOrigin;
  /** What draws the review. The opener brings it, so the shell has none of it before a review is open. */
  parts: typeof REVIEW_PARTS;
  frame: Pick<ApprovalReviewFrameProps, 'scope' | 'canDecide' | 'canApprove' | 'canWithdraw' | 'onAction'>;
};
export const OpenApprovalReview = createContext<((review: ApprovalReview) => ReviewHandle | null) | null>(null);
