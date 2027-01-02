import { type Decided, fromConfirmed } from '../../../../lib/query/use-read';
import { RereadFailedNotice, rereadFailure } from '../../../../components/RereadFailedNotice';
import { DETAIL_PANEL_KICKERS } from '../../../../lib/copy/detail-panel';
// VOC Cluster detail panel: detail query, role gate, Execution / Members /
// Properties sections, CTA footer, and cross-system flow mounts.

import { ManagedSystemPill, OutlineBadge, SeverityBadge, UnassignedBadge } from '../../../../ui/index';
import { FindingStatusBadge } from '../../../findings/components/FindingStatusBadge';
import {
  Button,
  DetailPanelHeader,
  DetailPanelSectionNav,
  FieldList,
  FieldRow,
  type FormExitRef,
  type PanelSection,
  PanelSectionTitle,
  SkeletonBlocks,
  cn,
  personFallbackLabel,
  useRowRemoval,
} from '@ap/ui';
import { Plus } from 'lucide-react';
import * as React from 'react';
import { useState } from 'react';

import { TaskRequestDraftCard } from '../../../cross-system/request-task/TaskRequestDraftCard';
import { vocClusterEvidenceSummaryDefault } from '../../../cross-system/request-task/evidence-summary';
import { useConfirmCluster } from '../../hooks/useConfirmCluster';
import { useRemoveClusterMember } from '../../hooks/useRemoveClusterMember';
import { useRequestTaskFromCluster } from '../../hooks/useRequestTaskFromCluster';
import { useVocClusterDetail } from '../../hooks/useVocClusterDetail';
import { errorMapper } from '../../../../lib/api/errorMapper';
import { useMeBridge } from '../../../../lib/api/me';
import type { ApiError } from '../../../../lib/api/types';
import { useIdempotencyKey } from '../../../../lib/api/useIdempotencyKey';
import {
  FINDING_CONFIDENCE_LABELS,
  FINDING_SEVERITY_LABELS,
} from '../../../../lib/copy/enum-labels';
import { VOC_CLUSTER_GROUPING_REASON_LABEL } from '../../../../lib/copy/voc-cluster';
import { useManagedSystem } from '../../../../lib/cross-system/useManagedSystem';
import { classifyActorDirectory } from '../../../../lib/cross-system/actorDirectoryState';
import { type WorkspaceActor, useWorkspaceActors } from '../../../../lib/cross-system/useWorkspaceActors';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import type { DetailParts } from '../../../../lib/host/detail-parts';
import { formatRecordDocumentTitle } from '../../../../lib/host/document-title-format';
import { HostLink, useHostNavigate, useHostSeam, useHostTitle } from '../../../../lib/host/host-seam';

import { ClusterStatusBadge } from '../../lib/presentation';
import { AddVocModal } from '../modals/AddVocModal';
import { CreateFindingFromClusterModal } from '../modals/CreateFindingFromClusterModal';
import { LinkExistingFindingModal } from '../modals/LinkExistingFindingModal';
import type { VocClusterDetailPresentation, VocClusterMemberPresentation } from '../types';
import { VocClusterMemberRow } from './VocClusterMemberRow';

function SectionDivider(): React.ReactElement {
  return <hr className="border-border-subtle" />;
}

function clusterDisplayId(data: {
  id: string;
  display_id?: string | null;
}): string {
  return data.display_id?.trim() ? data.display_id : '반복 VOC';
}

// FO ADR-0057 A2 amendment localizes Korean navigation and preserves domain nouns.
export function buildVocClusterDetailSections(): PanelSection[] {
  return [
    { id: 'overview', label: '요약' },
    { id: 'why', label: VOC_CLUSTER_GROUPING_REASON_LABEL },
    { id: 'execution', label: '실행' },
    { id: 'members', label: '멤버' },
    { id: 'properties', label: '속성' },
  ];
}

/** `state` tells a frame whether `body` is the whole loading/error view or the content between the header and its end. */
export type ClusterDetailParts = DetailParts & { state: 'loading' | 'error' | 'ready' };

/** The cluster detail as the parts a host places in its own frame (standalone side panel, platform drawer). */
export function useClusterDetailParts({
  clusterId,
  variant = 'embedded',
  leave,
}: {
  clusterId: string;
  variant?: 'embedded' | 'standalone';
  /** Shared with the list, whose tabs can take this detail and its open Task request draft away. */
  leave?: FormExitRef | undefined;
}): ClusterDetailParts {
  // Parts are embedded by the platform drawer; the standalone panel owns its own insets.
  const embedded = variant === 'embedded';
  const clusterRead = useVocClusterDetail(clusterId);
  const { shown: data, confirmed, isPending, isFetching, error } = clusterRead;
  useHostTitle(
    !isFetching && confirmed?.id === clusterId
      ? formatRecordDocumentTitle({ displayId: confirmed.display_id, title: confirmed.title })
      : null,
  );
  const presentation = data as (typeof data & VocClusterDetailPresentation) | undefined;
  const managedSystem = useManagedSystem(data?.primary_managed_system_id);
  const identity = useMeBridge(true);
  const { data: me } = identity;
  const workspaceActors = useWorkspaceActors({ retry: false, staleTime: 0 });
  const actorsState = classifyActorDirectory(workspaceActors);
  const actorsById = React.useMemo<Record<string, WorkspaceActor>>(() => {
    if (actorsState !== 'ready') return {};
    return Object.fromEntries((workspaceActors.actors ?? []).map((actor) => [actor.id, actor]));
  }, [actorsState, workspaceActors.actors]);
  const ownerActor = data?.owner_user_id ? actorsById[data.owner_user_id] : undefined;
  const confirmerActor = data?.confirmed_by ? actorsById[data.confirmed_by] : undefined;
  const canMutate = me?.actor.role_level === 'admin' || me?.actor.role_level === 'developer';
  const writes = { cluster: clusterRead, session: { confirmed: identity.confirmed } };
  const clusterTarget = fromConfirmed(writes, ({ cluster, session }) =>
    cluster.id === clusterId && ['admin', 'developer'].includes(session.actor.role_level) ? cluster.id : undefined);
  const draftTarget = confirmed?.status === 'draft' ? clusterTarget : undefined;
  const failure = rereadFailure(clusterRead, identity);

  const [addVocOpen, setAddVocOpen] = useState(false);
  const [createFindingOpen, setCreateFindingOpen] = useState(false);
  const [linkFindingOpen, setLinkFindingOpen] = useState(false);
  const [requestTaskOpen, setRequestTaskOpen] = useState(false);
  const [membersExpanded, setMembersExpanded] = useState(false);
  const addVocRef = React.useRef<HTMLButtonElement>(null);
  const removal = useRowRemoval(addVocRef);
  const { key: requestTaskIdempotencyKey, markConsumed: markRequestTaskConsumed } =
    useIdempotencyKey();

  const { canLink, notifyError, notifySuccess } = useHostSeam();
  const navigate = useHostNavigate();
  const confirmMutation = useConfirmCluster();
  const removeMemberMutation = useRemoveClusterMember();
  const requestTaskMutation = useRequestTaskFromCluster({
    idempotencyKey: requestTaskIdempotencyKey,
    onError: (err: ApiError) => notifyError(errorMapper(err.envelope).message),
  });
  const sectionScrollRef = React.useRef<HTMLDivElement>(null);

  if (isPending && isFetching) {
    return {
      state: 'loading',
      title: null,
      body: (
        <div
          className={cn('flex flex-col gap-4 py-6', !embedded && 'px-6')}
          aria-label="반복 VOC 상세 불러오는 중"
          data-testid="cluster-detail-skeleton"
        >
          <SkeletonBlocks
            blocks={[
              { kind: 'title', size: 'large', width: 'half' },
              { kind: 'line', width: 'full' },
              { kind: 'line', width: 'three-quarters' },
              { kind: 'body', size: 'large', width: 'full' },
            ]}
          />
        </div>
      ),
    };
  }

  if (!data) {
    const code = (error as { code?: string } | null)?.code;
    return {
      state: 'error',
      title: null,
      body: (
        <div
          className={cn(
            'flex flex-col items-center justify-center py-16 text-center',
            !embedded && 'px-6',
          )}
          data-testid="cluster-detail-error"
        >
          <p className="text-sm text-text-danger">
            {code === 'not_found.record'
              ? '반복 VOC를 찾을 수 없습니다.'
              : '데이터를 불러오지 못했습니다.'}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => navigate('/voc-clusters')}
          >
            목록으로
          </Button>
        </div>
      ),
    };
  }

  const members: VocClusterMemberPresentation[] = presentation?.members ?? [];
  const linkedFindings = presentation?.linked_findings ?? [];

  function handleConfirm() {
    if (!draftTarget) return;
    confirmMutation.mutate(draftTarget, {
      onSuccess: () => notifySuccess('반복 VOC가 확정되었습니다.'),
      onError: (err: ApiError) => notifyError(errorMapper(err.envelope).message),
    });
  }

  function handleRemoveMember(vocId: Decided<string>) {
    if (!draftTarget) return;
    removeMemberMutation.mutate(
      { cluster: draftTarget, vocId },
      {
        onSuccess: () => notifySuccess('VOC가 반복 VOC에서 제거되었습니다.'),
        onError: (err: ApiError) => notifyError(errorMapper(err.envelope).message),
      },
    );
  }

  function closeRequestTaskDraft(): void {
    requestTaskMutation.reset();
    setRequestTaskOpen(false);
  }

  const findingPath = (id: string): string => `/findings/${id}`;
  // A host that maps no Finding menu offers no link to it (platform ADR-0071 d10).
  const openFindingPath =
    linkedFindings[0] !== undefined && canLink(findingPath(linkedFindings[0].id))
      ? findingPath(linkedFindings[0].id)
      : null;

  return {
    state: 'ready',
    id: clusterDisplayId(data),
    objectTitle: <span data-testid="cluster-detail-title">{data.title}</span>,
    title: clusterDisplayId(data),
    body: (
      <>
        <DetailPanelSectionNav
          scrollRef={sectionScrollRef}
          sections={buildVocClusterDetailSections()}
          className={
            // eslint-disable-next-line shadcn/no-restyle -- the frozen SDK nav has no inset variant; embedded drawer owns the horizontal padding
            embedded ? 'px-0' : ''
          }
        />
        <div
          ref={sectionScrollRef}
          tabIndex={-1}
          className={cn('min-h-0 flex-1 overflow-y-auto py-6', !embedded && 'px-6')}
        >
          {failure && !addVocOpen && !createFindingOpen && !linkFindingOpen &&
            <RereadFailedNotice failure={failure} detailRef={sectionScrollRef} surface={embedded ? 'card' : 'canvas'} />}
          <div className="flex flex-col gap-6">
            <section data-anchor="overview" className="flex flex-col gap-3">
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <ClusterStatusBadge status={data.status} />
                  {data.severity && (
                    <SeverityBadge
                      severity={data.severity}
                      label={FINDING_SEVERITY_LABELS[data.severity]}
                    />
                  )}
                  {data.confidence && (
                    <OutlineBadge data-testid="cluster-detail-confidence-badge">
                      신뢰도 · {FINDING_CONFIDENCE_LABELS[data.confidence]}
                    </OutlineBadge>
                  )}
                </div>
              </div>
              {data.summary ? (
                <div className="flex flex-col gap-1">
                  <PanelSectionTitle>요약</PanelSectionTitle>
                  <p
                    className="text-sm text-text-primary whitespace-pre-wrap"
                    data-testid="cluster-detail-summary"
                  >
                    {data.summary}
                  </p>
                </div>
              ) : (
                <p className="text-sm text-text-muted" data-testid="cluster-detail-summary-empty">
                  요약이 없습니다.
                </p>
              )}
            </section>

            <SectionDivider />

            <section data-anchor="why" className="flex flex-col gap-1">
              <PanelSectionTitle>{VOC_CLUSTER_GROUPING_REASON_LABEL}</PanelSectionTitle>
              {data.rationale ? (
                <p
                  className={cn(
                    'text-sm text-text-primary whitespace-pre-wrap',
                    !embedded && 'rounded-md border border-border-subtle bg-surface-card p-3',
                  )}
                  data-testid="cluster-detail-rationale"
                >
                  {data.rationale}
                </p>
              ) : (
                <p className="text-sm text-text-muted" data-testid="cluster-detail-rationale-empty">
                  그룹화 이유가 없습니다.
                </p>
              )}
            </section>

            <SectionDivider />

            <section className="flex flex-col gap-3" data-anchor="execution">
              <PanelSectionTitle>실행</PanelSectionTitle>
              {linkedFindings.length > 0 ? (
                <div className="flex flex-col gap-2" data-testid="cluster-linked-findings-list">
                  {linkedFindings.map((finding) => (
                    <div
                      key={finding.id}
                      className="flex flex-col gap-2 rounded-md border border-border-subtle bg-surface-card p-4"
                      data-testid={`cluster-linked-finding-${finding.id}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <FindingStatusBadge status={finding.status} />
                      </div>
                      <div className="min-w-0">
                        <span className="text-xs text-text-muted">{finding.display_id}</span>
                      </div>
                      {canLink(findingPath(finding.id)) ? (
                        <HostLink
                          to={findingPath(finding.id)}
                          className="text-sm text-accent-primary underline underline-offset-2 hover:text-accent-primary/80"
                        >
                          Finding 열기
                        </HostLink>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex flex-wrap gap-2" data-testid="cluster-execution-empty">
                  {canMutate && (
                    <Button
                      variant="default"
                      size="sm"
                      disabled={!clusterTarget}
                      onClick={() => setCreateFindingOpen(true)}
                      data-testid="cluster-execution-create-finding"
                    >
                      Finding 생성
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setLinkFindingOpen(true)}
                    disabled={!clusterTarget}
                    data-testid="cluster-link-existing-finding-button"
                  >
                    기존 Finding 연결
                  </Button>
                </div>
              )}
              {canMutate && requestTaskOpen && (
                <TaskRequestDraftCard
                  sourceKind="반복 VOC"
                  sourceDisplayId={data.display_id}
                  evidenceSummaryDefault={vocClusterEvidenceSummaryDefault(data)}
                  isSubmitting={requestTaskMutation.isPending}
                  canSubmit={clusterTarget !== undefined}
                  source={{ type: 'voc_cluster', id: clusterId }}
                  leave={leave}
                  onClose={closeRequestTaskDraft}
                  onSubmit={(values) => {
                    if (!clusterTarget) return;
                    requestTaskMutation.mutate({ cluster: clusterTarget, body: values }, {
                      onSuccess: () => {
                        markRequestTaskConsumed();
                        setRequestTaskOpen(false);
                        requestTaskMutation.reset();
                        notifySuccess('Task 요청이 생성되었습니다.');
                      },
                    });
                  }}
                />
              )}
            </section>

            <SectionDivider />

            {/* Member VOC list */}
            <section className="flex flex-col gap-3" data-anchor="members">
              <div className="flex items-center justify-between">
                <PanelSectionTitle>멤버 VOC ({members.length})</PanelSectionTitle>
                {canMutate && data.status === 'draft' && (
                  <Button
                    ref={addVocRef}
                    variant="outline"
                    size="sm"
                    disabled={!draftTarget}
                      onClick={() => setAddVocOpen(true)}
                    data-testid="cluster-add-voc-button"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    VOC 추가
                  </Button>
                )}
              </div>

              {members.length === 0 ? (
                <div
                  className={cn(
                    'text-sm text-text-muted',
                    !embedded && 'rounded-md border border-dashed border-border-subtle bg-surface-card p-6 flex items-center justify-center',
                  )}
                  data-testid="cluster-members-empty"
                >
                  아직 VOC가 없습니다.
                </div>
              ) : (
                <div
                  data-testid="cluster-members-list"
                  className={embedded
                    ? undefined
                    : 'overflow-hidden rounded-md border border-border-subtle bg-surface-card'}
                >
                  {(membersExpanded ? members : members.slice(0, 4)).map((member, i, visible) => {
                    const vocId = fromConfirmed({ detail: { confirmed } }, ({ detail }) =>
                      detail.members?.find((entry) => entry.voc_id === member.voc_id)?.voc_id);
                    return <VocClusterMemberRow
                      key={member.voc_id}
                      member={member}
                      embedded={embedded}
                      last={i === visible.length - 1}
                      canRemove={canMutate && data.status === 'draft'}
                      removeDisabled={draftTarget === undefined || vocId === undefined}
                      onRemove={() => { if (vocId) handleRemoveMember(vocId); }}
                      removeButtonRef={removal.control(member.voc_id)}
                      isRemoving={
                        removeMemberMutation.isPending &&
                        removeMemberMutation.variables?.vocId.value === member.voc_id
                      }
                    />;
                  })}
                  {members.length > 4 && (
                    <div className={cn('border-t border-border-subtle', !embedded && 'px-4')}>
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        className="w-full justify-center"
                        data-testid="cluster-members-more"
                        aria-expanded={membersExpanded}
                        onClick={() => setMembersExpanded((expanded) => !expanded)}
                      >
                        {membersExpanded ? '접기' : `+${members.length - 4} 더보기`}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </section>

            <SectionDivider />

            <section className="flex flex-col gap-2" data-anchor="properties">
              <PanelSectionTitle>속성</PanelSectionTitle>
              <FieldList>
                <FieldRow label="시스템" inset="none">
                  <span data-testid="cluster-detail-managed-system">
                    <ManagedSystemPill
                      name={managedSystem?.name ?? '시스템'}
                      {...(managedSystem?.mark ? { mark: managedSystem.mark } : {})}
                      {...(managedSystem ? { archived: managedSystem.archived } : {})}
                    />
                  </span>
                </FieldRow>
                <FieldRow label="심각도" inset="none">
                  <span data-testid="cluster-detail-severity">
                    {data.severity ? FINDING_SEVERITY_LABELS[data.severity] : '미지정'}
                  </span>
                </FieldRow>
                <FieldRow label="신뢰도" inset="none">
                  <span data-testid="cluster-detail-confidence">
                    {data.confidence ? FINDING_CONFIDENCE_LABELS[data.confidence] : '미지정'}
                  </span>
                </FieldRow>
                <FieldRow label="담당자" inset="none">
                  <span data-testid="cluster-detail-owner">
                    {data.owner_user_id ? (
                      personFallbackLabel({
                        id: data.owner_user_id,
                        displayName: ownerActor?.display_name,
                        email: ownerActor?.email,
                        pending: actorsState === 'pending',
                      })
                    ) : (
                      <UnassignedBadge />
                    )}
                  </span>
                </FieldRow>
                <FieldRow label="확정자" inset="none">
                  <span data-testid="cluster-detail-confirmed-by">
                    {data.confirmed_by
                      ? personFallbackLabel({
                          id: data.confirmed_by,
                          displayName: confirmerActor?.display_name,
                          email: confirmerActor?.email,
                          pending: actorsState === 'pending',
                        })
                      : '대기 중'}
                  </span>
                </FieldRow>
                <FieldRow label="확정일" inset="none">
                  <span data-testid="cluster-detail-confirmed-at">
                    {data.confirmed_at ? <FeatureTimestamp at={data.confirmed_at} notation="summary" /> : '대기 중'}
                  </span>
                </FieldRow>
              </FieldList>
            </section>
          </div>
        </div>

        {/* CTA footer */}
        <div
          className={cn(
            'sticky bottom-0 bg-surface-canvas border-t border-border-subtle py-3 flex flex-wrap items-center gap-2',
            !embedded && 'px-6',
          )}
          data-testid="cluster-cta-footer"
        >
          {canMutate || linkedFindings.length > 0 ? (
            <>
              {/* Confirm button — only shown when draft */}
              {canMutate && data.status === 'draft' && (
                <Button
                  variant={linkedFindings.length > 0 ? 'secondary' : 'default'}
                  size="sm"
                  onClick={handleConfirm}
                  disabled={!draftTarget || confirmMutation.isPending}
                  data-testid="cluster-confirm-button"
                >
                  확정
                </Button>
              )}
              {openFindingPath !== null && (
                <Button asChild variant="primary" size="sm">
                  <HostLink to={openFindingPath} data-testid="cluster-open-finding-button">
                    Finding 열기
                  </HostLink>
                </Button>
              )}
              {canMutate && (
                <Button
                  variant={linkedFindings.length > 0 ? 'secondary' : 'outline'}
                  size="sm"
                  onClick={() => setCreateFindingOpen(true)}
                  disabled={!clusterTarget}
                  data-testid="cluster-create-finding-button"
                >
                  Finding 생성
                </Button>
              )}
              {canMutate && (
                <Button
                  variant={linkedFindings.length > 0 ? 'secondary' : 'outline'}
                  size="sm"
                  onClick={() => setRequestTaskOpen(true)}
                  disabled={!clusterTarget}
                  data-testid="cluster-request-task-button"
                >
                  Task 요청
                </Button>
              )}
            </>
          ) : (
            <span className="text-xs text-text-muted" data-testid="cluster-cta-hint">
              관리자 또는 개발자 권한이 있어야 반복 VOC를 관리할 수 있습니다.
            </span>
          )}
        </div>

        {/* Add VOC modal */}
        {canMutate && (
          <AddVocModal
            open={addVocOpen}
            writeTarget={draftTarget}
            failure={failure}
            clusterId={clusterId}
            onClose={() => setAddVocOpen(false)}
          />
        )}

        {/* Create Finding modal */}
        {canMutate && (
          <CreateFindingFromClusterModal
            open={createFindingOpen}
            writeTarget={clusterTarget}
            confirmedMembers={confirmed?.members}
            failure={failure}
            cluster={data}
            onClose={() => setCreateFindingOpen(false)}
          />
        )}
        {canMutate && (
          <LinkExistingFindingModal
            managedSystemId={data.primary_managed_system_id}
            open={linkFindingOpen}
            writeTarget={clusterTarget}
            failure={failure}
            onClose={() => setLinkFindingOpen(false)}
          />
        )}
      </>
    ),
  };
}

export function VocClusterDetailPanel({
  clusterId,
  onClose,
}: {
  clusterId: string;
  onClose?: () => void;
}): React.ReactElement {
  const parts = useClusterDetailParts({ clusterId, variant: 'standalone' });
  const navigate = useHostNavigate();
  // eslint-disable-next-line react/jsx-no-useless-fragment -- the fragment turns the ReactNode body into the declared ReactElement return type
  if (parts.state !== 'ready') return <>{parts.body}</>;
  return (
    <aside
      className="flex h-full min-h-0 flex-col bg-surface-detail"
      data-testid="cluster-detail-panel"
    >
      <DetailPanelHeader
        {...DETAIL_PANEL_KICKERS.cluster}
        id={parts.id}
        title={parts.objectTitle}
        onClose={onClose ?? (() => navigate('/voc-clusters'))}
      />
      {parts.body}
    </aside>
  );
}
