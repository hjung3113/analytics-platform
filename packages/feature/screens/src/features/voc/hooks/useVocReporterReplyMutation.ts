import { apiPath } from '../../../lib/api/path';
// useVocReporterReplyMutation — submit POST /vocs/:id/reporter-replies
//
// C5.3 (slice3 #21)
// Spec: PLAN-21-SUBCHUNKS.md C5.3
// Prototype ref: docs/design/history/feedbackops-prototype/screen-voc.jsx:415-468 (reply variant)
//
// Endpoint: POST /vocs/:id/reporter-replies
// Body: { body_rich_content, attachment_ids? }
//
// Headers:
//   Idempotency-Key: auto-minted by apiClient (POST/PATCH/DELETE)
//   If-Match: voc.updated_at (optimistic concurrency)
//
// On 201: caller should invalidate ['voc', vocId] and clear draft.
// Toast copy: 답글이 등록되었습니다.

import { apiRequest } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
import { parseConversationReceipt } from './parseConversationReceipt';
import { useVocConversationMutation } from './useVocConversationMutation';
import type { VocDetailEnvelope, VocSummaryEnvelope } from '@ap/feature-shared';
import type { TipTapDoc } from '@ap/ui';
import type { UseMutationResult } from '@tanstack/react-query';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ReporterReplyBody {
  body_rich_content: TipTapDoc;
  /**
   * PLAN-22 C7b: uploaded attachment ids accepted by the canonical request schema.
   */
  attachment_ids?: string[];
}

export interface ReporterReplyVars {
  vocId: string;
  /** voc.updated_at for If-Match concurrency guard */
  ifMatch: string;
  /** Draft-content idempotency key supplied by the composer (#4858). */
  idempotencyKey?: string;
  body: ReporterReplyBody;
}

export interface ReporterReplySuccess {
  reporter_reply: {
    id: string;
    voc_id: string;
    actor_id: string;
    body_rich_content: unknown;
    created_at: string;
  };
  /** #1187: the read-matrix summary when the writer has no full read. */
  voc: VocDetailEnvelope | VocSummaryEnvelope;
}

export interface UseVocReporterReplyMutationArgs {
  onSuccess?: (data: ReporterReplySuccess, vars: ReporterReplyVars) => void;
  onError?: (err: ApiError, vars: ReporterReplyVars) => void;
}

export type VocReporterReplyMutationResult = UseMutationResult<
  ReporterReplySuccess,
  ApiError,
  ReporterReplyVars
>;

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useVocReporterReplyMutation(
  args: UseVocReporterReplyMutationArgs = {},
): VocReporterReplyMutationResult {
  const { onSuccess, onError } = args;

  return useVocConversationMutation<ReporterReplySuccess, ReporterReplyVars>({
    mutationFn: async ({ vocId, ifMatch, idempotencyKey, body }) => {
      const res = await apiRequest(
        'POST',
        apiPath`/vocs/${vocId}/reporter-replies`,
        parseConversationReceipt('reporter_reply', vocId),
        {
          body,
          ifMatch,
          ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        },
      );
      return res.data;
    },
    ...(onSuccess ? { onSuccess } : {}),
    ...(onError ? { onError } : {}),
  });
}
