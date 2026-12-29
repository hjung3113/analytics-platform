import { apiPath } from '../../../lib/api/path';
import { invalidateRecovery } from '../../../lib/query/recovery';
// useVocPublicUpdateMutation — submit POST /vocs/:id/public-updates
//
// C5.2 (slice3 #21)
// Spec: PLAN-21-SUBCHUNKS.md C5.2
// Prototype ref: docs/design/history/feedbackops-prototype/screen-voc.jsx:415-468 (footer submit)
//
// Two paths:
//   body-only:   next_reporter_facing_status === voc.reporter_facing_status → status unchanged
//   body+status: next_reporter_facing_status !== current                    → status changes
//
// Both go to the same endpoint. The field is always sent; backend ignores no-op transitions.
//
// Headers:
//   Idempotency-Key: auto-minted by apiClient
//   If-Match: voc.updated_at (optimistic concurrency)
//
// On 201: hook refreshes source/recovery queries; caller clears its draft.

import { apiRequest } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
import { vocDetailQueryKey } from '../../../lib/cross-system/vocQueryKeys';
import { invalidateNavCounts } from '../../../lib/query/navCounts';
import { parseConversationReceipt } from './parseConversationReceipt';
import { useVocConversationMutation } from './useVocConversationMutation';
import type {
  ReporterFacingStatusEnum,
  VocDetailEnvelope,
  VocSummaryEnvelope,
} from '@ap/feature-shared';
import type { TipTapDoc } from '@ap/ui';
import type { UseMutationResult } from '@tanstack/react-query';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface PublicUpdateBody {
  skip_public_update: false;
  body_rich_content: TipTapDoc;
  /** Always sent; backend tolerates no-op when equal to current status. */
  next_reporter_facing_status: ReporterFacingStatusEnum;
  /**
   * PLAN-22 C7b: uploaded attachment ids accepted by the canonical request schema.
   */
  attachment_ids?: string[];
}

export interface PublicUpdateVars {
  vocId: string;
  /** voc.updated_at for If-Match concurrency guard */
  ifMatch: string;
  /** Draft-content idempotency key supplied by the composer (#4858). */
  idempotencyKey?: string;
  body: PublicUpdateBody;
}

export interface PublicUpdateSuccess {
  public_update: {
    id: string;
    voc_id: string;
    body_rich_content: unknown | null;
    reporter_facing_status_before: ReporterFacingStatusEnum;
    reporter_facing_status_after: ReporterFacingStatusEnum;
    skip_public_update: boolean;
    skip_reason: string | null;
    created_at: string;
  };
  /** #1187: the read-matrix summary when the writer has no full read. */
  voc: VocDetailEnvelope | VocSummaryEnvelope;
}

export interface UseVocPublicUpdateMutationArgs {
  onSuccess?: (data: PublicUpdateSuccess, vars: PublicUpdateVars) => void;
  onError?: (err: ApiError, vars: PublicUpdateVars) => void;
}

export type VocPublicUpdateMutationResult = UseMutationResult<
  PublicUpdateSuccess,
  ApiError,
  PublicUpdateVars
>;

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useVocPublicUpdateMutation(
  args: UseVocPublicUpdateMutationArgs = {},
): VocPublicUpdateMutationResult {
  const { onSuccess, onError } = args;

  return useVocConversationMutation<PublicUpdateSuccess, PublicUpdateVars>({
    mutationFn: async ({ vocId, ifMatch, idempotencyKey, body }) => {
      const res = await apiRequest(
        'POST',
        apiPath`/vocs/${vocId}/public-updates`,
        parseConversationReceipt('public_update', vocId),
        {
          body,
          ifMatch,
          ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        },
      );
      return res.data;
    },
    afterApply: (queryClient, data, variables, applied) => {
      void invalidateRecovery(queryClient);
      void queryClient.invalidateQueries({ queryKey: vocDetailQueryKey(variables.vocId) });
      void queryClient.invalidateQueries({ queryKey: ['vocs'] });
      if (!applied || (data?.voc !== undefined && 'title' in data.voc)) {
        invalidateNavCounts(queryClient);
      }
    },
    ...(onSuccess ? { onSuccess } : {}),
    ...(onError ? { onError } : {}),
  });
}
