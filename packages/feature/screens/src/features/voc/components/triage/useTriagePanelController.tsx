import { fetchVocOwnerCandidates } from '../../../../lib/api/voc-owner-candidates';
import { analyticsAreasCatalogQuery } from '../../../../lib/cross-system/analyticsAreasCatalog';
import { type VocDetailResult, useVocDetail } from '../../../../lib/cross-system/useVocDetail';
import { useHostNotice } from '../../../../lib/host/host-seam';
import { isAtOrAfterUpdatedAt, isOlderUpdatedAt } from '../../../../lib/updated-at';
import type { FindingSeverity, VocDetailEnvelope, VocListItem } from '@ap/feature-shared';
import type { PickerOption } from '../../../../ui/index';
import { useQuery } from '@tanstack/react-query';
import * as React from 'react';
import { useTriageCommand } from '../../hooks/useTriageCommand';
import {
  type TriagePanelDrafts,
  useTriagePanelState,
} from '../../hooks/useTriagePanelState';
import type {
  PostponedMark,
  TriageQueueOutcome,
  WriteVersionSource,
} from '../../hooks/useTriageQueue';
import type { CallToken } from '../../hooks/useUndoableMutation';
import type { TriageInput } from '../../lib/triage-types';
import type { OwnerCandidate } from './OwnerPicker';

function isNewerDetailBase(
  row: VocListItem,
  detail: VocDetailResult | undefined,
): detail is VocDetailEnvelope & { review_postponed_at: string | null } {
  return (
    detail !== undefined &&
    'title' in detail &&
    detail.id === row.id &&
    'review_postponed_at' in detail &&
    detail.review_postponed_at !== undefined &&
    isOlderUpdatedAt(row.updated_at, detail.updated_at)
  );
}

export function useTriagePanelController({
  voc,
  panelDrafts,
  postponedMark,
  serverReviewPostponedAt,
  knownVersions,
  getKnownVersion,
  onWriteVersion,
  onAct,
  onOptimisticRemove,
  onOptimisticPostpone,
  onConfirmSuccess,
  onUndoConfirm,
  onProcessed,
  onOptimisticRestore,
  onOptimisticRollback,
  onQueueOutcome,
  onMutationFailure,
}: {
  voc: VocListItem;
  panelDrafts?: TriagePanelDrafts;
  postponedMark?: PostponedMark | undefined;
  serverReviewPostponedAt?: string | null;
  knownVersions?: ReadonlyMap<string, string>;
  getKnownVersion?: (vocId: string) => string | undefined;
  onWriteVersion?: (
    input: TriageInput,
    updatedAt: string | undefined,
    source: WriteVersionSource,
  ) => void;
  onAct?: (
    kind: 'confirm' | 'finding' | 'skip',
    context?: {
      vocId: string;
      managedSystemId: string;
      analyticsAreaId: string | null;
      title: string;
      severity: FindingSeverity;
    },
  ) => void;
  onOptimisticRemove?: (vocId: string, input?: TriageInput) => void;
  onOptimisticPostpone?: (vocId: string, input?: TriageInput) => void;
  onConfirmSuccess?: (voc: VocListItem, dismissUndo: () => void) => void;
  onUndoConfirm?: (vocId: string) => void;
  onProcessed?: (delta: 1 | -1) => void;
  onMutationFailure?: (vocId: string) => void;
  onQueueOutcome?: (input: TriageInput, outcome: TriageQueueOutcome) => void;
  onOptimisticRollback?: (vocId: string, input?: TriageInput) => void;
  onOptimisticRestore?: (vocId: string, input?: TriageInput, markVersion?: string) => void;
}) {
  const { notify, dismiss } = useHostNotice();
  const vocDetailQuery = useVocDetail(voc.id);
  const detail = vocDetailQuery.data;
  const useDetailAsBase = isNewerDetailBase(voc, detail);
  const base: VocListItem = useDetailAsBase ? detail : voc;
  const resolvedServerReviewPostponedAt = useDetailAsBase
    ? detail.review_postponed_at
    : serverReviewPostponedAt;
  const markApplies =
    postponedMark !== undefined &&
    (postponedMark.version === undefined ||
      !isAtOrAfterUpdatedAt(base.updated_at, postponedMark.version));
  const effectiveReviewPostponedAt = markApplies
    ? postponedMark.value
    : resolvedServerReviewPostponedAt !== undefined
      ? resolvedServerReviewPostponedAt
      : base.review_postponed_at;
  const { panelState, baseline, dispatch, take, restore, discard, dirty } = useTriagePanelState(
    base,
    panelDrafts,
  );
  const ownerCandidatesQuery = useQuery({
    queryKey: ['voc', base.id, 'owner-candidates'] as const,
    queryFn: ({ signal }) => fetchVocOwnerCandidates(base.id, signal),
  });
  const actors = ownerCandidatesQuery.data?.actors;
  // Ref for the scrollable body — used by DetailPanelSectionNav to observe anchors
  const scrollRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [base.id]);

  // The VOC-scoped advisory list shares the mutation eligibility validator.
  const candidates: OwnerCandidate[] = React.useMemo(() => {
    if (!actors) return [];
    return actors.map((a) => ({
      id: a.id,
      display_name: a.display_name,
      eligible: a.eligible,
      // Actor list has no teams (FO ADR-0018); OwnerPicker still wants kind.
      kind: 'user' as const,
    }));
  }, [actors]);

  // Build actor map for TriageSummaryCard display
  const actorMap = React.useMemo(() => {
    const map = new Map<string, { display_name: string }>();
    for (const c of candidates) {
      map.set(c.id, { display_name: c.display_name });
    }
    return map;
  }, [candidates]);

  const analyticsAreasQuery = useQuery(analyticsAreasCatalogQuery(base.primary_managed_system_id));
  const aaOptions: PickerOption[] = React.useMemo(
    () =>
      (analyticsAreasQuery.data?.items ?? [])
        .filter(
          (area) =>
            area.managed_system_id === base.primary_managed_system_id &&
            (area.archived_at === null || area.id === base.analytics_area_id),
        )
        .map((area) => ({
          id: area.id,
          label: area.archived_at === null ? area.name : `${area.name} (보관됨)`,
          archived: area.archived_at !== null,
        })),
    [analyticsAreasQuery.data?.items, base.analytics_area_id, base.primary_managed_system_id],
  );

  const currentOwnerId = panelState.ownerUserId ?? panelState.ownerTeamId;
  const baselineAreaName = aaOptions.find((area) => area.id === baseline.analyticsAreaId)?.label;
  const stagedAreaName = aaOptions.find((area) => area.id === panelState.analyticsAreaId)?.label;

  // The notice of the call that is still undoable. A newer call replaces the current call, which makes the earlier
  // notice's undo inert (token guard in useUndoableMutation), so the earlier notice is dismissed when the newer call starts.
  const liveNoticeRef = React.useRef<string | null>(null);
  const liveNoticeVocIdRef = React.useRef<string | null>(null);
  const supersedeNotice = React.useCallback(() => {
    if (liveNoticeRef.current !== null) dismiss(liveNoticeRef.current);
    liveNoticeRef.current = null;
    liveNoticeVocIdRef.current = null;
  }, [dismiss]);
  const handleConfirmSuccess = React.useCallback(
    (confirmedVoc: VocListItem): void => {
      onConfirmSuccess?.(confirmedVoc, () => {
        if (liveNoticeVocIdRef.current !== confirmedVoc.id || liveNoticeRef.current === null) {
          return;
        }
        dismiss(liveNoticeRef.current);
        liveNoticeRef.current = null;
        liveNoticeVocIdRef.current = null;
      });
    },
    [dismiss, onConfirmSuccess],
  );

  // ── mutation setup ──────────────────────────────────────────────────────────

  // Undo state machine — HTTP adapter, compensation order, and the error
  // matrix live in useTriageCommand (issue #481). The controller keeps panel state,
  // input assembly, and the toast UI.
  const { panelLocked, isSubmitting, awaitingRefresh, isAwaitingRefresh, commit, undoLast } =
    useTriageCommand({
    voc: base,
    serverReviewPostponedAt: resolvedServerReviewPostponedAt ?? null,
    ...(knownVersions !== undefined ? { knownVersions } : {}),
    ...(getKnownVersion !== undefined ? { getKnownVersion } : {}),
    ...(onWriteVersion !== undefined ? { onWriteVersion } : {}),
    onConfirmSuccess: handleConfirmSuccess,
    onProcessed,
    onOptimisticRestore,
    onOptimisticRollback,
    onDraftRollback: (input) => restore(input.vocId, input),
    onDraftDiscard: (input) => discard(input.vocId, input),
    onQueueOutcome,
    onMutationFailure,
  });

  // Keep a stable ref to undoLast so the toast closure always sees the latest version.
  // (The closure in toast.custom captures undoLast at call time; the ref stays current.)
  // REV-3 Cluster X: undoLast accepts an optional CallToken so toasts can bind
  // their undo action to the specific call that produced them.
  const undoLastRef = React.useRef<(token?: CallToken) => void>(() => {
    /* no-op until mounted */
  });

  // Keep the ref current
  undoLastRef.current = undoLast;

  // ── handlers ───────────────────────────────────────────────────────────────

  const handleConfirmOrFinding = React.useCallback(
    (kind: 'confirm' | 'finding') => {
      if (panelLocked || isAwaitingRefresh(base.id, base.updated_at)) return;
      const input: TriageInput = {
        kind,
        vocId: base.id,
        ifMatch: base.updated_at,
        severity: panelState.severity,
        ownerUserId: panelState.ownerUserId,
        ownerTeamId: panelState.ownerTeamId,
        analyticsAreaId: panelState.analyticsAreaId,
      };

      take(input);

      // Optimistic remove synchronously
      onOptimisticRemove?.(base.id, ...(onQueueOutcome ? [input] : []));

      // Fire the undoable mutation — error surfaces via mutationState+lastError.
      // REV-3 Cluster X: capture the per-call token so the toast we issue
      // below binds its undo to THIS call only. Once a follow-up mutate
      // replaces the current call, this toast becomes inert.
      supersedeNotice();
      const callToken: CallToken = commit(input, () => {
        dismiss(successToastId);
      });

      // The undo notice (the standalone app's UndoToast; the platform draws the action).
      // Prototype ref: screen-voc-create.jsx:699-730 → UndoToast positioning
      const message =
        kind === 'finding' ? `${base.display_id} Finding 만들기` : `${base.display_id} 분류 확정됨`;

      const successToastId = notify({
        tone: 'success',
        message,
        action: {
          label: '실행 취소',
          // REV-3 Cluster X: pass the token so undoLast no-ops if this is
          // a stale toast (a newer mutation has since started).
          onAction: () => {
            if (kind === 'confirm') onUndoConfirm?.(base.id);
            undoLastRef.current(callToken);
            dismiss(successToastId);
          },
        },
        variant: 'undo',
      });
      liveNoticeRef.current = successToastId;
      liveNoticeVocIdRef.current = base.id;

      onAct?.(kind, {
        vocId: base.id,
        managedSystemId: base.primary_managed_system_id,
        analyticsAreaId: panelState.analyticsAreaId,
        title: base.title,
        severity: (panelState.severity ?? base.severity ?? 'medium') as FindingSeverity,
      });
    },
    [
      panelLocked,
      isAwaitingRefresh,
      base.id,
      base.display_id,
      base.updated_at,
      base.primary_managed_system_id,
      base.title,
      base.severity,
      panelState,
      take,
      onOptimisticRemove,
      onQueueOutcome,
      onUndoConfirm,
      onAct,
      commit,
      notify,
      dismiss,
      supersedeNotice,
    ],
  );

  const handleSkip = React.useCallback(() => {
    if (
      panelLocked ||
      isAwaitingRefresh(base.id, base.updated_at) ||
      base.triage_state !== 'untriaged' ||
      effectiveReviewPostponedAt != null
    ) {
      return;
    }
    const input: TriageInput = {
      kind: 'skip',
      vocId: base.id,
      ifMatch: base.updated_at,
    };

    take(input);

    // The active tab determines whether postponing removes or marks the row.
    (onOptimisticPostpone ?? onOptimisticRemove)?.(base.id, ...(onQueueOutcome ? [input] : []));

    // REV-3 Cluster X: capture per-call token and bind the toast's undo to it.
    supersedeNotice();
    const callToken: CallToken = commit(input, () => {
      dismiss(successToastId);
    });

    const message = `${base.display_id} 보류 처리됨`;
    const successToastId = notify({
      tone: 'success',
      message,
      action: {
        label: '실행 취소',
        onAction: () => {
          undoLastRef.current(callToken);
          dismiss(successToastId);
        },
      },
      variant: 'undo',
    });
    liveNoticeRef.current = successToastId;
    liveNoticeVocIdRef.current = base.id;

    onAct?.('skip');
  }, [
    panelLocked,
    isAwaitingRefresh,
    base.id,
    base.display_id,
    base.updated_at,
    take,
    onOptimisticRemove,
    onOptimisticPostpone,
    onQueueOutcome,
    base.triage_state,
    effectiveReviewPostponedAt,
    onAct,
    commit,
    notify,
    dismiss,
    supersedeNotice,
  ]);

  return {
    base,
    effectiveReviewPostponedAt,
    panelState,
    baseline,
    dispatch,
    dirty,
    vocDetailQuery,
    scrollRef,
    candidates,
    actorMap,
    actorsPending: ownerCandidatesQuery.isPending,
    analyticsAreasQuery,
    aaOptions,
    currentOwnerId,
    baselineAreaName,
    stagedAreaName,
    panelLocked,
    isSubmitting,
    awaitingRefresh,
    handleConfirmOrFinding,
    handleSkip,
  };
}
