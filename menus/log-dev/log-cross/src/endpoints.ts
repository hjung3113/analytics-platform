/** logLifecycle.vfDefects read mirror for @ap/menu-log-cross (#3427). */
import { defineEndpoint } from '@ap/contracts';

export const VF_DEFECTS_PERIODS = ['all', '7d', '30d'] as const;
export type VfDefectsPeriod = (typeof VF_DEFECTS_PERIODS)[number];

export const VF_DEFECTS_ORDERS = ['newest', 'oldest'] as const;
export type VfDefectsOrder = (typeof VF_DEFECTS_ORDERS)[number];

export type VfApplyState = 'unapplied' | 'applied' | 'changed';
export type VfDecisionChoice = 'confirm' | 'reject' | 'close_unverified';
export type VfReviewKind = 'defect_candidate' | 'review_candidate';
export type VfReviewState = 'decidable' | 'hold' | 'missing';

export type VfDecisionSummary = {
  decisionId: string;
  choice: VfDecisionChoice;
  classification: 'defect' | 'practice' | 'false_positive' | 'close_unverified' | 'legacy_reject';
  version: number;
  actor: { id: string; displayName: string };
  recordedAt: string;
};

/**
 * #3809 e: the item's discussion-issue link state, as `logLifecycle.vfReviewItems` reports it: `visible` carries
 * `validationIssueId`; `hidden` is a link to an issue the viewer cannot see (null id); `none` is no link.
 */
export type VfIssueLink = 'none' | 'visible' | 'hidden';

export type VfQueueRowBase = {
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
  reviewState: VfReviewState;
  reason: string;
  applyState: VfApplyState;
  issueLink: VfIssueLink;
  validationIssueId: string | null;
};

export type VfDefectRow = VfQueueRowBase & {
  confirmation: VfDecisionSummary;
};

export type VfReconfirmRow = VfQueueRowBase & {
  previousDecision: VfDecisionSummary;
  roundClosed: boolean;
};

export type VfModelCount = {
  modelId: string;
  modelCode: string;
  count: number;
};

export type VfDefectsParams = {
  modelId?: string;
  period?: VfDefectsPeriod;
  order?: VfDefectsOrder;
  limit?: number;
  cursor?: string;
  reconfirmCursor?: string;
};

export type VfDefectsResponse = {
  rows: VfDefectRow[];
  total: number;
  nextCursor: string | null;
  modelCounts: VfModelCount[];
  reconfirm: {
    rows: VfReconfirmRow[];
    total: number;
    nextCursor: string | null;
    closedTotal: number;
  };
};

export { isUuid } from '@ap/contracts';

export const vfDefects = defineEndpoint<VfDefectsParams, VfDefectsResponse>({
  id: 'logLifecycle.vfDefects',
  menuId: 'log-defects',
  permission: 'platform:view',
  requiresScope: false,
  context: {},
  kinds: [],
  mergeTimeDomain: false,
  paramKeys: {
    limit: true,
    cursor: true,
    modelId: true,
    period: true,
    order: true,
    reconfirmCursor: true,
  },
});
