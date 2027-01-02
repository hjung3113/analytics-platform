import { RereadFailedNotice, rereadFailure } from '../../../../components/RereadFailedNotice';
import { withdrawsRecord } from '../../../../lib/query/refused-read';
import { fromConfirmed, useQueryReadResult } from '../../../../lib/query/use-read';
import { getMilestone } from '../../../../lib/api/milestones';
import { isPermissionDenied } from '../../../../lib/api/types';
import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import { MILESTONE_COPY, MILESTONE_LABEL } from '../../../../lib/copy/tasks';
import type { ClosableDetailParts } from '../../../../lib/host/detail-parts';
import { formatRecordDocumentTitle } from '../../../../lib/host/document-title-format';
import { useHostTitle } from '../../../../lib/host/host-seam';
import type { MilestoneDetailDto } from '@ap/feature-shared';
import { DirtyConfirmation, PermissionBlockedPanel } from '@ap/ui';
import { useQuery } from '@tanstack/react-query';
import * as React from 'react';
import { MilestoneDetailContent } from './MilestoneDetailContent';
import { useMilestoneStatusEdit } from './useMilestoneStatusEdit';
import { useMilestoneTitleEdit } from './useMilestoneTitleEdit';
import { MilestoneHeaderActions } from './MilestoneHeaderActions';

// #514 B2d — Milestone detail, as the parts a host places in its own frame
// (`ClosableDetailParts`): the standalone panel and the platform bridge both
// render these. Timeline section is deliberately omitted: Timeline is Slice C
// (TaskGantt). Needs a `HostSeamProvider` and the feature providers.
export interface MilestoneDetailPanelProps {
  milestoneId: string;
  listDenied?: boolean;
  onClose: () => void;
  actorNamesById: ReadonlyMap<string, string>;
  actorsPending?: boolean | undefined;
  managedSystemNamesById: ReadonlyMap<string, string>;
  analyticsAreaNamesById: ReadonlyMap<string, string>;
  /** R3 — reports whether a title draft is unsaved, so the route can run the
      discard confirmation before a record switch, New milestone, or a URL
      param change replaces the panel. */
  onTitleDirtyChange?: (dirty: boolean) => void;
}

/** Which read state the parts show; the standalone panel picks its header from it. */
export type MilestoneDetailView =
  | { kind: 'loading' | 'denied' | 'error' }
  | { kind: 'ready'; milestone: MilestoneDetailDto };

export type MilestoneDetailParts = ClosableDetailParts & {
  kind: 'detail';
  view: MilestoneDetailView;
};

export function useMilestoneDetailParts({
  milestoneId,
  listDenied = false,
  onClose,
  actorNamesById,
  actorsPending = false,
  managedSystemNamesById,
  analyticsAreaNamesById,
  onTitleDirtyChange,
}: MilestoneDetailPanelProps): MilestoneDetailParts {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const queryKey = ['milestone', milestoneId] as const;
  const milestoneQuery = useQuery({
    queryKey,
    queryFn: ({ signal }) => getMilestone(milestoneId, signal),
    staleTime: 30 * 1000,
  });
  const error = milestoneQuery.error;
  const denied = listDenied || isPermissionDenied(error);
  const withdrawn = denied || withdrawsRecord(error);
  const loading = !denied && milestoneQuery.isLoading;
  // Query data can outlive a permission or not-found failure. Keep the editor state
  // in this slot, and keep a held record mounted across transient re-read failures.
  const milestone = !withdrawn ? milestoneQuery.data : undefined;
  useHostTitle(
    milestone?.id === milestoneId && milestoneQuery.isSuccess && !milestoneQuery.isFetching
      ? formatRecordDocumentTitle({ displayId: milestone.display_id, title: milestone.title })
      : null,
  );
  const read = useQueryReadResult(milestoneQuery, { queryKey });
  const reread = rereadFailure(read);
  const target = withdrawn ? undefined : fromConfirmed({ read }, ({ read: detail }) =>
    detail.id === milestoneId ? detail : undefined);
  const titleEdit = useMilestoneTitleEdit(milestoneId, milestone, target);
  const statusEdit = useMilestoneStatusEdit({ target, titleEdit });
  const { titleDirty, discardTitleEdit } = titleEdit;
  React.useLayoutEffect(() => {
    onTitleDirtyChange?.(titleDirty);
    return () => onTitleDirtyChange?.(false);
  }, [titleDirty, onTitleDirtyChange]);

  const [discardTitleOpen, setDiscardTitleOpen] = React.useState(false);

  function requestClose(): void {
    if (titleDirty) {
      setDiscardTitleOpen(true);
      return;
    }
    onClose();
  }

  const discardConfirmation = (
    <DirtyConfirmation
      open={discardTitleOpen}
      onConfirm={() => {
        setDiscardTitleOpen(false);
        discardTitleEdit();
        onClose();
      }}
      onCancel={() => setDiscardTitleOpen(false)}
    />
  );

  if (milestone === undefined) {
    return {
      kind: 'detail',
      requestClose,
      view: {
        kind: loading ? 'loading' : denied ? 'denied' : 'error',
      },
      title: MILESTONE_LABEL,
      body: (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {loading ? (
              <div className="p-4 text-sm text-text-muted">
                {MILESTONE_COPY.detailLoading}
              </div>
            ) : denied ? (
              <PermissionBlockedPanel
                state="denied"
                category={MILESTONE_COPY.detailTitle}
                reason={PERMISSION_BLOCKED_REASONS.milestoneDetail}
                className="m-4"
              />
            ) : (
              <div className="p-4 text-sm text-accent-danger">
                {MILESTONE_COPY.detailError}
              </div>
            )}
          </div>
          {discardConfirmation}
        </>
      ),
    };
  }

  return {
    kind: 'detail',
    requestClose,
    view: { kind: 'ready', milestone },
    id: milestone.display_id,
    objectTitle: milestone.title,
    title: milestone.display_id,
    headerActions: <MilestoneHeaderActions milestoneId={milestone.id} />,
    body: (
      <>
        {reread !== null && <RereadFailedNotice failure={reread} detailRef={scrollRef} />}
        <MilestoneDetailContent
          key={milestone.id}
          milestone={milestone}
          scrollRef={scrollRef}
          actorNamesById={actorNamesById}
          actorsPending={actorsPending}
          managedSystemNamesById={managedSystemNamesById}
          analyticsAreaNamesById={analyticsAreaNamesById}
          titleEdit={titleEdit}
          statusEdit={statusEdit}
        />
        {discardConfirmation}
      </>
    ),
  };
}
