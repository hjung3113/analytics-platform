import { readableActorLabel } from '../../../../lib/cross-system/actor-labels';
// useFindingDetailController — state machine behind FullFindingDetail.
// Owns modal open/close state, the detail queries (managed systems, analytics
// areas, linked task, linked VOC, actors, permission check), derived lookups,
// and the status mutation handler. Request Task execution state lives in
// useFindingExecutionSection; rendering lives in FullFindingDetail.

import { useVocClusterDetail } from '../../../voc-cluster/hooks/useVocClusterDetail';
import { captureApiSession } from '../../../../lib/api/client';
import { errorMapper } from '../../../../lib/api/errorMapper';
import { FINDING_DECISION_RULES_COPY } from '../../../../lib/copy/finding-decisions';
import { useMeBridge } from '../../../../lib/api/me';
import { getTask } from '../../../../lib/api/tasks';
import type { ApiError } from '../../../../lib/api/types';
import { useIdempotencyKey } from '../../../../lib/api/useIdempotencyKey';
import { analyticsAreasCatalogQuery } from '../../../../lib/cross-system/analyticsAreasCatalog';
import { managedSystemsCatalogQuery } from '../../../../lib/cross-system/useManagedSystemNames';
import { usePermissionCheckBridge } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { useVocDetail } from '../../../../lib/cross-system/useVocDetail';
import { useWorkspaceActors } from '../../../../lib/cross-system/useWorkspaceActors';
import { useHostSeam } from '../../../../lib/host/host-seam';
import { withdrawOnRefusal } from '../../../../lib/query/refused-read';
import { useCheckQuery } from '../../../../lib/query/use-read';
import type { RereadQuery } from '../../../../components/RereadFailedNotice';
import type { FindingDto, TaskDetailDto } from '@ap/feature-shared';
import { createDecisionUndoToastAction } from '@ap/ui';
import type { UseQueryResult } from '@tanstack/react-query';
import * as React from 'react';
import { useFindingStatusMutation } from '../../hooks/useFindingStatusMutation';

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
  linkedTaskQuery: UseQueryResult<TaskDetailDto>;
  canManage: boolean;
  handleMarkNotActionable: () => void;
  markNotActionableDisabled: boolean;
  notActionableHistory: string | null;
  rereadQueries: RereadQuery[];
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
    () => new Map((managedSystemsQuery.data?.items ?? []).map((ms) => [ms.id, ms.name])),
    [managedSystemsQuery.data?.items],
  );
  const canReadLinks = confirmed !== undefined;
  const analyticsAreasQuery = useCheckQuery({
    ...analyticsAreasCatalogQuery(finding.primary_managed_system_id),
    enabled: canReadLinks,
  });
  const analyticsAreasById = React.useMemo(
    () => new Map((analyticsAreasQuery.data?.items ?? []).map((area) => [area.id, area.name])),
    [analyticsAreasQuery.data?.items],
  );
  const linkedVocQuery = useVocDetail(finding.source_type === 'voc' ? finding.source_id : null, {
    enabled: canReadLinks,
  });
  const linkedTaskQuery = useCheckQuery({
    queryKey: ['task', finding.linked_task_id] as const,
    queryFn: ({ signal }) => getTask(finding.linked_task_id as string, signal),
    enabled: canReadLinks && finding.linked_task_id !== null,
    staleTime: 30 * 1000,
    behavior: withdrawOnRefusal<TaskDetailDto>(),
  });
  const linkedClusterQuery = useVocClusterDetail(
    finding.source_type === 'voc_cluster' ? finding.source_id : null,
    { enabled: canReadLinks },
  );
  const { key: statusIdempotencyKey, markConsumed: markStatusKeyConsumed } = useIdempotencyKey();
  const { notify, notifyError, notifySuccess, dismiss } = useHostSeam();
  const { data: me } = useMeBridge();
  const managePermissionQuery = usePermissionCheckBridge({
    capability: 'finding.manage',
    managedSystemId: finding.primary_managed_system_id,
  });

  // finding.manage gates both CTAs (display hint only — backend is authoritative).
  const canManage =
    me?.actor.role_level === 'admin' || managePermissionQuery.data?.state === 'approved';
  const isSessionCurrent = captureApiSession();
  const statusMutation = useFindingStatusMutation({
    findingId: finding.id,
    idempotencyKey: statusIdempotencyKey,
    onError: (err: ApiError) => {
      notifyError(errorMapper(err.envelope).message);
    },
  });

  function handleMarkNotActionable(): void {
    if (!confirmed || !canManage) return;
    const previousStatus = confirmed.status;
    statusMutation.mutate(
      { status: 'not_actionable' },
      {
        onSuccess: () => {
          if (!isSessionCurrent()) return;
          markStatusKeyConsumed();
          setNotActionableHistory(FINDING_DECISION_RULES_COPY.markedHistory);
          if (!notify) {
            notifySuccess(FINDING_DECISION_RULES_COPY.markedSuccess);
            return;
          }
          if (previousStatus !== 'active') {
            notify({ tone: 'success', message: FINDING_DECISION_RULES_COPY.markedSuccess });
            return;
          }
          let noticeId = '';
          noticeId = notify({
            tone: 'success',
            variant: 'undo',
            message: FINDING_DECISION_RULES_COPY.markedSuccess,
            action: createDecisionUndoToastAction({
              kind: 'reversible',
              onUndo: () => {
                dismiss?.(noticeId);
                statusMutation.mutate(
                  { status: previousStatus },
                  {
                    onSuccess: () => {
                      if (!isSessionCurrent()) return;
                      markStatusKeyConsumed();
                      setNotActionableHistory(FINDING_DECISION_RULES_COPY.restoredHistory);
                      notifySuccess(FINDING_DECISION_RULES_COPY.restoredSuccess);
                    },
                  },
                );
              },
            }),
          });
        },
      },
    );
  }

  const markNotActionableDisabled =
    !canManage ||
    !confirmed ||
    statusMutation.isPending ||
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
    handleMarkNotActionable,
    markNotActionableDisabled,
    notActionableHistory,
    rereadQueries: canReadLinks
      ? [managedSystemsQuery, linkedTaskQuery, linkedVocQuery, linkedClusterQuery, analyticsAreasQuery]
      : [managedSystemsQuery],
  };
}
