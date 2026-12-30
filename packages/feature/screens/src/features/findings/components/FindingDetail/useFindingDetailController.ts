import { readableActorLabel } from '../../../../lib/cross-system/actor-labels';
// useFindingDetailController — state machine behind FullFindingDetail.
// Owns modal open/close state, the detail queries (managed systems, analytics
// areas, linked task, linked VOC, actors, permission check), derived lookups,
// and the status mutation handler. Request Task execution state lives in
// useFindingExecutionSection; rendering lives in FullFindingDetail.

import { useVocClusterDetail } from '../../../voc-cluster/hooks/useVocClusterDetail';
import { captureApiSession } from '../../../../lib/api/client';
import { errorMapper } from '../../../../lib/api/errorMapper';
import { mintIdempotencyKey } from '../../../../lib/api/idempotency';
import { FINDING_DECISION_RULES_COPY } from '../../../../lib/copy/finding-decisions';
import { useMeBridge } from '../../../../lib/api/me';
import type { ApiError } from '../../../../lib/api/types';
import { useIdempotencyKey } from '../../../../lib/api/useIdempotencyKey';
import { analyticsAreasCatalogQuery } from '../../../../lib/cross-system/analyticsAreasCatalog';
import { taskDetailQueryOptions } from '../../../../lib/cross-system/taskDetailQueryOptions';
import { managedSystemsCatalogQuery } from '../../../../lib/cross-system/useManagedSystemNames';
import { usePermissionCheckBridge } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { useVocDetail } from '../../../../lib/cross-system/useVocDetail';
import { useWorkspaceActors } from '../../../../lib/cross-system/useWorkspaceActors';
import { useHostSeam } from '../../../../lib/host/host-seam';
import { type ReadResult, useCheckQuery } from '../../../../lib/query/use-read';
import type { RereadQuery } from '../../../../components/RereadFailedNotice';
import type { FindingDto, TaskDetailDto } from '@ap/feature-shared';
import { createDecisionUndoToastAction } from '@ap/ui';
import * as React from 'react';
import { useFindingStatusMutation } from '../../hooks/useFindingStatusMutation';
import { useFindingReadBusy } from '../../hooks/useFindingReadBusy';

export interface FindingDetailController {
  sections: { id: string; label: string }[];
  scrollRef: React.RefObject<HTMLDivElement | null>;
  addEvidenceOpen: boolean;
  setAddEvidenceOpen: (open: boolean) => void;
  linkEvidenceOpen: boolean;
  setLinkEvidenceOpen: (open: boolean) => void;
  linkTaskOpen: boolean;
  setLinkTaskOpen: (open: boolean) => void;
  actorsById: Map<string, string>;
  actorsError: unknown;
  actorsPending: boolean;
  managedSystemsById: Map<string, string>;
  analyticsAreasById: Map<string, string>;
  linkedVocQuery: ReturnType<typeof useVocDetail>;
  linkedClusterQuery: ReturnType<typeof useVocClusterDetail>;
  linkedTaskQuery: ReadResult<TaskDetailDto, unknown>;
  canManage: boolean;
  canWrite: boolean;
  recordReading: boolean;
  handleMarkNotActionable: () => void;
  markNotActionableBusy: boolean;
  markNotActionableDisabled: boolean;
  notActionableHistory: string | null;
  rereadQueries: RereadQuery[];
  manageRead: RereadQuery | undefined;
}

// FO ADR-0057 A2 amendment keeps navigation Korean and entity nouns English.
export const DETAIL_SECTIONS = [
  { id: 'summary', label: '요약' },
  { id: 'metadata', label: '소스 / 심각도 / 신뢰도' },
  { id: 'execution', label: '실행' },
  { id: 'evidence', label: '근거' },
  { id: 'managed-system', label: '시스템' },
  { id: 'analytics-area', label: '분석 영역' },
  { id: 'links', label: '연결' },
  { id: 'notes', label: '진행 메모' },
];

type FindingReadIdentity = Pick<
  FindingDto,
  'id' | 'primary_managed_system_id' | 'linked_task_id' | 'source_type'
> & { source_id?: string | null };

export function useFindingDetailController(
  finding: FindingReadIdentity,
  confirmed: FindingDto | undefined,
): FindingDetailController {
  const [notActionableHistory, setNotActionableHistory] = React.useState<string | null>(null);
  const [addEvidenceOpen, setAddEvidenceOpen] = React.useState(false);
  const [linkEvidenceOpen, setLinkEvidenceOpen] = React.useState(false);
  const [linkTaskOpen, setLinkTaskOpen] = React.useState(false);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const { actors, error: actorsError, isPending: actorsPending } = useWorkspaceActors();
  const actorsById = React.useMemo(
    () => new Map((actors ?? []).map((actor) => [actor.id, readableActorLabel(actor)])),
    [actors],
  );
  const managedSystemsQuery = useCheckQuery(managedSystemsCatalogQuery());
  const managedSystemsById = React.useMemo(
    () => new Map((managedSystemsQuery.shown?.items ?? []).map((ms) => [ms.id, ms.name])),
    [managedSystemsQuery.shown?.items],
  );
  const analyticsAreasQuery = useCheckQuery(analyticsAreasCatalogQuery(finding.primary_managed_system_id));
  const analyticsAreasById = React.useMemo(
    () => new Map((analyticsAreasQuery.shown?.items ?? []).map((area) => [area.id, area.name])),
    [analyticsAreasQuery.shown?.items],
  );
  const linkedVocQuery = useVocDetail(finding.source_type === 'voc' ? finding.source_id : null);
  const linkedTaskQuery = useCheckQuery({
    ...taskDetailQueryOptions(finding.linked_task_id),
    enabled: finding.linked_task_id !== null,
  });
  const linkedClusterQuery = useVocClusterDetail(
    finding.source_type === 'voc_cluster' ? finding.source_id : null,
  );
  const { key: statusIdempotencyKey, markConsumed: markStatusKeyConsumed } = useIdempotencyKey();
  const { notify, notifyError, notifySuccess, dismiss } = useHostSeam();
  const session = useMeBridge(true);
  const me = session.data;
  const isAdmin = me?.actor.role_level === 'admin';
  const managePermissionQuery = usePermissionCheckBridge({
    capability: 'finding.manage',
    managedSystemId: finding.primary_managed_system_id,
  });

  // finding.manage gates both CTAs (display hint only — backend is authoritative).
  const approved = managePermissionQuery.data?.state === 'approved';
  const canManage = isAdmin || approved;
  const canWrite = confirmed !== undefined && ((session.confirmed?.actor.role_level === 'admin') || (approved && managePermissionQuery.isSuccess));
  const isSessionCurrent = captureApiSession();
  const statusMutation = useFindingStatusMutation({
    findingId: finding.id,
    idempotencyKey: statusIdempotencyKey,
    onError: (err: ApiError) => {
      notifyError(errorMapper(err.envelope).message);
    },
  });

  function handleMarkNotActionable(): void {
    if (!confirmed || markNotActionableDisabled) return;
    void markNotActionable(confirmed.status);
  }

  async function markNotActionable(previousStatus: FindingDto['status']): Promise<void> {
    try {
      await statusMutation.mutateAsync({ status: 'not_actionable' }, {
        onSuccess: () => {
          if (isSessionCurrent()) setNotActionableHistory(FINDING_DECISION_RULES_COPY.markedHistory);
        },
      });
    } catch {
      return; // The mutation reports write failures.
    }
    if (!isSessionCurrent()) return;
    markStatusKeyConsumed();
    if (!notify) {
      notifySuccess(FINDING_DECISION_RULES_COPY.markedSuccess);
      return;
    }
    if (previousStatus !== 'active') {
      notify({ tone: 'success', message: FINDING_DECISION_RULES_COPY.markedSuccess });
      return;
    }
    const undoKey = mintIdempotencyKey();
    let noticeId = '';
    noticeId = notify({
      tone: 'success',
      variant: 'undo',
      message: FINDING_DECISION_RULES_COPY.markedSuccess,
      action: createDecisionUndoToastAction({
        kind: 'reversible',
        onUndo: async () => {
          if (!isSessionCurrent()) return;
          dismiss?.(noticeId);
          try {
            await statusMutation.mutateAsync({ status: previousStatus, writeKey: undoKey }, {
              onSuccess: () => {
                if (isSessionCurrent()) setNotActionableHistory(FINDING_DECISION_RULES_COPY.restoredHistory);
              },
            });
          } catch {
            return; // The mutation reports write failures.
          }
          if (isSessionCurrent()) notifySuccess(FINDING_DECISION_RULES_COPY.restoredSuccess);
        },
      }),
    });
  }

  const recordReading = useFindingReadBusy(finding.id);
  const markNotActionableBusy = statusMutation.isPending || recordReading;
  const markNotActionableDisabled =
    !canWrite ||
    !confirmed ||
    markNotActionableBusy ||
    confirmed.status === 'not_actionable' ||
    confirmed.status === 'converted' ||
    confirmed.status === 'archived';

  return {
    sections: DETAIL_SECTIONS,
    scrollRef,
    addEvidenceOpen,
    setAddEvidenceOpen,
    linkEvidenceOpen,
    setLinkEvidenceOpen,
    linkTaskOpen,
    setLinkTaskOpen,
    actorsById,
    actorsError,
    actorsPending,
    managedSystemsById,
    analyticsAreasById,
    linkedVocQuery,
    linkedClusterQuery,
    linkedTaskQuery,
    canManage,
    canWrite,
    recordReading,
    handleMarkNotActionable,
    markNotActionableBusy,
    markNotActionableDisabled,
    notActionableHistory,
    rereadQueries: [
      managedSystemsQuery, linkedTaskQuery, linkedVocQuery, linkedClusterQuery, analyticsAreasQuery,
    ],
    manageRead: isAdmin ? undefined : managePermissionQuery,
  };
}
