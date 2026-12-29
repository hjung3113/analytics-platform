import { apiPath } from '../../../lib/api/path';
import { apiClient, apiRequest } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
import { EVIDENCE_INVENTORY_QUERY_KEY } from '../../../lib/query/evidence-inventory-key';
import { invalidateRecovery } from '../../../lib/query/recovery';
import { useRefreshSavedReads } from '../../../lib/query/use-refresh-saved-reads';
import {
  type AddEvidenceHighlightRequest,
  type AttachSurveyEvidenceRequest,
  type EvidenceHighlightDto,
  type LinkEvidenceRequest,
  attachSurveyEvidenceRequestSchema,
  attachSurveyEvidenceResponseSchema,
} from '@ap/feature-shared';
import { type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query';

// ── Add Evidence Highlight ────────────────────────────────────────────────────

export interface UseAddEvidenceHighlightArgs {
  findingId: string;
  idempotencyKey: string;
  onSuccess?: (data: EvidenceHighlightDto) => void;
  onError?: (err: ApiError) => void;
}

export function useAddEvidenceHighlightMutation(
  args: UseAddEvidenceHighlightArgs,
): UseMutationResult<EvidenceHighlightDto, ApiError, AddEvidenceHighlightRequest> {
  const { findingId, idempotencyKey, onSuccess, onError } = args;
  const queryClient = useQueryClient();
  const refreshSavedReads = useRefreshSavedReads();

  return useMutation<EvidenceHighlightDto, ApiError, AddEvidenceHighlightRequest>({
    mutationFn: async (body) => {
      const res = await apiClient<EvidenceHighlightDto>(
        'POST',
        apiPath`/findings/${findingId}/evidence-highlights`,
        { body, idempotencyKey },
      );
      return res.data;
    },
    onSuccess: async (data) => {
      void invalidateRecovery(queryClient);
      await refreshSavedReads(
        { queryKey: ['finding', findingId] },
        { queryKey: ['findings'] },
        { queryKey: ['entity-links'] },
      );
      onSuccess?.(data);
    },
    ...(onError ? { onError } : {}),
  });
}

// ── Link Existing Evidence ────────────────────────────────────────────────────

export interface LinkEvidenceResponse {
  id: string;
  relation_type: 'evidence_of';
}

export interface UseLinkEvidenceArgs {
  findingId: string;
  idempotencyKey: string;
  onSuccess?: (data: LinkEvidenceResponse) => void;
  onError?: (err: ApiError) => void;
}

export function useLinkEvidenceMutation(
  args: UseLinkEvidenceArgs,
): UseMutationResult<LinkEvidenceResponse, ApiError, LinkEvidenceRequest> {
  const { findingId, idempotencyKey, onSuccess, onError } = args;
  const queryClient = useQueryClient();
  const refreshSavedReads = useRefreshSavedReads();

  return useMutation<LinkEvidenceResponse, ApiError, LinkEvidenceRequest>({
    mutationFn: async (body) => {
      const res = await apiClient<LinkEvidenceResponse>(
        'POST',
        apiPath`/findings/${findingId}/link-evidence`,
        { body, idempotencyKey },
      );
      return res.data;
    },
    onSuccess: async (data) => {
      void invalidateRecovery(queryClient);
      await refreshSavedReads(
        { queryKey: ['finding', findingId] },
        { queryKey: ['findings'] },
        { queryKey: ['entity-links'] },
      );
      onSuccess?.(data);
    },
    ...(onError ? { onError } : {}),
  });
}

// Metadata-only attachment; the authorized highlight query supplies content.
export function useAttachSurveyEvidenceMutation(findingId: string) {
  const queryClient = useQueryClient();
  const refreshSavedReads = useRefreshSavedReads();
  return useMutation({
    mutationFn: async ({
      body,
      idempotencyKey,
    }: { body: AttachSurveyEvidenceRequest; idempotencyKey: string }) =>
      (
        await apiRequest(
          'POST',
          apiPath`/findings/${findingId}/survey-evidence`,
          attachSurveyEvidenceResponseSchema,
          {
            body: attachSurveyEvidenceRequestSchema.parse(body),
            idempotencyKey,
          },
        )
      ).data,
    onSuccess: async () => {
      void invalidateRecovery(queryClient);
      await refreshSavedReads(
        { queryKey: ['finding', findingId], refetchType: 'all' },
        { queryKey: ['findings'], refetchType: 'all' },
        { queryKey: EVIDENCE_INVENTORY_QUERY_KEY, refetchType: 'all' },
      );
    },
  });
}
